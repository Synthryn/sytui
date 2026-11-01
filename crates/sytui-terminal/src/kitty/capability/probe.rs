//! Bounded Kitty graphics capability query and reply handling.
//!
//! The query is deliberately smaller than a graphics upload.  A successful
//! reply proves only the exact raw/direct query sent here and static media;
//! it does not prove other encodings, compression, placement, or composition.

include!("probe_ids.rs");
include!("probe_engine.rs");
include!("static_probe.rs");

#[cfg(test)]
#[path = "probe_tests.rs"]
mod tests;
