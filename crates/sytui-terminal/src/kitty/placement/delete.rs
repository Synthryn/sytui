//! Bounded Kitty placement and image deletion.
//!
//! Deletion is terminal state management, not application-resource ownership.
//! The builders below therefore emit only Kitty commands and, after a
//! successful write is acknowledged, retire terminal-side residency and
//! placement tokens.  Application resources are never touched.

#![expect(
    dead_code,
    reason = "The predeclared lowering module is consumed by sibling terminal lowerers after integration."
)]

use core::fmt;
use std::collections::BTreeMap;

use crate::{
    GraphicsResourceKey, KittyAction, KittyCommand, KittyCommandError, KittyDeleteTarget,
    KittyField, KittyImageId, KittyPlacementId, KittyQueryId, SessionError, TerminalImageResidency,
    TerminalImageResidencyError, TerminalImageResidencyLedger, TerminalIo, TerminalPlacement,
    TerminalPlacementError, TerminalPlacementLedger, TerminalPlatform, TerminalSession,
    WritePolicy, WriteReceipt,
};

/// Maximum cleanup steps in one bounded deletion plan.
pub(crate) const MAX_KITTY_DELETE_STEPS: usize =
    crate::MAX_TERMINAL_PLACEMENTS + crate::MAX_TERMINAL_IMAGE_RESIDENCIES;

/// Fields understood by a deletion selector.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyDeleteField {
    /// Terminal image id (`i`).
    ImageId,
    /// Terminal image number (`I`).
    ImageNumber,
    /// Terminal placement id (`p`).
    PlacementId,
    /// X coordinate or image-id range start (`x`).
    X,
    /// Y coordinate or image-id range end (`y`).
    Y,
    /// Signed z-index (`z`).
    ZIndex,
}

impl KittyDeleteField {
    const fn key(self) -> u8 {
        match self {
            Self::ImageId => b'i',
            Self::ImageNumber => b'I',
            Self::PlacementId => b'p',
            Self::X => b'x',
            Self::Y => b'y',
            Self::ZIndex => b'z',
        }
    }
}

/// Stable classification of deletion failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyDeleteErrorKind {
    /// A selector is missing a required field.
    MissingField,
    /// A selector was given a field it cannot use.
    UnexpectedField,
    /// A plan exceeded its bounded step count.
    PlanLimitExceeded,
    /// A plan was used with a different terminal session generation.
    StaleSession,
    /// A replacement was not newer than the current generation.
    StaleReplacement,
    /// The typed Kitty command rejected the encoded request.
    Command,
    /// Local placement state rejected acknowledgement.
    Placement,
    /// Local image-residency state rejected acknowledgement.
    Residency,
    /// The terminal session rejected a write.
    Session,
}

/// Errors returned while building or applying a Kitty deletion.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KittyDeleteError {
    /// A selector requires a field that was not supplied.
    MissingField { target: KittyDeleteTarget, field: KittyDeleteField },
    /// A selector cannot use a supplied field.
    UnexpectedField { target: KittyDeleteTarget, field: KittyDeleteField },
    /// A deletion plan exceeded its hard step bound.
    PlanLimitExceeded { steps: usize, maximum: usize },
    /// A plan or token belongs to another terminal session generation.
    StaleSession { expected: u64, actual: u64 },
    /// A replacement generation is not newer than the current residency.
    StaleReplacement { current: u64, replacement: u64 },
    /// The typed Kitty command rejected the request.
    Command(KittyCommandError),
    /// Local placement state rejected cleanup acknowledgement.
    Placement(TerminalPlacementError),
    /// Local image-residency state rejected acknowledgement.
    Residency(TerminalImageResidencyError),
    /// The terminal session rejected a cleanup write.
    Session(SessionError),
}

impl KittyDeleteError {
    /// Return the stable failure classification.
    #[must_use]
    pub(crate) const fn kind(self) -> KittyDeleteErrorKind {
        match self {
            Self::MissingField { .. } => KittyDeleteErrorKind::MissingField,
            Self::UnexpectedField { .. } => KittyDeleteErrorKind::UnexpectedField,
            Self::PlanLimitExceeded { .. } => KittyDeleteErrorKind::PlanLimitExceeded,
            Self::StaleSession { .. } => KittyDeleteErrorKind::StaleSession,
            Self::StaleReplacement { .. } => KittyDeleteErrorKind::StaleReplacement,
            Self::Command(_) => KittyDeleteErrorKind::Command,
            Self::Placement(_) => KittyDeleteErrorKind::Placement,
            Self::Residency(_) => KittyDeleteErrorKind::Residency,
            Self::Session(_) => KittyDeleteErrorKind::Session,
        }
    }
}

