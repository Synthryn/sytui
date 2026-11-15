use std::collections::BTreeSet;

use super::{
    BTreeMap, CommittedFrame, DirtyFlags, DirtyState, Engine, EngineError, EngineResult,
    EngineState, FramePipelineError, FramePipelineOptions, GraphicsBudget, GraphicsFramePlan,
    HitRegion, HitTestIndex, HitTestResult, HostHandle, IntrinsicMeasurementStats,
    InvalidationState, LayoutAdapter, LayoutError, LayoutLimits, LayoutMapper, LayoutOverlay,
    LayoutRequest, LayoutResult, LayoutViewport, LayoutVisibleChildAnchor, LayoutWorkStats, NodeId,
    NodeSnapshot, NodeSnapshotRef, PixelGeometry, RasterPromotionProfile, RenderCacheKey,
    RenderCacheStats,
};

/// The retained record of a presented frame, see [`Engine::frame_baseline`].
#[derive(Clone, Debug)]
pub struct FrameBaseline {
    composite: Option<crate::CompositeFrame>,
    graphics: Option<GraphicsFramePlan>,
}

fn paint_storage_overflow() -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input("rich frame storage overflowed"))
}

fn retained_paint_bytes(frame: &CommittedFrame) -> Result<usize, FramePipelineError> {
    frame.paint_snapshot().rich_style_bytes().ok_or_else(paint_storage_overflow)
}

