use super::{
    Arc, ByteSpan, DelimiterFrame, HashMap, MAX_ARBITRARY_NESTING, MAX_CLASS_NAME_LENGTH,
    MAX_UTILITY_INTERNED_LISTS, MAX_VARIANT_PREFIXES, ParsedUtilityList, UtilityParseError,
    UtilityParseErrorKind, UtilityToken, UtilityTokenProvenance, UtilityVariantPrefix,
    next_interner_id, tokenize_utility_list,
};

/// A stable handle returned by [`StyleUtilityInterner::intern`].
///
/// The owner and generation fields make a handle meaningful only for the
/// interner instance and generation that issued it.  This prevents a stale
/// numeric index from resolving after `clear` or in another interner.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct UtilityInternId {
    owner: u64,
    generation: u32,
    index: u32,
}

impl UtilityInternId {
    /// Return the stable insertion index.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.index
    }
}

/// An interned parsed utility list and its stable handle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InternedUtilityList {
    id: UtilityInternId,
    parsed: Arc<ParsedUtilityList>,
}

impl InternedUtilityList {
    /// Return the stable interner handle.
    #[must_use]
    pub const fn id(&self) -> UtilityInternId {
        self.id
    }

    /// Return the parsed list without another lexical pass.
    #[must_use]
    pub fn parsed(&self) -> &ParsedUtilityList {
        &self.parsed
    }

    /// Return the original source spelling.
    #[must_use]
    pub fn source(&self) -> &str {
        self.parsed.as_str()
    }

    /// Return source-order tokens.
    #[must_use]
    pub fn tokens(&self) -> &[UtilityToken] {
        self.parsed.tokens()
    }
}

/// Bounded cache of parsed utility lists.
#[derive(Debug)]
pub struct StyleUtilityInterner {
    by_source: HashMap<String, UtilityInternId>,
    values: Vec<Arc<ParsedUtilityList>>,
    parse_count: usize,
    max_entries: usize,
    owner: u64,
    generation: u32,
}

impl Clone for StyleUtilityInterner {
    fn clone(&self) -> Self {
        let owner = next_interner_id();
        let by_source = self
            .by_source
            .iter()
            .map(|(source, id)| {
                (
                    source.clone(),
                    UtilityInternId { owner, generation: self.generation, index: id.index },
                )
            })
            .collect();
        Self {
            by_source,
            values: self.values.clone(),
            parse_count: self.parse_count,
            max_entries: self.max_entries,
            owner,
            generation: self.generation,
        }
    }
}

impl Default for StyleUtilityInterner {
    fn default() -> Self {
        Self::new()
    }
}

impl StyleUtilityInterner {
    /// Construct an interner with the default entry bound.
    #[must_use]
    pub fn new() -> Self {
        Self::with_max_entries(MAX_UTILITY_INTERNED_LISTS)
    }

    /// Construct an interner with an explicit positive entry bound.
    #[must_use]
    pub fn with_max_entries(max_entries: usize) -> Self {
        Self {
            by_source: HashMap::new(),
            values: Vec::new(),
            parse_count: 0,
            max_entries: max_entries.clamp(1, MAX_UTILITY_INTERNED_LISTS),
            owner: next_interner_id(),
            generation: 0,
        }
    }