impl fmt::Display for KittyDeleteError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingField { target, field } => {
                write!(
                    formatter,
                    "Kitty delete selector {target:?} requires {:?}",
                    field.key() as char
                )
            }
            Self::UnexpectedField { target, field } => write!(
                formatter,
                "Kitty delete selector {target:?} does not accept {:?}",
                field.key() as char
            ),
            Self::PlanLimitExceeded { steps, maximum } => {
                write!(formatter, "Kitty delete plan has too many steps: {steps} > {maximum}")
            }
            Self::StaleSession { expected, actual } => write!(
                formatter,
                "Kitty delete session generation {actual} is stale; expected {expected}"
            ),
            Self::StaleReplacement { current, replacement } => write!(
                formatter,
                "Kitty replacement generation {replacement} is not newer than {current}"
            ),
            Self::Command(error) => error.fmt(formatter),
            Self::Placement(error) => error.fmt(formatter),
            Self::Residency(error) => error.fmt(formatter),
            Self::Session(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for KittyDeleteError {}

impl From<KittyCommandError> for KittyDeleteError {
    fn from(error: KittyCommandError) -> Self {
        Self::Command(error)
    }
}

impl From<TerminalPlacementError> for KittyDeleteError {
    fn from(error: TerminalPlacementError) -> Self {
        Self::Placement(error)
    }
}

impl From<TerminalImageResidencyError> for KittyDeleteError {
    fn from(error: TerminalImageResidencyError) -> Self {
        Self::Residency(error)
    }
}

impl From<SessionError> for KittyDeleteError {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}

/// A checked KGP deletion request.
///
/// Lowercase selectors remove placements while retaining image data when the
/// terminal can do so.  Uppercase selectors request image-data reclamation.
/// Selector-specific fields are validated before a command is encoded.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct KittyDeleteRequest {
    target: KittyDeleteTarget,
    image_id: Option<KittyImageId>,
    image_number: Option<KittyQueryId>,
    placement_id: Option<KittyPlacementId>,
    x: Option<u64>,
    y: Option<u64>,
    z_index: Option<i64>,
}

/// Compatibility spelling for a checked Kitty delete command.
pub(crate) type KittyDeleteCommand = KittyDeleteRequest;
/// Compatibility spelling for the protocol selector.
pub(crate) type KittyDeleteSelector = KittyDeleteTarget;

impl KittyDeleteRequest {
    /// Construct an empty selector request.
    #[must_use]
    pub(crate) const fn new(target: KittyDeleteTarget) -> Self {
        Self {
            target,
            image_id: None,
            image_number: None,
            placement_id: None,
            x: None,
            y: None,
            z_index: None,
        }
    }

    /// Construct the visible-placement delete request (`d=a`).
    #[must_use]
    pub(crate) const fn all() -> Self {
        Self::new(KittyDeleteTarget::All)
    }

    /// Construct a soft delete for one image id (`d=i`).
    #[must_use]
    pub(crate) const fn image(image_id: KittyImageId) -> Self {
        Self::new(KittyDeleteTarget::Image).with_image_id(image_id)
    }

    /// Construct a soft delete for the newest image with one image number (`d=n`).
    #[must_use]
    pub(crate) const fn image_number(image_number: KittyQueryId) -> Self {
        Self::new(KittyDeleteTarget::ImageNumber).with_image_number(image_number)
    }

    /// Construct a placement-only delete for an image/placement pair.
    #[must_use]
    pub(crate) const fn placement(image_id: KittyImageId, placement_id: KittyPlacementId) -> Self {
        Self::image(image_id).with_placement_id(placement_id)
    }

    /// Construct a hard delete for one image id (`d=I`).
    #[must_use]
    pub(crate) const fn free_image(image_id: KittyImageId) -> Self {
        Self::new(KittyDeleteTarget::FreeImage).with_image_id(image_id)
    }

    /// Construct a hard delete for the newest image with one image number (`d=N`).
    #[must_use]
    pub(crate) const fn free_image_number(image_number: KittyQueryId) -> Self {
        Self::new(KittyDeleteTarget::FreeImageNumber).with_image_number(image_number)
    }

    /// Construct a placement selector at the supplied cell (`d=p`).
    #[must_use]
    pub(crate) const fn cell(x: u64, y: u64) -> Self {
        Self::new(KittyDeleteTarget::Cell).with_x(x).with_y(y)
    }

    /// Return the requested selector.
    #[must_use]
    pub(crate) const fn target(self) -> KittyDeleteTarget {
        self.target
    }

    /// Add an image id field.
    #[must_use]
    pub(crate) const fn with_image_id(mut self, image_id: KittyImageId) -> Self {
        self.image_id = Some(image_id);
        self
    }

    /// Add an image-number field.
    #[must_use]
    pub(crate) const fn with_image_number(mut self, image_number: KittyQueryId) -> Self {
        self.image_number = Some(image_number);
        self
    }

