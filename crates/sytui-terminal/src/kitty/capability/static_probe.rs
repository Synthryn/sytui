use crate::{
    CURSOR_POSITION_REPLY_COMMAND, KittyAction, KittyCommand, KittyCursorMovement,
    KittyDeleteTarget, KittyField, KittyFormat, KittyQuiet, KittyTempFile, KittyTransmission,
    TerminalSize,
};

/// Ordered stages of the static-operation proof; each waits for one correlated reply.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KittyStaticStage {
    /// Transmit a one-pixel transparent RGBA image placed with a source crop,
    /// sub-cell offset and negative z below text (its success reply is
    /// suppressed), then add a second placement above it. The second
    /// placement's reply proves both: it can only succeed if the image exists.
    Display,
    /// Replace the pixel of the transmitted image in place (`a=f`), the edit the frame bridge
    /// uses to change part of a surface. A refusal or silence only forgoes that: the remaining
    /// stages and every other feature are unaffected.
    FrameEdit,
    /// Free the image and its placements, then prove a placement now fails.
    Cleanup,
    /// Query a one-pixel RGBA image named by a temporary file the terminal must read.
    TemporaryFile,
    /// Taken only when [`Self::Display`] got no reply at all: place the invisible image twice
    /// with the cursor free to move, then read the cursor. It moves past both placements only in
    /// a terminal that stored the image and placed it.
    CursorDisplay,
    /// Free the image, then place it again: the cursor stays where it was only when the image is
    /// gone.
    CursorCleanup,
}

impl KittyStaticStage {
    /// Placement id per stage so each reply has its own matcher.
    const fn placement(self) -> u32 {
        match self {
            Self::Display => 2,
            Self::Cleanup => 3,
            Self::TemporaryFile => 4,
            // Answered under the frame number or by a cursor report: never addressed by one.
            Self::FrameEdit | Self::CursorDisplay | Self::CursorCleanup => 0,
        }
    }
}

const KITTY_STATIC_PROBE_NAME: &str = "graphics.kitty.static";
/// The transparent one-pixel RGBA payload; placing it never paints visible pixels.
const KITTY_STATIC_PROBE_PAYLOAD: &[u8] = b"AAAAAA==";
/// Cells each placement of the cursor proof covers.
const CURSOR_PROOF_COLUMNS: u16 = 4;
const CURSOR_PROOF_ROWS: u16 = 2;
/// Rows the cursor stages start on, clear of the rows the plain cursor challenge uses.
const CURSOR_PROOF_DISPLAY_ROW: u16 = 5;
const CURSOR_PROOF_CLEANUP_ROW: u16 = 8;
/// The smallest grid in which neither cursor stage can scroll the screen or wrap a line.
const CURSOR_PROOF_MINIMUM: (u16, u16) = (20, 10);

/// One bounded static-operation query prepared for the shared dispatcher.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyStaticProbeRequest {
    /// Exact KGP command bytes followed by a DA1 query.
    pub query: Vec<u8>,
    /// Matcher/specification to pass to [`crate::ProbeReplyCoordinator::start`].
    pub spec: ProbeSpec,
}

/// Where the cursor proof of placements stands.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CursorProof {
    NotAllowed,
    /// A silent first stage is followed by it.
    Allowed,
    /// It passed, so this terminal answers no placement.
    Passed,
}

/// Live proof of the static Kitty operations used by retained pixel placements.
///
/// The proof runs only after the RGBA query succeeded on the same generation.
/// Each stage sends real KGP commands for a reserved, fully transparent image
/// and records evidence only from the terminal's correlated reply. A terminal
/// error, quiet deadline or malformed reply leaves the remaining features
/// unknown, so the cell route stays authoritative.
#[derive(Debug)]
pub struct KittyStaticProbe {
    generation: ProbeGeneration,
    image: KittyQueryId,
    stage: Option<KittyStaticStage>,
    request: Option<KittyStaticProbeRequest>,
    token: Option<ProbeToken>,
    profile: KittyStaticProfile,
    composition: CapabilityEvidenceRecord,
    image_released: bool,
    temp_file_enabled: bool,
    temp_file: CapabilityEvidenceRecord,
    temp_file_object: Option<KittyTempFile>,
    upload_only: bool,
    frame_edit: CapabilityEvidenceRecord,
    cursor_proof: CursorProof,
}

