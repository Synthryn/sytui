use super::{
    AnsiFrame, BTreeMap, CommittedFrame, DirtyFlags, DirtyState, Engine, EngineError, EngineResult,
    EngineState, FramePipelineError, FramePipelineOptions, GraphicsBudget, GraphicsFramePlan,
    GraphicsFramePlanError, HitRegion, HitTestIndex, HitTestResult, HostHandle,
    IntrinsicMeasurementStats, InvalidationState, LayoutAdapter, LayoutError, LayoutLimits,
    LayoutMapper, LayoutOverlay, LayoutRequest, LayoutResult, LayoutViewport,
    LayoutVisibleChildAnchor, LayoutWorkStats, NodeId, NodeSnapshot, NodeSnapshotRef,
    PixelGeometry, RasterPromotionProfile, RenderCacheKey, RenderCacheStats, render,
};

impl Engine {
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
        let (root, mapped_nodes) = LayoutMapper::new(limits)
            .map_state_with_count(&self.state, &BTreeMap::new(), viewport)
            .map_err(LayoutError::from)?;
        let request =
            LayoutRequest { viewport, root, conditions: Vec::new(), overlays: Vec::new() };
        let scroll_intents = self.state.pending_scroll_intents.iter().copied().collect::<Vec<_>>();
        let result = LayoutAdapter::with_limits_and_measurement_limits(
            limits,
            self.state.intrinsic_measurements.limits(),
        )
        .solve_incremental_with_cache_and_intents(
            &request,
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
        let limits = self.state.layout_limits();
        self.state.validate_overlay_owners(&overlays)?;
        let dirty_ids = self.state.layout_dirty_ids();
        let (root, mapped_nodes) = LayoutMapper::new(limits)
            .map_state_with_count(&self.state, &BTreeMap::new(), viewport)
            .map_err(LayoutError::from)?;
        let request = LayoutRequest { viewport, root, conditions: Vec::new(), overlays };
        let scroll_intents = self.state.pending_scroll_intents.iter().copied().collect::<Vec<_>>();
        let result = LayoutAdapter::with_limits_and_measurement_limits(
            limits,
            self.state.intrinsic_measurements.limits(),
        )
        .solve_incremental_with_cache_and_intents(
            &request,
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

    /// Render retained text nodes into a bounded fixed-column ANSI frame.
    ///
    /// # Errors
    ///
    /// Returns an error when retained text or the requested width violates render bounds.
    pub fn render_ansi(&self, columns: u16) -> EngineResult<AnsiFrame> {
        self.render_ansi_with_profile(columns, crate::default_unicode_profile())
    }

    /// Render retained text nodes using one selected Unicode profile.
    ///
    /// # Errors
    ///
    /// Returns an error when the profile, retained text, or requested width is invalid.
    pub fn render_ansi_with_profile(
        &self,
        columns: u16,
        profile: crate::UnicodeProfile,
    ) -> EngineResult<AnsiFrame> {
        crate::frame_pipeline::validate_cell_opacity(&self.state, None, None, true)
            .map_err(|error| EngineError::invalid_input(error.to_string()))?;
        render::render(&self.state, columns, profile)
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
        self.commit_frame_with_options_mode(&options, None)
    }

    fn commit_frame_with_options_mode(
        &mut self,
        options: &FramePipelineOptions,
        graphics: Option<&GraphicsFramePlan>,
    ) -> Result<CommittedFrame, FramePipelineError> {
        let layout = self.state.current_layout_for_columns(options.columns);
        crate::frame_pipeline::validate_cell_opacity(
            &self.state,
            layout.as_ref(),
            graphics,
            false,
        )?;
        crate::unicode::validate_unicode_profile(options.profile)
            .map_err(|_| FramePipelineError::Text(crate::TextRunError::InvalidProfile))?;
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile);
        let composite = if let Some(composite) = self.state.render_cache.get(key) {
            composite
        } else {
            let composite = crate::frame_pipeline::build_composite(
                &self.state,
                options,
                crate::frame_pipeline::CellLayer::Complete,
            )?;
            self.state.render_cache.insert(key, composite.clone());
            composite
        };
        let frame = crate::frame_pipeline::finish_frame(
            self.state.last_composite.as_ref(),
            self.state.revision,
            composite,
            options,
        )?;
        self.state.last_composite = Some(frame.composite().clone());
        self.state.last_graphics = None;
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
        self.commit_graphics_with_rich_budget(&options, &geometry, profile, budget, None)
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
    ) -> Result<CommittedFrame, FramePipelineError> {
        if let Some(geometry) = geometry {
            return self.commit_graphics_with_rich_budget(
                &options,
                geometry,
                RasterPromotionProfile::conservative(),
                GraphicsBudget::default(),
                Some(budget),
            );
        }
        let previous = self
            .state
            .last_graphics
            .as_ref()
            .map_or(Some(0), |graphics| {
                graphics.rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Resident)
            })
            .ok_or_else(|| {
                FramePipelineError::Engine(EngineError::invalid_input(
                    "rich frame storage overflowed",
                ))
            })?;
        let frame = self.commit_frame_with_options(options)?;
        budget.release_after_drop(previous).map_err(FramePipelineError::Engine)?;
        Ok(frame)
    }

