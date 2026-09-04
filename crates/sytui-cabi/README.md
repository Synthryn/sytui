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

The ABI uses only fixed-width integer fields, explicit byte lengths, and a
major/minor handshake. Every exported operation returns a status and catches
Rust panics before returning to C; no callback or per-node operation crosses
this boundary.
