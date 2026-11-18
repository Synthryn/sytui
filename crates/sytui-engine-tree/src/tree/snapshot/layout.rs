use super::{
    BTreeMap, CommittedFrame, Engine, IntrinsicMeasurementStats, LayoutAdapter, LayoutError,
    LayoutMapper, LayoutOverlay, LayoutRequest, LayoutResult, LayoutViewport,
    LayoutVisibleChildAnchor, LayoutWorkStats,
};

impl Engine {
    /// Builds a bounded engine-owned layout request from visible retained roots.
    ///
    /// Measurement tokens attached to retained properties are consumed by the
    /// mapper; the returned request contains no protocol or layout-runtime
    /// handles.
    ///
    /// # Errors
    ///
    /// Returns an error when retained nodes cannot be mapped into the layout model.
    pub fn layout_request(&self, viewport: LayoutViewport) -> Result<LayoutRequest, LayoutError> {
        let limits = self.state.layout_limits();
        let root = LayoutMapper::new(limits)
            .with_pixel_metrics(self.state.cell_pixel_metrics)
            .with_display_fonts(std::rc::Rc::clone(&self.text_fonts), self.state.cell_pixel_metrics)
            .map_state(&self.state, &BTreeMap::new(), viewport)
            .map_err(LayoutError::from)?;
        Ok(LayoutRequest { viewport, root, conditions: Vec::new(), overlays: Vec::new() })
    }

