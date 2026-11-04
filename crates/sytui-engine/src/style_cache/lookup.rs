pub(super) mod rich;

use std::collections::{BTreeMap, BTreeSet};

use super::{
    keys::ContextKey,
    model::{
        DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT, StyleCacheContext,
        StyleCacheError, StyleCacheNodeIdentity, StyleCacheStats,
    },
    storage::{
        CacheEntry, CompilationEntry, InternedEntry, compilation_weight, style_weight,
        utility_list_weight,
    },
    validation::activate_token,
};
use crate::style_ir::StyleIR;
use crate::{
    InternedUtilityList, StyleCatalog, StyleParameterBatch, StyleParameterError,
    StyleParameterInvalidation, StyleProgram, StyleProgramId, StyleTheme, StyleUtilityInterner,
    StyleValueCompilation, StyleValueCompiler, UtilityInternId,
};

/// Bounded parsed-list, typed-compilation, and computed-style cache.
#[derive(Debug)]
pub struct StyleCache<'catalog> {
    catalog: &'catalog StyleCatalog,
    interner: StyleUtilityInterner,
    max_entries: usize,
    max_weight: usize,
    interned: BTreeMap<UtilityInternId, InternedEntry>,
    interned_lru: BTreeSet<(u64, UtilityInternId)>,
    compilations: BTreeMap<UtilityInternId, CompilationEntry>,
    compilation_lru: BTreeSet<(u64, UtilityInternId)>,
    entries: BTreeMap<(UtilityInternId, ContextKey), CacheEntry>,
    lru: BTreeSet<(u64, UtilityInternId, ContextKey)>,
    next_stamp: u64,
    resident_weight: usize,
    lexical_parses: usize,
    stats: StyleCacheStats,
}

impl Clone for StyleCache<'_> {
    /// A clone owns a fresh interner identity, so every handle-keyed table is
    /// re-keyed to it. Entries left under the source's handles would never be
    /// found again, yet stay resident and charged until eviction.
    fn clone(&self) -> Self {
        let interner = self.interner.clone();
        let adopt = |id: UtilityInternId| interner.adopt_cloned(id);
        Self {
            catalog: self.catalog,
            max_entries: self.max_entries,
            max_weight: self.max_weight,
            interned: self.interned.iter().map(|(id, entry)| (adopt(*id), *entry)).collect(),
            interned_lru: self
                .interned_lru
                .iter()
                .map(|(stamp, id)| (*stamp, adopt(*id)))
                .collect(),
            compilations: self
                .compilations
                .iter()
                .map(|(id, entry)| (adopt(*id), entry.clone()))
                .collect(),
            compilation_lru: self
                .compilation_lru
                .iter()
                .map(|(stamp, id)| (*stamp, adopt(*id)))
                .collect(),
            entries: self
                .entries
                .iter()
                .map(|((id, context), entry)| ((adopt(*id), *context), entry.clone()))
                .collect(),
            lru: self
                .lru
                .iter()
                .map(|(stamp, id, context)| (*stamp, adopt(*id), *context))
                .collect(),
            next_stamp: self.next_stamp,
            resident_weight: self.resident_weight,
            lexical_parses: self.lexical_parses,
            stats: self.stats,
            interner,
        }
    }
}

impl<'catalog> StyleCache<'catalog> {
    /// Construct an empty style cache with canonical budgets.
    #[must_use]
    pub fn new(catalog: &'catalog StyleCatalog) -> Self {
        Self::with_unchecked(catalog, DEFAULT_STYLE_CACHE_ENTRIES, DEFAULT_STYLE_CACHE_WEIGHT)
    }

    /// Construct a style cache with explicit entry and weighted-byte limits.
    ///
    /// # Errors
    ///
    /// Returns an error when either budget is zero.
    pub fn with_limits(
        catalog: &'catalog StyleCatalog,
        max_entries: usize,
        max_weight: usize,
    ) -> Result<Self, StyleCacheError> {
        if max_entries == 0 || max_weight == 0 {
            return Err(StyleCacheError::InvalidBudget {
                entries: max_entries,
                weight: max_weight,
            });
        }
        Ok(Self::with_unchecked(catalog, max_entries, max_weight))
    }

