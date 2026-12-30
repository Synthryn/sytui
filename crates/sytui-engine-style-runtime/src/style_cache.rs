#[cfg(feature = "unsent-mutations")]
mod keys;
#[cfg(feature = "unsent-mutations")]
mod lookup;
mod model;
#[cfg(feature = "unsent-mutations")]
mod storage;
#[cfg(feature = "unsent-mutations")]
mod validation;

#[cfg(test)]
mod rich_tests;
#[cfg(test)]
#[path = "style_cache/tests.rs"]
mod tests;

#[cfg(feature = "unsent-mutations")]
pub use lookup::StyleCache;
#[cfg(feature = "unsent-mutations")]
pub use lookup::rich::captured_compile_count_for_test;
pub use model::{
    DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCacheContext, StyleCacheError,
    StyleCacheErrorKind, StyleCacheNodeIdentity, StyleCacheStats,
};
#[cfg(feature = "unsent-mutations")]
pub use validation::activate_prefix;
