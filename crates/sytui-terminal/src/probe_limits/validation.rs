//! Validation of probe limits against their hard bounds.

use super::model::{
    DEFAULT_MAX_DEADLINE_MS, DEFAULT_MAX_DIAGNOSTIC_BYTES, DEFAULT_MAX_DIAGNOSTICS,
    DEFAULT_MAX_IMAGE_QUERY_BYTES, DEFAULT_MAX_OUTSTANDING_PROBES, DEFAULT_MAX_QUERY_BYTES,
    DEFAULT_MAX_REPLY_BYTES, DEFAULT_MAX_REPLY_FIELDS, DEFAULT_MAX_RETRIES,
    DEFAULT_MAX_STARTUP_BUDGET_MS, DEFAULT_MAX_STARTUP_PROBES, DEFAULT_MAX_STARTUP_REPLY_BYTES,
    HARD_MAX_DEADLINE_MS, HARD_MAX_DIAGNOSTIC_BYTES, HARD_MAX_DIAGNOSTICS,
    HARD_MAX_IMAGE_QUERY_BYTES, HARD_MAX_OUTSTANDING_PROBES, HARD_MAX_QUERY_BYTES,
    HARD_MAX_REPLY_BYTES, HARD_MAX_REPLY_FIELDS, HARD_MAX_RETRIES, HARD_MAX_STARTUP_BUDGET_MS,
    HARD_MAX_STARTUP_PROBES, HARD_MAX_STARTUP_REPLY_BYTES, ProbeLimitError, ProbeLimitKind,
    ProbeLimits, ProbeRequest,
};

impl ProbeLimits {
    /// Default conservative limits used by a terminal coordinator.
    pub const DEFAULT: Self = Self {
        max_outstanding_probes: DEFAULT_MAX_OUTSTANDING_PROBES,
        max_query_bytes: DEFAULT_MAX_QUERY_BYTES,
        max_reply_bytes: DEFAULT_MAX_REPLY_BYTES,
        max_reply_fields: DEFAULT_MAX_REPLY_FIELDS,
        max_deadline_ms: DEFAULT_MAX_DEADLINE_MS,
        max_retries: DEFAULT_MAX_RETRIES,
        max_image_query_bytes: DEFAULT_MAX_IMAGE_QUERY_BYTES,
        max_diagnostic_bytes: DEFAULT_MAX_DIAGNOSTIC_BYTES,
        max_diagnostics: DEFAULT_MAX_DIAGNOSTICS,
        max_startup_budget_ms: DEFAULT_MAX_STARTUP_BUDGET_MS,
        max_startup_probes: DEFAULT_MAX_STARTUP_PROBES,
        max_startup_reply_bytes: DEFAULT_MAX_STARTUP_REPLY_BYTES,
    };

