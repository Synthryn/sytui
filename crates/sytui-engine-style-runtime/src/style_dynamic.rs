//! Bounded runtime compilation for complete dynamic utility class strings.
//!
//! Dynamic input is intentionally kept at the same source boundary as build
//! extracted classes.  The canonical tokenizer owns class-list whitespace,
//! tokenization, typed value admission, theme resolution, and reuse.

use crate::{
    StyleCache, StyleCacheContext, StyleCacheError, StyleCacheStats, StyleCatalog,
    StyleParameterBatch, StyleParameterInvalidation, StyleProgram, StyleProgramId, StyleTheme,
};

/// Runtime façade for complete dynamic utility class strings.
#[derive(Clone, Debug)]
pub struct StyleDynamicClassCompiler<'catalog> {
    cache: StyleCache<'catalog>,
}

impl<'catalog> StyleDynamicClassCompiler<'catalog> {
    /// Construct a runtime compiler with the canonical style-cache bounds.
    #[must_use]
    pub fn new(catalog: &'catalog StyleCatalog) -> Self {
        Self { cache: StyleCache::new(catalog) }
    }

    /// Construct a runtime compiler with explicit style-cache bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when either cache budget is zero.
    pub fn with_limits(
        catalog: &'catalog StyleCatalog,
        max_entries: usize,
        max_weight: usize,
    ) -> Result<Self, StyleCacheError> {
        Ok(Self { cache: StyleCache::with_limits(catalog, max_entries, max_weight)? })
    }

