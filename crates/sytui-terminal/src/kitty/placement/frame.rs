//! Atomic cell and Kitty graphics frame envelopes.
//!
//! A frame is assembled before it reaches the terminal session. When the
//! caller supplies current synchronized-output evidence, the complete cell
//! and graphics update is wrapped in one mode-2026 envelope and sent through
//! the lifecycle writer as one logical frame. Unknown, stale, or unsupported
//! evidence takes the cell-compatible path without emitting mode controls.
use std::borrow::Cow;

use crate::wrap_tmux_passthrough;
use crate::{
    KittyCommand, KittyCommandError, KittyTransferFrame, SessionError,
    SynchronizedOutputCapability, TerminalIo, TerminalPlatform, TerminalSession, WritePolicy,
    WriteReceipt,
};

/// CSI sequence that opens DEC synchronized output.
pub const SYNCHRONIZED_OUTPUT_START: &[u8] = b"\x1b[?2026h";
/// CSI sequence that closes DEC synchronized output.
pub const SYNCHRONIZED_OUTPUT_END: &[u8] = b"\x1b[?2026l";

/// How many bytes a frame behind tmux writes at most before the next passthrough.
const TMUX_PASSTHROUGH_SPACING: usize = 1024;
const EMPTY_TMUX_PASSTHROUGH: &[u8] = b"\x1bPtmux;\x1b\\";

/// The most bytes that open and close a synchronized update around an envelope.
pub const SYNCHRONIZED_OUTPUT_CONTROLS: usize = SYNCHRONIZED_OUTPUT_START.len()
    + SYNCHRONIZED_OUTPUT_END.len()
    + 2 * EMPTY_TMUX_PASSTHROUGH.len();

/// A complete cell update plus optional Kitty graphics updates.
///
/// The bytes are retained in deterministic order: cell bytes first, followed
/// by graphics bytes in the order they were added. Graphics bytes may be a
/// [`KittyTransferFrame`] or an already encoded placement/update command.
/// Nothing is written while the envelope is being assembled.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFrameEnvelope {
    bytes: Vec<u8>,
    has_graphics: bool,
    non_final_graphics_boundaries: Vec<usize>,
    tmux_passthrough: bool,
}

impl KittyFrameEnvelope {
    /// Construct an envelope containing only cell-compatible bytes.
    #[must_use]
    pub fn new(bytes: impl Into<Vec<u8>>) -> Self {
        Self {
            bytes: bytes.into(),
            has_graphics: false,
            non_final_graphics_boundaries: Vec::new(),
            tmux_passthrough: false,
        }
    }

    /// Wrap every Kitty command and transfer chunk appended from now on in a
    /// tmux DCS passthrough, so tmux forwards it to the outer terminal, and ask
    /// for no reply: tmux types an answer into whichever pane has the focus.
    /// Cell bytes and raw [`Self::push_graphics`] bytes are left as given.
    #[must_use]
    pub const fn with_tmux_passthrough(mut self, enabled: bool) -> Self {
        self.tmux_passthrough = enabled;
        self
    }

    /// Append one complete, already framed Kitty transfer.
    #[must_use]
    pub fn with_transfer(mut self, transfer: &KittyTransferFrame) -> Self {
        self.push_transfer(transfer);
        self
    }

    /// [`Self::with_transfer`] in place.
    pub(crate) fn push_transfer(&mut self, transfer: &KittyTransferFrame) {
        if transfer.is_empty() {
            return;
        }
        for (index, chunk) in transfer.chunks().enumerate() {
            if self.tmux_passthrough {
                self.bytes.extend_from_slice(&wrap_tmux_passthrough(&without_reply(chunk)));
            } else {
                self.bytes.extend_from_slice(chunk);
            }
            if index + 1 < transfer.chunk_count() {
                self.non_final_graphics_boundaries.push(self.bytes.len());
            }
        }
        self.has_graphics = true;
    }

    /// Append one checked Kitty placement or graphics command.
    ///
    /// Validation happens before the frame is changed, so a rejected command
    /// cannot leave a partial APC in the envelope.
    ///
    /// # Errors
    ///
    /// Returns the command validation error before any bytes are appended.
    pub fn push_command(&mut self, command: &KittyCommand) -> Result<(), KittyCommandError> {
        if self.tmux_passthrough {
            let encoded = command.encode()?;
            self.bytes.extend_from_slice(&wrap_tmux_passthrough(&without_reply(&encoded)));
        } else {
            command.write_to(&mut self.bytes)?;
        }
        self.has_graphics = true;
        Ok(())
    }