fn reserve_paint_cache(
    frame: &CommittedFrame,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<(), FramePipelineError> {
    if budget.is_some() {
        let bytes = frame.paint_snapshot().rich_style_bytes().ok_or_else(paint_storage_overflow)?;
        crate::rich_style_budget::reserve_rich(budget, bytes)
            .map_err(FramePipelineError::Engine)?;
    }
    Ok(())
}

impl Engine {
    /// Whether a node belongs to a display-only cell fallback subtree.
    ///
    /// # Errors
    /// Rejects stale or foreign handles.
    pub fn is_cell_fallback_node(&self, handle: HostHandle) -> Result<bool, EngineError> {
        self.node_ref(handle)?;
        Ok(self.state.cell_fallback_ancestor(handle.node()).is_some())
    }
    /// Returns invalidation state for a current-generation retained handle.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale, foreign, or absent.
    pub fn dirty(&self, handle: HostHandle) -> EngineResult<DirtyState> {
        let id = self.state.require_handle(handle)?;
        self.state
            .nodes
            .get(&id)
            .map(|node| node.dirty)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))
    }

    /// Alias for [`Self::dirty`].
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale, foreign, or absent.
    pub fn invalidation(&self, handle: HostHandle) -> EngineResult<InvalidationState> {
        self.dirty(handle)
    }

    /// Returns retained handles whose dirty state intersects `flags`.
    pub fn dirty_nodes(&self, flags: DirtyFlags) -> Vec<HostHandle> {
        if flags.is_empty() {
            return Vec::new();
        }
        self.state
            .nodes
            .values()
            .filter(|node| node.dirty.flags().intersects(flags))
            .map(|node| node.handle)
            .collect()
    }

    /// Returns an immutable snapshot for a current-generation handle.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale, foreign, or absent.
    pub fn node(&self, handle: HostHandle) -> EngineResult<NodeSnapshot> {
        let id = self.state.require_handle(handle)?;
        self.state.snapshot(id)
    }

    /// Borrow current node data without copying retained style payloads.
    ///
    /// # Errors
    /// Refuses stale/foreign handles or inconsistent retained parent identity.
    pub fn node_ref(&self, handle: HostHandle) -> EngineResult<NodeSnapshotRef<'_>> {
        let id = self.state.require_handle(handle)?;
        let node = self
            .state
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let parent = node
            .parent
            .map(|id| {
                self.state
                    .nodes
                    .get(&id)
                    .map(|parent| parent.handle)
                    .ok_or_else(|| EngineError::internal("retained parent disappeared"))
            })
            .transpose()?;
        Ok(NodeSnapshotRef::from_retained(node, parent))
    }

    /// Set the measured terminal cell size that resolves pixel-derived lengths.
    ///
    /// `None` restores the 8x16 fallback. A changed value drops the retained
    /// layout so the next solve maps every node again.
    pub fn set_cell_pixel_metrics(&mut self, metrics: Option<crate::PixelDimensions>) {
        if self.state.cell_pixel_metrics == metrics {
            return;
        }
        self.state.cell_pixel_metrics = metrics;
        self.state.layout_cache.snapshot = None;
        self.state.render_cache.clear();
    }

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
            .with_display_fonts(self.text_fonts.clone(), self.state.cell_pixel_metrics)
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
        {
            if let Some(result) = self.state.layout_cache.no_op_result_for_viewport(viewport) {
                return Ok(result);
            }
        }
        let _span = crate::perf_spans::Span::start(crate::perf_spans::Stage::Layout);
        let (root, mapped_nodes) = LayoutMapper::new(limits)
            .with_pixel_metrics(self.state.cell_pixel_metrics)
            .with_display_fonts(self.text_fonts.clone(), self.state.cell_pixel_metrics)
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
            .with_display_fonts(self.text_fonts.clone(), self.state.cell_pixel_metrics)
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

    fn observe_frame(&mut self, frame: &CommittedFrame, columns: u16) {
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
        let tree = self.state.layout_cache.tree.take();
        let mut fork = self.clone();
        fork.state.layout_cache.tree = tree;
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

    /// Assemble one coherent cell, diff and ANSI outcome for the current revision.
    ///
    /// # Errors
    ///
    /// Returns an error when layout, diff, or ANSI output cannot be built.
    pub fn commit_frame(&mut self, columns: u16) -> Result<CommittedFrame, FramePipelineError> {
        self.commit_frame_with_options(FramePipelineOptions::new(columns))
    }

    /// Assemble a frame using explicit Unicode, capability and output options.
    ///
    /// # Errors
    ///
    /// Returns an error when layout, diff, or ANSI output cannot be built.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "A frame build consumes one immutable option snapshot at its boundary."
    )]
    pub fn commit_frame_with_options(
        &mut self,
        options: FramePipelineOptions,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.commit_cells_with_rich_budget(&options, None)
    }

    fn commit_cells_with_rich_budget(
        &mut self,
        options: &FramePipelineOptions,
        mut rich_budget: Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<CommittedFrame, FramePipelineError> {
        let result = if rich_budget.is_some() {
            let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut rich_budget);
            let result = self.build_cell_frame(options, &mut Some(&mut scope));
            let retained = match &result {
                Ok(frame) => retained_paint_bytes(frame)?,
                Err(_) => 0,
            };
            scope.finish(retained).map_err(FramePipelineError::Engine)?;
            result
        } else {
            self.build_cell_frame(options, &mut None)
        };
        let frame = result?;
        self.observe_frame(&frame, options.columns);
        self.state.last_composite = Some(frame.composite().clone());
        self.state.last_graphics = None;
        Ok(frame)
    }

    fn build_cell_frame(
        &mut self,
        options: &FramePipelineOptions,
        rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<CommittedFrame, FramePipelineError> {
        let layout = self.state.current_layout_for_columns(options.columns).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_state(
                "a frame requires a current layout for its columns; solve the viewport first",
            ))
        })?;
        crate::unicode::validate_unicode_profile(options.profile)
            .map_err(|_| FramePipelineError::Text(crate::TextRunError::InvalidProfile))?;
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile)
            .with_color_depth(options.ansi.capabilities.color_depth);
        self.diagnostics.enter(crate::FramePhase::Style);
        let paint =
            crate::retained_render::build_retained_paint(&self.state, &layout, None, rich_budget)?;
        self.diagnostics.enter(crate::FramePhase::Composition);
        let composite = if let Some(composite) = self.state.render_cache.get(key) {
            composite
        } else {
            let composite = crate::frame_pipeline::build_composite(
                &self.state,
                options,
                crate::frame_pipeline::CellLayer::Complete,
                paint.paint(),
                None,
            )?;
            self.state.render_cache.insert(key, composite.clone());
            composite
        };
        let frame = crate::frame_pipeline::finish_frame(
            self.state.last_composite.as_ref(),
            self.state.revision,
            composite,
            options,
            paint,
            &mut self.diagnostics,
        )?;
        reserve_paint_cache(&frame, rich_budget)?;
        Ok(frame)
    }

    /// Assemble a frame and derive graphics from the same retained layout.
    ///
    /// The geometry is an engine-owned projection built from a current
    /// observed terminal witness. Callers provide no paint, resource, or
    /// placement data; those products are derived from the retained scene.
    ///
    /// # Errors
    ///
    /// Graphics budget rejections are retained as a diagnostic-bearing
    /// cell-only fallback; malformed graphics or stale geometry remain errors.
    pub fn commit_frame_with_pixel_geometry(
        &mut self,
        options: FramePipelineOptions,
        geometry: PixelGeometry,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.commit_frame_with_pixel_geometry_profile(
            options,
            geometry,
            RasterPromotionProfile::conservative(),
        )
    }

    /// Assemble a frame and derive graphics using an explicit promotion
    /// profile selected by the trusted renderer boundary.
    ///
    /// Graphics budget rejections are retained as a diagnostic-bearing
    /// cell-only fallback; malformed graphics or stale geometry remain errors.
    ///
    /// # Errors
    ///
    /// Returns an error when the geometry, cell frame, or malformed graphics
    /// semantics cannot be admitted.
    pub fn commit_frame_with_pixel_geometry_profile(
        &mut self,
        options: FramePipelineOptions,
        geometry: PixelGeometry,
        profile: RasterPromotionProfile,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.commit_frame_with_pixel_geometry_profile_and_budget(
            options,
            geometry,
            profile,
            GraphicsBudget::default(),
        )
    }

    /// Assemble a frame and derive graphics using an explicit promotion
    /// profile and graphics budget.
    ///
    /// A graphics budget rejection publishes the cell frame with a diagnostic
    /// carrying cell-only graphics fallback. Malformed graphics semantics and
    /// stale identities remain errors.
    ///
    /// # Errors
    ///
    /// Returns an error when the geometry, cell frame, or malformed graphics
    /// semantics cannot be admitted.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "The public frame boundary consumes one immutable geometry snapshot."
    )]
    pub fn commit_frame_with_pixel_geometry_profile_and_budget(
        &mut self,
        options: FramePipelineOptions,
        geometry: PixelGeometry,
        profile: RasterPromotionProfile,
        budget: GraphicsBudget,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.commit_graphics_with_rich_budget(
            &options,
            &geometry,
            (profile, budget),
            None,
            &crate::NoGraphicsDeferral,
        )
    }

    /// Assemble a native frame while admitting rich conversion and cache ownership.
    ///
    /// # Errors
    /// Refuses quota exhaustion as an execution error, never a cell-fallback diagnostic.
    pub fn commit_frame_with_rich_budget(
        &mut self,
        options: FramePipelineOptions,
        geometry: Option<&PixelGeometry>,
        budget: &mut dyn crate::RichStyleBudget,
        deferral: &dyn crate::GraphicsDeferral,
    ) -> Result<CommittedFrame, FramePipelineError> {
        if let Some(geometry) = geometry {
            return self.commit_graphics_with_rich_budget(
                &options,
                geometry,
                (RasterPromotionProfile::conservative(), GraphicsBudget::default()),
                Some(budget),
                deferral,
            );
        }
        self.commit_cells_with_rich_budget(&options, Some(budget))
    }

    fn commit_graphics_with_rich_budget(
        &mut self,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        (profile, budget): (RasterPromotionProfile, GraphicsBudget),
        mut rich_budget: Option<&mut dyn crate::RichStyleBudget>,
        deferral: &dyn crate::GraphicsDeferral,
    ) -> Result<CommittedFrame, FramePipelineError> {
        let result = if rich_budget.is_some() {
            let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut rich_budget);
            let result = self.build_graphics_frame(
                options,
                geometry,
                (profile, budget),
                &mut Some(&mut scope),
                deferral,
            );
            let retained = match &result {
                Ok((frame, _)) => retained_paint_bytes(frame)?,
                Err(_) => 0,
            };
            scope.finish(retained).map_err(FramePipelineError::Engine)?;
            result
        } else {
            self.build_graphics_frame(options, geometry, (profile, budget), &mut None, deferral)
        };
        let (frame, cached) = result?;
        self.observe_frame(&frame, options.columns);
        self.state.last_composite = Some(frame.composite().clone());
        self.state.last_graphics = Some(cached);
        Ok(frame)
    }

    fn build_graphics_frame(
        &mut self,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        (profile, budget): (RasterPromotionProfile, GraphicsBudget),
        rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
        deferral: &dyn crate::GraphicsDeferral,
    ) -> Result<(CommittedFrame, GraphicsFramePlan), FramePipelineError> {
        let layout = self.state.current_layout_for_columns(options.columns).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_state(
                "graphics frame requires a current retained layout",
            ))
        })?;
        geometry.require_layout(&layout).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "graphics frame geometry is stale: {error}"
            )))
        })?;
        crate::unicode::validate_unicode_profile(options.profile)
            .map_err(|_| FramePipelineError::Text(crate::TextRunError::InvalidProfile))?;
        self.diagnostics.enter(crate::FramePhase::Style);
        let paint = crate::retained_render::build_retained_paint(
            &self.state,
            &layout,
            Some(geometry),
            rich_budget,
        )?;
        self.diagnostics.enter(crate::FramePhase::Composition);
        let mut text_fonts = self.text_fonts.borrow_mut();
        let mut raster_cache = self.raster_cache.borrow_mut();
        let mut text = crate::retained_render::TextRaster::new(
            &self.state,
            &layout,
            options,
            &mut text_fonts,
            geometry.identity().cell_dimensions(),
        );
        let graphics = match crate::retained_render::derive_graphics_plan_with_budget(
            &paint,
            geometry,
            self.state.last_graphics.as_ref(),
            profile,
            self.state.revision,
            (budget, rich_budget),
            &mut crate::retained_render::RasterResources {
                text: &mut text,
                cache: &mut raster_cache,
            },
        ) {
            Ok(graphics) => graphics,
            Err(FramePipelineError::Graphics(error)) if error.is_cell_safe_limit() => {
                GraphicsFramePlan::cell_fallback_with_budget(
                    self.state.revision,
                    Some(geometry),
                    error,
                    budget,
                )
            }
            Err(error) => return Err(error),
        };
        let sidecar = text.into_sidecar();
        // A graphics plan that fell back to cells needs the complete cell layer.
        let under_graphics = !graphics.is_cell_only_fallback();
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile)
            .with_graphics_layer(under_graphics)
            .with_color_depth(options.ansi.capabilities.color_depth);
        // Placements the terminal will not display this frame are drawn by cells.
        // Such a composite is specific to that verdict, so it bypasses the cache.
        let deferred = if under_graphics {
            deferral.deferred_source_orders(&graphics)
        } else {
            BTreeSet::new()
        };
        let cached = deferred.is_empty();
        let composite = if let Some(composite) = self.state.render_cache.get(key).filter(|_| cached)
        {
            composite
        } else {
            // The cell layer lowers cell-coordinate paint; the device-pixel paint
            // only says which placements the graphics layer owns. The two cannot
            // share one build: bounds and clips come from different geometries
            // (layout cells vs the pixel witness), lengths scale differently
            // (one unit per cell vs device pixels), and the implicit border
            // width differs (a bare border color reserves a cell, not a pixel
            // line). Deriving cells from pixels would need pixel-to-cell
            // inference for sub-cell borders and radii, which the paint-list
            // cell backend deliberately dropped. This runs only on a render
            // cache miss; the text source cache is already shared.
            self.diagnostics.enter(crate::FramePhase::Style);
            let cell_paint = crate::retained_render::build_retained_paint(
                &self.state,
                &layout,
                None,
                &mut None,
            )?;
            self.diagnostics.enter(crate::FramePhase::Composition);
            let layer = if under_graphics {
                crate::frame_pipeline::CellLayer::UnderGraphics {
                    pixel_paint: paint.paint(),
                    graphics: &graphics,
                    deferred: &deferred,
                }
            } else {
                crate::frame_pipeline::CellLayer::Complete
            };
            let composite = crate::frame_pipeline::build_composite(
                &self.state,
                options,
                layer,
                cell_paint.paint(),
                sidecar,
            )?;
            if cached {
                self.state.render_cache.insert(key, composite.clone());
            }
            composite
        };
        let frame = crate::frame_pipeline::finish_frame(
            self.state.last_composite.as_ref(),
            self.state.revision,
            composite,
            options,
            paint,
            &mut self.diagnostics,
        )?
        .with_graphics(graphics);
        reserve_paint_cache(&frame, rich_budget)?;
        let cached = frame.graphics().clone();
        Ok((frame, cached))
    }

    /// Return raster-cache counters and current bounded residency.
    #[must_use]
    pub fn raster_cache_stats(&self) -> crate::RasterCacheStats {
        self.raster_cache.borrow().stats()
    }

    /// Return render-cache counters and current bounded residency.
    #[must_use]
    pub fn render_cache_stats(&self) -> RenderCacheStats {
        self.state.render_cache.stats()
    }

    /// Clear cached composed frames while retaining cumulative counters.
    pub fn clear_render_cache(&mut self) {
        self.state.render_cache.clear();
    }

    /// Forget the previously emitted screen so the next frame is encoded as a
    /// complete repaint.
    pub fn reset_frame_baseline(&mut self) {
        self.state.last_composite = None;
    }

    /// The record of the last presented frame that the next frame diffs against.
    #[must_use]
    pub fn frame_baseline(&self) -> FrameBaseline {
        FrameBaseline {
            composite: self.state.last_composite.clone(),
            graphics: self.state.last_graphics.clone(),
        }
    }

    /// Diff the next frame against `baseline` instead of the last frame this
    /// engine built, for an engine whose frames were never presented.
    pub fn restore_frame_baseline(&mut self, baseline: FrameBaseline) {
        self.state.last_composite = baseline.composite;
        self.state.last_graphics = baseline.graphics;
    }

    /// Atomically replaces the retained pointer hit map.
    ///
    /// # Errors
    ///
    /// Returns an error when a hit region is invalid or exceeds the retained bound.
    pub fn replace_hit_regions(&mut self, regions: &[HitRegion]) -> EngineResult<bool> {
        self.state.replace_hit_regions(regions)
    }

    /// Resolves a terminal-cell coordinate through the retained hit map.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinates or retained hit map are invalid.
    pub fn hit_test(&self, column: i64, row: i64) -> EngineResult<Option<HitTestResult>> {
        self.state.hit_test(column, row)
    }

    /// Resolves a pointer coordinate through the retained hit map, honoring
    /// native pointer capture before the current modal and paint geometry.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinates or retained hit map are invalid.
    pub fn resolve_pointer_hit(
        &self,
        pointer_id: u64,
        column: i64,
        row: i64,
    ) -> EngineResult<Option<HitTestResult>> {
        self.state.resolve_pointer_hit(pointer_id, column, row)
    }

    /// Resolve one pointer target, honoring capture before modal/hit geometry.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinates or retained hit map are invalid.
    pub fn resolve_pointer_target(
        &self,
        pointer_id: u64,
        column: i64,
        row: i64,
    ) -> EngineResult<Option<HostHandle>> {
        Ok(self.resolve_pointer_hit(pointer_id, column, row)?.map(|result| result.target()))
    }

    /// Returns a bounded snapshot of the native hit-test index for a query
    /// boundary that must not expose mutable engine state.
    #[must_use]
    pub fn hit_test_snapshot(&self) -> HitTestIndex {
        self.state.hit_test.clone()
    }

    /// Sets the active modal scope. Background regions are gated while it is
    /// set; `None` restores the root scope.
    ///
    /// # Errors
    ///
    /// Returns an error when `scope` is stale, foreign, or absent.
    pub fn set_modal_scope(&mut self, scope: Option<HostHandle>) -> EngineResult<()> {
        self.state.set_modal_scope(scope)
    }

    /// Returns the active modal scope, if any.
    pub const fn active_modal_scope(&self) -> Option<HostHandle> {
        self.state.hit_test.active_modal_scope()
    }

    /// Captures one pointer/contact to a current eligible hit target.
    ///
    /// # Errors
    ///
    /// Returns an error when the pointer, target, or current hit eligibility is invalid.
    pub fn capture_pointer(&mut self, pointer_id: u64, target: HostHandle) -> EngineResult<()> {
        self.state.capture_pointer(pointer_id, target)
    }

    /// Returns the current target captured by a pointer/contact.
    pub fn captured_pointer(&self, pointer_id: u64) -> Option<HostHandle> {
        self.state.captured_pointer(pointer_id)
    }

    /// Releases one pointer/contact capture.
    pub fn release_pointer_capture(&mut self, pointer_id: u64) -> Option<HostHandle> {
        self.state.hit_test.release_capture(pointer_id)
    }

    /// Returns the number of retained hit regions.
    pub fn hit_region_count(&self) -> usize {
        self.state.hit_test.region_count()
    }
}