impl Drop for KittyStaticProbe {
    fn drop(&mut self) {
        release_active_kitty_probe_id(self.image);
    }
}

impl KittyStaticProbe {
    /// Also probe temporary-file transmission after cleanup settles. Only a
    /// direct local route may ask for this; the terminal must share this host's temp directory.
    #[must_use]
    pub fn with_temp_file(mut self) -> Self {
        self.temp_file_enabled = true;
        self
    }

    /// Take the terminal's answer to the feature questions in place of the drawn proof: with
    /// `Supported` only the upload, edit and delete are still proven, with nothing drawn.
    #[must_use]
    pub fn with_feature_answer(mut self, answer: KittyFeatureAnswer) -> Self {
        let evidence = match answer {
            KittyFeatureAnswer::Unknown => return self,
            KittyFeatureAnswer::Supported => CapabilityEvidence::Supported,
            KittyFeatureAnswer::Unsupported => CapabilityEvidence::Unsupported,
        };
        self.upload_only = evidence == CapabilityEvidence::Supported;
        self.stage = self.upload_only.then_some(KittyStaticStage::FrameEdit);
        self.record_drawn(evidence);
        self
    }

    /// Allow the cursor proof after a first stage that got no reply at all, for a terminal whose
    /// version answer names `WezTerm`: it draws pictures and answers no placement. The name picks
    /// the test and the test decides.
    #[must_use]
    pub fn with_cursor_proof(mut self, version: Option<&str>, size: TerminalSize) -> Self {
        let (columns, rows) = CURSOR_PROOF_MINIMUM;
        if size.columns >= columns
            && size.rows >= rows
            && version.is_some_and(|version| version.starts_with("WezTerm"))
        {
            self.cursor_proof = CursorProof::Allowed;
        }
        self
    }

    /// Return whether the cursor proved the placements: the terminal answers none of them, so
    /// none of its replies is to be waited for.
    #[must_use]
    pub fn replies_silent(&self) -> bool {
        self.cursor_proof == CursorProof::Passed
    }

    fn record_drawn(&mut self, evidence: CapabilityEvidence) {
        let record = CapabilityEvidenceRecord::new(
            evidence,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            self.generation.session(),
            1,
        );
        self.profile = TRANSMIT_FEATURES
            .iter()
            .chain(&PLACE_FEATURES)
            .chain(&[KittyStaticFeature::StaticComposition])
            .fold(self.profile.clone(), |profile, feature| {
                profile.with_evidence(*feature, record)
            });
        self.composition = record;
    }

    /// Reserve a process-unique image id for one generation's proof.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::IdExhausted`] when no wire id is available.
    pub fn new(generation: ProbeGeneration) -> Result<Self, KittyProbeError> {
        let mut image = allocate_process_kitty_query_id()?;
        while !retain_active_kitty_probe_id(image) {
            image = allocate_process_kitty_query_id()?;
        }
        let session = generation.session();
        Ok(Self {
            profile: KittyStaticProfile::unknown(generation.clone()),
            composition: CapabilityEvidenceRecord::unknown(session),
            generation,
            image,
            stage: Some(KittyStaticStage::Display),
            request: None,
            token: None,
            image_released: true,
            temp_file_enabled: false,
            temp_file: CapabilityEvidenceRecord::unknown(session),
            temp_file_object: None,
            frame_edit: CapabilityEvidenceRecord::unknown(session),
            upload_only: false,
            cursor_proof: CursorProof::NotAllowed,
        })
    }

    /// Return the generation this proof belongs to.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the reserved image id used by the proof commands.
    #[must_use]
    pub const fn image_id(&self) -> KittyQueryId {
        self.image
    }

    /// Return whether every stage settled; no further query will be prepared.
    #[must_use]
    pub const fn is_finished(&self) -> bool {
        self.stage.is_none()
    }

    /// Return whether a prepared or bound query is awaiting its reply.
    #[must_use]
    pub const fn is_pending(&self) -> bool {
        self.request.is_some() || self.token.is_some()
    }

    /// Return whether the proof image may exist on the terminal: transmitted and not yet freed.
    #[must_use]
    pub const fn image_resident(&self) -> bool {
        !self.image_released
    }

    /// Return the per-feature evidence observed so far.
    #[must_use]
    pub const fn profile(&self) -> &KittyStaticProfile {
        &self.profile
    }

    /// Return the observed evidence that two placements coexist in one frame.
    #[must_use]
    pub const fn static_composition(&self) -> CapabilityEvidenceRecord {
        self.composition
    }