    /// Add a placement-id field.
    #[must_use]
    pub(crate) const fn with_placement_id(mut self, placement_id: KittyPlacementId) -> Self {
        self.placement_id = Some(placement_id);
        self
    }

    /// Add an unsigned x field.
    #[must_use]
    pub(crate) const fn with_x(mut self, x: u64) -> Self {
        self.x = Some(x);
        self
    }

    /// Add an unsigned y field.
    #[must_use]
    pub(crate) const fn with_y(mut self, y: u64) -> Self {
        self.y = Some(y);
        self
    }

    /// Add a signed z-index field.
    #[must_use]
    pub(crate) const fn with_z_index(mut self, z_index: i64) -> Self {
        self.z_index = Some(z_index);
        self
    }

    /// Build a typed, payload-free KGP command.
    pub(crate) fn command(self) -> Result<KittyCommand, KittyDeleteError> {
        KittyCommand::new(KittyAction::Delete)
            .with_fields(self.fields()?)
            .map_err(KittyDeleteError::Command)
    }

    /// Validate and encode this request as one complete APC envelope.
    pub(crate) fn encode(self) -> Result<Vec<u8>, KittyDeleteError> {
        self.command()?.encode().map_err(KittyDeleteError::Command)
    }

    /// Write this request as one complete terminal frame.
    pub(crate) fn write_to<IO, PLATFORM>(
        self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<WriteReceipt, KittyDeleteError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let bytes = self.encode()?;
        session
            .write_frame_with_policy(&bytes, WritePolicy::new(bytes.len(), bytes.len().max(1)))
            .map_err(KittyDeleteError::Session)
    }

    fn fields(self) -> Result<Vec<KittyField>, KittyDeleteError> {
        let mut fields = Vec::with_capacity(4);
        fields.push(KittyField::Delete(self.target));

        match self.target {
            KittyDeleteTarget::All
            | KittyDeleteTarget::Cursor
            | KittyDeleteTarget::Frames
            | KittyDeleteTarget::FreeAll
            | KittyDeleteTarget::FreeCursor
            | KittyDeleteTarget::FreeFrames => {
                self.reject_unused(&[])?;
            }
            KittyDeleteTarget::Image | KittyDeleteTarget::FreeImage => {
                let image_id = self.required_image_id()?;
                fields.push(KittyField::ImageId(image_id));
                if let Some(placement_id) = self.placement_id {
                    fields.push(KittyField::PlacementId(placement_id));
                }
                self.reject_unused(&[KittyDeleteField::ImageId, KittyDeleteField::PlacementId])?;
            }
            KittyDeleteTarget::ImageNumber | KittyDeleteTarget::FreeImageNumber => {
                let image_number = self.image_number.ok_or(KittyDeleteError::MissingField {
                    target: self.target,
                    field: KittyDeleteField::ImageNumber,
                })?;
                fields.push(KittyField::ImageNumber(image_number));
                if let Some(placement_id) = self.placement_id {
                    fields.push(KittyField::PlacementId(placement_id));
                }
                self.reject_unused(&[
                    KittyDeleteField::ImageNumber,
                    KittyDeleteField::PlacementId,
                ])?;
            }
            KittyDeleteTarget::Cell | KittyDeleteTarget::FreeCell => {
                fields.push(KittyField::SourceX(self.required_x()?));
                fields.push(KittyField::SourceY(self.required_y()?));
                self.reject_unused(&[KittyDeleteField::X, KittyDeleteField::Y])?;
            }
            KittyDeleteTarget::CellAtZ | KittyDeleteTarget::FreeCellAtZ => {
                fields.push(KittyField::SourceX(self.required_x()?));
                fields.push(KittyField::SourceY(self.required_y()?));
                fields.push(KittyField::ZIndex(self.required_z()?));
                self.reject_unused(&[
                    KittyDeleteField::X,
                    KittyDeleteField::Y,
                    KittyDeleteField::ZIndex,
                ])?;
            }
            KittyDeleteTarget::ImageRange | KittyDeleteTarget::FreeImageRange => {
                fields.push(KittyField::SourceX(self.required_x()?));
                fields.push(KittyField::SourceY(self.required_y()?));
                self.reject_unused(&[KittyDeleteField::X, KittyDeleteField::Y])?;
            }
            KittyDeleteTarget::Column | KittyDeleteTarget::FreeColumn => {
                fields.push(KittyField::SourceX(self.required_x()?));
                self.reject_unused(&[KittyDeleteField::X])?;
            }
            KittyDeleteTarget::Row | KittyDeleteTarget::FreeRow => {
                fields.push(KittyField::SourceY(self.required_y()?));
                self.reject_unused(&[KittyDeleteField::Y])?;
            }
            KittyDeleteTarget::ZIndex | KittyDeleteTarget::FreeZIndex => {
                fields.push(KittyField::ZIndex(self.required_z()?));
                self.reject_unused(&[KittyDeleteField::ZIndex])?;
            }
        }
        Ok(fields)
    }