impl EngineState {
    pub(crate) fn layout_limits(&self) -> LayoutLimits {
        LayoutLimits {
            max_nodes: self
                .retained_node_limit()
                .saturating_add(1)
                .min(crate::layout::MAX_LAYOUT_NODE_CAPACITY),
            max_depth: crate::layout::MAX_LAYOUT_DEPTH,
            max_dimension: crate::layout::MAX_LAYOUT_DIMENSION,
        }
    }

    pub(crate) fn current_layout_for_columns(&self, columns: u16) -> Option<LayoutResult> {
        (self.layout_revision == self.revision)
            .then(|| self.layout_cache.result_for_columns(columns))
            .flatten()
    }

    pub(super) fn replace_hit_regions(&mut self, regions: &[HitRegion]) -> EngineResult<bool> {
        for region in regions {
            self.require_handle(region.target)?;
            self.require_handle(region.owner)?;
            if let Some(scope) = region.modal_scope {
                self.require_handle(scope)?;
            }
        }
        if regions.iter().all(|region| {
            self.cell_fallback_ancestor(region.target.node()).is_none()
                && self.cell_fallback_ancestor(region.owner.node()).is_none()
        }) {
            return self.hit_test.replace(regions);
        }
        let eligible: Vec<_> = regions
            .iter()
            .filter(|region| {
                self.cell_fallback_ancestor(region.target.node()).is_none()
                    && self.cell_fallback_ancestor(region.owner.node()).is_none()
            })
            .cloned()
            .collect();
        self.hit_test.replace(&eligible)
    }