    /// Solve the retained tree through the native bounded layout path.
    ///
    /// Layout cache updates are committed only when the solve succeeds. A
    /// malformed request therefore cannot change the retained engine state.
    ///
    /// # Errors
    ///
    /// Returns an error when retained nodes or the viewport violate layout bounds.
    pub fn layout(&mut self, viewport: LayoutViewport) -> Result<LayoutResult, LayoutError> {
        self.settle_containers(|engine| engine.solve_layout(viewport))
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
                .map_err(|error| LayoutError::invalid_owned(error.message()))?;
            if !dirtied {
                break;
            }
            result = solve(self)?;
        }
        Ok(result)
    }

    fn solve_layout(&mut self, viewport: LayoutViewport) -> Result<LayoutResult, LayoutError> {
        self.diagnostics.enter(crate::FramePhase::Layout);
        let limits = self.state.layout_limits();
        let dirty_ids = self.state.layout_dirty_ids();
        if dirty_ids.is_empty()
            && self.state.pending_scroll_intents.is_empty()
            && self.state.layout_revision == self.state.revision
            && let Some(result) = self.state.layout_cache.no_op_result_for_viewport(viewport)
        {
            return Ok(result);
        }
        let _span = crate::Span::start(crate::Stage::Layout);
        let (root, mapped_nodes) = LayoutMapper::new(limits)
            .with_pixel_metrics(self.state.cell_pixel_metrics)
            .with_display_fonts(std::rc::Rc::clone(&self.text_fonts), self.state.cell_pixel_metrics)
            .map_state_with_count(
                &self.state,
                &BTreeMap::new(),
                viewport,
                self.state.layout_cache.mapping_base(viewport, &dirty_ids),
            )
            .map_err(LayoutError::from)?;
        let request =
            LayoutRequest { viewport, root, conditions: Vec::new(), overlays: Vec::new() };
        let scroll_intents = self.state.pending_scroll_intents.iter().copied().collect::<Vec<_>>();
        let result = LayoutAdapter::with_limits_and_measurement_limits(
            limits,
            self.state.intrinsic_measurements.limits(),
        )
        .solve_incremental_with_cache_and_intents(
            std::borrow::Cow::Owned(request),
            &mut self.state.layout_cache,
            &dirty_ids,
            &scroll_intents,
            &mut self.state.intrinsic_measurements,
        )?;
        self.state.pending_scroll_intents.clear();
        self.state.render_cache.clear();
        self.state.layout_cache.record_mapped_nodes(mapped_nodes);
        self.state.layout_revision = self.state.revision;
        Ok(result)
    }

    /// Solve the retained tree with explicit overlays for the next frame.
    ///
    /// Overlay owners are retained nodes and provide both the clipping owner
    /// and paint source for each admitted overlay. The solved request remains
    /// in the layout cache so [`Self::commit_frame`] consumes the same
    /// geometry and paint ordering.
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
        self.settle_containers(|engine| {
            engine.solve_layout_with_overlays(viewport, overlays.clone())
        })
    }

    fn solve_layout_with_overlays(
        &mut self,
        viewport: LayoutViewport,
        overlays: Vec<LayoutOverlay>,
    ) -> Result<LayoutResult, LayoutError> {
        self.diagnostics.enter(crate::FramePhase::Layout);
        let limits = self.state.layout_limits();
        self.state.validate_overlay_owners(&overlays)?;
        let dirty_ids = self.state.layout_dirty_ids();
        let (root, mapped_nodes) = LayoutMapper::new(limits)
            .with_pixel_metrics(self.state.cell_pixel_metrics)
            .with_display_fonts(std::rc::Rc::clone(&self.text_fonts), self.state.cell_pixel_metrics)
            .map_state_with_count(
                &self.state,
                &BTreeMap::new(),
                viewport,
                self.state.layout_cache.mapping_base(viewport, &dirty_ids),
            )
            .map_err(LayoutError::from)?;
        let request = LayoutRequest { viewport, root, conditions: Vec::new(), overlays };
        let scroll_intents = self.state.pending_scroll_intents.iter().copied().collect::<Vec<_>>();
        let result = LayoutAdapter::with_limits_and_measurement_limits(
            limits,
            self.state.intrinsic_measurements.limits(),
        )
        .solve_incremental_with_cache_and_intents(
            std::borrow::Cow::Owned(request),
            &mut self.state.layout_cache,
            &dirty_ids,
            &scroll_intents,
            &mut self.state.intrinsic_measurements,
        )?;
        self.state.pending_scroll_intents.clear();
        self.state.render_cache.clear();
        self.state.layout_cache.record_mapped_nodes(mapped_nodes);
        self.state.layout_revision = self.state.revision;
        Ok(result)
    }

    /// Alias for [`Self::layout`] that names the retained incremental path.
    ///
    /// # Errors
    ///
    /// Returns an error when retained nodes or the viewport violate layout bounds.
    pub fn layout_partial(
        &mut self,
        viewport: LayoutViewport,
    ) -> Result<LayoutResult, LayoutError> {
        self.layout(viewport)
    }

    /// Alias for [`Self::layout`] for callers that name retained work directly.
    ///
    /// # Errors
    ///
    /// Returns an error when retained nodes or the viewport violate layout bounds.
    pub fn layout_incremental(
        &mut self,
        viewport: LayoutViewport,
    ) -> Result<LayoutResult, LayoutError> {
        self.layout(viewport)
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
    pub fn visible_scroll_anchors(
        &self,
        layout: &LayoutResult,
    ) -> Option<&[LayoutVisibleChildAnchor]> {
        if self.state.layout_revision != self.state.revision
            || !self.state.pending_scroll_intents.is_empty()
        {
            return None;
        }
        self.state.layout_cache.visible_scroll_anchors_for_result(layout)
    }

    /// Return the level each placement of `layout` paints its box at, in placement order.
    ///
    /// Sorted by `(level, source order)` the placements run bottom first, as the painter
    /// stacks them once CSS `z-index` and stacking contexts are resolved.
    #[must_use]
    pub fn placement_paint_levels(&self, layout: &LayoutResult) -> Vec<i32> {
        crate::retained_render::box_levels(&self.state, layout)
    }

    /// Clone this engine for a fallible commit, moving the retained layout
    /// tree into the clone so its solve edits it in place instead of
    /// deep-copying a tree still shared with `self`.
    ///
    /// `self` keeps its scene but loses its layout reuse state: on commit
    /// success drop it, on failure call [`Self::clear_layout_cache`] on it so
    /// the next solve rebuilds rather than reusing a tree it no longer owns.
    #[must_use]
    pub fn fork_for_commit(&mut self) -> Self {
        let mut fork = self.clone();
        self.state.layout_cache.transfer_tree(&mut fork.state.layout_cache);
        fork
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