    fn required_image_id(self) -> Result<KittyImageId, KittyDeleteError> {
        self.image_id.ok_or(KittyDeleteError::MissingField {
            target: self.target,
            field: KittyDeleteField::ImageId,
        })
    }

    fn required_x(self) -> Result<u64, KittyDeleteError> {
        self.x.ok_or(KittyDeleteError::MissingField {
            target: self.target,
            field: KittyDeleteField::X,
        })
    }

    fn required_y(self) -> Result<u64, KittyDeleteError> {
        self.y.ok_or(KittyDeleteError::MissingField {
            target: self.target,
            field: KittyDeleteField::Y,
        })
    }

    fn required_z(self) -> Result<i64, KittyDeleteError> {
        self.z_index.ok_or(KittyDeleteError::MissingField {
            target: self.target,
            field: KittyDeleteField::ZIndex,
        })
    }

    fn reject_unused(self, allowed: &[KittyDeleteField]) -> Result<(), KittyDeleteError> {
        let supplied = [
            (self.image_id.is_some(), KittyDeleteField::ImageId),
            (self.image_number.is_some(), KittyDeleteField::ImageNumber),
            (self.placement_id.is_some(), KittyDeleteField::PlacementId),
            (self.x.is_some(), KittyDeleteField::X),
            (self.y.is_some(), KittyDeleteField::Y),
            (self.z_index.is_some(), KittyDeleteField::ZIndex),
        ];
        if let Some((true, field)) =
            supplied.into_iter().find(|(present, field)| *present && !allowed.contains(field))
        {
            return Err(KittyDeleteError::UnexpectedField { target: self.target, field });
        }
        Ok(())
    }
}

/// Encode one checked Kitty deletion request.
pub(crate) fn encode_kitty_delete(
    request: KittyDeleteRequest,
) -> Result<Vec<u8>, KittyDeleteError> {
    request.encode()
}

/// One state transition in a deterministic cleanup plan.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum KittyDeleteStep {
    /// Remove one placement while retaining image data.
    Placement {
        /// Image residency owning the placement.
        image: TerminalImageResidency,
        /// Placement to remove.
        placement: TerminalPlacement,
        /// Prevalidated command for this step.
        command: KittyCommand,
    },
    /// Remove all placements and free image data for one image residency.
    Image {
        /// Image residency to retire.
        image: TerminalImageResidency,
        /// Prevalidated command for this step.
        command: KittyCommand,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KittyDeleteStepKind {
    Placement { image: TerminalImageResidency, placement: TerminalPlacement },
    Image { image: TerminalImageResidency },
}

impl KittyDeleteStep {
    /// Return the prevalidated command for this cleanup step.
    #[must_use]
    pub(crate) fn command(&self) -> &KittyCommand {
        match self {
            Self::Placement { command, .. } | Self::Image { command, .. } => command,
        }
    }

    /// Return the placement or image state transition represented by this step.
    fn kind(&self) -> KittyDeleteStepKind {
        match self {
            Self::Placement { image, placement, .. } => {
                KittyDeleteStepKind::Placement { image: *image, placement: *placement }
            }
            Self::Image { image, .. } => KittyDeleteStepKind::Image { image: *image },
        }
    }
}

/// A deterministic, resumable cleanup sequence.
///
/// Placement deletes always precede image-data frees.  A caller should send
/// [`Self::current`] and call [`Self::acknowledge_current`] only after that
/// complete APC frame was accepted.  If a write is interrupted, leaving the
/// current step unacknowledged makes retry safe: each selector is idempotent
/// and the local ledgers treat already-removed entries as complete.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct KittyDeletePlan {
    session_generation: u64,
    steps: Vec<KittyDeleteStep>,
    next: usize,
}

impl KittyDeletePlan {
    /// Construct an empty plan for one terminal session generation.
    #[must_use]
    pub(crate) const fn new(session_generation: u64) -> Self {
        Self { session_generation, steps: Vec::new(), next: 0 }
    }

    /// Build a placement-only delete plan.
    pub(crate) fn for_placement(placement: TerminalPlacement) -> Result<Self, KittyDeleteError> {
        let image = placement.image();
        let command = KittyDeleteRequest::placement(image.image_id(), placement.id()).command()?;
        let mut plan = Self::new(image.session_generation());
        plan.push(KittyDeleteStep::Placement { image, placement, command })?;
        Ok(plan)
    }

