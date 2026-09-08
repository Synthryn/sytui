#[test]
#[expect(deprecated, reason = "exercise the deprecated public compatibility alias")]
fn cleanup_generation_compatibility_constant_keeps_public_full_namespace_value() {
    assert_eq!(sytui_engine::MAX_GRAPHICS_CLEANUP_GENERATION, u64::MAX);
    let token = sytui_engine::GraphicsCleanupToken::new(u64::MAX).expect("maximum token");
    assert_eq!(token.generation(), sytui_engine::MAX_GRAPHICS_CLEANUP_GENERATION);
}
