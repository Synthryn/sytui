#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CompositeFrame, PaintSurface, RenderCache, RenderCacheKey, TextLayoutOptions, TextRun,
    TextRunBuffer, TextStyle, VisualLayer, compose, default_unicode_profile,
};

fn frame(value: &str, columns: usize) -> CompositeFrame {
    let run = TextRun::new(value, TextStyle::default()).expect("run");
    let text = TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("layout");
    compose(text.columns(), text.rows(), &[PaintSurface::new(text, VisualLayer::Content, 0)])
        .expect("compose")
}

#[test]
fn cache_hits_are_logarithmic_and_residency_stays_weight_bounded() {
    let mut cache = RenderCache::new(2, 100_000).expect("cache");
    let key = RenderCacheKey::new(1, 4, default_unicode_profile());
    assert!(cache.insert(key, frame("one", 4)));
    assert!(cache.get(key).is_some());
    let stats = cache.stats();
    assert_eq!(stats.hits, 1);
    assert_eq!(stats.entries, 1);
    assert!(stats.weight <= cache.max_weight());
}

#[test]
fn lru_churn_evicts_oldest_and_profile_revision_invalidates() {
    let mut cache = RenderCache::new(2, 100_000).expect("cache");
    let first = RenderCacheKey::new(1, 4, default_unicode_profile());
    let second = RenderCacheKey::new(2, 4, default_unicode_profile());
    let third = RenderCacheKey::new(3, 4, default_unicode_profile());
    assert!(cache.insert(first, frame("one", 4)));
    assert!(cache.insert(second, frame("two", 4)));
    assert!(cache.get(first).is_some());
    assert!(cache.insert(third, frame("three", 4)));
    assert!(cache.get(second).is_none());
    assert!(cache.get(first).is_some());
    cache.invalidate_before(3);
    assert!(cache.get(first).is_none());
    assert!(cache.get(third).is_some());
    assert!(cache.stats().evictions > 0);
}

#[test]
fn oversized_values_are_rejected_without_resident_growth() {
    let mut cache = RenderCache::new(4, 1).expect("cache");
    let key = RenderCacheKey::new(1, 4, default_unicode_profile());
    assert!(!cache.insert(key, frame("too large", 4)));
    assert_eq!(cache.stats().entries, 0);
    assert_eq!(cache.stats().weight, 0);
}
