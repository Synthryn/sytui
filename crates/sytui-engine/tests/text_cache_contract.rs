use sytui_engine::{
    CJK_WIDE_UNICODE_PROFILE, TextCache, TextRun, TextStyle, default_unicode_profile,
};

#[test]
fn public_cache_keeps_profiled_widths_separate() {
    let mut cache = TextCache::new(8, 16 * 1024).expect("cache");
    assert_eq!(cache.width("·".as_bytes(), default_unicode_profile()).expect("narrow"), 1);
    assert_eq!(cache.width("·".as_bytes(), CJK_WIDE_UNICODE_PROFILE).expect("wide"), 2);
    assert_eq!(cache.stats().entries, 4);
}

#[test]
fn public_run_cache_reuses_materialized_atoms_and_can_invalidate() {
    let mut cache = TextCache::default();
    let profile = default_unicode_profile();
    let runs = [TextRun::new("界", TextStyle::new(9)).expect("run")];
    let first = cache.runs(&runs, profile).expect("first");
    let second = cache.runs(&runs, profile).expect("second");
    assert_eq!(first, second);
    assert!(cache.stats().hits >= 1);
    cache.invalidate_profile(profile);
    assert_eq!(cache.stats().entries, 0);
}