    /// Build a plan that deletes one image's placements before freeing data.
    pub(crate) fn for_image(
        image: TerminalImageResidency,
        placements: impl IntoIterator<Item = TerminalPlacement>,
    ) -> Result<Self, KittyDeleteError> {
        let mut selected = BTreeMap::new();
        for placement in placements {
            if placement.session_generation() != image.session_generation() {
                return Err(KittyDeleteError::StaleSession {
                    expected: image.session_generation(),
                    actual: placement.session_generation(),
                });
            }
            if placement.image().key() != image.key() || placement.image_id() != image.image_id() {
                continue;
            }
            if !selected.contains_key(&placement.id())
                && selected.len() >= crate::MAX_TERMINAL_PLACEMENTS
            {
                return Err(KittyDeleteError::PlanLimitExceeded {
                    steps: selected.len().saturating_add(2),
                    maximum: MAX_KITTY_DELETE_STEPS,
                });
            }
            if selected.insert(placement.id(), placement).is_some() {
                return Err(KittyDeleteError::Placement(
                    TerminalPlacementError::IdentityCollision { placement_id: placement.id() },
                ));
            }
        }

        let mut plan = Self::new(image.session_generation());
        for placement in selected.into_values() {
            let command =
                KittyDeleteRequest::placement(image.image_id(), placement.id()).command()?;
            plan.push(KittyDeleteStep::Placement { image, placement, command })?;
        }
        let command = KittyDeleteRequest::free_image(image.image_id()).command()?;
        plan.push(KittyDeleteStep::Image { image, command })?;
        Ok(plan)
    }

    /// Compatibility spelling for [`Self::for_image`].
    pub(crate) fn for_retransmit(
        image: TerminalImageResidency,
        placements: impl IntoIterator<Item = TerminalPlacement>,
    ) -> Result<Self, KittyDeleteError> {
        Self::for_image(image, placements)
    }

    /// Build cleanup for every older residency of an application resource.
    ///
    /// Call this before [`TerminalImageResidencyLedger::upload`] admits the
    /// replacement.  The old snapshots remain valid cleanup identities even
    /// after upload removes them from the live residency ledger.
    pub(crate) fn for_replacement(
        images: &TerminalImageResidencyLedger,
        placements: &mut TerminalPlacementLedger,
        replacement: GraphicsResourceKey,
    ) -> Result<Self, KittyDeleteError> {
        if images.session_generation() != placements.session_generation() {
            return Err(KittyDeleteError::StaleSession {
                expected: images.session_generation(),
                actual: placements.session_generation(),
            });
        }

        let current_generation = images
            .residencies()
            .filter(|image| image.resource_id() == replacement.id())
            .map(TerminalImageResidency::generation)
            .max();
        if let Some(current) = current_generation {
            if replacement.generation() < current {
                return Err(KittyDeleteError::StaleReplacement {
                    current,
                    replacement: replacement.generation(),
                });
            }
        }

        let mut old_images = images
            .residencies()
            .filter(|image| {
                image.resource_id() == replacement.id()
                    && image.generation() < replacement.generation()
            })
            .collect::<Vec<_>>();
        old_images.sort_by_key(|image| image.image_id());
        let current_placements = placements.placements(images).collect::<Vec<_>>();

        let mut plan = Self::new(images.session_generation());
        for image in old_images {
            plan.extend(Self::for_image(image, current_placements.iter().copied())?)?;
        }
        Ok(plan)
    }

    /// Return the session generation captured by this plan.
    #[must_use]
    pub(crate) const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return all commands in deterministic cleanup order.
    pub(crate) fn commands(&self) -> impl Iterator<Item = &KittyCommand> {
        self.steps.iter().map(KittyDeleteStep::command)
    }

    /// Return the current command, or `None` after all steps are acknowledged.
    #[must_use]
    pub(crate) fn current(&self) -> Option<&KittyCommand> {
        self.steps.get(self.next).map(KittyDeleteStep::command)
    }

    /// Return the current state transition, or `None` after completion.
    #[must_use]
    pub(crate) fn current_step(&self) -> Option<&KittyDeleteStep> {
        self.steps.get(self.next)
    }

    /// Return the number of planned steps.
    #[must_use]
    pub(crate) fn len(&self) -> usize {
        self.steps.len()
    }

    /// Return the number of steps not yet acknowledged.
    #[must_use]
    pub(crate) fn remaining(&self) -> usize {
        self.steps.len().saturating_sub(self.next)
    }

    /// Return whether all planned cleanup steps were acknowledged.
    #[must_use]
    pub(crate) fn is_complete(&self) -> bool {
        self.next == self.steps.len()
    }