    /// Append already encoded graphics or placement bytes.
    pub fn push_graphics(&mut self, bytes: impl AsRef<[u8]>) {
        let bytes = bytes.as_ref();
        if bytes.is_empty() {
            return;
        }
        self.bytes.extend_from_slice(bytes);
        self.has_graphics = true;
    }

    /// Append cell bytes after already queued graphics cleanup or placement
    /// commands. This is crate-private because callers must choose the
    /// ordering from a validated frame plan.
    pub(crate) fn push_cells_after_graphics(&mut self, bytes: impl AsRef<[u8]>) {
        self.bytes.extend_from_slice(bytes.as_ref());
    }

    /// Prepend already framed graphics while preserving transfer boundaries.
    pub fn prepend_graphics(&mut self, bytes: impl AsRef<[u8]>) {
        let bytes = bytes.as_ref();
        if bytes.is_empty() {
            return;
        }
        let prefix_len = bytes.len();
        let mut combined = Vec::with_capacity(prefix_len.saturating_add(self.bytes.len()));
        combined.extend_from_slice(bytes);
        combined.extend_from_slice(&self.bytes);
        self.bytes = combined;
        for boundary in &mut self.non_final_graphics_boundaries {
            *boundary = boundary.saturating_add(prefix_len);
        }
        self.has_graphics = true;
    }

    /// Spreads empty passthroughs over the cells of a frame behind tmux.
    ///
    /// Once a terminal is behind by eight bytes for each of its cells, tmux throws away what it
    /// has queued and what follows, pictures among it. It never does so between a passthrough and
    /// the moment its queue is empty again. So one goes into every long run of cells, and one on
    /// either side of the end of a synchronized update, where tmux writes every row that changed
    /// at once: it may read the end together with only one of the two.
    pub(crate) fn keep_queued_by_tmux(&mut self) {
        if !self.tmux_passthrough {
            return;
        }
        let source = &self.bytes;
        let mut bytes = Vec::new();
        let mut boundaries = self.non_final_graphics_boundaries.iter_mut().peekable();
        let (mut copied, mut protected) = (0, 0);
        for (at, _) in source.iter().enumerate().filter(|&(_, &byte)| byte == 0x1b) {
            let rest = &source[at..];
            if rest.starts_with(b"\x1bPtmux;") {
                protected = at;
                continue;
            }
            // Text and the start of a control sequence meet here. An escape doubled for tmux
            // lies inside a passthrough.
            let between = rest.get(1) == Some(&b'[')
                && at.checked_sub(1).is_none_or(|before| source[before] != 0x1b);
            let update_ends = rest.starts_with(SYNCHRONIZED_OUTPUT_END);
            if !between || !(update_ends || at - protected >= TMUX_PASSTHROUGH_SPACING) {
                continue;
            }
            while let Some(boundary) = boundaries.next_if(|boundary| **boundary <= at) {
                *boundary += bytes.len() - copied;
            }
            bytes.extend_from_slice(&source[copied..at]);
            bytes.extend_from_slice(EMPTY_TMUX_PASSTHROUGH);
            copied = at;
            if update_ends {
                bytes.extend_from_slice(SYNCHRONIZED_OUTPUT_END);
                bytes.extend_from_slice(EMPTY_TMUX_PASSTHROUGH);
                copied += SYNCHRONIZED_OUTPUT_END.len();
            }
            protected = copied;
        }
        if bytes.is_empty() {
            return;
        }
        for boundary in boundaries {
            *boundary += bytes.len() - copied;
        }
        bytes.extend_from_slice(&source[copied..]);
        self.bytes = bytes;
    }

    /// Return the unwrapped cell-plus-graphics bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Transfer ownership of the unwrapped cell-plus-graphics bytes.
    #[must_use]
    pub fn into_bytes(self) -> Vec<u8> {
        self.bytes
    }

    /// Return whether this envelope contains graphics or placement bytes.
    #[must_use]
    pub const fn has_graphics(&self) -> bool {
        self.has_graphics
    }

