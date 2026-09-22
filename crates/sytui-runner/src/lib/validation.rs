use std::fmt;

use super::{RunnerConfig, RunnerConfigError, RunnerError};
use sytui_engine::RuntimeError;
use sytui_frontend::{DispatchError, MAX_PENDING_CALLBACKS, UiError};
use sytui_protocol::ProtocolError;
use sytui_terminal::{
    EventAssemblyError, InputParser, OpenError, RestoreError, SessionError, SignalError,
    TerminalAdapterError,
};

impl RunnerConfig {
    pub(super) fn validate(&self) -> Result<(), RunnerConfigError> {
        if self.input_buffer_bytes == 0 {
            return Err(RunnerConfigError::ZeroLimit { name: "input_buffer_bytes" });
        }
        if self.input_buffer_bytes > self.parser_limits.max_input_bytes {
            return Err(RunnerConfigError::InputBufferExceedsParser {
                bytes: self.input_buffer_bytes,
                maximum: self.parser_limits.max_input_bytes,
            });
        }
        if self.output_frames_per_step == 0 {
            return Err(RunnerConfigError::ZeroLimit { name: "output_frames_per_step" });
        }
        if self.event_drain_per_step == 0 {
            return Err(RunnerConfigError::ZeroLimit { name: "event_drain_per_step" });
        }
        if self.dispatch_per_step == 0 || self.dispatch_per_step > MAX_PENDING_CALLBACKS {
            return Err(RunnerConfigError::DispatchLimit {
                value: self.dispatch_per_step,
                maximum: MAX_PENDING_CALLBACKS,
            });
        }
        InputParser::with_limits(self.parser_limits)
            .map(|_| ())
            .map_err(RunnerConfigError::InvalidParserLimits)
    }
}

impl fmt::Display for RunnerConfigError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ZeroLimit { name } => write!(formatter, "runner limit {name} must be positive"),
            Self::InputBufferExceedsParser { bytes, maximum } => {
                write!(formatter, "runner input buffer {bytes} exceeds parser limit {maximum}")
            }
            Self::DispatchLimit { value, maximum } => {
                write!(formatter, "runner dispatch limit {value} exceeds frontend bound {maximum}")
            }
            Self::InvalidParserLimits(error) => {
                write!(formatter, "runner parser limits are invalid: {error}")
            }
        }
    }
}

impl std::error::Error for RunnerConfigError {}

impl fmt::Display for RunnerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Configuration(error) => error.fmt(formatter),
            Self::Open(error) => error.fmt(formatter),
            Self::Terminal(error) => error.fmt(formatter),
            Self::Restore(error) => error.fmt(formatter),
            Self::Runtime(error) => error.fmt(formatter),
            Self::Ui(error) => error.fmt(formatter),
            Self::Assembly(error) => error.fmt(formatter),
            Self::Dispatch(error) => error.fmt(formatter),
            Self::Protocol(error) => error.fmt(formatter),
            Self::Physical(error) => error.fmt(formatter),
            Self::Signal(error) => error.fmt(formatter),
            Self::Startup { error, restore } => {
                write!(formatter, "runner startup failed: {error}")?;
                if restore.is_some() {
                    formatter.write_str("; terminal restoration also failed")?;
                }
                Ok(())
            }
            Self::Continuation { error, restore } => {
                write!(
                    formatter,
                    "runner continuation failed: {error}; terminal rollback failed: {restore}"
                )
            }
            Self::EventSequenceExhausted => formatter.write_str("runner event sequence exhausted"),
            Self::InputRemainderTooLarge { bytes, maximum } => {
                write!(formatter, "runner input remainder is too large: {bytes} > {maximum}")
            }
            Self::Closed => formatter.write_str("runner is closed"),
        }
    }
}

impl std::error::Error for RunnerError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Configuration(error) => Some(error),
            Self::Open(error) => Some(error),
            Self::Terminal(error) => Some(error),
            Self::Restore(error) => Some(error),
            Self::Runtime(error) => Some(error),
            Self::Ui(error) => Some(error),
            Self::Assembly(error) => Some(error),
            Self::Dispatch(error) => Some(error),
            Self::Protocol(error) => Some(error),
            Self::Physical(error) => Some(error),
            Self::Signal(error) => Some(error),
            Self::Startup { error, .. } => Some(error),
            Self::Continuation { error, .. } => Some(error.as_ref()),
            Self::EventSequenceExhausted | Self::InputRemainderTooLarge { .. } | Self::Closed => {
                None
            }
        }
    }
}

impl From<RunnerConfigError> for RunnerError {
    fn from(error: RunnerConfigError) -> Self {
        Self::Configuration(error)
    }
}

impl From<OpenError> for RunnerError {
    fn from(error: OpenError) -> Self {
        Self::Open(error)
    }
}

impl From<SessionError> for RunnerError {
    fn from(error: SessionError) -> Self {
        Self::Terminal(error)
    }
}

impl From<RestoreError> for RunnerError {
    fn from(error: RestoreError) -> Self {
        Self::Restore(error)
    }
}

impl From<RuntimeError> for RunnerError {
    fn from(error: RuntimeError) -> Self {
        Self::Runtime(error)
    }
}

impl From<UiError> for RunnerError {
    fn from(error: UiError) -> Self {
        Self::Ui(error)
    }
}

impl From<EventAssemblyError> for RunnerError {
    fn from(error: EventAssemblyError) -> Self {
        Self::Assembly(error)
    }
}

impl From<DispatchError> for RunnerError {
    fn from(error: DispatchError) -> Self {
        Self::Dispatch(error)
    }
}

impl From<ProtocolError> for RunnerError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

impl From<TerminalAdapterError> for RunnerError {
    fn from(error: TerminalAdapterError) -> Self {
        Self::Physical(error)
    }
}

impl From<SignalError> for RunnerError {
    fn from(error: SignalError) -> Self {
        Self::Signal(error)
    }
}
