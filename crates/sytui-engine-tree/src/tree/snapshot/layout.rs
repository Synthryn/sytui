//! Layout solving over the retained tree, and the commit fork that reuses layout state.

use super::cell_translate::{self, Translated};
use super::{
    BTreeMap, CommittedFrame, Engine, IntrinsicMeasurementStats, LayoutAdapter, LayoutError,
    LayoutMapper, LayoutOverlay, LayoutRequest, LayoutResult, LayoutViewport,
    LayoutVisibleChildAnchor, LayoutWorkStats,
};
use crate::layout_mapping::{PROPERTY_OFFSET_COLUMN, PROPERTY_OFFSET_ROW};
use crate::tree::FrameRoute;
use crate::{LayoutOverlayGeometry, LayoutScrollAsk, LayoutScrollAxes, LayoutUnits};
use sytui_protocol::{NodeId, PropertyValue};

impl Engine {
    /// Builds the layout request for the visible retained roots.
    ///
    /// # Errors
    ///
    /// Returns an error when retained nodes cannot be mapped into the layout model.
    pub fn layout_request(&self, viewport: LayoutViewport) -> Result<LayoutRequest, LayoutError> {
        let root = self
            .layout_mapper()
            .map_state(&self.state, &BTreeMap::new(), viewport)
            .map_err(LayoutError::from)?;
        Ok(LayoutRequest { units: self.state.layout_units(), ..LayoutRequest::new(viewport, root) })
    }

    fn layout_mapper(&self) -> LayoutMapper {
        LayoutMapper::new(self.state.layout_limits())
            .with_pixel_metrics(self.state.layout_cell())
            .with_units(self.state.layout_units())
            .with_display_fonts(
                std::rc::Rc::clone(&self.text_fonts),
                self.state.display_font_cell(),
                self.state.foreground_known(),
            )
    }

    /// Solve the retained tree. The layout cache changes only when the solve succeeds.
    ///
    /// # Errors
    ///
    /// Returns an error when retained nodes or the viewport violate layout bounds.
    pub fn layout(&mut self, viewport: LayoutViewport) -> Result<LayoutResult, LayoutError> {
        let result = self.settle_containers(|engine| engine.solve_layout(viewport))?;
        self.move_translated(result)
    }

    /// Moves what `translate` moves. Paint reads the moved boxes on the cell route only, and those of
    /// the solve where it draws pictures: see [`Self::drawn_layout`].
    fn move_translated(&mut self, result: LayoutResult) -> Result<LayoutResult, LayoutError> {
        let steps = match (self.state.frame_route, self.state.cell_pixel_metrics) {
            (FrameRoute::Cells, _) => cell_translate::cell_steps(&self.state, &result),
            (FrameRoute::Graphics, Some(cell)) => {
                cell_translate::pixel_steps(&self.state, &result, cell)
            }
            (FrameRoute::Graphics, None) => Vec::new(),
        };
        let held = self.state.translated.take();
        self.state.translated = Translated::of(&result.placements, steps, held)?;
        Ok(self.state.as_drawn(result))
    }

    /// `layout`, which is that of the last solve, with its boxes where `translate` has them drawn,
    /// when they are not there already: what a pointer hits and the host is told.
    #[must_use]
    pub fn drawn_layout(&self, layout: &LayoutResult) -> Option<LayoutResult> {
        if self.state.frame_route == FrameRoute::Cells {
            return None;
        }
        let drawn = self.state.translated.as_ref()?.moved_from(&layout.placements);
        debug_assert!(drawn.is_some(), "the layout is not that of the last solve");
        let drawn = drawn?;
        Some(LayoutResult { placements: drawn.clone(), ..layout.clone() })
    }

    /// `layout` with its boxes where layout put them, told of how transforms draw them.
    ///
    /// What is inside a scroll box scrolls the same wherever that box is drawn, so a focus reveal
    /// reads these: a box sliding in from off screen still reveals what it holds.
    pub fn reveal_layout(&self, layout: &LayoutResult) -> Option<LayoutResult> {
        let state = &self.state;
        if state.frame_route == FrameRoute::Cells {
            let held = state.translated.as_ref()?;
            let columns = u16::try_from(layout.viewport.columns).ok()?;
            let solved = state.layout_cache.result_for_columns(columns)?;
            let placements = held.told(&solved.placements);
            return Some(LayoutResult { placements, ..solved });
        }
        let placements = crate::retained_render::drawn_boxes(state, &layout.placements)?;
        Some(LayoutResult { placements, ..layout.clone() })
    }

