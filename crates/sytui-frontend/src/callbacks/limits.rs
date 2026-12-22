use super::{
    CallbackToken, DEFAULT_MAX_DISPATCH, HostHandle, MAX_CALLBACKS, MAX_PENDING_CALLBACKS,
    SemanticEvent, ValueError, fmt,
};

/// A callback invoked by the frontend owner for one semantic event.
pub type EventCallback = Box<dyn FnMut(&SemanticEvent) + 'static>;

/// Limits applied before callback or event state is admitted.
#[expect(
    clippy::struct_field_names,
    reason = "the max_ prefix names the bound that each error reports"
)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CallbackLimits {
    pub(super) max_callbacks: usize,
    pub(super) max_pending: usize,
    pub(super) max_per_dispatch: usize,
}

impl CallbackLimits {
    /// Construct callback limits.
    #[must_use]
    pub const fn new(max_callbacks: usize, max_pending: usize, max_per_dispatch: usize) -> Self {
        Self { max_callbacks, max_pending, max_per_dispatch }
    }

    pub(super) fn validate(self) -> Result<Self, CallbackRegistryError> {
        if self.max_callbacks == 0 || self.max_callbacks > MAX_CALLBACKS {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_callbacks",
                value: self.max_callbacks,
                maximum: MAX_CALLBACKS,
            });
        }
        if self.max_pending == 0 || self.max_pending > MAX_PENDING_CALLBACKS {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_pending",
                value: self.max_pending,
                maximum: MAX_PENDING_CALLBACKS,
            });
        }
        if self.max_per_dispatch == 0 || self.max_per_dispatch > MAX_PENDING_CALLBACKS {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_per_dispatch",
                value: self.max_per_dispatch,
                maximum: MAX_PENDING_CALLBACKS,
            });
        }
        if self.max_per_dispatch > self.max_pending {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_per_dispatch",
                value: self.max_per_dispatch,
                maximum: self.max_pending,
            });
        }
        Ok(self)
    }
}

impl Default for CallbackLimits {
    fn default() -> Self {
        Self::new(MAX_CALLBACKS, MAX_PENDING_CALLBACKS, DEFAULT_MAX_DISPATCH)
    }
}

/// Errors raised by callback registration or owner-thread dispatch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum CallbackRegistryError {
    /// A dispatch turn attempted to start while another turn is active.
    Reentrant,
    /// A requested token is already registered.
    DuplicateToken(CallbackToken),
    /// A token does not identify a live callback.
    StaleToken(CallbackToken),
    /// A callback was registered for a different generation-checked target.
    ForeignTarget {
        /// The target the callback was registered for.
        expected: HostHandle,
        /// The target the event names, if any.
        actual: Option<HostHandle>,
    },
    /// A callback panicked while the owner was invoking it.
    CallbackPanicked,
    /// A second callback attempted to claim one exact retained target.
    TargetAlreadyRegistered(HostHandle),
    /// The callback registry bound was reached.
    CallbackLimitExceeded {
        /// The callback limit.
        maximum: usize,
    },
    /// The pending event bound was reached.
    PendingLimitExceeded {
        /// The pending-event limit.
        maximum: usize,
    },
    /// The internal registration-generation space is exhausted.
    RegistrationExhausted,
    /// A requested limit is outside the supported bound.
    InvalidLimit {
        /// The limit that was set.
        name: &'static str,
        /// The rejected value.
        value: usize,
        /// The largest supported value.
        maximum: usize,
    },
    /// The caller supplied an invalid authoring value.
    InvalidInput(&'static str),
}

impl CallbackRegistryError {
    /// Return a stable category for the error.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Reentrant => "frontend.callback.reentrant",
            Self::DuplicateToken(_) => "frontend.callback.duplicate_token",
            Self::StaleToken(_) => "frontend.callback.stale_token",
            Self::ForeignTarget { .. } => "frontend.callback.foreign_target",
            Self::CallbackPanicked => "frontend.callback.panicked",
            Self::TargetAlreadyRegistered(_) => "frontend.callback.duplicate_target",
            Self::CallbackLimitExceeded { .. } => "frontend.callback.limit",
            Self::PendingLimitExceeded { .. } => "frontend.callback.pending_limit",
            Self::RegistrationExhausted => "frontend.callback.registration_exhausted",
            Self::InvalidLimit { .. } => "frontend.callback.invalid_limit",
            Self::InvalidInput(_) => "frontend.callback.invalid_input",
        }
    }
}

impl fmt::Display for CallbackRegistryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Reentrant => f.write_str("callback dispatch is already active"),
            Self::DuplicateToken(token) => {
                write!(f, "callback token {} is already registered", token.get())
            }
            Self::StaleToken(token) => {
                write!(f, "callback token {} is stale or unknown", token.get())
            }
            Self::ForeignTarget { expected, actual } => {
                write!(f, "callback target {expected} does not match event target {actual:?}")
            }
            Self::CallbackPanicked => f.write_str("semantic callback panicked"),
            Self::TargetAlreadyRegistered(target) => {
                write!(f, "callback target {target} is already registered")
            }
            Self::CallbackLimitExceeded { maximum } => {
                write!(f, "callback registry limit {maximum} was exceeded")
            }
            Self::PendingLimitExceeded { maximum } => {
                write!(f, "pending callback limit {maximum} was exceeded")
            }
            Self::RegistrationExhausted => f.write_str("callback registration space is exhausted"),
            Self::InvalidLimit { name, value, maximum } => {
                write!(f, "{name} value {value} must be between 1 and {maximum}")
            }
            Self::InvalidInput(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for CallbackRegistryError {}

impl From<ValueError> for CallbackRegistryError {
    fn from(_: ValueError) -> Self {
        Self::InvalidInput("callback token must be a non-zero protocol identifier")
    }
}
