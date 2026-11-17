use super::keys::ContextKey;
use super::storage::{CacheEntry, CompilationEntry};
use super::*;
use crate::{
    CompiledStyleDeclaration, EngineError, EngineResult, RichStyleBudget, StyleDependencySet,
    StylePropertyId, StyleTheme, StyleValue, StyleValueProvenance, UtilityInternId,
};

type TestResult = Result<(), Box<dyn std::error::Error>>;
struct Quota {
    held: usize,
    limit: usize,
}
impl RichStyleBudget for Quota {
    fn reserve(&mut self, additional: usize) -> EngineResult<()> {
        let next = self
            .held
            .checked_add(additional)
            .ok_or_else(|| EngineError::invalid_input("quota overflow"))?;
        if next > self.limit {
            return Err(EngineError::invalid_input("rich cache quota"));
        }
        self.held = next;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()> {
        self.held =
            self.held.checked_sub(bytes).ok_or_else(|| EngineError::internal("quota underflow"))?;
        Ok(())
    }
}
fn tree<Key, Value>() -> usize {
    1024 + 12 * core::mem::size_of::<(Key, Value)>()
}

#[test]
fn canonical_cache_eviction_and_hit_clones_preserve_exact_owner_charges() -> TestResult {
    let catalog = crate::canonical_style_catalog()?;
    let mut cache = StyleCache::with_limits(catalog, 1, 1_000_000)?;
    let theme = StyleTheme::new();
    let context = StyleCacheContext::new();
    let declaration = core::mem::size_of::<CompiledStyleDeclaration>();
    let program_bytes = declaration
        + 2 * (tree::<StylePropertyId, StyleValue>()
            + tree::<StylePropertyId, StyleValueProvenance>()
            + tree::<StylePropertyId, StyleDependencySet>());
    let cache_bytes = declaration
        + tree::<UtilityInternId, CompilationEntry>()
        + tree::<(u64, UtilityInternId), ()>()
        + program_bytes
        + tree::<(UtilityInternId, ContextKey), CacheEntry>()
        + tree::<(u64, UtilityInternId, ContextKey), ()>();
    let mut quota = Quota { held: 0, limit: 256 * 1024 };
    let first = cache.program_with_rich_budget(
        "[background-gradient:none]",
        &theme,
        context,
        &mut quota,
    )?;
    assert_eq!(first.declarations()[0].property().get(), 139);
    assert_eq!(quota.held, cache_bytes + program_bytes);
    drop(first);
    quota.release_after_drop(program_bytes)?;
    let second =
        cache.program_with_rich_budget("[box-shadow:none]", &theme, context, &mut quota)?;
    assert_eq!(second.declarations()[0].property().get(), 141);
    assert_eq!(quota.held, cache_bytes + program_bytes);
    assert_eq!(cache.stats().evictions, 2);
    drop(second);
    quota.release_after_drop(program_bytes)?;
    quota.limit = cache_bytes + program_bytes - 1;
    let refused = cache.program_with_rich_budget("[box-shadow:none]", &theme, context, &mut quota);
    assert!(matches!(refused, Err(StyleCacheError::Resource(_))));
    assert_eq!(quota.held, cache_bytes);
    assert_eq!(cache.stats().hits, 0);
    quota.limit += 1;
    let hit = cache.program_with_rich_budget("[box-shadow:none]", &theme, context, &mut quota)?;
    assert_eq!(hit.declarations()[0].property().get(), 141);
    assert_eq!(quota.held, cache_bytes + program_bytes);
    assert_eq!(cache.stats().hits, 1);
    drop(hit);
    quota.release_after_drop(program_bytes)?;
    cache.clear();
    quota.release_after_drop(cache_bytes)?;
    assert_eq!(quota.held, 0);
    Ok(())
}
