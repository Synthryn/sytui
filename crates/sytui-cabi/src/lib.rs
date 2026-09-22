//! Narrow, panic-contained C ABI for the framework-neutral SyTUI runtime.
//!
//! The C boundary owns only opaque runtime/session allocations and drain
//! buffers. Scene semantics remain in [`sytui_engine`], and callers submit the
//! revisioned protocol bytes already used by the other native boundaries or a
//! complete bounded external cell-frame snapshot.
//!
//! # Pointer requirements
//!
//! Each unsafe export documents its pointer-specific requirements. In
//! addition, handles used by an operation must remain allocated until it
//! returns; the matching release call consumes the handle and must not race
//! another call using it. Input buffers must remain unchanged during a call and
//! must not overlap writable storage. Distinct writable arguments, including
//! output, error, and handle-slot storage, must not overlap each other or the
//! storage of any runtime/session handle passed to or consumed by the call.
//! While a call is active, callers must not modify its input bytes or access
//! its writable storage through another reference. Operations on the same live
//! session are internally synchronized and may run concurrently under these
//! storage rules.

#![allow(unsafe_code, reason = "Raw pointers are the required C ABI boundary.")]

#[path = "lib/calls/mod.rs"]
mod calls;
#[path = "lib/errors.rs"]
mod errors;
#[path = "lib/handles.rs"]
mod handles;
#[path = "lib/types.rs"]
mod types;
#[path = "lib/validation.rs"]
mod validation;

pub use calls::*;
pub use handles::{SytuiRuntime, SytuiSession};
pub use types::*;

#[cfg(test)]
macro_rules! assert_c_exports_reexported {
    ($(fn $symbol:ident),+ $(,)?) => {
        $(const _: () = { let _ = $symbol; };)+
    };
}

#[cfg(test)]
assert_c_exports_reexported!(
    fn sytui_abi_version,
    fn sytui_abi_negotiate,
    fn sytui_status_message,
    fn sytui_runtime_create,
    fn sytui_runtime_release,
    fn sytui_runtime_open_session,
    fn sytui_runtime_open_session_with_size,
    fn sytui_session_id,
    fn sytui_session_close,
    fn sytui_session_release,
    fn sytui_session_submit,
    fn sytui_session_snapshot,
    fn sytui_session_dispatch_key,
    fn sytui_session_dispatch_focus,
    fn sytui_session_submit_cell_frame,
    fn sytui_session_drain_cell_frame,
    fn sytui_session_drain_events,
    fn sytui_event_drain_release,
    fn sytui_session_drain_output,
    fn sytui_output_release,
    fn sytui_snapshot_release,
    fn sytui_error_clear,
    fn sytui_status_message_bytes,
);

pub(crate) use errors::{Failure, clear_error, ffi, map_runtime_error, status_text};
pub(crate) use handles::{
    DispatcherState, ObservationState, close_session, lock_runtime, runtime_ref, session_is_open,
    session_ref,
};
pub(crate) use validation::{
    check_version, checked_usize, input_bytes, output_slot, validate_cell_frame,
    validate_focus_target,
};

#[cfg(test)]
pub(crate) use handles::close_session_with;
#[cfg(test)]
pub(crate) use validation::{
    CELL_FRAME_HEADER_BYTES, CELL_FRAME_PROFILE_HASH_BYTES, CELL_FRAME_REVISION_MINOR,
};

#[cfg(test)]
#[path = "lib/tests/mod.rs"]
mod tests;