    /// Return the unwrapped byte length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether the unwrapped envelope has no bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// Write this envelope with the default frame budget.
    ///
    /// Synchronized output is used only when `capability` is current for the
    /// session, proves support on both the terminal and route, and the
    /// session's platform also advertises mode-2026 support. A cell-only
    /// envelope never emits synchronized-output controls.
    ///
    /// The lifecycle writer receives the complete serialized envelope in one
    /// call. If output fails after mode-2026 opened, that writer's existing
    /// cleanup ownership closes the mode before the next frame is admitted.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session rejects or cannot complete
    /// the frame. The session retains any cleanup or recovery state required
    /// for a subsequent frame.
    pub fn write_to<IO, PLATFORM>(
        &self,
        session: &mut TerminalSession<IO, PLATFORM>,
        capability: Option<SynchronizedOutputCapability>,
    ) -> Result<WriteReceipt, SessionError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let synchronized = self.synchronization_proven(session, capability);
        let (bytes, boundaries) = self.serialized(synchronized);
        let policy = WritePolicy::new(bytes.len(), bytes.len().max(1));
        write_serialized_cancellable(session, &bytes, &boundaries, policy, || false)
    }

    /// Write this envelope under an explicit byte and syscall policy.
    ///
    /// The policy applies to the serialized envelope, including synchronized
    /// output controls when those controls are proven safe.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session rejects, cancels, or cannot
    /// complete the frame.
    pub fn write_to_with_policy<IO, PLATFORM>(
        &self,
        session: &mut TerminalSession<IO, PLATFORM>,
        capability: Option<SynchronizedOutputCapability>,
        policy: WritePolicy,
    ) -> Result<WriteReceipt, SessionError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let synchronized = self.synchronization_proven(session, capability);
        let (bytes, boundaries) = self.serialized(synchronized);
        write_serialized_cancellable(session, &bytes, &boundaries, policy, || false)
    }

    /// Write this envelope with cancellation and one bounded policy.
    ///
    /// The cell bytes and all graphics bytes are still submitted as one
    /// logical frame. If cancellation or IO failure happens after a non-final
    /// graphics chunk, output is fenced so a later caller must recover it.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session rejects or cannot complete the
    /// frame.
    pub fn write_to_with_policy_cancellable<IO, PLATFORM, F>(
        &self,
        session: &mut TerminalSession<IO, PLATFORM>,
        capability: Option<SynchronizedOutputCapability>,
        policy: WritePolicy,
        cancelled: F,
    ) -> Result<WriteReceipt, SessionError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
        F: FnMut() -> bool,
    {
        let synchronized = self.synchronization_proven(session, capability);
        let (bytes, boundaries) = self.serialized(synchronized);
        let mut receipt =
            write_serialized_cancellable(session, &bytes, &boundaries, policy, cancelled)?;
        // Callers account for the envelope they prepared, not for the mode controls around it.
        if synchronized && receipt.bytes == bytes.len() {
            receipt.bytes = self.bytes.len();
        }
        Ok(receipt)
    }

    fn synchronization_proven<IO, PLATFORM>(
        &self,
        session: &TerminalSession<IO, PLATFORM>,
        capability: Option<SynchronizedOutputCapability>,
    ) -> bool
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        if !self.has_graphics {
            return false;
        }
        // Do not nest or close a mode owned by an outer lifecycle operation.
        // The raw envelope path intentionally leaves that ownership untouched. An update that an
        // earlier write left open is this frame's: it ends with the pictures, not with the cells.
        if session.owns_synchronized_output() {
            return false;
        }
        let Some(capability) = capability else { return false };
        let generation = session.probe_generation().session();
        capability.probe_evidence.is_current(generation)
            && capability.route_evidence.is_current(generation)
            && capability.effective_evidence.is_current(generation)
            && capability.probe_evidence.enables()
            && capability.route_evidence.enables()
            && capability.effective_evidence.enables()
            && session.capabilities().synchronized_output
    }

    /// The bytes to write, and where each non-final graphics chunk ends in them.
    ///
    /// Cell bytes may carry their own synchronized-update controls. Their end would release
    /// the terminal before the image commands after them, and a begin inside the open
    /// update is an application error to Kitty, so a synchronized envelope drops both.
    fn serialized(&self, synchronized: bool) -> (Cow<'_, [u8]>, Cow<'_, [usize]>) {
        if !synchronized {
            return (
                Cow::Borrowed(&self.bytes),
                Cow::Borrowed(&self.non_final_graphics_boundaries),
            );
        }
        let mut bytes = Vec::with_capacity(self.bytes.len() + SYNCHRONIZED_OUTPUT_CONTROLS);
        bytes.extend_from_slice(SYNCHRONIZED_OUTPUT_START);
        let mut boundaries = Vec::with_capacity(self.non_final_graphics_boundaries.len());
        let mut pending = self.non_final_graphics_boundaries.iter().copied().peekable();
        let mut copied = 0;
        let marks = self.bytes.iter().enumerate().filter(|&(start, &byte)| {
            byte == 0x1b
                && (self.bytes[start..].starts_with(SYNCHRONIZED_OUTPUT_START)
                    || self.bytes[start..].starts_with(SYNCHRONIZED_OUTPUT_END))
        });
        for (start, _) in marks {
            while let Some(boundary) = pending.next_if(|&boundary| boundary <= start) {
                boundaries.push(bytes.len() + boundary - copied);
            }
            bytes.extend_from_slice(&self.bytes[copied..start]);
            copied = start + SYNCHRONIZED_OUTPUT_END.len();
        }
        boundaries.extend(pending.map(|boundary| bytes.len() + boundary - copied));
        bytes.extend_from_slice(&self.bytes[copied..]);
        // See [`Self::keep_queued_by_tmux`].
        let keep = if self.tmux_passthrough { EMPTY_TMUX_PASSTHROUGH } else { &[] };
        for control in [keep, SYNCHRONIZED_OUTPUT_END, keep] {
            bytes.extend_from_slice(control);
        }
        (Cow::Owned(bytes), Cow::Owned(boundaries))
    }
}