    /// Return the observed evidence that a `t=t` query round-trips; unknown unless
    /// [`Self::with_temp_file`] was requested and the terminal answered.
    #[must_use]
    pub const fn temp_file(&self) -> CapabilityEvidenceRecord {
        self.temp_file
    }

    /// Return the observed evidence that an in-place edit of an uploaded image's pixels
    /// (`a=f`) is accepted; unknown until the terminal answered it.
    #[must_use]
    pub const fn frame_edit(&self) -> CapabilityEvidenceRecord {
        self.frame_edit
    }

    /// Return whether every static feature and static composition are proven.
    #[must_use]
    pub fn is_complete(&self) -> bool {
        self.composition.is_current(self.generation.session())
            && self.composition.enables()
            && KittyStaticFeature::ALL
                .into_iter()
                .all(|feature| self.profile.supports(feature, &self.generation))
    }

    /// Return a silent delete for the proof image while it may still exist.
    ///
    /// Abandoned or failed proofs must send these bytes so a transmitted image
    /// never outlives the proof; Kitty sends no reply for `q=2` deletes.
    #[must_use]
    pub fn cleanup_bytes(&self) -> Option<Vec<u8>> {
        if self.image_released {
            return None;
        }
        KittyCommand::new(KittyAction::Delete)
            .with_field(KittyField::Delete(KittyDeleteTarget::FreeImage))
            .with_field(KittyField::ImageId(self.image))
            .with_field(KittyField::Quiet(KittyQuiet::SuppressFailure))
            .encode()
            .ok()
    }

    /// Stop the proof when a stage cannot be admitted; unproven features stay unknown.
    pub fn abandon(&mut self) {
        self.stage = None;
        self.request = None;
        self.token = None;
        self.temp_file_object = None;
    }

    /// Record that the caller wrote [`Self::cleanup_bytes`].
    pub fn cleanup_written(&mut self) {
        self.image_released = true;
    }

    /// Prepare the next stage's query, if one is due.
    ///
    /// # Errors
    ///
    /// Returns a command-encoding or coordinator-specification error.
    pub fn next_request(&mut self) -> Result<Option<KittyStaticProbeRequest>, KittyProbeError> {
        let Some(stage) = self.stage else { return Ok(None) };
        if self.is_pending() {
            return Ok(None);
        }
        if stage == KittyStaticStage::TemporaryFile && self.temp_file_object.is_none() {
            // A refused file leaves the route on the in-band transfer; nothing else depends on it.
            let Ok(object) = KittyTempFile::create(&[0; 4]) else {
                self.abandon();
                return Ok(None);
            };
            self.temp_file_object = Some(object);
        }
        let mut query = self.stage_commands(stage)?;
        query.extend_from_slice(KITTY_DEVICE_ATTRIBUTES_QUERY);
        // The dispatcher keeps settled matchers per generation, so each stage needs its own
        // reply command. Placements echo their `p`; a query reply never carries one, so the
        // temporary-file query is the only stage answered under the bare image id.
        let command = match stage {
            KittyStaticStage::Display | KittyStaticStage::Cleanup => {
                format!("Gi={},p={}", self.image.get(), stage.placement())
            }
            KittyStaticStage::FrameEdit => format!("Gi={},r=1", self.image.get()),
            KittyStaticStage::TemporaryFile => format!("Gi={}", self.image.get()),
            KittyStaticStage::CursorDisplay | KittyStaticStage::CursorCleanup => {
                CURSOR_POSITION_REPLY_COMMAND.to_owned()
            }
        };
        let matcher = match self.cursor_answer(stage) {
            Some(answer) => {
                ProbeMatcher::new(InputReplyKind::Csi, command)?.with_payload_prefix(answer)?
            }
            None => ProbeMatcher::new(InputReplyKind::Apc, command)?,
        };
        let request =
            ProbeRequest { query_bytes: query.len(), deadline_ms: KITTY_STATIC_PROBE_DEADLINE_MS };
        let spec = ProbeSpec::new(KITTY_STATIC_PROBE_NAME, request, matcher)?;
        let prepared = KittyStaticProbeRequest { query, spec };
        self.request = Some(prepared.clone());
        if matches!(stage, KittyStaticStage::Display | KittyStaticStage::CursorDisplay)
            || (stage == KittyStaticStage::FrameEdit && self.upload_only)
        {
            self.image_released = false;
        }
        Ok(Some(prepared))
    }

