# SyTUI C ABI

This crate exposes the smallest embeddable C boundary over the synchronous
retained runtime. Include `include/sytui_cabi.h` and link the `sytui-cabi`
`cdylib` or `staticlib` artifact.

The caller owns runtime and session pointer slots and releases them with the
matching `*_release` function. Submitted mutation bytes are borrowed for the
call. Event arrays and output bytes returned by drain calls, and snapshots, are
Rust-owned and read-only; do not modify the pointer or length fields in their
descriptors before calling the matching release function. Release
functions clear their descriptors, which may then be reused, and are idempotent
for a null slot.

The caller must negotiate `SytuiVersion` with `sytui_runtime_create` before
using a runtime. The current 0.x range is `0.3` through `0.5`; `0.0` through
`0.2`, future minors, and other majors are rejected. Because this is a 0.x
contract, minor revisions may intentionally retire incompatible historical
wire contracts; callers must negotiate rather than assume minor compatibility.
The runtime-created session ID is returned by `sytui_session_id` for encoding
protocol handles.
Batch, snapshot, and external cell-frame lengths are capped at their matching
`SYTUI_MAX_*_BYTES` constant.

`sytui_session_snapshot` returns the latest Rust-owned retained scene, focus,
semantic, input, and dispatcher-event observables as bounded UTF-8 JSON.
`sytui_session_dispatch_key` routes one key through the Rust semantic
dispatcher before returning the same snapshot. Snapshot bytes are borrowed by
the caller only for the duration of their use and must be released with
`sytui_snapshot_release`.
`sytui_session_dispatch_focus` routes one generation-scoped focus or blur
transition through the same dispatcher; focus targets must be live, enabled,
semantic focusable nodes.

`sytui_session_submit_cell_frame` accepts one complete `SYTC` panel snapshot
with an exact pinned Unicode profile hash and queues it without interpreting
tcell widgets or applying native scene styles. `sytui_session_drain_cell_frame`
returns queued snapshots in order as Rust-owned byte buffers. Both operations
use one coarse borrowed/owned buffer and never retain caller pointers.

The ABI uses only fixed-width integer fields and explicit byte lengths. Every
exported operation returns a status and catches Rust panics before returning to
C; no callback or per-node operation crosses this boundary.
