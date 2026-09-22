mod admission;
mod commit;
mod orchestration;
mod output;
mod state;
mod validation;

pub(super) use admission::assemble_input;
pub(super) use commit::apply_pending_commit;
#[cfg(test)]
pub(super) use commit::{committed_focus, style_cache_color_depth};
pub(super) use orchestration::{WakeHandlerAbortError, abort_wake_handler};
#[cfg(test)]
pub(super) use output::{ansi_color_depth, effective_color_depth};
pub(super) use validation::{
    ensure_hit_witness, native_geometry_handle, native_rounded_mask, same_geometry_target,
};