    /// The queries of every stage in the order [`Self::next_request`] prepares them, so that they
    /// can be written at once; each stage is still judged on its own reply. Empty when the proof
    /// draws, or when a query cannot be encoded.
    pub fn queries_ahead(&mut self) -> Vec<Vec<u8>> {
        if !self.upload_only || self.stage != Some(KittyStaticStage::FrameEdit) {
            return Vec::new();
        }
        let mut stages = vec![KittyStaticStage::FrameEdit, KittyStaticStage::Cleanup];
        if self.temp_file_enabled
            && let Ok(object) = KittyTempFile::create(&[0; 4])
        {
            self.temp_file_object = Some(object);
            stages.push(KittyStaticStage::TemporaryFile);
        }
        // The delete is encoded only for an image that may exist.
        let released = core::mem::replace(&mut self.image_released, false);
        let queries = stages
            .into_iter()
            .map(|stage| {
                let mut query = self.stage_commands(stage)?;
                query.extend_from_slice(KITTY_DEVICE_ATTRIBUTES_QUERY);
                Ok(query)
            })
            .collect::<Result<Vec<_>, KittyProbeError>>();
        self.image_released = released;
        queries.unwrap_or_default()
    }

    /// The column both cursor stages start on. It follows the image id, so a late report of an
    /// earlier proof cannot answer this one.
    fn cursor_column(&self) -> u16 {
        5 + u16::try_from(self.image.get() % 7).unwrap_or(0)
    }

    /// The only cursor report that proves a cursor stage.
    fn cursor_answer(&self, stage: KittyStaticStage) -> Option<String> {
        let column = self.cursor_column();
        match stage {
            // Each placement leaves the cursor on its last row, four columns on.
            KittyStaticStage::CursorDisplay => Some(format!(
                "{};{}",
                CURSOR_PROOF_DISPLAY_ROW + 2 * (CURSOR_PROOF_ROWS - 1),
                column + 2 * CURSOR_PROOF_COLUMNS
            )),
            KittyStaticStage::CursorCleanup => Some(format!("{CURSOR_PROOF_CLEANUP_ROW};{column}")),
            _ => None,
        }
    }

    /// Run `commands` from a known cell and report the cursor, keeping the caller's cursor.
    fn at_known_cell(&self, row: u16, commands: &[u8]) -> Vec<u8> {
        let mut bytes = format!("\x1b7\x1b[{row};{}H", self.cursor_column()).into_bytes();
        bytes.extend_from_slice(commands);
        bytes.extend_from_slice(b"\x1b[6n\x1b8");
        bytes
    }

    /// The two cursor stages: placements sent from a known cell, then a cursor report.
    fn cursor_commands(&self, stage: KittyStaticStage) -> Result<Vec<u8>, KittyProbeError> {
        let encode =
            |command: KittyCommand| command.encode().map_err(|_| KittyProbeError::InvalidId);
        let image = KittyField::ImageId(self.image);
        Ok(match stage {
            KittyStaticStage::CursorDisplay => {
                let columns = KittyField::Columns(CURSOR_PROOF_COLUMNS.into());
                let rows = KittyField::Rows(CURSOR_PROOF_ROWS.into());
                let quiet = KittyField::Quiet(KittyQuiet::SuppressFailure);
                let mut bytes = encode(
                    KittyCommand::new(KittyAction::TransmitAndDisplay)
                        .with_field(KittyField::Format(KittyFormat::Rgba))
                        .with_field(KittyField::Transmission(KittyTransmission::Direct))
                        .with_field(KittyField::Width(1))
                        .with_field(KittyField::Height(1))
                        .with_field(image.clone())
                        .with_field(KittyField::PlacementId(KittyQueryId::new(1)?))
                        .with_field(quiet.clone())
                        .with_field(columns.clone())
                        .with_field(rows.clone())
                        .with_field(KittyField::ZIndex(-1))
                        .with_payload(KITTY_STATIC_PROBE_PAYLOAD)
                        .map_err(|_| KittyProbeError::InvalidId)?,
                )?;
                bytes.extend(encode(
                    KittyCommand::new(KittyAction::Put)
                        .with_field(image)
                        .with_field(KittyField::PlacementId(KittyQueryId::new(2)?))
                        .with_field(quiet)
                        .with_field(columns)
                        .with_field(rows)
                        .with_field(KittyField::ZIndex(1)),
                )?);
                self.at_known_cell(CURSOR_PROOF_DISPLAY_ROW, &bytes)
            }
            KittyStaticStage::CursorCleanup => {
                let mut bytes = self.cleanup_bytes().ok_or(KittyProbeError::NotPrepared)?;
                bytes.extend(encode(
                    KittyCommand::new(KittyAction::Put)
                        .with_field(image)
                        .with_field(KittyField::PlacementId(KittyQueryId::new(3)?))
                        .with_field(KittyField::Quiet(KittyQuiet::SuppressFailure))
                        .with_field(KittyField::Columns(CURSOR_PROOF_COLUMNS.into()))
                        .with_field(KittyField::Rows(CURSOR_PROOF_ROWS.into())),
                )?);
                self.at_known_cell(CURSOR_PROOF_CLEANUP_ROW, &bytes)
            }
            _ => return Err(KittyProbeError::NotPrepared),
        })
    }