    /// Return the canonical catalog used by this compiler.
    #[must_use]
    pub const fn catalog(&self) -> &'catalog StyleCatalog {
        self.cache.catalog()
    }

    /// Return the style cache used for runtime programs.
    #[must_use]
    pub const fn cache(&self) -> &StyleCache<'catalog> {
        &self.cache
    }

    /// Return mutable access to the style cache for targeted invalidation.
    pub const fn cache_mut(&mut self) -> &mut StyleCache<'catalog> {
        &mut self.cache
    }

    /// Return cache counters and current bounded residency.
    #[must_use]
    pub fn stats(&self) -> StyleCacheStats {
        self.cache.stats()
    }

    /// Update a resident program without parsing or recompiling its source.
    ///
    /// # Errors
    ///
    /// Returns an error when the program is no longer resident or a parameter
    /// update violates its declaration.
    pub fn update_program_parameters(
        &mut self,
        program: StyleProgramId,
        batch: &StyleParameterBatch,
    ) -> Result<StyleParameterInvalidation, StyleCacheError> {
        self.cache.update_program_parameters(program, batch)
    }

    /// Compile one complete dynamic class string through the canonical parser,
    /// typed compiler, theme resolver, and style-program cache.
    ///
    /// Class-list whitespace is handled by the canonical tokenizer while the
    /// original source remains attached to every declaration, slot, and typed
    /// diagnostic. Environment variants are inactive until matching evidence
    /// is supplied through `context`; local, responsive, and container
    /// variants belong to their dedicated runtime boundaries. Fragment
    /// construction is not represented by this API; callers must provide one
    /// complete class-list string.
    ///
    /// # Errors
    ///
    /// Returns the existing tokenizer or typed compiler diagnostics when the
    /// source is malformed, outside a bound, or unsupported.
    pub fn compile(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.cache.program(source, theme, context)
    }

    /// # Errors
    ///
    /// Returns [`StyleCacheError`] when the input or the current state is rejected.
    pub fn compile_with_rich_budget(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.cache.program_with_rich_budget(source, theme, context, budget)
    }

    /// Compile with winner capture, bypassing the program cache entirely.
    ///
    /// # Errors
    ///
    /// Returns [`StyleCacheError`] when the input or the current state is rejected.
    pub fn compile_captured(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.cache.captured_program(source, theme, context)
    }

    /// # Errors
    ///
    /// Returns [`StyleCacheError`] when the input or the current state is rejected.
    pub fn compile_captured_with_rich_budget(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.cache.captured_program_with_rich_budget(source, theme, context, budget)
    }

    /// Alias for [`Self::compile`] using the source-oriented compiler naming
    /// used by the other style boundaries.
    ///
    /// # Errors
    ///
    /// Returns the existing tokenizer or typed compiler diagnostics when the
    /// source is malformed, outside a bound, or unsupported.
    pub fn compile_source(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.compile(source, theme, context)
    }

    /// Remove retained programs and parser residency.
    pub fn clear(&mut self) {
        self.cache.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        LayoutLength, LayoutViewport, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS, PaintColor,
        StyleCacheErrorKind, StyleCapabilityEvidence, StyleCapabilityTier, StyleColorDepth,
        StyleEnvironment, StyleLocalStateKey, StyleMotionEvidence, StyleMotionPreference,
        StyleRouteEvidence, StyleRouteKind, StyleThemeDiagnosticCode, StyleToken, StyleValue,
        UtilityParseErrorKind,
    };

    fn catalog() -> &'static StyleCatalog {
        crate::canonical_style_catalog().expect("canonical catalog")
    }

    fn theme() -> StyleTheme {
        StyleTheme::from_tokens([
            StyleToken::named("panel", StyleValue::Length(LayoutLength::Fixed(4)))
                .expect("panel token"),
            StyleToken::named("accent", StyleValue::Color(PaintColor::rgb(1, 2, 3)))
                .expect("accent token"),
        ])
        .expect("theme")
    }

    fn environment(
        tier: StyleCapabilityTier,
        motion: StyleMotionPreference,
        generation: u64,
    ) -> StyleEnvironment {
        StyleEnvironment::for_generation(
            generation,
            StyleCapabilityEvidence::new(tier, generation)
                .with_color_depth(StyleColorDepth::TrueColor),
            StyleRouteEvidence::new(StyleRouteKind::Local, generation),
            StyleMotionEvidence::new(motion, generation),
        )
    }

    #[test]
    fn runtime_matches_build_program_with_original_source() {
        let theme = theme();
        let expected = crate::compile_style_program_source(
            catalog(),
            &theme,
            "  w-[theme(panel)]\tbg-[accent]\n p-2  ",
        )
        .expect("build program");
        let actual = StyleDynamicClassCompiler::new(catalog())
            .compile("  w-[theme(panel)]\tbg-[accent]\n p-2  ", &theme, StyleCacheContext::new())
            .expect("runtime program");
        assert_eq!(actual, expected);
    }

    #[test]
    fn repeated_source_reuses_program_and_parse() {
        let theme = theme();
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        compiler
            .compile("  p-1   bg-[accent] ", &theme, StyleCacheContext::new())
            .expect("first program");
        let first = compiler.stats();
        compiler
            .compile("  p-1   bg-[accent] ", &theme, StyleCacheContext::new())
            .expect("second program");
        let second = compiler.stats();
        assert_eq!(second.parses, first.parses);
        assert_eq!(second.hits, first.hits + 1);
    }

    #[test]
    fn equivalent_spacing_recurrence_stays_bounded_without_side_cache() {
        let theme = theme();
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        compiler
            .compile("p-1\tbg-[accent]", &theme, StyleCacheContext::new())
            .expect("first program");
        let first = compiler.stats();
        compiler
            .compile(" p-1  bg-[accent] ", &theme, StyleCacheContext::new())
            .expect("equivalent program");
        let second = compiler.stats();
        assert_eq!(second.parses, first.parses + 1);
        assert_eq!(second.entries, first.entries + 1);
        compiler
            .compile("p-1\tbg-[accent]", &theme, StyleCacheContext::new())
            .expect("first recurrence");
        let third = compiler.stats();
        assert_eq!(third.parses, second.parses);
        assert_eq!(third.hits, second.hits + 1);
    }

    #[test]
    fn theme_generation_recomputes_dependent_program() {
        let mut theme = theme();
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        let first = compiler
            .compile("bg-[accent]", &theme, StyleCacheContext::new())
            .expect("first program");
        theme
            .set_named_token("accent", StyleValue::Color(PaintColor::rgb(7, 8, 9)))
            .expect("accent update");
        let second = compiler
            .compile("bg-[accent]", &theme, StyleCacheContext::new())
            .expect("updated program");
        assert_ne!(first.theme_generation(), second.theme_generation());
        assert_eq!(second.theme_generation(), theme.generation());
        assert_eq!(compiler.stats().misses, 2);
    }

    #[test]
    fn malformed_oversized_and_unsupported_sources_keep_stable_errors() {
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        let theme = theme();
        let malformed = compiler
            .compile("bg-[x", &theme, StyleCacheContext::new())
            .expect_err("malformed source");
        assert_eq!(malformed.kind(), StyleCacheErrorKind::Tokenizer);
        assert_eq!(
            malformed,
            StyleCacheError::Tokenizer(
                crate::StyleUtilityParser::new().tokenize("bg-[x").expect_err("tokenizer")
            )
        );

        let too_long = "p-1".repeat(MAX_CLASS_NAME_LENGTH);
        let oversized = compiler
            .compile(&too_long, &theme, StyleCacheContext::new())
            .expect_err("oversized source");
        assert_eq!(oversized.kind(), StyleCacheErrorKind::Tokenizer);
        assert!(matches!(
            oversized,
            StyleCacheError::Tokenizer(error)
                if error.kind() == UtilityParseErrorKind::SourceTooLong
        ));

        let too_many = (0..=MAX_CLASS_NAME_TOKENS).map(|_| "p-1").collect::<Vec<_>>().join(" ");
        let limited =
            compiler.compile(&too_many, &theme, StyleCacheContext::new()).expect_err("token limit");
        assert!(matches!(
            limited,
            StyleCacheError::Tokenizer(error)
                if error.kind() == UtilityParseErrorKind::TooManyTokens
        ));

        let unsupported = compiler
            .compile("not-a-utility", &theme, StyleCacheContext::new())
            .expect_err("unsupported source");
        assert!(matches!(
            unsupported,
            StyleCacheError::Compiler(error)
                if error.kind() == crate::StyleValueCompileErrorKind::UnknownUtility
        ));
    }

    #[test]
    fn environment_variants_are_inactive_without_evidence_and_active_with_evidence() {
        let theme = theme();
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        let inactive = compiler
            .compile("motion-reduce:bg-red", &theme, StyleCacheContext::new())
            .expect("unknown environment is a valid inactive variant");
        assert!(inactive.is_empty());

        let active = compiler
            .compile(
                "motion-reduce:bg-red",
                &theme,
                StyleCacheContext::new().with_environment(environment(
                    StyleCapabilityTier::Cell,
                    StyleMotionPreference::Reduced,
                    1,
                )),
            )
            .expect("reduced-motion evidence activates the variant");
        assert_eq!(active.len(), 1);

        let inactive_capability = compiler
            .compile(
                "media:bg-red",
                &theme,
                StyleCacheContext::new().with_environment(environment(
                    StyleCapabilityTier::Cell,
                    StyleMotionPreference::Standard,
                    2,
                )),
            )
            .expect("cell evidence keeps media inactive");
        assert!(inactive_capability.is_empty());

        let active_capability = compiler
            .compile(
                "media:bg-red",
                &theme,
                StyleCacheContext::new().with_environment(environment(
                    StyleCapabilityTier::Media,
                    StyleMotionPreference::Standard,
                    3,
                )),
            )
            .expect("media evidence activates the variant");
        assert_eq!(active_capability.len(), 1);
    }

    #[test]
    fn generic_compiler_keeps_responsive_variants_inactive_without_viewport() {
        let program = StyleDynamicClassCompiler::new(catalog())
            .compile("sm:bg-red", &theme(), StyleCacheContext::new())
            .expect("responsive variants remain inactive without viewport evidence");
        assert!(program.is_empty());
    }

    #[test]
    fn responsive_and_local_variants_use_their_evaluator_evidence() {
        let theme = theme();
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        let wide = compiler
            .compile(
                "sm:bg-red",
                &theme,
                StyleCacheContext::new()
                    .with_viewport(LayoutViewport { columns: 800, rows: 24 }, 1),
            )
            .expect("responsive viewport evidence");
        assert_eq!(wide.len(), 1);

        let focused = compiler
            .compile(
                "focus:bg-red",
                &theme,
                StyleCacheContext::new().with_local_variant_state(StyleLocalStateKey::Focus, true),
            )
            .expect("local focus evidence");
        assert_eq!(focused.len(), 1);
        let color =
            catalog().get_by_name(crate::STYLE_CORE_NAMESPACE, "color").expect("color").id();
        assert!(focused.value(color).is_some());

        let zero_max = compiler
            .compile(
                "max-0:text-red",
                &theme,
                StyleCacheContext::new().with_viewport(LayoutViewport { columns: 1, rows: 24 }, 1),
            )
            .expect("zero max breakpoint remains a valid inactive variant");
        assert!(zero_max.is_empty());
    }

    #[test]
    fn original_whitespace_is_retained_in_errors_declarations_and_slots() {
        let theme = theme();
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        let malformed = compiler
            .compile("  bg-[x", &theme, StyleCacheContext::new())
            .expect_err("malformed source");
        assert!(matches!(&malformed, StyleCacheError::Tokenizer(_)));
        let StyleCacheError::Tokenizer(error) = malformed else {
            return;
        };
        assert_eq!(error.span(), crate::ByteSpan::new(5, 7).expect("span"));

        let program = compiler
            .compile("  p-1   bg-(--accent)", &theme, StyleCacheContext::new())
            .expect("program");
        // `p-1` is the padding shorthand plus its four longhands; all keep the token span.
        let padding = crate::ByteSpan::new(2, 5).expect("declaration span");
        assert_eq!(program.declarations().len(), 6);
        for declaration in &program.declarations()[..5] {
            assert_eq!(declaration.source_span(), padding);
        }
        assert_eq!(
            program.declarations()[5].source_span(),
            crate::ByteSpan::new(8, 21).expect("slot span")
        );
        assert_eq!(program.slots()[0].source(), crate::ByteSpan::new(8, 21).expect("slot source"));

        let build = crate::compile_style_program_source(catalog(), &theme, "  p-1   bg-(--accent)")
            .expect("build program");
        assert_eq!(program, build);
    }

    #[test]
    fn tiny_cache_budget_is_rejected_or_kept_out_of_residency() {
        let error =
            StyleDynamicClassCompiler::with_limits(catalog(), 0, 1).expect_err("zero entry budget");
        assert_eq!(error.kind(), StyleCacheErrorKind::InvalidBudget);

        let theme = theme();
        let mut compiler =
            StyleDynamicClassCompiler::with_limits(catalog(), 1, 1).expect("positive tiny budget");
        compiler.compile("p-1", &theme, StyleCacheContext::new()).expect("uncached program");
        let stats = compiler.stats();
        assert_eq!(stats.entries, 0);
        assert!(stats.rejected > 0);
    }

    #[test]
    fn theme_diagnostics_are_retained_by_runtime_program() {
        let mut compiler = StyleDynamicClassCompiler::new(catalog());
        let program = compiler
            .compile("bg-(--missing)", &StyleTheme::new(), StyleCacheContext::new())
            .expect("fallback program");
        assert_eq!(program.diagnostics()[0].code(), StyleThemeDiagnosticCode::Unresolved);
    }
}