    /// Re-solve while measured `@container` widths change the program styles that depend on them.
    ///
    /// The condition engine freezes a container after four updates per frame, which bounds the
    /// loop; the frozen update is reported as a style diagnostic.
    fn settle_containers(
        &mut self,
        mut solve: impl FnMut(&mut Self) -> Result<LayoutResult, LayoutError>,
    ) -> Result<LayoutResult, LayoutError> {
        let mut result = solve(self)?;
        if !self.state.programs.any_attached() {
            return Ok(result);
        }
        self.state.program_eval.conditions.begin_frame();
        for _ in 0..=crate::MAX_CONTAINER_UPDATES_PER_FRAME {
            let dirtied = self
                .state
                .settle_program_containers(&result)
                .map_err(|error| LayoutError::invalid(error.message()))?;
            if !dirtied {
                break;
            }
            result = solve(self)?;
        }
        Ok(result)
    }

    fn solve_layout(&mut self, viewport: LayoutViewport) -> Result<LayoutResult, LayoutError> {
        self.diagnostics.enter(crate::FramePhase::Layout);
        let dirty_ids = self.state.layout_dirty_ids();
        if dirty_ids.is_empty()
            && self.state.pending_scroll_intents.is_empty()
            && self.state.layout_revision == self.state.revision
            && let Some(result) = self
                .state
                .layout_cache
                .no_op_result_for_viewport(viewport, self.state.layout_units())
        {
            return Ok(result);
        }
        let _span = crate::Span::start(crate::Stage::Layout);
        self.map_and_solve(viewport, Vec::new(), dirty_ids)
    }

    /// The last solve with its containers scrolled to where the host wants them, when nothing else
    /// has changed since and that moves frames only.
    fn scroll_layout(
        &mut self,
        (viewport, units): (LayoutViewport, LayoutUnits),
        overlays: &[LayoutOverlay],
    ) -> Result<Option<LayoutResult>, LayoutError> {
        let mapper = self.layout_mapper();
        let mut asks = Vec::new();
        for id in self.state.scrolled_nodes() {
            let node = NodeId::new(id).ok().and_then(|id| self.state.nodes.get(&id));
            let Some(node) = node else { continue };
            let mut named = LayoutScrollAxes::default();
            for intent in &self.state.pending_scroll_intents {
                if intent.node_id == id {
                    named.rows |= intent.axis == crate::ScrollAxis::Rows;
                    named.columns |= intent.axis == crate::ScrollAxis::Columns;
                }
            }
            let scroll = mapper.scroll_offset(node).map_err(LayoutError::from)?;
            let generation = node.handle.generation().get();
            asks.push(LayoutScrollAsk { node_id: id, generation, scroll, named });
        }
        self.state.layout_cache.scroll((viewport, units, overlays), &asks)
    }