    /// Acknowledge the current command and retire its local token.
    ///
    /// Missing local entries are treated as already cleaned, which makes a
    /// plan safe to resume after an interrupted write or lost acknowledgement.
    pub(crate) fn acknowledge_current(
        &mut self,
        images: &mut TerminalImageResidencyLedger,
        placements: &mut TerminalPlacementLedger,
    ) -> Result<bool, KittyDeleteError> {
        let Some(kind) = self.steps.get(self.next).map(KittyDeleteStep::kind) else {
            return Ok(false);
        };
        self.check_session(images, placements)?;
        match kind {
            KittyDeleteStepKind::Placement { placement, .. } => {
                match placements.delete(placement) {
                    Ok(_) | Err(TerminalPlacementError::Missing { .. }) => {}
                    Err(error) => return Err(KittyDeleteError::Placement(error)),
                }
            }
            KittyDeleteStepKind::Image { image } => match images.mark_lost(image) {
                Ok(_)
                | Err(
                    TerminalImageResidencyError::Missing { .. }
                    | TerminalImageResidencyError::MissingId { .. }
                    | TerminalImageResidencyError::StaleGeneration { .. },
                ) => {}
                Err(error) => return Err(KittyDeleteError::Residency(error)),
            },
        }
        self.next += 1;
        Ok(true)
    }

    /// Write and acknowledge one cleanup command.
    ///
    /// A failed or interrupted write leaves the current step pending.  The
    /// session owns APC cleanup; retrying this method emits the same
    /// idempotent command after that cleanup succeeds.
    pub(crate) fn write_current<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
        images: &mut TerminalImageResidencyLedger,
        placements: &mut TerminalPlacementLedger,
    ) -> Result<bool, KittyDeleteError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let Some(command) = self.current().cloned() else {
            return Ok(false);
        };
        let bytes = command.encode().map_err(KittyDeleteError::Command)?;
        session.write_frame(&bytes).map_err(KittyDeleteError::Session)?;
        self.acknowledge_current(images, placements)
    }

    /// Write and acknowledge all pending cleanup commands.
    pub(crate) fn write_pending<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
        images: &mut TerminalImageResidencyLedger,
        placements: &mut TerminalPlacementLedger,
    ) -> Result<usize, KittyDeleteError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let mut written = 0;
        while self.write_current(session, images, placements)? {
            written += 1;
        }
        Ok(written)
    }

    fn push(&mut self, step: KittyDeleteStep) -> Result<(), KittyDeleteError> {
        let steps = self.steps.len().saturating_add(1);
        if steps > MAX_KITTY_DELETE_STEPS {
            return Err(KittyDeleteError::PlanLimitExceeded {
                steps,
                maximum: MAX_KITTY_DELETE_STEPS,
            });
        }
        self.steps.push(step);
        Ok(())
    }

    fn extend(&mut self, other: Self) -> Result<(), KittyDeleteError> {
        let steps = self.steps.len().saturating_add(other.steps.len());
        if steps > MAX_KITTY_DELETE_STEPS {
            return Err(KittyDeleteError::PlanLimitExceeded {
                steps,
                maximum: MAX_KITTY_DELETE_STEPS,
            });
        }
        self.steps.extend(other.steps);
        Ok(())
    }

    fn check_session(
        &self,
        images: &TerminalImageResidencyLedger,
        placements: &TerminalPlacementLedger,
    ) -> Result<(), KittyDeleteError> {
        if images.session_generation() != self.session_generation {
            return Err(KittyDeleteError::StaleSession {
                expected: self.session_generation,
                actual: images.session_generation(),
            });
        }
        if placements.session_generation() != self.session_generation {
            return Err(KittyDeleteError::StaleSession {
                expected: self.session_generation,
                actual: placements.session_generation(),
            });
        }
        Ok(())
    }
}

/// Build a deterministic placement cleanup plan from a placement token.
pub(crate) fn delete_placement(
    placement: TerminalPlacement,
) -> Result<KittyDeletePlan, KittyDeleteError> {
    KittyDeletePlan::for_placement(placement)
}

