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
pub use lookup::rich::captured_compile_count_for_test;
pub use model::{
    DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCacheContext, StyleCacheError,
    StyleCacheErrorKind, StyleCacheNodeIdentity, StyleCacheStats,
};
pub use validation::activate_prefix;