    /// Validate all limits against non-zero and implementation hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::InvalidConfiguration`] when a limit is zero
    /// or exceeds its hard bound.
    pub fn validate(self) -> Result<(), ProbeLimitError> {
        validate_nonzero_bounded_usize(
            ProbeLimitKind::OutstandingProbes,
            self.max_outstanding_probes,
            HARD_MAX_OUTSTANDING_PROBES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::QueryBytes,
            self.max_query_bytes,
            HARD_MAX_QUERY_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::ReplyBytes,
            self.max_reply_bytes,
            HARD_MAX_REPLY_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::ReplyFields,
            self.max_reply_fields,
            HARD_MAX_REPLY_FIELDS,
        )?;
        validate_nonzero_bounded_u64(
            ProbeLimitKind::Deadline,
            self.max_deadline_ms,
            HARD_MAX_DEADLINE_MS,
        )?;
        validate_bounded(ProbeLimitKind::Retries, self.max_retries, HARD_MAX_RETRIES)?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::ImageQueryBytes,
            self.max_image_query_bytes,
            HARD_MAX_IMAGE_QUERY_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::DiagnosticBytes,
            self.max_diagnostic_bytes,
            HARD_MAX_DIAGNOSTIC_BYTES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::Diagnostics,
            self.max_diagnostics,
            HARD_MAX_DIAGNOSTICS,
        )?;
        validate_nonzero_bounded_u64(
            ProbeLimitKind::StartupBudget,
            self.max_startup_budget_ms,
            HARD_MAX_STARTUP_BUDGET_MS,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::StartupProbes,
            self.max_startup_probes,
            HARD_MAX_STARTUP_PROBES,
        )?;
        validate_nonzero_bounded_usize(
            ProbeLimitKind::StartupReplyBytes,
            self.max_startup_reply_bytes,
            HARD_MAX_STARTUP_REPLY_BYTES,
        )
    }

    /// Validate a query before its bytes are copied or encoded.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when `bytes` exceeds the query
    /// limit.
    pub fn validate_query(&self, bytes: &[u8]) -> Result<(), ProbeLimitError> {
        self.validate()?;
        check(ProbeLimitKind::QueryBytes, bytes.len(), self.max_query_bytes)
    }

    /// Validate an image capability query before its payload is retained.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when the payload is too large.
    pub fn validate_image_query(&self, bytes: &[u8]) -> Result<(), ProbeLimitError> {
        self.validate()?;
        check(ProbeLimitKind::ImageQueryBytes, bytes.len(), self.max_image_query_bytes)
    }

    /// Validate one untrusted reply using parser-provided field counts.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when either reply budget is over
    /// its configured maximum.
    pub fn validate_reply(&self, bytes: usize, fields: usize) -> Result<(), ProbeLimitError> {
        self.validate()?;
        check(ProbeLimitKind::ReplyBytes, bytes, self.max_reply_bytes)?;
        check(ProbeLimitKind::ReplyFields, fields, self.max_reply_fields)
    }

    /// Validate one diagnostic before it is copied into retention.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when the diagnostic is too large.
    pub fn validate_diagnostic(&self, bytes: &[u8]) -> Result<(), ProbeLimitError> {
        self.validate()?;
        check(ProbeLimitKind::DiagnosticBytes, bytes.len(), self.max_diagnostic_bytes)
    }

    /// Validate a probe request's scalar limits without allocating.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeLimitError::Exceeded`] when a request field is outside
    /// its configured bound.
    pub fn validate_request(&self, request: ProbeRequest) -> Result<(), ProbeLimitError> {
        self.validate()?;
        check(ProbeLimitKind::QueryBytes, request.query_bytes, self.max_query_bytes)?;
        if request.deadline_ms == 0 {
            return Err(ProbeLimitError::Exceeded {
                kind: ProbeLimitKind::Deadline,
                actual: 0,
                maximum: self.max_deadline_ms,
            });
        }
        check_u64(ProbeLimitKind::Deadline, request.deadline_ms, self.max_deadline_ms)?;
        check(ProbeLimitKind::Retries, request.max_retries, self.max_retries)?;
        check(
            ProbeLimitKind::ImageQueryBytes,
            request.image_query_bytes,
            self.max_image_query_bytes,
        )
    }
}

fn validate_bounded(
    kind: ProbeLimitKind,
    value: usize,
    maximum: usize,
) -> Result<(), ProbeLimitError> {
    if value > maximum {
        return Err(ProbeLimitError::InvalidConfiguration {
            kind,
            value: as_u64(value),
            maximum: as_u64(maximum),
        });
    }
    Ok(())
}

pub(super) fn validate_nonzero_bounded_u64(
    kind: ProbeLimitKind,
    value: u64,
    maximum: u64,
) -> Result<(), ProbeLimitError> {
    if value == 0 || value > maximum {
        return Err(ProbeLimitError::InvalidConfiguration { kind, value, maximum });
    }
    Ok(())
}

pub(super) fn validate_nonzero_bounded_usize(
    kind: ProbeLimitKind,
    value: usize,
    maximum: usize,
) -> Result<(), ProbeLimitError> {
    if value == 0 || value > maximum {
        return Err(ProbeLimitError::InvalidConfiguration {
            kind,
            value: as_u64(value),
            maximum: as_u64(maximum),
        });
    }
    Ok(())
}

pub(super) fn check(
    kind: ProbeLimitKind,
    actual: usize,
    maximum: usize,
) -> Result<(), ProbeLimitError> {
    if actual > maximum {
        return Err(ProbeLimitError::Exceeded {
            kind,
            actual: as_u64(actual),
            maximum: as_u64(maximum),
        });
    }
    Ok(())
}

pub(super) fn check_u64(
    kind: ProbeLimitKind,
    actual: u64,
    maximum: u64,
) -> Result<(), ProbeLimitError> {
    if actual > maximum {
        return Err(ProbeLimitError::Exceeded { kind, actual, maximum });
    }
    Ok(())
}

pub(super) fn as_u64(value: usize) -> u64 {
    u64::try_from(value).unwrap_or(u64::MAX)
}