    /// Ask whether the terminal reads the temporary file.
    fn temp_file_query(&self) -> Result<Vec<u8>, KittyProbeError> {
        let object = self.temp_file_object.as_ref().ok_or(KittyProbeError::NotPrepared)?;
        let mut name = Vec::new();
        crate::kitty_framing::encode_base64(object.path_bytes(), &mut name);
        KittyCommand::new(KittyAction::Query)
            .with_field(KittyField::Format(KittyFormat::Rgba))
            .with_field(KittyField::Transmission(KittyTransmission::TemporaryFile))
            .with_field(KittyField::Width(1))
            .with_field(KittyField::Height(1))
            .with_field(KittyField::ImageId(self.image))
            .with_payload(&name)
            .map_err(|_| KittyProbeError::InvalidId)?
            .encode()
            .map_err(|_| KittyProbeError::InvalidId)
    }

    fn stage_commands(&self, stage: KittyStaticStage) -> Result<Vec<u8>, KittyProbeError> {
        let encode =
            |command: KittyCommand| command.encode().map_err(|_| KittyProbeError::InvalidId);
        let image = KittyField::ImageId(self.image);
        let stay = KittyField::CursorMovement(KittyCursorMovement::Stay);
        let placement = KittyQueryId::new(stage.placement()).map(KittyField::PlacementId);
        let put = || -> Result<KittyCommand, KittyProbeError> {
            Ok(KittyCommand::new(KittyAction::Put)
                .with_field(image.clone())
                .with_field(placement.clone()?))
        };
        match stage {
            KittyStaticStage::Display => {
                let mut bytes = encode(
                    KittyCommand::new(KittyAction::TransmitAndDisplay)
                        .with_field(KittyField::Format(KittyFormat::Rgba))
                        .with_field(KittyField::Transmission(KittyTransmission::Direct))
                        .with_field(KittyField::Width(1))
                        .with_field(KittyField::Height(1))
                        .with_field(image.clone())
                        .with_field(KittyField::PlacementId(KittyQueryId::new(1)?))
                        .with_field(KittyField::Quiet(KittyQuiet::SuppressSuccess))
                        .with_field(KittyField::SourceX(0))
                        .with_field(KittyField::SourceY(0))
                        .with_field(KittyField::SourceWidth(1))
                        .with_field(KittyField::SourceHeight(1))
                        .with_field(KittyField::OffsetX(1))
                        .with_field(KittyField::OffsetY(1))
                        .with_field(KittyField::Columns(1))
                        .with_field(KittyField::Rows(1))
                        .with_field(KittyField::ZIndex(-1))
                        .with_field(stay.clone())
                        .with_payload(KITTY_STATIC_PROBE_PAYLOAD)
                        .map_err(|_| KittyProbeError::InvalidId)?,
                )?;
                bytes.extend(encode(
                    put()?
                        .with_field(KittyField::Columns(1))
                        .with_field(KittyField::Rows(1))
                        .with_field(KittyField::ZIndex(1))
                        .with_field(stay),
                )?);
                Ok(bytes)
            }
            KittyStaticStage::FrameEdit => {
                let mut bytes = Vec::new();
                if self.upload_only {
                    // No drawn proof uploaded the image the edit needs.
                    bytes = encode(
                        KittyCommand::new(KittyAction::Transmit)
                            .with_field(KittyField::Format(KittyFormat::Rgba))
                            .with_field(KittyField::Transmission(KittyTransmission::Direct))
                            .with_field(KittyField::Width(1))
                            .with_field(KittyField::Height(1))
                            .with_field(image.clone())
                            .with_field(KittyField::Quiet(KittyQuiet::SuppressSuccess))
                            .with_payload(KITTY_STATIC_PROBE_PAYLOAD)
                            .map_err(|_| KittyProbeError::InvalidId)?,
                    )?;
                }
                bytes.extend(encode(
                    KittyCommand::new(KittyAction::EditFrame)
                    .with_field(KittyField::Format(KittyFormat::Rgba))
                    .with_field(KittyField::Transmission(KittyTransmission::Direct))
                    .with_field(KittyField::Width(1))
                    .with_field(KittyField::Height(1))
                    .with_field(image.clone())
                    .with_field(KittyField::SourceX(0))
                    .with_field(KittyField::SourceY(0))
                    .with_field(KittyField::Rows(1))
                    .with_field(KittyField::OffsetX(1))
                    .with_payload(KITTY_STATIC_PROBE_PAYLOAD)
                    .map_err(|_| KittyProbeError::InvalidId)?,
                )?);
                Ok(bytes)
            }
            KittyStaticStage::Cleanup => {
                let mut bytes = self.cleanup_bytes().ok_or(KittyProbeError::NotPrepared)?;
                bytes.extend(encode(
                    put()?
                        .with_field(KittyField::Columns(1))
                        .with_field(KittyField::Rows(1))
                        .with_field(stay),
                )?);
                Ok(bytes)
            }
            KittyStaticStage::CursorDisplay | KittyStaticStage::CursorCleanup => {
                self.cursor_commands(stage)
            }
            KittyStaticStage::TemporaryFile => self.temp_file_query(),
        }
    }

