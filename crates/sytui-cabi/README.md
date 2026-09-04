# SyTUI C ABI

This crate exposes the smallest embeddable C boundary over the synchronous
retained runtime. Include `include/sytui_cabi.h` and link the `sytui-cabi`
`cdylib` or `staticlib` artifact.

The caller owns runtime and session pointer slots and releases them with the
matching `*_release` function. Submitted mutation bytes are borrowed for the
call. Event arrays and output bytes returned by drain calls are Rust-owned and
must be released with their matching release function before their descriptor
is reused. Release functions clear their descriptors and are idempotent for a
null slot.

Drain descriptors must be zero-initialized before their first use; a non-empty
descriptor is rejected so a forgotten release cannot leak an allocation.

The caller must negotiate `SytuiVersion` with `sytui_runtime_create` before
using a runtime. The current 0.x range is exact `0.1`; `0.0`, future minors,
and other majors are rejected. The runtime-created session ID is returned by
`sytui_session_id` for encoding protocol handles. Batch lengths are capped at
`SYTUI_MAX_BATCH_BYTES`.

The ABI uses only fixed-width integer fields and explicit byte lengths. Every
exported operation returns a status and catches Rust panics before returning to
C; no callback or per-node operation crosses this boundary.