    fn commit_graphics_with_rich_budget(
        &mut self,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        profile: RasterPromotionProfile,
        budget: GraphicsBudget,
        mut rich_budget: Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<CommittedFrame, FramePipelineError> {
        let previous = if rich_budget.is_some() {
            self.state
                .last_graphics
                .as_ref()
                .map_or(Some(0), |graphics| {
                    graphics.rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Resident)
                })
                .ok_or_else(|| {
                    FramePipelineError::Engine(EngineError::invalid_input(
                        "rich frame storage overflowed",
                    ))
                })?
        } else {
            0
        };
        let result = if rich_budget.is_some() {
            let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut rich_budget);
            let result = self.build_graphics_frame(
                options,
                geometry,
                profile,
                budget,
                &mut Some(&mut scope),
            );
            let retained = match &result {
                Ok((frame, cached)) => frame
                    .graphics()
                    .rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Resident)
                    .and_then(|bytes| {
                        bytes.checked_add(cached.rich_style_bytes(
                            crate::rich_style_budget::RichStyleMeasure::Resident,
                        )?)
                    })
                    .ok_or_else(|| {
                        FramePipelineError::Engine(EngineError::invalid_input(
                            "rich frame storage overflowed",
                        ))
                    })?,
                Err(_) => 0,
            };
            scope.finish(retained).map_err(FramePipelineError::Engine)?;
            result
        } else {
            self.build_graphics_frame(options, geometry, profile, budget, &mut None)
        };
        let (frame, cached) = result?;
        self.state.last_composite = Some(frame.composite().clone());
        self.state.last_graphics = Some(cached);
        crate::rich_style_budget::release_rich(&mut rich_budget, previous)
            .map_err(FramePipelineError::Engine)?;
        Ok(frame)
    }

    fn build_graphics_frame(
        &mut self,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        profile: RasterPromotionProfile,
        budget: GraphicsBudget,
        rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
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
        let graphics = match crate::retained_render::derive_graphics_plan_with_budget(
            &self.state,
            &layout,
            geometry,
            self.state.last_graphics.as_ref(),
            profile,
            self.state.revision,
            (budget, rich_budget),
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
        crate::frame_pipeline::validate_cell_opacity(
            &self.state,
            Some(&layout),
            Some(&graphics),
            false,
        )?;
        // A graphics plan that fell back to cells needs the complete cell layer.
        let layer = if graphics.is_cell_only_fallback() {
            crate::frame_pipeline::CellLayer::Complete
        } else {
            crate::frame_pipeline::CellLayer::UnderGraphics
        };
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile)
            .with_graphics_layer(layer == crate::frame_pipeline::CellLayer::UnderGraphics);
        let composite = if let Some(composite) = self.state.render_cache.get(key) {
            composite
        } else {
            let composite = crate::frame_pipeline::build_composite(&self.state, options, layer)?;
            self.state.render_cache.insert(key, composite.clone());
            composite
        };
        let frame = crate::frame_pipeline::finish_frame(
            self.state.last_composite.as_ref(),
            self.state.revision,
            composite,
            options,
        )?
        .with_graphics(graphics);
        if rich_budget.is_some() {
            let bytes = frame
                .graphics()
                .rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Clone)
                .ok_or_else(|| {
                    FramePipelineError::Engine(EngineError::invalid_input(
                        "rich frame clone storage overflowed",
                    ))
                })?;
            crate::rich_style_budget::reserve_rich(rich_budget, bytes)
                .map_err(FramePipelineError::Engine)?;
        }
        let cached = frame.graphics().clone();
        Ok((frame, cached))
    }

    /// Compatibility spelling for [`Self::commit_frame_with_pixel_geometry`].
    ///
    /// # Errors
    ///
    /// Returns an error when the geometry is stale or retained graphics work
    /// cannot be bounded.
    pub fn commit_frame_with_geometry(
        &mut self,
        options: FramePipelineOptions,
        geometry: PixelGeometry,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.commit_frame_with_pixel_geometry(options, geometry)
    }

    /// Assemble a cell frame and retain one independently validated graphics
    /// plan alongside it.
    ///
    /// The plan remains renderer-neutral; terminal protocol lowering belongs
    /// to the caller's terminal adapter.
    ///
    /// # Errors
    ///
    /// Returns an error when cell or graphics frame admission fails.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "A graphics-frame build consumes one immutable option snapshot at its boundary."
    )]
    pub fn commit_frame_with_graphics_plan(
        &mut self,
        options: FramePipelineOptions,
        graphics: GraphicsFramePlan,
    ) -> Result<CommittedFrame, FramePipelineError> {
        if graphics.revision() != self.state.revision {
            return Err(FramePipelineError::Graphics(GraphicsFramePlanError::stale(
                "manual graphics frame revision does not match the retained revision",
            )));
        }
        let graphics = match graphics.validate() {
            Ok(()) => graphics,
            Err(error) if error.is_cell_safe_limit() => {
                GraphicsFramePlan::cell_fallback_with_budget(
                    self.state.revision,
                    graphics.pixel_geometry(),
                    error,
                    graphics.budget(),
                )
            }
            Err(error) => return Err(FramePipelineError::Graphics(error)),
        };
        if !graphics.is_empty() && graphics.pixel_geometry().is_none() {
            return Err(FramePipelineError::Graphics(GraphicsFramePlanError::stale(
                "manual graphics frame requires current pixel geometry",
            )));
        }
        if let Some(layout) = self.state.current_layout_for_columns(options.columns) {
            if let Some(pixel_geometry) = graphics.pixel_geometry() {
                pixel_geometry.require_layout(&layout).map_err(|error| {
                    FramePipelineError::Graphics(GraphicsFramePlanError::stale(format!(
                        "manual graphics frame geometry is stale: {error}"
                    )))
                })?;
            }
        } else if graphics.pixel_geometry().is_some() && !self.state.nodes.is_empty() {
            return Err(FramePipelineError::Graphics(GraphicsFramePlanError::stale(
                "manual graphics frame requires the current retained layout",
            )));
        }
        let frame =
            self.commit_frame_with_options_mode(&options, Some(&graphics))?.with_graphics(graphics);
        self.state.last_graphics = Some(frame.graphics().clone());
        Ok(frame)
    }

    /// Compatibility spelling for [`Self::commit_frame_with_graphics_plan`].
    ///
    /// # Errors
    ///
    /// Returns an error when cell or graphics frame admission fails.
    pub fn commit_frame_with_graphics(
        &mut self,
        options: FramePipelineOptions,
        graphics: GraphicsFramePlan,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.commit_frame_with_graphics_plan(options, graphics)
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
    pub(super) fn layout_limits(&self) -> LayoutLimits {
        LayoutLimits {
            max_nodes: usize::try_from(self.limits.max_records())
                .unwrap_or(usize::MAX)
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
        self.hit_test.replace(regions)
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
