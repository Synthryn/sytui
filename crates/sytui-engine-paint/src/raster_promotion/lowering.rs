//! Semantic lowering helpers for promoted text and plan consumers.

use super::{
    MAX_RASTER_PROMOTION_TEXT, MAX_RASTER_PROMOTION_TEXT_BYTES, RasterPromotionContext,
    RasterPromotionError, RasterPromotionFallback, RasterPromotionPlan, RasterPromotionSearchMatch,
    RasterPromotionSelection, RasterPromotionText,
};
use crate::{NativeTextSource, PaintContextId, TextSelection};

impl RasterPromotionText {
    /// Resolve one framework source selection without consulting raster pixels.
    ///
    /// The returned range retains the display-to-source mapping when the
    /// supplied source metadata can prove one.  Source UTF-8 and UTF-16
    /// offsets are always computed from the retained semantic source.
    ///
    /// # Errors
    ///
    /// Returns an error when the selection is outside the semantic UTF-8
    /// source boundaries.
    pub fn resolve_selection(
        &self,
        selection: TextSelection,
    ) -> Result<RasterPromotionSelection, RasterPromotionError> {
        resolve_source_selection(self.source_order, &self.source, selection)
    }

    /// Return the selected semantic text for one framework source selection.
    ///
    /// A complete-anchor selection uses the explicit copy channel.  Partial
    /// selections use the semantic source slice because an independently
    /// supplied copy channel has no declared partial-range mapping.
    ///
    /// # Errors
    ///
    /// Returns an error when the selection is outside the semantic UTF-8
    /// source boundaries.
    pub fn copy_selection(&self, selection: TextSelection) -> Result<String, RasterPromotionError> {
        let resolved = self.resolve_selection(selection)?;
        Ok(selected_copy_text(&self.source, resolved.source_range())?.to_owned())
    }
}

impl RasterPromotionPlan {
    /// Return all contexts selected for usable raster promotion.
    #[must_use]
    pub fn promotions(&self) -> &[RasterPromotionContext] {
        &self.contexts
    }

    /// Return every text anchor retained by promoted contexts in source order.
    #[must_use = "iterate the retained promoted text"]
    pub fn promoted_texts(&self) -> impl Iterator<Item = &RasterPromotionText> {
        self.contexts.iter().flat_map(RasterPromotionContext::texts)
    }

    /// Return copy-command text for promoted anchors in deterministic order.
    #[must_use = "iterate the retained copy text"]
    pub fn copy_texts(&self) -> impl Iterator<Item = &str> {
        self.contexts.iter().flat_map(RasterPromotionContext::copy_texts)
    }

    /// Return search-index text for promoted anchors in deterministic order.
    #[must_use = "iterate the retained search text"]
    pub fn search_texts(&self) -> impl Iterator<Item = &str> {
        self.contexts.iter().flat_map(RasterPromotionContext::search_texts)
    }

    /// Return semantic source text for promoted anchors in deterministic order.
    #[must_use = "iterate the retained semantic text"]
    pub fn semantic_texts(&self) -> impl Iterator<Item = &str> {
        self.contexts.iter().flat_map(RasterPromotionContext::semantic_texts)
    }

    /// Resolve copy-command text for one promoted source order.
    #[must_use]
    pub fn copy_text_for(&self, source_order: usize) -> Option<&str> {
        self.promoted_texts()
            .find(|text| text.source_order() == source_order)
            .map(RasterPromotionText::copy_text)
    }

    /// Resolve search-index text for one promoted source order.
    #[must_use]
    pub fn search_text_for(&self, source_order: usize) -> Option<&str> {
        self.promoted_texts()
            .find(|text| text.source_order() == source_order)
            .map(RasterPromotionText::search_text)
    }

