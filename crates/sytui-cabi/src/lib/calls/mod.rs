mod cell_frame;
mod drain;
mod lifecycle;
mod session;
mod snapshot;

pub use cell_frame::{sytui_session_drain_cell_frame, sytui_session_submit_cell_frame};
pub use drain::{
    sytui_error_clear, sytui_event_drain_release, sytui_output_release, sytui_session_drain_events,
    sytui_session_drain_output, sytui_snapshot_release, sytui_status_message_bytes,
};
pub use lifecycle::{
    sytui_abi_negotiate, sytui_abi_version, sytui_runtime_create, sytui_runtime_open_session,
    sytui_runtime_open_session_with_size, sytui_runtime_release, sytui_session_close,
    sytui_session_id, sytui_session_release, sytui_status_message,
};
pub use session::{
    sytui_session_dispatch_focus, sytui_session_dispatch_key, sytui_session_snapshot,
    sytui_session_submit,
};

pub(crate) use snapshot::{authority_snapshot, dispatch_focus, dispatch_key, snapshot_bytes};