fn write_serialized_cancellable<IO, PLATFORM, F>(
    session: &mut TerminalSession<IO, PLATFORM>,
    bytes: &[u8],
    boundaries: &[usize],
    policy: WritePolicy,
    mut cancelled: F,
) -> Result<WriteReceipt, SessionError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
    F: FnMut() -> bool,
{
    let mut completed_non_final = false;
    let result = session.write_frame_with_policy_cancellable_progress(
        bytes,
        policy,
        &mut cancelled,
        |accepted| {
            completed_non_final |= boundaries.iter().any(|boundary| *boundary <= accepted);
        },
    );
    if result.is_err() && completed_non_final {
        session.fence_output();
    }
    result
}

/// `command`, one encoded Kitty command or transfer chunk, with `q=2` as its only quiet field.
fn without_reply(command: &[u8]) -> Vec<u8> {
    let Some(body) = command.strip_prefix(b"\x1b_G") else { return command.to_vec() };
    let end = body.iter().position(|&byte| byte == b';' || byte == 0x1b).unwrap_or(body.len());
    let (fields, rest) = body.split_at(end);
    let mut output = Vec::with_capacity(command.len() + 4);
    output.extend_from_slice(b"\x1b_G");
    for field in fields.split(|&byte| byte == b',') {
        if !field.is_empty() && !field.starts_with(b"q=") {
            output.extend_from_slice(field);
            output.push(b',');
        }
    }
    output.extend_from_slice(b"q=2");
    output.extend_from_slice(rest);
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, KittyAction, KittyField, KittyTransferPayload,
        TerminalRouteCapabilities, TransferLimits,
    };

    #[test]
    fn a_synchronized_envelope_ends_its_update_once_after_the_last_byte() {
        // Cells that close their own update, then an image command.
        let mut envelope = KittyFrameEnvelope::new(b"\x1b[?2026hcells\x1b[?2026l".to_vec());
        envelope.push_graphics(b"\x1b_Ga=d\x1b\\");
        let (bytes, _) = envelope.serialized(true);
        assert_eq!(&*bytes, b"\x1b[?2026hcells\x1b_Ga=d\x1b\\\x1b[?2026l");
    }

    #[test]
    fn a_dropped_cell_mark_moves_the_chunk_boundaries_with_it() {
        let frame = KittyFrameEnvelope::new(b"\x1b[?2026hcells\x1b[?2026l".to_vec())
            .with_transfer(&chunked_transfer());
        let (bytes, boundaries) = frame.serialized(true);
        assert!(!boundaries.is_empty());
        for (&before, &after) in frame.non_final_graphics_boundaries.iter().zip(boundaries.iter()) {
            // Both marks lay before the boundary; one opening mark now leads the bytes.
            assert_eq!(after, before - SYNCHRONIZED_OUTPUT_END.len());
            assert!(bytes[..after].ends_with(b"\x1b\\"));
        }
    }

    #[test]
    fn empty_passthroughs_leave_the_frame_and_its_chunks_whole() {
        let cells = "\x1b[1mword".repeat(1_000);
        let mut frame = KittyFrameEnvelope::new(cells.clone())
            .with_tmux_passthrough(true)
            .with_transfer(&chunked_transfer());
        frame.push_cells_after_graphics(&cells);
        let (before, chunks) = (frame.bytes.clone(), frame.non_final_graphics_boundaries.len());
        frame.keep_queued_by_tmux();

        let text = String::from_utf8(frame.bytes.clone()).expect("text");
        let empty = "\x1bPtmux;\x1b\\";
        assert!(text.matches(empty).count() >= 14, "{}", text.matches(empty).count());
        assert_eq!(text.replace(empty, "").into_bytes(), before);
        assert_eq!(frame.non_final_graphics_boundaries.len(), chunks);
        for boundary in &frame.non_final_graphics_boundaries {
            assert!(frame.bytes[..*boundary].ends_with(b"\x1b\x1b\\\x1b\\"));
        }

        let mut direct = KittyFrameEnvelope::new(cells.clone());
        direct.keep_queued_by_tmux();
        assert_eq!(direct.bytes, cells.into_bytes(), "only tmux needs them");
    }

    #[test]
    fn behind_tmux_the_end_of_an_update_stands_between_two_empty_passthroughs() {
        let end = "\x1bPtmux;\x1b\\\x1b[?2026l\x1bPtmux;\x1b\\";
        let mut frame = KittyFrameEnvelope::new(b"\x1b[?2026hcells\x1b[?2026l".to_vec())
            .with_tmux_passthrough(true);
        frame.keep_queued_by_tmux();
        assert_eq!(frame.bytes, format!("\x1b[?2026hcells{end}").into_bytes());

        let frame = KittyFrameEnvelope::new(b"cells".to_vec()).with_tmux_passthrough(true);
        let (bytes, _) = frame.serialized(true);
        assert_eq!(&*bytes, format!("\x1b[?2026hcells{end}").as_bytes());
        assert!(bytes.len() <= frame.len() + SYNCHRONIZED_OUTPUT_CONTROLS);
    }

    fn proven_capability() -> SynchronizedOutputCapability {
        let evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
            0,
            1,
        );
        SynchronizedOutputCapability {
            probe_evidence: evidence,
            route_evidence: TerminalRouteCapabilities::supported_for(0)
                .synchronized_output_evidence(),
            effective_evidence: evidence,
        }
    }

    fn chunked_transfer() -> KittyTransferFrame {
        let payload = KittyTransferPayload::rgba(8, 8, [0; 256]).expect("payload");
        KittyTransferFrame::new(&payload, TransferLimits::new(64, 256)).expect("transfer")
    }

    fn transfer() -> KittyTransferFrame {
        let payload =
            KittyTransferPayload::rgba(1, 1, b"pixl").unwrap_or_else(|_| panic!("payload"));
        KittyTransferFrame::new(&payload, TransferLimits::new(64, 64))
            .unwrap_or_else(|_| panic!("transfer"))
    }

    #[test]
    fn cell_and_graphics_are_one_ordered_write() {
        let transfer = transfer();
        let frame = KittyFrameEnvelope::new(b"cell".as_slice()).with_transfer(&transfer);
        let mut session = TerminalSession::open_headless(
            FakeTerminalIo::default(),
            FakeTerminalPlatform::default(),
        )
        .unwrap_or_else(|_| panic!("session"));

        frame.write_to(&mut session, Some(proven_capability())).unwrap_or_else(|_| panic!("frame"));

        let expected = [
            SYNCHRONIZED_OUTPUT_START,
            b"cell".as_slice(),
            transfer.as_bytes(),
            SYNCHRONIZED_OUTPUT_END,
        ]
        .concat();
        assert_eq!(session.io().output(), expected.as_slice());
        assert_eq!(session.io().write_calls(), 1);
    }

    #[test]
    fn an_update_left_open_by_an_earlier_write_ends_after_the_pictures() {
        let transfer = transfer();
        let cells = [SYNCHRONIZED_OUTPUT_START, b"cell", SYNCHRONIZED_OUTPUT_END].concat();
        let frame = KittyFrameEnvelope::new(cells).with_transfer(&transfer);
        let mut session = TerminalSession::open_headless(
            FakeTerminalIo::default(),
            FakeTerminalPlatform::default(),
        )
        .expect("session");
        let left_open = [SYNCHRONIZED_OUTPUT_START, b"lines"].concat();
        session.write_frame(&left_open).expect("lines");

        frame.write_to(&mut session, Some(proven_capability())).expect("frame");

        let drawn = [
            left_open.as_slice(),
            SYNCHRONIZED_OUTPUT_START,
            b"cell",
            transfer.as_bytes(),
            SYNCHRONIZED_OUTPUT_END,
        ]
        .concat();
        assert_eq!(session.io().output(), drawn.as_slice());
        assert!(!session.restore_intent().synchronized_output);
    }

    #[test]
    fn stale_or_missing_proof_downgrades_without_mode_controls() {
        let mut frame = KittyFrameEnvelope::new(b"cell".as_slice());
        frame.push_graphics(b"\x1b_Gg\x1b\\");
        let mut session = TerminalSession::open_headless(
            FakeTerminalIo::default(),
            FakeTerminalPlatform::default(),
        )
        .unwrap_or_else(|_| panic!("session"));

        frame.write_to(&mut session, None).unwrap_or_else(|_| panic!("frame"));
        assert_eq!(session.io().output(), b"cell\x1b_Gg\x1b\\");
        assert!(!session.io().output().starts_with(SYNCHRONIZED_OUTPUT_START));
    }

    #[test]
    fn cell_only_bytes_remain_unchanged_even_with_proof() {
        let frame = KittyFrameEnvelope::new(b"cell".as_slice());
        let mut session = TerminalSession::open_headless(
            FakeTerminalIo::default(),
            FakeTerminalPlatform::default(),
        )
        .unwrap_or_else(|_| panic!("session"));

        frame.write_to(&mut session, Some(proven_capability())).unwrap_or_else(|_| panic!("frame"));
        assert_eq!(session.io().output(), b"cell");
    }

    #[test]
    fn checked_placement_command_is_appended_after_cells() {
        let command = KittyCommand::new(KittyAction::Put).with_fields([KittyField::ImageId(
            crate::KittyQueryId::new(1).unwrap_or_else(|_| panic!("image id")),
        )]);
        let command = command.unwrap_or_else(|_| panic!("command"));
        let mut frame = KittyFrameEnvelope::new(b"cell".as_slice());
        frame.push_command(&command).unwrap_or_else(|_| panic!("frame"));
        assert_eq!(
            frame.as_bytes(),
            b"cell\x1b_Ga=p,i=1\x1b\\",
            "placement commands follow the cell update"
        );
        assert!(frame.has_graphics());
    }

    #[test]
    fn failed_synchronized_frame_is_cleaned_before_downgraded_next_frame() {
        let mut frame = KittyFrameEnvelope::new(b"cell".as_slice());
        frame.push_graphics(b"\x1b_Ggraphic");
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(SYNCHRONIZED_OUTPUT_START.len() + 2, crate::TerminalIoError::Failed);
        let mut session = TerminalSession::open_headless(io, FakeTerminalPlatform::default())
            .unwrap_or_else(|_| panic!("session"));

        frame.write_to(&mut session, Some(proven_capability())).expect_err("partial frame fails");
        assert_eq!(
            session.io().output(),
            b"\x1b[?2026hce\x1b[?2026l",
            "lifecycle cleanup closes the partially opened mode"
        );

        KittyFrameEnvelope::new(b"next")
            .write_to(&mut session, None)
            .unwrap_or_else(|_| panic!("downgraded frame"));
        assert_eq!(session.io().output(), b"\x1b[?2026hce\x1b[?2026lnext");
    }
}