    /// Resolve bounded source selections in canonical anchor order.
    ///
    /// Each source order may occur at most once.  This keeps one semantic
    /// publication per anchor even when a caller retries a command with
    /// repeated selections.
    ///
    /// # Errors
    ///
    /// Returns an error when the selection list or a selected range exceeds
    /// its bound, names an unavailable source, or repeats an anchor.
    pub fn resolve_selections(
        &self,
        selections: &[(usize, TextSelection)],
    ) -> Result<Vec<RasterPromotionSelection>, RasterPromotionError> {
        if selections.len() > MAX_RASTER_PROMOTION_TEXT {
            return Err(RasterPromotionError::limit("raster promotion selection limit exceeded"));
        }
        let mut selections = selections.to_vec();
        selections.sort_by_key(|(source_order, selection)| {
            (*source_order, selection.start(), selection.end())
        });
        let mut resolved = Vec::with_capacity(selections.len());
        let mut previous = None;
        for (source_order, selection) in selections {
            if previous == Some(source_order) {
                return Err(RasterPromotionError::invalid(
                    "raster promotion selections must publish each anchor once",
                ));
            }
            previous = Some(source_order);
            if let Some(text) =
                self.promoted_texts().find(|text| text.source_order() == source_order)
            {
                resolved.push(text.resolve_selection(selection)?);
                continue;
            }
            let Some(source) = self
                .fallbacks
                .iter()
                .find(|fallback| fallback.source_order == source_order)
                .and_then(|fallback| fallback.source.as_ref())
            else {
                return Err(RasterPromotionError::invalid(
                    "raster promotion selection references a missing semantic anchor",
                ));
            };
            resolved.push(resolve_source_selection(source_order, source, selection)?);
        }
        Ok(resolved)
    }

    /// Copy selected promoted or native-required anchors through semantic
    /// source text, never through the raster representation.
    ///
    /// Results are ordered by canonical source order and separated by one
    /// newline when more than one anchor contributes text.  The output is
    /// bounded by [`MAX_RASTER_PROMOTION_TEXT_BYTES`].
    ///
    /// # Errors
    ///
    /// Returns an error when a selection is invalid, an anchor is unavailable,
    /// or the resulting text exceeds its bound.
    pub fn copy_selection(
        &self,
        selections: &[(usize, TextSelection)],
    ) -> Result<String, RasterPromotionError> {
        let selections = self.resolve_selections(selections)?;
        let mut output = String::new();
        for selection in selections {
            let source = self
                .source_for(selection.source_order())
                .ok_or_else(|| RasterPromotionError::invalid("selected source disappeared"))?;
            let text = selected_copy_text(source, selection.source_range())?;
            if text.is_empty() {
                continue;
            }
            let separator = usize::from(!output.is_empty());
            let total = output
                .len()
                .checked_add(separator)
                .and_then(|length| length.checked_add(text.len()))
                .ok_or_else(|| RasterPromotionError::limit("raster promotion copy overflowed"))?;
            if total > MAX_RASTER_PROMOTION_TEXT_BYTES {
                return Err(RasterPromotionError::limit(
                    "raster promotion copy text limit exceeded",
                ));
            }
            if separator != 0 {
                output.push('\n');
            }
            output.push_str(text);
        }
        Ok(output)
    }

    /// Return literal search matches from promoted and native-required source
    /// channels in canonical source order.
    ///
    /// # Errors
    ///
    /// Returns an error when the query or match output exceeds its bound.
    pub fn search(
        &self,
        query: &str,
    ) -> Result<Vec<RasterPromotionSearchMatch>, RasterPromotionError> {
        if query.len() > crate::MAX_PAINT_TEXT_BYTES {
            return Err(RasterPromotionError::limit(
                "raster promotion search query exceeds the text bound",
            ));
        }
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let mut matches = Vec::new();
        for (source_order, source) in self.sources() {
            for (start, matched) in source.search().match_indices(query) {
                if matches.len() >= MAX_RASTER_PROMOTION_TEXT {
                    return Err(RasterPromotionError::limit(
                        "raster promotion search match limit exceeded",
                    ));
                }
                let end = start.saturating_add(matched.len());
                let (source_range, source_utf16_range) = if source.search() == source.semantic() {
                    let source_range = (start, end);
                    let utf16_start = source
                        .semantic_text()
                        .get(..start)
                        .map(|prefix| prefix.encode_utf16().count());
                    let utf16_length = source
                        .semantic_text()
                        .get(start..end)
                        .map(|value| value.encode_utf16().count());
                    let utf16_range =
                        utf16_start.zip(utf16_length).and_then(|(utf16_start, utf16_length)| {
                            utf16_start
                                .checked_add(utf16_length)
                                .map(|utf16_end| (utf16_start, utf16_end))
                        });
                    (Some(source_range), utf16_range)
                } else {
                    (None, None)
                };
                matches.push(RasterPromotionSearchMatch {
                    source_order,
                    search_range: (start, end),
                    source_range,
                    source_utf16_range,
                });
            }
        }
        Ok(matches)
    }