    /// Parse and retain a source once, returning the existing entry on a hit.
    ///
    /// # Errors
    ///
    /// Returns [`UtilityParseError`] when the source is malformed, exceeds a
    /// grammar bound, or the interner has reached its entry limit.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn intern(&mut self, source: &str) -> Result<InternedUtilityList, UtilityParseError> {
        if source.len() > MAX_CLASS_NAME_LENGTH {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::SourceTooLong,
                ByteSpan::from_ordered(0, source.len()),
            ));
        }
        if let Some(id) = self.by_source.get(source).copied() {
            if id.owner == self.owner && id.generation == self.generation {
                if let Some(parsed) = self.values.get(id.index as usize) {
                    return Ok(InternedUtilityList { id, parsed: Arc::clone(parsed) });
                }
            }
        }
        if self.values.len() >= self.max_entries {
            return Err(UtilityParseError::new(
                UtilityParseErrorKind::InternerFull,
                ByteSpan::from_ordered(0, source.len().min(MAX_CLASS_NAME_LENGTH)),
            ));
        }
        let parsed = Arc::new(tokenize_utility_list(source)?);
        let index = u32::try_from(self.values.len()).map_err(|_| {
            UtilityParseError::new(
                UtilityParseErrorKind::InternerFull,
                ByteSpan::from_ordered(0, source.len().min(MAX_CLASS_NAME_LENGTH)),
            )
        })?;
        let id = UtilityInternId { owner: self.owner, generation: self.generation, index };
        self.by_source.insert(source.to_owned(), id);
        self.values.push(Arc::clone(&parsed));
        self.parse_count += 1;
        Ok(InternedUtilityList { id, parsed })
    }

    /// Re-issue a handle that belonged to the interner this one was cloned
    /// from, so side tables keyed by handle survive the clone.
    ///
    /// Only meaningful for handles of the clone's source at clone time; the
    /// index space is identical, only the owner differs.
    #[must_use]
    pub const fn adopt_cloned(&self, id: UtilityInternId) -> UtilityInternId {
        UtilityInternId { owner: self.owner, generation: self.generation, index: id.index }
    }

    /// Return an interned entry by source without parsing or inserting it.
    #[must_use]
    pub fn get_by_source(&self, source: &str) -> Option<InternedUtilityList> {
        let id = self.by_source.get(source).copied()?;
        if id.owner != self.owner || id.generation != self.generation {
            return None;
        }
        let parsed = self.values.get(id.index as usize)?;
        Some(InternedUtilityList { id, parsed: Arc::clone(parsed) })
    }

    /// Return an interned entry by stable handle.
    pub fn get(&self, id: UtilityInternId) -> Option<&ParsedUtilityList> {
        if id.owner != self.owner || id.generation != self.generation {
            return None;
        }
        self.values.get(id.index as usize).map(Arc::as_ref)
    }

    /// Return the number of interned lists.
    #[must_use]
    pub fn len(&self) -> usize {
        self.values.len()
    }

    /// Return whether no lists are interned.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }

    /// Return how many cache misses required a lexical parse.
    #[must_use]
    pub fn parse_count(&self) -> usize {
        self.parse_count
    }

    /// Remove all retained lists and reset insertion/parse counters.
    pub fn clear(&mut self) {
        self.by_source.clear();
        self.values.clear();
        self.parse_count = 0;
        if self.generation == u32::MAX {
            self.owner = next_interner_id();
            self.generation = 0;
        } else {
            self.generation += 1;
        }
    }
}

/// Compatibility spelling for the bounded interner.
pub type UtilityInterner = StyleUtilityInterner;

impl UtilityTokenProvenance {
    pub(crate) fn rich_storage_bytes(&self, measure: crate::RichStyleMeasure) -> Option<usize> {
        crate::vector_bytes(&self.prefixes, measure)
    }
}

pub(crate) fn single_token_storage_bound(source_bytes: usize) -> Option<usize> {
    let alignment = core::mem::align_of::<usize>();
    let arc =
        source_bytes.checked_add(2 * core::mem::size_of::<usize>())?.checked_add(alignment - 1)?
            & !(alignment - 1);
    // The list, token and prefix views may share a source allocation; keep
    // conservative ownership charges for every view during this phase.
    arc.checked_mul(MAX_VARIANT_PREFIXES.checked_add(2)?)?
        .checked_add(4 * core::mem::size_of::<UtilityToken>())?
        .checked_add(
            MAX_VARIANT_PREFIXES.checked_mul(core::mem::size_of::<UtilityVariantPrefix>())?,
        )?
        .checked_add(
            MAX_ARBITRARY_NESTING
                .checked_mul(2)?
                .checked_mul(core::mem::size_of::<DelimiterFrame>())?,
        )
}
