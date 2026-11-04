use super::{
    CacheEntry, ContextKey, StyleCache, StyleCacheContext, StyleCacheError, StyleProgram,
    StyleTheme, UtilityInternId, style_weight,
};
use crate::rich_style_budget::{RichStyleMeasure, RichStyleScope, release_rich, reserve_rich};
use crate::style_value_residency::btree_entry_bytes;

#[cfg(test)]
std::thread_local! {
    static CAPTURED_COMPILES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Number of inspection-enabled compilations performed on this thread.
#[cfg(test)]
pub(crate) fn captured_compile_count_for_test() -> usize {
    CAPTURED_COMPILES.with(std::cell::Cell::get)
}

impl StyleCache<'_> {
    // The caller already owns the cache's resident reservation.
    pub(crate) fn program_with_rich_budget(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> Result<StyleProgram, StyleCacheError> {
        let owned = self.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?;
        let mut parent = Some(budget);
        let mut scope = RichStyleScope::with_existing(&mut parent, owned);
        let result = self.program_inner(source, theme, context, &mut Some(&mut scope));
        let returned = match &result {
            Ok(value) => value.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?,
            Err(_) => 0,
        };
        let retained = self
            .rich_style_bytes(RichStyleMeasure::Resident)
            .and_then(|bytes| bytes.checked_add(returned))
            .ok_or_else(overflow)?;
        scope.finish(retained).map_err(StyleCacheError::Resource)?;
        result
    }

    /// Compile one captured program without consulting or filling the program
    /// cache. The shared compilation cache is mode-agnostic and may be reused.
    pub(crate) fn captured_program(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.captured_program_inner(source, theme, context, &mut None)
    }

    // The caller already owns the cache's resident reservation.
    pub(crate) fn captured_program_with_rich_budget(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
        budget: &mut dyn crate::RichStyleBudget,
    ) -> Result<StyleProgram, StyleCacheError> {
        let owned = self.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?;
        let mut parent = Some(budget);
        let mut scope = RichStyleScope::with_existing(&mut parent, owned);
        let result = self.captured_program_inner(source, theme, context, &mut Some(&mut scope));
        let returned = match &result {
            Ok(value) => value.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?,
            Err(_) => 0,
        };
        let retained = self
            .rich_style_bytes(RichStyleMeasure::Resident)
            .and_then(|bytes| bytes.checked_add(returned))
            .ok_or_else(overflow)?;
        scope.finish(retained).map_err(StyleCacheError::Resource)?;
        result
    }

    fn captured_program_inner(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<StyleProgram, StyleCacheError> {
        #[cfg(test)]
        CAPTURED_COMPILES.with(|count| count.set(count.get() + 1));
        let before = self.resident_charge(budget)?;
        let interned = self.intern_source(source);
        self.retire_changes(before, budget)?;
        let (interned, cacheable) = interned?;
        let (compilation, _) =
            self.compilation_for_context(&interned, context, cacheable, budget)?;
        let program = match budget.as_mut() {
            Some(owner) => StyleProgram::compile_with_inspection_and_rich_budget(
                self.catalog,
                theme,
                &compilation,
                *owner,
            )?,
            None => {
                crate::compile_style_program_with_inspection(self.catalog, theme, &compilation)?
            }
        };
        Ok(program)
    }

    pub(super) fn program_inner(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<StyleProgram, StyleCacheError> {
        let before = self.resident_charge(budget)?;
        let interned = self.intern_source(source);
        self.retire_changes(before, budget)?;
        let (interned, mut cacheable) = interned?;
        let key = self.key(&interned, context);
        if cacheable {
            if let Some(program) = self.get_program(&key, theme, budget)? {
                return Ok(program);
            }
        }
        self.stats.misses = self.stats.misses.saturating_add(1);
        let (compilation, compilation_cacheable) =
            self.compilation_for_context(&interned, context, cacheable, budget)?;
        cacheable = cacheable && compilation_cacheable;
        let program = match budget.as_mut() {
            Some(owner) => {
                StyleProgram::compile_with_rich_budget(self.catalog, theme, &compilation, *owner)?
            }
            None => StyleProgram::compile(self.catalog, theme, &compilation)?,
        };
        if cacheable {
            self.insert_program_copy(&key, &program, budget)?;
        }
        Ok(program)
    }

    pub(super) fn resident_charge(
        &self,
        budget: &Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<usize, StyleCacheError> {
        if budget.is_some() {
            self.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)
        } else {
            Ok(0)
        }
    }

    pub(super) fn retire_changes(
        &self,
        before: usize,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<(), StyleCacheError> {
        if budget.is_some() {
            let after = self.rich_style_bytes(RichStyleMeasure::Resident).ok_or_else(overflow)?;
            let released = before.checked_sub(after).ok_or_else(overflow)?;
            release_rich(budget, released).map_err(StyleCacheError::Resource)?;
        }
        Ok(())
    }

    pub(super) fn get_program(
        &mut self,
        key: &(UtilityInternId, ContextKey),
        theme: &StyleTheme,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<Option<StyleProgram>, StyleCacheError> {
        if self.entries.get(key).is_some_and(|entry| entry.program.is_stale(theme)) {
            let before = self.resident_charge(budget)?;
            self.remove(key);
            self.retire_changes(before, budget)?;
            return Ok(None);
        }
        let Some(entry) = self.entries.get(key) else {
            return Ok(None);
        };
        if budget.is_some() {
            reserve_rich(
                budget,
                entry.program.rich_style_bytes(RichStyleMeasure::Clone).ok_or_else(overflow)?,
            )
            .map_err(StyleCacheError::Resource)?;
        }
        let program = entry.program.clone();
        self.stats.hits = self.stats.hits.saturating_add(1);
        self.touch(key);
        Ok(Some(program))
    }

    pub(super) fn insert_program_copy(
        &mut self,
        key: &(UtilityInternId, ContextKey),
        program: &StyleProgram,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<bool, StyleCacheError> {
        let before = self.resident_charge(budget)?;
        let weight = style_weight(program, None);
        let admitted = self.prepare_entry(key, weight);
        self.retire_changes(before, budget)?;
        if !admitted {
            return Ok(false);
        }
        if budget.is_some() {
            let bytes = program.rich_style_bytes(RichStyleMeasure::Clone).ok_or_else(overflow)?;
            if bytes != 0 {
                let bytes = bytes
                    .checked_add(
                        btree_entry_bytes::<(UtilityInternId, ContextKey), CacheEntry>()
                            .ok_or_else(overflow)?,
                    )
                    .and_then(|bytes| {
                        bytes
                            .checked_add(
                                btree_entry_bytes::<(u64, UtilityInternId, ContextKey), ()>()?,
                            )
                    })
                    .ok_or_else(overflow)?;
                reserve_rich(budget, bytes).map_err(StyleCacheError::Resource)?;
            }
        }
        self.store_entry(key, program.clone(), None, weight);
        Ok(true)
    }
}

pub(super) fn overflow() -> StyleCacheError {
    StyleCacheError::Resource(crate::EngineError::invalid_input("rich cache storage overflowed"))
}