    /// Associate a dispatcher-issued start with the prepared query.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::InvalidStart`] when the start does not match.
    pub fn bind(&mut self, start: &ProbeStart) -> Result<(), KittyProbeError> {
        let Some(request) = self.request.as_ref() else {
            return Err(KittyProbeError::NotPrepared);
        };
        if self.token.is_some()
            || start.generation != self.generation
            || start.name != KITTY_STATIC_PROBE_NAME
            || start.query != request.query
        {
            return Err(KittyProbeError::InvalidStart);
        }
        self.token = Some(start.token);
        Ok(())
    }

    /// Apply one coordinator event; events for other probes are ignored.
    pub fn apply_event(&mut self, event: &ProbeEvent) {
        let Some(stage) = self.stage else { return };
        let outcome = match event {
            ProbeEvent::Completed { token, name, generation, payload }
                if Some(*token) == self.token
                    && name == KITTY_STATIC_PROBE_NAME
                    && *generation == self.generation =>
            {
                // A cursor stage's matcher checks a prefix; only the exact position proves it.
                Some(match self.cursor_answer(stage) {
                    Some(answer) => {
                        (*payload == answer).then_some(KittyProbeReply::Success { id: self.image })
                    }
                    None => parse_payload(self.image, payload).ok(),
                })
            }
            ProbeEvent::TimedOut { token, name, generation }
            | ProbeEvent::Cancelled { token, name, generation }
            | ProbeEvent::Closed { token, name, generation }
                if Some(*token) == self.token
                    && name == KITTY_STATIC_PROBE_NAME
                    && *generation == self.generation =>
            {
                Some(None)
            }
            ProbeEvent::Rejected { token, .. } if Some(*token) == self.token => Some(None),
            _ => None,
        };
        let Some(reply) = outcome else { return };
        self.request = None;
        self.token = None;
        // A cancel means the device attributes came back with no reply before them: the terminal
        // is silent. A deadline passing may only mean that it is slow.
        if self.cursor_proof == CursorProof::Allowed
            && stage == KittyStaticStage::Display
            && matches!(event, ProbeEvent::Cancelled { .. })
        {
            self.stage = Some(KittyStaticStage::CursorDisplay);
            return;
        }
        self.settle(stage, reply.as_ref());
    }