/// Build a deterministic image cleanup plan from one image residency.
pub(crate) fn delete_image(
    image: TerminalImageResidency,
    placements: impl IntoIterator<Item = TerminalPlacement>,
) -> Result<KittyDeletePlan, KittyDeleteError> {
    KittyDeletePlan::for_image(image, placements)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};
    use crate::{
        GraphicsEncoding, GraphicsResourceId, GraphicsResourceInput, GraphicsResourceKind,
        GraphicsResourceLedger, KittyFormat, TerminalPlacementGeometry, TerminalPlacementSpec,
    };

    struct Fixture {
        resources: GraphicsResourceLedger,
        images: TerminalImageResidencyLedger,
        placements: TerminalPlacementLedger,
        image: TerminalImageResidency,
        first: TerminalPlacement,
        second: TerminalPlacement,
    }

    fn fixture() -> Fixture {
        let mut resources = GraphicsResourceLedger::new();
        let bytes = [7_u8; 16];
        let key = resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                2,
                2,
                &bytes,
            ))
            .expect("resource");
        let mut images = TerminalImageResidencyLedger::new();
        let image = images.upload(key, KittyFormat::Rgba).expect("image");
        let mut placements = TerminalPlacementLedger::new();
        let first = placements
            .create(
                &images,
                TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(0, 0, 1, 1)),
            )
            .expect("first placement");
        let second = placements
            .create(
                &images,
                TerminalPlacementSpec::new(image, TerminalPlacementGeometry::new(1, 0, 1, 1)),
            )
            .expect("second placement");
        Fixture { resources, images, placements, image, first, second }
    }

    #[test]
    fn supported_selectors_encode_exact_wire_fields() {
        let image = KittyImageId::new(9).expect("image id");
        let placement = KittyPlacementId::new(4).expect("placement id");
        let cases = [
            (KittyDeleteRequest::all(), b"\x1b_Ga=d,d=a\x1b\\".as_slice()),
            (
                KittyDeleteRequest::placement(image, placement),
                b"\x1b_Ga=d,i=9,p=4,d=i\x1b\\".as_slice(),
            ),
            (KittyDeleteRequest::free_image(image), b"\x1b_Ga=d,i=9,d=I\x1b\\".as_slice()),
            (KittyDeleteRequest::cell(3, 4), b"\x1b_Ga=d,x=3,y=4,d=p\x1b\\".as_slice()),
            (
                KittyDeleteRequest::new(KittyDeleteTarget::CellAtZ)
                    .with_x(3)
                    .with_y(4)
                    .with_z_index(-2),
                b"\x1b_Ga=d,x=3,y=4,z=-2,d=q\x1b\\".as_slice(),
            ),
        ];
        for (request, expected) in cases {
            assert_eq!(request.encode(), Ok(expected.to_vec()));
        }
    }

    #[test]
    fn every_supported_selector_has_the_required_fields() {
        let image = KittyImageId::new(9).expect("image id");
        let placement = KittyPlacementId::new(4).expect("placement id");
        let image_number = KittyQueryId::new(8).expect("image number");
        let cases = [
            KittyDeleteRequest::new(KittyDeleteTarget::All),
            KittyDeleteRequest::image(image),
            KittyDeleteRequest::placement(image, placement),
            KittyDeleteRequest::image_number(image_number),
            KittyDeleteRequest::image_number(image_number).with_placement_id(placement),
            KittyDeleteRequest::new(KittyDeleteTarget::Cursor),
            KittyDeleteRequest::cell(3, 4),
            KittyDeleteRequest::new(KittyDeleteTarget::CellAtZ)
                .with_x(3)
                .with_y(4)
                .with_z_index(-2),
            KittyDeleteRequest::new(KittyDeleteTarget::ImageRange).with_x(2).with_y(9),
            KittyDeleteRequest::new(KittyDeleteTarget::Column).with_x(3),
            KittyDeleteRequest::new(KittyDeleteTarget::Row).with_y(4),
            KittyDeleteRequest::new(KittyDeleteTarget::ZIndex).with_z_index(-2),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeAll),
            KittyDeleteRequest::free_image(image),
            KittyDeleteRequest::free_image_number(image_number),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeCursor),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeCell).with_x(3).with_y(4),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeCellAtZ)
                .with_x(3)
                .with_y(4)
                .with_z_index(-2),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeImageRange).with_x(2).with_y(9),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeColumn).with_x(3),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeRow).with_y(4),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeZIndex).with_z_index(-2),
            KittyDeleteRequest::new(KittyDeleteTarget::Frames),
            KittyDeleteRequest::new(KittyDeleteTarget::FreeFrames),
        ];
        for request in cases {
            assert!(request.encode().is_ok(), "selector {:?}", request.target());
        }
    }

    #[test]
    fn selector_requirements_fail_closed() {
        assert!(matches!(
            KittyDeleteRequest::new(KittyDeleteTarget::Image).encode(),
            Err(KittyDeleteError::MissingField { field: KittyDeleteField::ImageId, .. })
        ));
        assert!(matches!(
            KittyDeleteRequest::all().with_x(1).encode(),
            Err(KittyDeleteError::UnexpectedField { field: KittyDeleteField::X, .. })
        ));
        assert!(matches!(
            KittyDeleteRequest::new(KittyDeleteTarget::ImageNumber)
                .with_image_id(KittyImageId::new(2).expect("image id"))
                .encode(),
            Err(KittyDeleteError::MissingField { field: KittyDeleteField::ImageNumber, .. })
        ));
    }

    #[test]
    fn placement_delete_keeps_image_and_immutable_content() {
        let mut fixture = fixture();
        let key = fixture.image.resource();
        let bytes_before = fixture.resources.bytes(key).expect("resource bytes").to_vec();
        let mut plan = KittyDeletePlan::for_placement(fixture.first).expect("delete plan");
        assert_eq!(plan.commands().count(), 1);
        assert!(plan.acknowledge_current(&mut fixture.images, &mut fixture.placements).is_ok());
        assert!(!fixture.placements.contains(&fixture.images, fixture.first.id()));
        assert_eq!(fixture.images.lookup(fixture.image.key()), Ok(fixture.image));
        assert_eq!(fixture.resources.bytes(key), Ok(bytes_before.as_slice()));
    }

    #[test]
    fn image_cleanup_orders_placements_before_data_free_and_is_repeatable() {
        let mut fixture = fixture();
        let placements = [fixture.second, fixture.first];
        let mut plan = KittyDeletePlan::for_image(fixture.image, placements).expect("delete plan");
        let expected = [
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".as_slice(),
            b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\".as_slice(),
            b"\x1b_Ga=d,i=1,d=I\x1b\\".as_slice(),
        ];
        assert_eq!(
            plan.commands().map(|command| command.encode().expect("command")).collect::<Vec<_>>(),
            expected
        );
        assert_eq!(plan.acknowledge_all(&mut fixture.images, &mut fixture.placements), 3);
        assert!(plan.is_complete());
        assert!(fixture.placements.is_empty(&fixture.images));
        assert!(fixture.images.lookup(fixture.image.key()).expect("image").is_lost());

        let mut retry = KittyDeletePlan::for_image(fixture.image, placements).expect("retry plan");
        assert_eq!(retry.acknowledge_all(&mut fixture.images, &mut fixture.placements), 3);
        assert!(retry.is_complete());
    }

    #[test]
    fn replacement_plan_fences_old_placements_and_preserves_new_generation() {
        let mut fixture = fixture();
        let replacement = fixture
            .resources
            .replace(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                2,
                2,
                &[8_u8; 16],
            ))
            .expect("replacement");
        let mut plan =
            KittyDeletePlan::for_replacement(&fixture.images, &mut fixture.placements, replacement)
                .expect("replacement plan");
        let new_image = fixture.images.upload(replacement, KittyFormat::Rgba).expect("new image");
        assert_ne!(new_image.image_id(), fixture.image.image_id());
        assert_eq!(plan.acknowledge_all(&mut fixture.images, &mut fixture.placements), 3);
        assert!(!fixture.placements.contains(&fixture.images, fixture.first.id()));
        assert_eq!(fixture.images.lookup(new_image.key()), Ok(new_image));
    }

    #[test]
    fn stale_plan_cannot_delete_ids_reused_after_a_session_reset() {
        let mut fixture = fixture();
        let mut plan = KittyDeletePlan::for_image(fixture.image, [fixture.first]).expect("plan");
        fixture.images.reset();
        fixture.placements.reset();
        let current_image = fixture
            .images
            .upload(fixture.image.resource(), KittyFormat::Rgba)
            .expect("current image");
        let current = fixture
            .placements
            .create(
                &fixture.images,
                TerminalPlacementSpec::new(
                    current_image,
                    TerminalPlacementGeometry::new(2, 0, 1, 1),
                ),
            )
            .expect("current placement");

        assert!(matches!(
            plan.acknowledge_current(&mut fixture.images, &mut fixture.placements),
            Err(KittyDeleteError::StaleSession { .. })
        ));
        assert_eq!(fixture.placements.lookup(&fixture.images, current.id()), Ok(current));
        assert_eq!(fixture.images.lookup(current_image.key()), Ok(current_image));
    }

    #[test]
    fn interrupted_cleanup_keeps_step_pending_until_a_complete_frame_writes() {
        let mut fixture = fixture();
        let mut plan = KittyDeletePlan::for_image(fixture.image, [fixture.first, fixture.second])
            .expect("delete plan");
        let first_len =
            plan.current().map_or(0, |command| command.encode().expect("command").len());
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(first_len / 2, crate::TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform).expect("headless session");

        assert!(
            plan.write_current(&mut session, &mut fixture.images, &mut fixture.placements).is_err()
        );
        assert_eq!(plan.remaining(), 3);
        assert!(fixture.placements.contains(&fixture.images, fixture.first.id()));
        assert!(
            plan.write_pending(&mut session, &mut fixture.images, &mut fixture.placements).is_ok()
        );
        assert!(plan.is_complete());
        assert!(fixture.placements.is_empty(&fixture.images));
    }

    impl KittyDeletePlan {
        fn acknowledge_all(
            &mut self,
            images: &mut TerminalImageResidencyLedger,
            placements: &mut TerminalPlacementLedger,
        ) -> usize {
            let mut count = 0;
            while self.acknowledge_current(images, placements).unwrap_or(false) {
                count += 1;
            }
            count
        }
    }
}
