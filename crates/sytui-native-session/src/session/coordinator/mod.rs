mod admission;
mod commit;
#[cfg(test)]
mod drawn_reveal_tests;
mod geometry;
mod motion;
#[cfg(test)]
mod moved_hits_tests;
mod orchestration;
mod output;
#[cfg(test)]
mod outside_hits_tests;
#[cfg(test)]
mod patched_hits_tests;
mod picture_limit;
#[cfg(test)]
mod pixel_box_tests;
mod reveal;
#[cfg(test)]
mod scale_tests;
mod scroll;
#[cfg(test)]
mod scrolled_pixels_tests;
#[cfg(test)]
mod shown_hits_tests;
mod state;
mod validation;

pub(super) use admission::assemble_input;
#[cfg(test)]
pub(super) use commit::committed_focus;
#[cfg(all(test, feature = "napi"))]
pub(super) use commit::style_cache_color_depth;
pub(super) use commit::{apply_pending_commit, commit_frame_for, take_route};
pub(super) use geometry::PreviousReceipt;
#[cfg(any(feature = "napi", test))]
pub(super) use orchestration::{WakeHandlerReleaseError, release_wake_handler};
pub(crate) use output::FrameEncoding;
#[cfg(all(test, feature = "napi"))]
pub(super) use output::{ansi_color_depth, effective_color_depth};
pub(super) use output::{cursor_admission_waits_for_proof, frame_options};
pub(super) use reveal::solve_layout;
pub(super) use validation::{
    ensure_hit_witness, native_geometry_handle, native_rounded_mask, same_geometry_target,
};
