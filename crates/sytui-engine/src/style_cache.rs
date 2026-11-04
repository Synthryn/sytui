//! Bounded reuse for parsed utility lists and theme-resolved style programs.
//!
//! Parsing is owned by [`crate::StyleUtilityInterner`].  This cache only retains the
//! typed compilation and its computed [`crate::StyleProgram`]; context generations
//! and supplied environment evidence are part of the key only when a class
//! list actually names that context.
//! Theme tokens use the dependency set already recorded by `StyleProgram`, so
//! an unrelated theme mutation does not evict an otherwise reusable result.

mod keys;
mod lookup;
mod model;
mod storage;
mod validation;

#[cfg(test)]
mod rich_tests;
#[cfg(test)]
#[path = "style_cache/tests.rs"]
mod tests;

pub use lookup::StyleCache;
#[cfg(test)]
pub(crate) use lookup::rich::captured_compile_count_for_test;
pub use model::{
    DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCacheContext, StyleCacheError,
    StyleCacheErrorKind, StyleCacheGenerations, StyleCacheNodeIdentity, StyleCacheStats,
};
pub(crate) use validation::activate_prefix;