    /// Solve the retained tree with overlays, each clipped and painted by its retained owner node.
    /// The request stays cached, so [`Self::commit_frame`] uses the same geometry and order.
    ///
    /// # Errors
    ///
    /// Returns an error when retained nodes, overlays, or the viewport violate
    /// layout bounds.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "public entry point; native-session callers hand over their overlay list"
    )]
    pub fn layout_with_overlays(
        &mut self,
        viewport: LayoutViewport,
        overlays: Vec<LayoutOverlay>,
    ) -> Result<LayoutResult, LayoutError> {
        let mut solve =
            |engine: &mut Self| engine.solve_layout_with_overlays(viewport, overlays.clone());
        let result = self.settle_containers(&mut solve)?;
        let result = self.move_translated(result)?;
        let placed = overlays
            .iter()
            .any(|overlay| matches!(overlay.geometry, LayoutOverlayGeometry::Placed { .. }));
        // A popup opens against its anchor where that is drawn, which only the solve before
        // this one could tell.
        let changed = placed && {
            let drawn = self.drawn_layout(&result);
            let placements = &drawn.as_ref().unwrap_or(&result).placements;
            let shifts = cell_translate::shifts(placements, &overlays);
            self.state.layout_cache.set_shifts(shifts)
        };
        if !changed {
            return Ok(result);
        }
        let result = solve(self)?;
        self.move_translated(result)
    }

    fn solve_layout_with_overlays(
        &mut self,
        viewport: LayoutViewport,
        overlays: Vec<LayoutOverlay>,
    ) -> Result<LayoutResult, LayoutError> {
        self.diagnostics.enter(crate::FramePhase::Layout);
        self.state.validate_overlay_owners(&overlays)?;
        let dirty_ids = self.state.layout_dirty_ids();
        self.map_and_solve(viewport, overlays, dirty_ids)
    }

    fn map_and_solve(
        &mut self,
        viewport: LayoutViewport,
        overlays: Vec<LayoutOverlay>,
        mut dirty_ids: Vec<u64>,
    ) -> Result<LayoutResult, LayoutError> {
        let limits = self.state.layout_limits();
        let units = self.state.layout_units();
        if !self.state.pending_scroll_intents.is_empty() {
            if dirty_ids.is_empty()
                && let Some(result) = self.scroll_layout((viewport, units), &overlays)?
            {
                self.note_solved();
                return Ok(result);
            }
            let mut scrolled = self.state.scrolled_nodes();
            for id in &*dirty_ids {
                scrolled.remove(id);
            }
            dirty_ids.extend(scrolled);
        }
        let dirty_ids = &*dirty_ids;
        let (root, mapped_nodes) = self
            .layout_mapper()
            .map_state_with_count(
                &self.state,
                &BTreeMap::new(),
                viewport,
                self.state.layout_cache.mapping_base((viewport, units), dirty_ids),
            )
            .map_err(LayoutError::from)?;
        let mut request = LayoutRequest { overlays, units, ..LayoutRequest::new(viewport, root) };
        request.drop_overlays_without_layout();
        let scroll_intents = self.state.pending_scroll_intents.iter().copied().collect::<Vec<_>>();
        let result = LayoutAdapter::with_limits_and_measurement_limits(
            limits,
            self.state.intrinsic_measurements.limits(),
        )
        .solve_incremental_with_cache_and_intents(
            std::borrow::Cow::Owned(request),
            &mut self.state.layout_cache,
            dirty_ids,
            &scroll_intents,
            &mut self.state.intrinsic_measurements,
        )?;
        self.state.layout_cache.record_mapped_nodes(mapped_nodes);
        self.note_solved();
        Ok(result)
    }

    fn note_solved(&mut self) {
        self.state.pending_scroll_intents.clear();
        self.state.render_cache.clear();
        self.state.layout_revision = self.state.revision;
    }

    /// Install or remove the running phase trace.
    ///
    /// While installed, layout and frame assembly enter their phases on it.
    /// Without one, each boundary is a single `Option` check: no clock is read.
    pub fn set_phase_trace(&mut self, trace: Option<crate::FramePhaseTrace>) {
        self.diagnostics.trace = trace;
    }

    /// Remove and return the running phase trace.
    pub fn take_phase_trace(&mut self) -> Option<crate::FramePhaseTrace> {
        self.diagnostics.trace.take()
    }

    /// Enter `phase` on the installed phase trace; a no-op when none is installed.
    pub fn enter_frame_phase(&mut self, phase: crate::FramePhase) {
        self.diagnostics.enter(phase);
    }

    /// Arm or disarm bounded frame-producer observations.
    ///
    /// Arming is not retroactive: layout work is reported from the moment the
    /// engine is armed. Disarmed engines record nothing and scan nothing.
    pub fn set_frame_inspection(&mut self, enabled: bool) {
        let layout = self.state.layout_cache.stats();
        self.diagnostics.set_inspection(enabled, layout);
    }

    /// Return the observations recorded for the most recently committed frame.
    pub fn frame_inspection(&self) -> Option<crate::FrameProducerInspection> {
        self.diagnostics.last_inspection()
    }

    pub(super) fn observe_frame(&mut self, frame: &CommittedFrame, columns: u16) {
        if !self.diagnostics.inspection_enabled() {
            return;
        }
        let placements = self
            .state
            .current_layout_for_columns(columns)
            .map_or(0, |layout| layout.placements.len());
        self.diagnostics.observe(frame, self.state.layout_cache.stats(), placements);
    }

    /// Return cumulative native layout work counters.
    pub fn layout_work_stats(&self) -> LayoutWorkStats {
        self.state.layout_cache.stats()
    }

    /// Return visible child anchors when `layout` is the current committed result.
    ///
    /// The result must match the retained geometry exactly, and no engine edits
    /// or scroll intents may be pending. This prevents stale layout snapshots
    /// from supplying anchors to a later commit.
    pub fn visible_scroll_anchors<'layout>(
        &self,
        layout: &'layout LayoutResult,
    ) -> Option<&'layout [LayoutVisibleChildAnchor]> {
        if self.state.layout_revision != self.state.revision
            || !self.state.pending_scroll_intents.is_empty()
        {
            return None;
        }
        let columns = u16::try_from(layout.viewport.columns).ok()?;
        let current = self.state.current_layout_for_columns(columns)?;
        (current == *layout).then(|| layout.placements.scroll_anchors())
    }

    /// Where the placement of `node` stands among those of the last solve.
    #[must_use]
    pub fn placement_index(&self, node: u64) -> Option<usize> {
        self.state.layout_cache.placement_index(node)
    }

    /// Return the level each placement of `layout` paints its box at, in placement order.
    ///
    /// Sorted by `(level, source order)` the placements run bottom first, as the painter
    /// stacks them once CSS `z-index` and stacking contexts are resolved.
    #[must_use]
    pub fn placement_paint_levels(&self, layout: &LayoutResult) -> crate::PaintLevels {
        crate::retained_render::paint_levels(&self.state, layout)
    }

    /// Clone this engine for a fallible commit, moving the retained layout
    /// cache and the intrinsic measurement memo into the clone so its solve
    /// edits them in place instead of deep-copying state `self` is about to
    /// drop.
    ///
    /// `self` keeps its scene but starts empty layout and measurement caches:
    /// on commit success drop it; on failure its next solve rebuilds.
    #[must_use]
    pub fn fork_for_commit(&mut self) -> Self {
        let layout_cache = self.state.layout_cache.take_retained();
        let measurements = self.state.intrinsic_measurements.take_entries();
        let layout_revision = std::mem::take(&mut self.state.layout_revision);
        let mut fork = self.clone();
        fork.state.layout_cache = layout_cache;
        fork.state.intrinsic_measurements = measurements;
        fork.state.layout_revision = layout_revision;
        fork.state.scroll_origins.clear();
        fork
    }

    /// Take back what [`Self::fork_for_commit`] moved into `fork`, which is dropped
    /// instead of adopted. Where the fork changed what the layout is made of, the next solve
    /// rebuilds it and takes only the scroll positions over.
    pub fn reclaim_layout(&mut self, fork: Self) {
        if self.state.revision != fork.state.revision
            || self.state.pixel_text != fork.state.pixel_text
            || self.state.layout_grid != fork.state.layout_grid
            || self.state.frame_route != fork.state.frame_route
            || self.state.text_sizing != fork.state.text_sizing
        {
            self.reclaim_scroll_positions(fork);
            return;
        }
        self.state.layout_cache = fork.state.layout_cache;
        self.state.intrinsic_measurements = fork.state.intrinsic_measurements;
        self.state.layout_revision = fork.state.layout_revision;
    }

    /// Take back from a `fork` that was refused only where its scroll containers stood: the next
    /// solve rebuilds the layout around them. A container the fork scrolled goes back to where it
    /// stood before that, so the same gesture made again goes as far.
    pub fn reclaim_scroll_positions(&mut self, fork: Self) {
        self.state.layout_cache.stand_as_in(fork.state.layout_cache);
        for ((id, generation, axis), offset) in fork.state.scroll_origins {
            let node = self.state.node_mut(id);
            let Some(node) = node.filter(|node| node.handle.generation().get() == generation)
            else {
                continue;
            };
            let name = match axis {
                crate::ScrollAxis::Rows => PROPERTY_OFFSET_ROW,
                crate::ScrollAxis::Columns => PROPERTY_OFFSET_COLUMN,
            };
            let value = PropertyValue::Integer(i64::from(offset));
            node.properties.insert(name.to_owned(), value);
            node.remask();
        }
    }

    /// Clear the previous layout result and force the next solve to rebuild.
    pub fn clear_layout_cache(&mut self) {
        self.state.layout_cache.clear();
        self.state.layout_revision = 0;
    }

    /// Return retained intrinsic measurement cache counters.
    pub fn intrinsic_measurement_stats(&self) -> IntrinsicMeasurementStats {
        self.state.intrinsic_measurements.stats()
    }

    /// Clear retained intrinsic measurement results.
    pub fn clear_intrinsic_measurements(&mut self) {
        self.state.intrinsic_measurements.clear();
    }
}