    fn source_for(&self, source_order: usize) -> Option<&NativeTextSource> {
        self.promoted_texts()
            .find(|text| text.source_order() == source_order)
            .map(RasterPromotionText::source)
            .or_else(|| {
                self.fallbacks
                    .iter()
                    .find(|fallback| fallback.source_order == source_order)
                    .and_then(|fallback| fallback.source.as_ref())
            })
    }

    fn sources(&self) -> Vec<(usize, &NativeTextSource)> {
        let mut sources = self
            .promoted_texts()
            .map(|text| (text.source_order(), text.source()))
            .chain(self.fallbacks.iter().filter_map(|fallback| {
                fallback.source.as_ref().map(|source| (fallback.source_order, source))
            }))
            .collect::<Vec<_>>();
        sources.sort_by_key(|(source_order, _)| *source_order);
        sources.dedup_by_key(|(source_order, _)| *source_order);
        sources
    }
}

impl RasterPromotionPlan {
    /// Return selected contexts as a compatibility alias for [`Self::promotions`].
    #[must_use]
    pub fn contexts(&self) -> &[RasterPromotionContext] {
        self.promotions()
    }

    /// Return blocked candidates in deterministic source order.
    #[must_use]
    pub fn fallbacks(&self) -> &[RasterPromotionFallback] {
        &self.fallbacks
    }

    /// Return the context selected by identity.
    #[must_use]
    pub fn context(&self, id: PaintContextId) -> Option<&RasterPromotionContext> {
        self.contexts
            .binary_search_by_key(&id, |context| context.context)
            .ok()
            .and_then(|index| self.contexts.get(index))
    }

    /// Return whether no candidate required promotion or fallback.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.contexts.is_empty() && self.fallbacks.is_empty()
    }

    /// Return whether every candidate was representable without promotion.
    #[must_use]
    pub fn is_representable(&self) -> bool {
        self.fallbacks.is_empty()
    }

    /// Return the number of selected contexts.
    #[must_use]
    pub fn len(&self) -> usize {
        self.contexts.len()
    }
}

fn resolve_source_selection(
    source_order: usize,
    source: &NativeTextSource,
    selection: TextSelection,
) -> Result<RasterPromotionSelection, RasterPromotionError> {
    let (start, end) = (selection.start(), selection.end());
    if end > source.semantic_text().len()
        || !source.semantic_text().is_char_boundary(start)
        || !source.semantic_text().is_char_boundary(end)
    {
        return Err(RasterPromotionError::invalid(
            "raster promotion selection is outside semantic UTF-8 boundaries",
        ));
    }
    let semantic_prefix = source.semantic_text().get(..start).ok_or_else(|| {
        RasterPromotionError::invalid("raster promotion selection has an invalid source start")
    })?;
    let semantic_selection = source.semantic_text().get(start..end).ok_or_else(|| {
        RasterPromotionError::invalid("raster promotion selection has an invalid source end")
    })?;
    let source_utf16_start = semantic_prefix.encode_utf16().count();
    let source_utf16_end = source_utf16_start
        .checked_add(semantic_selection.encode_utf16().count())
        .ok_or_else(|| RasterPromotionError::limit("raster promotion UTF-16 range overflowed"))?;
    let display_range = display_range_for_source(source, start, end);
    Ok(RasterPromotionSelection {
        source_order,
        display_range,
        source_range: (start, end),
        source_utf16_range: (source_utf16_start, source_utf16_end),
    })
}

fn display_range_for_source(
    source: &NativeTextSource,
    source_start: usize,
    source_end: usize,
) -> Option<(usize, usize)> {
    if source.ranges().is_empty() {
        return (source.display_text() == source.semantic_text())
            .then_some((source_start, source_end));
    }
    let mut display_start: Option<usize> = None;
    let mut display_end: Option<usize> = None;
    for range in source.ranges() {
        if range.source_end <= source_start || range.source_start >= source_end {
            continue;
        }
        display_start =
            Some(display_start.map_or(range.display_start, |value| value.min(range.display_start)));
        display_end =
            Some(display_end.map_or(range.display_end, |value| value.max(range.display_end)));
    }
    display_start.zip(display_end)
}

fn selected_copy_text(
    source: &NativeTextSource,
    source_range: (usize, usize),
) -> Result<&str, RasterPromotionError> {
    let (start, end) = source_range;
    if start == 0 && end == source.semantic_text().len() {
        return Ok(source.copy());
    }
    source.semantic_text().get(start..end).ok_or_else(|| {
        RasterPromotionError::invalid("raster promotion copy selection is not valid UTF-8")
    })
}