    fn settle(&mut self, stage: KittyStaticStage, reply: Option<&KittyProbeReply>) {
        let verdict = match reply {
            Some(KittyProbeReply::Success { .. }) => Some(CapabilityEvidence::Supported),
            Some(KittyProbeReply::Error { .. }) => Some(CapabilityEvidence::Unsupported),
            None => None,
        };
        let session = self.generation.session();
        let observed = |evidence| {
            CapabilityEvidenceRecord::new(
                evidence,
                CapabilityEvidenceSource::ProbeReply,
                CapabilityConfidence::Confirmed,
                session,
                1,
            )
        };
        let record = |profile: KittyStaticProfile, features: &[KittyStaticFeature], evidence| {
            features.iter().fold(profile, |profile, feature| {
                profile.with_evidence(*feature, observed(evidence))
            })
        };
        let profile = self.profile.clone();
        self.stage = match (stage, verdict) {
            (KittyStaticStage::Display, Some(evidence)) => {
                self.record_drawn(evidence);
                // A refused display may still have stored the image; its silent
                // delete stays owed through `cleanup_bytes`.
                (evidence == CapabilityEvidence::Supported).then_some(KittyStaticStage::FrameEdit)
            }
            (KittyStaticStage::FrameEdit, verdict) => {
                if let Some(evidence) = verdict {
                    self.frame_edit = observed(evidence);
                }
                Some(KittyStaticStage::Cleanup)
            }
            (KittyStaticStage::CursorDisplay, Some(evidence)) => {
                self.record_drawn(evidence);
                self.cursor_proof = CursorProof::Passed;
                Some(KittyStaticStage::CursorCleanup)
            }
            (KittyStaticStage::CursorCleanup, Some(evidence)) => {
                self.profile = record(profile, &[KittyStaticFeature::Cleanup], evidence);
                self.image_released = true;
                self.temp_file_enabled.then_some(KittyStaticStage::TemporaryFile)
            }
            (KittyStaticStage::Cleanup, Some(evidence)) => {
                // The image was freed exactly when the follow-up placement is refused.
                let freed = evidence == CapabilityEvidence::Unsupported;
                let cleanup = if freed {
                    CapabilityEvidence::Supported
                } else {
                    CapabilityEvidence::Unsupported
                };
                self.profile = record(profile, &[KittyStaticFeature::Cleanup], cleanup);
                self.image_released = freed;
                self.temp_file_enabled.then_some(KittyStaticStage::TemporaryFile)
            }
            (KittyStaticStage::TemporaryFile, Some(evidence)) => {
                self.temp_file = observed(evidence);
                None
            }
            // Quiet, malformed or cancelled: keep the remaining evidence unknown.
            (_, None) => None,
        };
        if stage == KittyStaticStage::TemporaryFile {
            // Removing a file the terminal already consumed is harmless.
            self.temp_file_object = None;
        }
    }
}

/// Each stage waits briefly: the RGBA query already proved this terminal replies. A slow link
/// stretches it by the round trip it measured, up to [`KITTY_STATIC_PROBE_MAX_DEADLINE_MS`].
const KITTY_STATIC_PROBE_DEADLINE_MS: u64 = 1_500;

/// The longest a static stage waits, whatever the round trip: a quiet terminal holds the first
/// frames back (the commit gate) while its proof image is resident.
const KITTY_STATIC_PROBE_MAX_DEADLINE_MS: u64 = 5_000;

/// The wait for one static stage over a link whose measured round trip is `round_trip_ms`: a
/// reply after the deadline is dropped, which would leave a slow link on cells for good.
#[must_use]
pub const fn kitty_static_probe_deadline_ms(round_trip_ms: u64) -> u64 {
    let stretched = round_trip_ms.saturating_mul(3) / 2 + 500;
    let wait = if stretched > KITTY_STATIC_PROBE_DEADLINE_MS {
        stretched
    } else {
        KITTY_STATIC_PROBE_DEADLINE_MS
    };
    if wait > KITTY_STATIC_PROBE_MAX_DEADLINE_MS {
        KITTY_STATIC_PROBE_MAX_DEADLINE_MS
    } else {
        wait
    }
}

/// Features proven by an accepted transmit of the reserved RGBA image.
const TRANSMIT_FEATURES: [KittyStaticFeature; 3] =
    [KittyStaticFeature::RgbaFormat, KittyStaticFeature::Transfer, KittyStaticFeature::Resource];
/// Features exercised by the cropped, offset, below-text placement.
const PLACE_FEATURES: [KittyStaticFeature; 5] = [
    KittyStaticFeature::Placement,
    KittyStaticFeature::Crop,
    KittyStaticFeature::Offset,
    KittyStaticFeature::ZOrder,
    KittyStaticFeature::TextCoexistence,
];
