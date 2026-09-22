use std::{
    mem::MaybeUninit,
    panic::{AssertUnwindSafe, catch_unwind},
};

use sytui_engine::RuntimeError;

use crate::{
    SYTUI_STATUS_ALLOCATION_FAILED, SYTUI_STATUS_INCOMPATIBLE_VERSION, SYTUI_STATUS_INTERNAL_ERROR,
    SYTUI_STATUS_INVALID_ARGUMENT, SYTUI_STATUS_INVALID_BUFFER, SYTUI_STATUS_INVALID_HANDLE,
    SYTUI_STATUS_OK, SYTUI_STATUS_PANIC, SYTUI_STATUS_PROTOCOL_ERROR, SYTUI_STATUS_QUEUE_FULL,
    SYTUI_STATUS_RUNTIME_ERROR, SytuiError, SytuiStatus,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Failure {
    pub(crate) status: SytuiStatus,
    pub(crate) detail: u64,
    pub(crate) expected: u64,
    pub(crate) actual: u64,
}

impl Failure {
    pub(crate) const fn new(status: SytuiStatus) -> Self {
        Self { status, detail: 0, expected: 0, actual: 0 }
    }

    pub(crate) const fn with_values(status: SytuiStatus, expected: u64, actual: u64) -> Self {
        Self { status, detail: 0, expected, actual }
    }
}

/// Run one ABI operation, clearing and populating its optional error slot.
pub(crate) fn ffi<F>(mut error: Option<&mut MaybeUninit<SytuiError>>, operation: F) -> SytuiStatus
where
    F: FnOnce() -> Result<(), Failure>,
{
    if let Some(error) = error.as_deref_mut() {
        clear_error(error);
    }
    match catch_unwind(AssertUnwindSafe(operation)) {
        Ok(Ok(())) => SYTUI_STATUS_OK,
        Ok(Err(failure)) => {
            if let Some(error) = error {
                write_error(error, failure);
            }
            failure.status
        }
        Err(_) => {
            let failure = Failure::new(SYTUI_STATUS_PANIC);
            if let Some(error) = error {
                write_error(error, failure);
            }
            failure.status
        }
    }
}

/// Clear a C error slot.
pub(crate) fn clear_error(error: &mut MaybeUninit<SytuiError>) {
    error.write(SytuiError::default());
}

/// Write a failure to a C error slot.
pub(crate) fn write_error(error: &mut MaybeUninit<SytuiError>, failure: Failure) {
    error.write(SytuiError {
        code: failure.status,
        reserved: 0,
        detail: failure.detail,
        expected: failure.expected,
        actual: failure.actual,
    });
}

pub(crate) fn map_runtime_error(error: &RuntimeError) -> Failure {
    match error {
        RuntimeError::InvalidDomain(_) | RuntimeError::InvalidSession(_) => {
            Failure::new(SYTUI_STATUS_INVALID_HANDLE)
        }
        RuntimeError::ForeignSession { .. } => Failure::new(SYTUI_STATUS_INVALID_HANDLE),
        RuntimeError::IdentifierExhausted(_) => Failure::new(SYTUI_STATUS_ALLOCATION_FAILED),
        RuntimeError::Protocol(_) => Failure::new(SYTUI_STATUS_PROTOCOL_ERROR),
        RuntimeError::Engine(_) | RuntimeError::Frame(_) | RuntimeError::Layout(_) => {
            Failure::new(SYTUI_STATUS_RUNTIME_ERROR)
        }
        RuntimeError::EventQueueFull { maximum } => {
            Failure::with_values(SYTUI_STATUS_QUEUE_FULL, *maximum as u64, *maximum as u64)
        }
        RuntimeError::OutputQueueFull { actual, maximum } => {
            Failure::with_values(SYTUI_STATUS_QUEUE_FULL, *maximum as u64, *actual as u64)
        }
        RuntimeError::InvalidInput(_) => Failure::new(SYTUI_STATUS_INVALID_ARGUMENT),
    }
}

pub(crate) fn status_text(status: SytuiStatus) -> &'static [u8] {
    match status {
        SYTUI_STATUS_OK => b"ok\0",
        SYTUI_STATUS_INVALID_ARGUMENT => b"invalid argument\0",
        SYTUI_STATUS_INVALID_HANDLE => b"invalid handle\0",
        SYTUI_STATUS_INCOMPATIBLE_VERSION => b"incompatible version\0",
        SYTUI_STATUS_INVALID_BUFFER => b"invalid buffer\0",
        SYTUI_STATUS_PROTOCOL_ERROR => b"protocol error\0",
        SYTUI_STATUS_RUNTIME_ERROR => b"runtime error\0",
        SYTUI_STATUS_QUEUE_FULL => b"queue full\0",
        SYTUI_STATUS_ALLOCATION_FAILED => b"allocation failed\0",
        SYTUI_STATUS_INTERNAL_ERROR => b"internal error\0",
        SYTUI_STATUS_PANIC => b"panic contained\0",
        _ => b"unknown status\0",
    }
}