    fn with_unchecked(
        catalog: &'catalog StyleCatalog,
        max_entries: usize,
        max_weight: usize,
    ) -> Self {
        Self {
            catalog,
            interner: StyleUtilityInterner::new(),
            max_entries,
            max_weight,
            interned: BTreeMap::new(),
            interned_lru: BTreeSet::new(),
            compilations: BTreeMap::new(),
            compilation_lru: BTreeSet::new(),
            entries: BTreeMap::new(),
            lru: BTreeSet::new(),
            next_stamp: 0,
            resident_weight: 0,
            lexical_parses: 0,
            stats: StyleCacheStats::default(),
        }
    }

    fn reset_residency(&mut self) {
        self.interned.clear();
        self.interned_lru.clear();
        self.compilations.clear();
        self.compilation_lru.clear();
        self.entries.clear();
        self.lru.clear();
        self.resident_weight = 0;
        self.interner = StyleUtilityInterner::new();
    }

    fn intern_source(
        &mut self,
        source: &str,
    ) -> Result<(InternedUtilityList, bool), StyleCacheError> {
        let estimated_weight = source.len().saturating_add(32);
        if estimated_weight > self.max_weight {
            let mut temporary = StyleUtilityInterner::new();
            let interned = temporary.intern(source)?;
            self.lexical_parses = self.lexical_parses.saturating_add(1);
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok((interned, false));
        }

        let previous_parse_count = self.interner.parse_count();
        let mut recovered_from_full_interner = false;
        let interned = match self.interner.intern(source) {
            Ok(interned) => interned,
            Err(error) if error.kind() == crate::UtilityParseErrorKind::InternerFull => {
                self.reset_residency();
                recovered_from_full_interner = true;
                self.interner.intern(source)?
            }
            Err(error) => return Err(error.into()),
        };
        let current_parse_count = self.interner.parse_count();
        if recovered_from_full_interner || current_parse_count > previous_parse_count {
            self.lexical_parses =
                self.lexical_parses.saturating_add(if recovered_from_full_interner {
                    current_parse_count
                } else {
                    current_parse_count.saturating_sub(previous_parse_count)
                });
        }

        let id = interned.id();
        if let Some(entry) = self.interned.get(&id) {
            self.touch_interned(id, entry.stamp);
            return Ok((interned, true));
        }
        let weight = utility_list_weight(&interned);
        if weight > self.max_weight {
            self.reset_residency();
            let mut temporary = StyleUtilityInterner::new();
            let interned = temporary.intern(source)?;
            self.lexical_parses = self.lexical_parses.saturating_add(1);
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok((interned, false));
        }
        if !self.ensure_room(weight) {
            let mut temporary = StyleUtilityInterner::new();
            let interned = temporary.intern(source)?;
            self.lexical_parses = self.lexical_parses.saturating_add(1);
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok((interned, false));
        }
        let stamp = self.allocate_stamp();
        self.interned_lru.insert((stamp, id));
        self.interned.insert(id, InternedEntry { weight, stamp });
        self.resident_weight = self.resident_weight.saturating_add(weight);
        Ok((interned, true))
    }

    fn ensure_room(&mut self, weight: usize) -> bool {
        while self.resident_weight.saturating_add(weight) > self.max_weight {
            if let Some((stamp, intern_id, context)) = self.lru.pop_first() {
                if let Some(entry) = self.entries.remove(&(intern_id, context)) {
                    self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                    self.stats.evictions = self.stats.evictions.saturating_add(1);
                    debug_assert_eq!(entry.stamp, stamp);
                    continue;
                }
            }
            if let Some((stamp, intern_id)) = self.compilation_lru.pop_first() {
                if let Some(entry) = self.compilations.remove(&intern_id) {
                    self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                    self.stats.evictions = self.stats.evictions.saturating_add(1);
                    debug_assert_eq!(entry.stamp, stamp);
                    continue;
                }
            }
            if !self.interned.is_empty() {
                // The interner only exposes generation-scoped clearing. A
                // full reset keeps old handles from ever aliasing new lists.
                // ponytail: clear the generation instead of adding tombstones; use per-entry
                // tombstones if cache pressure needs finer-grained retention.
                self.reset_residency();
                return false;
            }
            return self.resident_weight.saturating_add(weight) <= self.max_weight;
        }
        true
    }

