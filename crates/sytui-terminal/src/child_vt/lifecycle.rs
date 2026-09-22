use super::model::DiscardKind;
use super::{
    ChildVtControlFamily, ChildVtDiagnosticKind, ChildVtError, ChildVtFeed, ChildVtLimits,
    ChildVtParser, ChildVtParserState, FLAG_CSI_CURRENT_STARTED, FLAG_CSI_SAW_SEPARATOR,
    FLAG_DIAGNOSTIC_LIMIT_REPORTED, FLAG_OPERATION_LIMIT_REPORTED, FLAG_TEXT_LIMIT_REPORTED,
    MAX_INTERMEDIATES,
};

impl Default for ChildVtParser {
    fn default() -> Self {
        Self::new()
    }
}

impl ChildVtParser {
    /// Construct a parser with conservative child-output limits.
    #[must_use]
    pub fn new() -> Self {
        Self::from_limits(ChildVtLimits::DEFAULT)
    }

    /// Construct a parser with explicit bounded limits.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtError::InvalidConfiguration`] when `limits` contains
    /// a zero value or exceeds one of the hard parser caps.
    pub fn with_limits(limits: ChildVtLimits) -> Result<Self, ChildVtError> {
        limits.validate()?;
        Ok(Self::from_limits(limits))
    }

    fn from_limits(limits: ChildVtLimits) -> Self {
        Self {
            limits,
            state: ChildVtParserState::Ground,
            sequence_len: 0,
            discard_kind: None,
            string_kind: None,
            string_escape: false,
            string_len: 0,
            escape_intermediates: [0; MAX_INTERMEDIATES],
            escape_intermediate_len: 0,
            csi_private: None,
            csi_intermediates: [0; MAX_INTERMEDIATES],
            csi_intermediate_len: 0,
            csi_params: Vec::new(),
            csi_current: 0,
            flags: 0,
            csi_invalid: None,
            utf8: [0; 4],
            utf8_len: 0,
            utf8_expected: 0,
            text: String::new(),
            feed_text_bytes: 0,
        }
    }

    /// Return the parser's active limits.
    #[must_use]
    pub const fn limits(&self) -> ChildVtLimits {
        self.limits
    }

    /// Return the current incremental parser state.
    #[must_use]
    pub const fn state(&self) -> ChildVtParserState {
        self.state
    }

    /// Return the number of bytes retained for the incomplete record.
    #[must_use]
    pub const fn pending_len(&self) -> usize {
        if self.utf8_len != 0 { self.utf8_len } else { self.sequence_len }
    }

    /// Return whether no split text or control is waiting for more bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.state == ChildVtParserState::Ground && self.utf8_len == 0 && self.text.is_empty()
    }

    /// Discard a partial record without emitting a diagnostic.
    pub fn reset(&mut self) {
        self.reset_state();
        self.text.clear();
        self.feed_text_bytes = 0;
    }

    /// Alias for [`Self::reset`].
    pub fn clear(&mut self) {
        self.reset();
    }

    /// Feed child output and return typed operations plus bounded diagnostics.
    ///
    /// At most `max_input_bytes` are consumed. Excess bytes are deliberately
    /// dropped rather than returned as an unbounded tail. Unsupported strings
    /// are consumed and never become parent-terminal output.
    pub fn feed(&mut self, bytes: &[u8]) -> ChildVtFeed {
        let mut result = ChildVtFeed::default();
        self.feed_text_bytes = 0;
        self.flags &= !(FLAG_OPERATION_LIMIT_REPORTED
            | FLAG_TEXT_LIMIT_REPORTED
            | FLAG_DIAGNOSTIC_LIMIT_REPORTED);

        let admitted = bytes.len().min(self.limits.max_input_bytes);
        for &byte in &bytes[..admitted] {
            self.process_byte(byte, &mut result);
        }
        result.accepted_bytes = admitted;
        result.dropped_bytes = bytes.len() - admitted;
        if result.dropped_bytes != 0 {
            self.diagnostic(
                &mut result,
                ChildVtDiagnosticKind::InputLimit,
                ChildVtControlFamily::Utf8,
                None,
            );
            self.reset_state();
        }
        self.flush_text(&mut result);
        result
    }

    /// End the child stream, reporting and discarding an incomplete sequence.
    pub fn end_of_stream(&mut self) -> ChildVtFeed {
        let mut result = ChildVtFeed::default();
        self.feed_text_bytes = 0;
        self.flags &= !(FLAG_OPERATION_LIMIT_REPORTED
            | FLAG_TEXT_LIMIT_REPORTED
            | FLAG_DIAGNOSTIC_LIMIT_REPORTED);
        if self.state != ChildVtParserState::Ground || self.utf8_len != 0 {
            let family = self.pending_family();
            let kind = if self.state == ChildVtParserState::Csi {
                self.csi_invalid.unwrap_or(ChildVtDiagnosticKind::Truncated)
            } else {
                ChildVtDiagnosticKind::Truncated
            };
            self.diagnostic(&mut result, kind, family, None);
            self.reset_state();
        }
        self.flush_text(&mut result);
        result
    }

    /// Alias for [`Self::end_of_stream`].
    pub fn finish(&mut self) -> ChildVtFeed {
        self.end_of_stream()
    }
    pub(super) fn reset_state(&mut self) {
        self.state = ChildVtParserState::Ground;
        self.sequence_len = 0;
        self.discard_kind = None;
        self.reset_sequence_fields();
        self.utf8_len = 0;
        self.utf8_expected = 0;
    }

    pub(super) fn reset_sequence_fields(&mut self) {
        self.string_kind = None;
        self.string_escape = false;
        self.string_len = 0;
        self.escape_intermediates = [0; MAX_INTERMEDIATES];
        self.escape_intermediate_len = 0;
        self.csi_private = None;
        self.csi_intermediates = [0; MAX_INTERMEDIATES];
        self.csi_intermediate_len = 0;
        self.csi_params.clear();
        self.csi_current = 0;
        self.flags &= !(FLAG_CSI_CURRENT_STARTED | FLAG_CSI_SAW_SEPARATOR);
        self.csi_invalid = None;
    }

    pub(super) fn pending_family(&self) -> ChildVtControlFamily {
        if self.utf8_len != 0 {
            return ChildVtControlFamily::Utf8;
        }
        match self.string_kind {
            Some(kind) => kind.family(),
            None => match self.state {
                ChildVtParserState::Escape => ChildVtControlFamily::Escape,
                ChildVtParserState::Csi => ChildVtControlFamily::Csi,
                ChildVtParserState::Discard => match self.discard_kind {
                    Some(DiscardKind::Sequence(family)) => family,
                    Some(DiscardKind::String(kind)) => kind.family(),
                    None => ChildVtControlFamily::Escape,
                },
                _ => ChildVtControlFamily::Utf8,
            },
        }
    }
}