    pub(super) fn hit_test(&self, column: i64, row: i64) -> EngineResult<Option<HitTestResult>> {
        let Some(result) = self.hit_test.hit_test(column, row)? else {
            return Ok(None);
        };
        self.require_handle(result.target())?;
        self.require_handle(result.owner())?;
        Ok(Some(result))
    }

    pub(super) fn resolve_pointer_hit(
        &self,
        pointer_id: u64,
        column: i64,
        row: i64,
    ) -> EngineResult<Option<HitTestResult>> {
        let Some(result) = self.hit_test.resolve_pointer_hit(pointer_id, column, row)? else {
            return Ok(None);
        };
        self.require_handle(result.target())?;
        self.require_handle(result.owner())?;
        Ok(Some(result))
    }

    pub(super) fn set_modal_scope(&mut self, scope: Option<HostHandle>) -> EngineResult<()> {
        if let Some(scope) = scope {
            self.require_handle(scope)?;
        }
        self.hit_test.set_modal_scope(scope);
        Ok(())
    }

    pub(super) fn capture_pointer(
        &mut self,
        pointer_id: u64,
        target: HostHandle,
    ) -> EngineResult<()> {
        self.require_handle(target)?;
        self.hit_test.capture(pointer_id, target)
    }

    pub(super) fn captured_pointer(&self, pointer_id: u64) -> Option<HostHandle> {
        let captured = self.hit_test.captured(pointer_id)?;
        self.require_handle(captured).ok().map(|_| captured)
    }

    pub(super) fn snapshot(&self, id: NodeId) -> EngineResult<NodeSnapshot> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let parent = match node.parent {
            Some(parent) => Some(
                self.nodes
                    .get(&parent)
                    .map(|parent_node| parent_node.handle)
                    .ok_or_else(|| EngineError::internal("retained parent disappeared"))?,
            ),
            None => None,
        };
        let children = node
            .children
            .iter()
            .map(|child| {
                self.nodes
                    .get(child)
                    .map(|child_node| child_node.handle)
                    .ok_or_else(|| EngineError::internal("retained child disappeared"))
            })
            .collect::<EngineResult<Vec<_>>>()?;
        Ok(NodeSnapshot {
            handle: node.handle,
            kind: node.kind,
            parent,
            children,
            text: node.text.clone(),
            callback: node.callback,
            properties: node.properties.clone(),
            styles: node.styles.clone(),
            class_source: node.class_source.clone(),
            custom_paint: node.custom_paint.clone(),
            dirty: node.dirty,
        })
    }
}