    fn touch_interned(&mut self, id: UtilityInternId, old_stamp: u64) {
        self.interned_lru.remove(&(old_stamp, id));
        let stamp = self.allocate_stamp();
        if let Some(entry) = self.interned.get_mut(&id) {
            entry.stamp = stamp;
        }
        self.interned_lru.insert((stamp, id));
    }

    /// Return the style catalog owned by this cache.
    pub const fn catalog(&self) -> &'catalog StyleCatalog {
        self.catalog
    }

    /// Return the computed-program entry bound.
    pub const fn max_entries(&self) -> usize {
        self.max_entries
    }

    /// Return the weighted computed-program bound.
    pub const fn max_weight(&self) -> usize {
        self.max_weight
    }

    /// Return the underlying utility interner for parse-count inspection.
    pub const fn interner(&self) -> &StyleUtilityInterner {
        &self.interner
    }

    /// Return cumulative counters and current bounded residency.
    pub fn stats(&self) -> StyleCacheStats {
        let mut stats = self.stats;
        stats.entries = self.entries.len();
        stats.weight = self.resident_weight;
        stats.resident_entries = self.interned.len() + self.compilations.len() + self.entries.len();
        stats.interned_entries = self.interned.len();
        stats.compilation_entries = self.compilations.len();
        stats.style_ir_entries =
            self.entries.values().filter(|entry| entry.style_ir.is_some()).count();
        stats.parses = self.lexical_parses;
        stats
    }

    /// Intern one class-list source without compiling values.
    ///
    /// # Errors
    ///
    /// Returns an error when the source is outside the bounded utility grammar
    /// or the interner has reached its entry limit.
    pub fn intern(&mut self, source: &str) -> Result<InternedUtilityList, StyleCacheError> {
        Ok(self.intern_source(source)?.0)
    }

    /// Return or compile one typed class-list compilation.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn compilation(&mut self, source: &str) -> Result<StyleValueCompilation, StyleCacheError> {
        let (interned, cacheable) = self.intern_source(source)?;
        Ok(self.compilation_for(&interned, cacheable, &mut None)?.0)
    }

    /// Return or compile one theme-resolved style program.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn program(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.program_inner(source, theme, context, &mut None)
    }

    /// Return or compile one theme-resolved style program from an interned list.
    ///
    /// # Errors
    ///
    /// Returns an error when typed value admission fails.
    pub fn program_from_interned(
        &mut self,
        interned: &InternedUtilityList,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        let key = self.key(interned, context);
        if self.interned.contains_key(&interned.id()) {
            if let Some(program) = self.get_program(&key, theme, &mut None)? {
                return Ok(program);
            }
        }
        self.stats.misses = self.stats.misses.saturating_add(1);
        let cacheable = self.interned.contains_key(&interned.id());
        let (compilation, compilation_cacheable) =
            self.compilation_for_context(interned, context, cacheable, &mut None)?;
        let cacheable = cacheable && compilation_cacheable;
        let program = StyleProgram::compile(self.catalog, theme, &compilation)?;
        if cacheable {
            self.insert_program_copy(&key, &program, &mut None)?;
        }
        Ok(program)
    }

    /// Update a resident program's parameters without parsing or compiling
    /// its owner again.
    ///
    /// The caller supplies the program identity returned by [`StyleProgram::id`].
    /// This keeps a stale or unrelated slot handle from updating another
    /// resident program.
    ///
    /// # Errors
    ///
    /// Returns an error when the program is not resident or a batch violates
    /// one of its parameter declarations.
    pub fn update_program_parameters(
        &mut self,
        program: StyleProgramId,
        batch: &StyleParameterBatch,
    ) -> Result<StyleParameterInvalidation, StyleCacheError> {
        let Some(key) = self
            .entries
            .iter()
            .find(|(_, entry)| entry.program.id() == program)
            .map(|(key, _)| *key)
        else {
            return Err(StyleParameterError::unknown_program(program).into());
        };
        let (invalidation, old_weight, new_weight) = {
            let Some(entry) = self.entries.get_mut(&key) else {
                return Err(StyleParameterError::unknown_program(program).into());
            };
            let mut candidate = entry.program.clone();
            let invalidation = candidate.update_parameters(batch)?;
            let retained_style_ir =
                if invalidation.is_empty() { entry.style_ir.as_ref() } else { None };
            let new_weight = style_weight(&candidate, retained_style_ir);
            if new_weight > self.max_weight {
                return Err(StyleParameterError::limit(
                    "updated style program exceeds its cache budget",
                )
                .into());
            }
            let old_weight = entry.weight;
            let projected_weight =
                self.resident_weight.saturating_sub(old_weight).saturating_add(new_weight);
            if projected_weight > self.max_weight {
                return Err(StyleParameterError::limit(
                    "updated style program exceeds the cache budget",
                )
                .into());
            }
            entry.program = candidate;
            if !invalidation.is_empty() {
                entry.style_ir = None;
            }
            entry.weight = new_weight;
            (invalidation, old_weight, new_weight)
        };
        self.resident_weight =
            self.resident_weight.saturating_sub(old_weight).saturating_add(new_weight);
        self.touch(&key);
        Ok(invalidation)
    }

    /// Alias for [`Self::program`].
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn compile(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleProgram, StyleCacheError> {
        self.program(source, theme, context)
    }

    /// Return or compute the crate-private `StyleIR` view for one source.
    #[cfg_attr(
        not(test),
        expect(
            dead_code,
            reason = "StyleIR remains crate-private until the native style boundary consumes it."
        )
    )]
    pub(crate) fn style_ir(
        &mut self,
        source: &str,
        theme: &StyleTheme,
        context: StyleCacheContext,
    ) -> Result<StyleIR, StyleCacheError> {
        let (interned, mut cacheable) = self.intern_source(source)?;
        let key = self.key(&interned, context);
        if cacheable {
            if let Some(entry) = self.entries.get(&key) {
                if entry.program.is_stale(theme) {
                    self.remove(&key);
                } else if let Some(style_ir) = entry.style_ir.clone() {
                    self.stats.hits = self.stats.hits.saturating_add(1);
                    self.touch(&key);
                    return Ok(style_ir);
                }
            }
        }
        let program = self.program_from_interned(&interned, theme, context)?;
        if cacheable && !self.interned.contains_key(&interned.id()) {
            cacheable = false;
        }
        let style_ir = StyleIR::try_from_theme(self.catalog, program.computed())
            .map_err(|error| StyleCacheError::Style(error.to_string()))?;
        if cacheable {
            self.insert(&key, program, Some(style_ir.clone()));
        }
        Ok(style_ir)
    }

    /// Remove all retained values and reset parser residency.
    pub fn clear(&mut self) {
        self.reset_residency();
        self.lexical_parses = 0;
    }

    /// Remove only programs stale for changed theme dependencies.
    pub fn invalidate_theme(&mut self, theme: &StyleTheme) -> usize {
        let keys = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.program.is_stale(theme))
            .map(|(key, _)| *key)
            .collect::<Vec<_>>();
        let count = keys.len();
        for key in keys {
            self.remove(&key);
        }
        self.stats.invalidations = self.stats.invalidations.saturating_add(count);
        count
    }

    /// Remove entries whose recorded context dependency changed.
    pub fn invalidate_context(&mut self, context: StyleCacheContext) -> usize {
        let keys = self
            .entries
            .iter()
            .filter(|((_, key), _)| key.affected_by(context))
            .map(|(key, _)| *key)
            .collect::<Vec<_>>();
        let count = keys.len();
        for key in keys {
            self.remove(&key);
        }
        self.stats.invalidations = self.stats.invalidations.saturating_add(count);
        count
    }

    /// Remove entries for one exact local/relationship node identity.
    pub fn invalidate_identity(&mut self, identity: StyleCacheNodeIdentity) -> usize {
        let keys = self
            .entries
            .iter()
            .filter(|((_, key), _)| key.has_identity(identity))
            .map(|(key, _)| *key)
            .collect::<Vec<_>>();
        let count = keys.len();
        for key in keys {
            self.remove(&key);
        }
        self.stats.invalidations = self.stats.invalidations.saturating_add(count);
        count
    }

    fn key(
        &self,
        interned: &InternedUtilityList,
        context: StyleCacheContext,
    ) -> (UtilityInternId, ContextKey) {
        (interned.id(), ContextKey::from_classes(interned.parsed(), self.catalog, context))
    }

    fn compilation_for_context(
        &mut self,
        interned: &InternedUtilityList,
        context: StyleCacheContext,
        cacheable: bool,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<(StyleValueCompilation, bool), StyleCacheError> {
        if interned.parsed().iter().all(crate::UtilityToken::has_no_variants) {
            return self.compilation_for(interned, cacheable, budget);
        }

        let active = interned
            .parsed()
            .iter()
            .map(|token| activate_token(self.catalog, token, context))
            .collect::<Vec<_>>();
        if active.iter().all(|active| *active) {
            return self.compilation_for(interned, cacheable, budget);
        }

        let compilation =
            match budget.as_mut() {
                Some(owner) => StyleValueCompiler::new(self.catalog)
                    .compile_list_with_rich_budget(interned.parsed(), Some(&active), *owner)?,
                None => StyleValueCompiler::new(self.catalog)
                    .compile_list_with_activation(interned.parsed(), &active)?,
            };
        Ok((compilation, cacheable))
    }

    fn compilation_for(
        &mut self,
        interned: &InternedUtilityList,
        cacheable: bool,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<(StyleValueCompilation, bool), StyleCacheError> {
        let id = interned.id();
        if cacheable {
            if let Some(entry) = self.compilations.get(&id) {
                if budget.is_some() {
                    crate::rich_style_budget::reserve_rich(
                        budget,
                        entry
                            .compilation
                            .rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Clone)
                            .ok_or_else(rich::overflow)?,
                    )
                    .map_err(StyleCacheError::Resource)?;
                }
                let compilation = entry.compilation.clone();
                self.touch_compilation(id);
                self.touch_interned_if_resident(id);
                return Ok((compilation, true));
            }
        }
        let result = match budget.as_mut() {
            Some(owner) => StyleValueCompiler::new(self.catalog).compile_list_with_rich_budget(
                interned.parsed(),
                None,
                *owner,
            ),
            None => StyleValueCompiler::new(self.catalog).compile_list(interned.parsed()),
        };
        let compilation = match result {
            Ok(compilation) => compilation,
            Err(error) => {
                if cacheable {
                    let before = self.resident_charge(budget)?;
                    self.reset_residency();
                    self.retire_changes(before, budget)?;
                }
                return Err(error.into());
            }
        };
        if !cacheable {
            return Ok((compilation, false));
        }
        let inserted = self.insert_compilation(id, &compilation, budget)?;
        Ok((compilation, inserted && self.interned.contains_key(&id)))
    }

    fn touch_interned_if_resident(&mut self, id: UtilityInternId) {
        let Some(stamp) = self.interned.get(&id).map(|entry| entry.stamp) else { return };
        self.touch_interned(id, stamp);
    }

    fn insert_compilation(
        &mut self,
        id: UtilityInternId,
        compilation: &StyleValueCompilation,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<bool, StyleCacheError> {
        let weight = compilation_weight(compilation);
        if weight > self.max_weight {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok(false);
        }
        let before = self.resident_charge(budget)?;
        if !self.ensure_room(weight) {
            self.retire_changes(before, budget)?;
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return Ok(false);
        }
        self.remove_compilation(id);
        while self.compilations.len() >= self.max_entries {
            let Some((stamp, oldest)) = self.compilation_lru.pop_first() else { break };
            if let Some(entry) = self.compilations.remove(&oldest) {
                self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                self.stats.evictions = self.stats.evictions.saturating_add(1);
                debug_assert_eq!(entry.stamp, stamp);
            }
        }
        self.retire_changes(before, budget)?;
        if budget.is_some() {
            let bytes = compilation
                .rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Clone)
                .ok_or_else(rich::overflow)?;
            if bytes != 0 {
                let bytes = bytes
                    .checked_add(
                        crate::style_value_residency::btree_entry_bytes::<
                            UtilityInternId,
                            CompilationEntry,
                        >()
                        .ok_or_else(rich::overflow)?,
                    )
                    .and_then(|bytes| {
                        bytes.checked_add(crate::style_value_residency::btree_entry_bytes::<
                            (u64, UtilityInternId),
                            (),
                        >()?)
                    })
                    .ok_or_else(rich::overflow)?;
                crate::rich_style_budget::reserve_rich(budget, bytes)
                    .map_err(StyleCacheError::Resource)?;
            }
        }
        let compilation = compilation.clone();
        let stamp = self.allocate_stamp();
        self.compilation_lru.insert((stamp, id));
        self.resident_weight = self.resident_weight.saturating_add(weight);
        self.compilations.insert(id, CompilationEntry { compilation, weight, stamp });
        Ok(true)
    }

    fn touch_compilation(&mut self, id: UtilityInternId) {
        let Some(old_stamp) = self.compilations.get(&id).map(|entry| entry.stamp) else { return };
        self.compilation_lru.remove(&(old_stamp, id));
        let stamp = self.allocate_stamp();
        if let Some(entry) = self.compilations.get_mut(&id) {
            entry.stamp = stamp;
        }
        self.compilation_lru.insert((stamp, id));
    }

    fn remove_compilation(&mut self, id: UtilityInternId) {
        if let Some(entry) = self.compilations.remove(&id) {
            self.compilation_lru.remove(&(entry.stamp, id));
            self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
        }
    }

    fn insert(
        &mut self,
        key: &(UtilityInternId, ContextKey),
        program: StyleProgram,
        style_ir: Option<StyleIR>,
    ) -> bool {
        let weight = style_weight(&program, style_ir.as_ref());
        if !self.prepare_entry(key, weight) {
            return false;
        }
        self.store_entry(key, program, style_ir, weight);
        true
    }

    fn prepare_entry(&mut self, key: &(UtilityInternId, ContextKey), weight: usize) -> bool {
        if weight > self.max_weight {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return false;
        }
        self.remove(key);
        if !self.ensure_room(weight) {
            self.stats.rejected = self.stats.rejected.saturating_add(1);
            return false;
        }
        while self.entries.len() >= self.max_entries {
            let Some((stamp, intern_id, context)) = self.lru.pop_first() else { break };
            if let Some(entry) = self.entries.remove(&(intern_id, context)) {
                self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
                self.stats.evictions = self.stats.evictions.saturating_add(1);
                debug_assert_eq!(entry.stamp, stamp);
            }
        }
        true
    }

    fn store_entry(
        &mut self,
        key: &(UtilityInternId, ContextKey),
        program: StyleProgram,
        style_ir: Option<StyleIR>,
        weight: usize,
    ) {
        let stamp = self.allocate_stamp();
        self.lru.insert((stamp, key.0, key.1));
        self.resident_weight = self.resident_weight.saturating_add(weight);
        self.entries.insert(*key, CacheEntry { program, style_ir, weight, stamp });
    }

    fn touch(&mut self, key: &(UtilityInternId, ContextKey)) {
        let Some(old_stamp) = self.entries.get(key).map(|entry| entry.stamp) else { return };
        self.lru.remove(&(old_stamp, key.0, key.1));
        let stamp = self.allocate_stamp();
        if let Some(entry) = self.entries.get_mut(key) {
            entry.stamp = stamp;
        }
        self.lru.insert((stamp, key.0, key.1));
    }

    fn remove(&mut self, key: &(UtilityInternId, ContextKey)) {
        if let Some(entry) = self.entries.remove(key) {
            self.lru.remove(&(entry.stamp, key.0, key.1));
            self.resident_weight = self.resident_weight.saturating_sub(entry.weight);
        }
    }

    fn allocate_stamp(&mut self) -> u64 {
        let stamp = self.next_stamp;
        self.next_stamp = self.next_stamp.wrapping_add(1);
        stamp
    }
}

impl StyleCache<'_> {
    pub(crate) fn rich_style_bytes(
        &self,
        measure: crate::rich_style_budget::RichStyleMeasure,
    ) -> Option<usize> {
        use crate::style_value_residency::btree_entry_bytes;
        let mut bytes = 0_usize;
        for entry in self.compilations.values() {
            let owned = entry.compilation.rich_style_bytes(measure)?;
            if owned != 0 {
                bytes = bytes
                    .checked_add(owned)?
                    .checked_add(btree_entry_bytes::<UtilityInternId, CompilationEntry>()?)?
                    .checked_add(btree_entry_bytes::<(u64, UtilityInternId), ()>()?)?;
            }
        }
        for entry in self.entries.values() {
            let owned = entry.program.rich_style_bytes(measure)?.checked_add(
                entry.style_ir.as_ref().map_or(Some(0), |value| value.rich_style_bytes(measure))?,
            )?;
            if owned != 0 {
                bytes = bytes
                    .checked_add(owned)?
                    .checked_add(btree_entry_bytes::<(UtilityInternId, ContextKey), CacheEntry>()?)?
                    .checked_add(btree_entry_bytes::<(u64, UtilityInternId, ContextKey), ()>()?)?;
            }
        }
        Some(bytes)
    }
}
