use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, CallbackToken,
    CustomPaintCapability as ProtocolCustomPaintCapability,
    CustomPaintCellFallback as ProtocolCustomPaintCellFallback,
    CustomPaintFallback as ProtocolCustomPaintFallback,
    CustomPaintNodeValue as ProtocolCustomPaintNodeValue,
    CustomPaintPathCommand as ProtocolCustomPaintPathCommand,
    CustomPaintPayload as ProtocolCustomPaintPayload,
    CustomPaintSemanticRole as ProtocolCustomPaintSemanticRole, HostHandle, Limits, Mutation,
    MutationBatch, NodeGeneration, NodeId, PropertyValue, ProtocolError, SessionId,
};

use crate::layout_mapping::{LayoutMapper, SYNTHETIC_LAYOUT_ROOT_ID};
use crate::node::RetainedNode;
use crate::render;
use crate::style_ir::StyleIR;

const STYLE_CLASS_DIRTY_FLAGS: DirtyFlags =
    DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST);
use crate::{
    AnsiFrame, CommittedFrame, DirtyFlags, DirtyState, EngineError, EngineResult,
    FramePipelineError, FramePipelineOptions, GraphicsBudget, GraphicsFramePlan,
    GraphicsFramePlanError, HandleArena, HitRegion, HitTestIndex, HitTestResult,
    IntrinsicMeasurementCache, IntrinsicMeasurementLimits, IntrinsicMeasurementStats,
    InvalidationRevision, InvalidationState, LayoutAdapter, LayoutCache, LayoutError, LayoutLimits,
    LayoutOverlay, LayoutRequest, LayoutResult, LayoutViewport, LayoutWorkStats, MAX_HIT_REGIONS,
    NodeKind, NodeSnapshot, PixelGeometry, RasterPromotionProfile, RelationshipNode, RenderCache,
    RenderCacheKey, RenderCacheStats, ScreenBuffer, StyleCacheContext, StyleCacheNodeIdentity,
    StyleCatalog, StyleDynamicClassCompiler, StyleLocalStateKey, StyleLocalVariantContext,
    StyleProgram, StyleProgramId, StyleRelationshipKind, StyleRelationshipPredicate, StyleTheme,
};

/// Opaque retained engine state.
#[derive(Clone, Debug, Default)]
pub struct Engine {
    state: EngineState,
}

impl Engine {
    /// Creates an empty engine with the protocol's default bounds.
    pub fn new() -> Self {
        Self::with_limits(Limits::default())
    }

    /// Creates an empty engine with explicit retained-tree bounds.
    pub fn with_limits(limits: Limits) -> Self {
        Self { state: EngineState::new(limits, IntrinsicMeasurementLimits::default()) }
    }

    /// Creates an empty engine with explicit intrinsic measurement bounds.
    pub fn with_measurement_limits(measurement_limits: IntrinsicMeasurementLimits) -> Self {
        Self { state: EngineState::new(Limits::default(), measurement_limits) }
    }

    /// Creates an empty engine with explicit retained and measurement bounds.
    pub fn with_limits_and_measurement_limits(
        limits: Limits,
        measurement_limits: IntrinsicMeasurementLimits,
    ) -> Self {
        Self { state: EngineState::new(limits, measurement_limits) }
    }

    /// Applies a validated mutation batch atomically.
    ///
    /// A failed operation is applied only to a cloned candidate state. The
    /// current tree, session, and committed transaction therefore remain
    /// unchanged when validation fails.
    ///
    /// # Errors
    ///
    /// Returns an error when the batch is invalid for the current retained tree.
    pub fn apply_batch(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        let mut candidate = self.state.clone();
        candidate.apply_batch(batch)?;
        self.state = candidate;
        Ok(())
    }

    /// Alias for [`Self::apply_batch`].
    ///
    /// # Errors
    ///
    /// Returns an error when the batch is invalid for the current retained tree.
    pub fn apply(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        self.apply_batch(batch)
    }

    /// Register one already-compiled style program for parameter mutations.
    ///
    /// # Errors
    ///
    /// Returns an error when the program was compiled against another catalog,
    /// is already registered, or the program registry is full.
    pub fn register_style_program(
        &mut self,
        catalog: &StyleCatalog,
        program: StyleProgram,
    ) -> EngineResult<StyleProgramId> {
        self.state.register_style_program(catalog, program)
    }

    /// Return one registered style program for read-only inspection.
    pub fn style_program(&self, program: StyleProgramId) -> Option<&StyleProgram> {
        self.state.style_programs.get(&program)
    }

    /// Remove one registered style program.
    pub fn unregister_style_program(&mut self, program: StyleProgramId) -> Option<StyleProgram> {
        self.state.style_programs.remove(&program)
    }

    /// Configure runtime evidence used by subsequent dynamic class mutations.
    ///
    /// Context-dependent class prefixes without an owning runtime boundary
    /// remain rejected or inactive; responsive and container variants belong
    /// to [`crate::ResponsiveVariantProgram`].
    pub fn set_style_cache_context(&mut self, context: StyleCacheContext) {
        self.state.style_context_changed |= self.state.style_cache_context != context;
        self.state.style_cache_context = context;
    }

    /// Replace committed node-local style evidence for the next mutation
    /// transaction.
    ///
    /// Evidence is keyed by retained node identity and generation. The
    /// candidate tree validates those identities after the batch has applied,
    /// so evidence for nodes created in the same transaction is admitted
    /// without a second mutation path.
    ///
    /// # Errors
    ///
    /// Returns an error when the bounded evidence collection contains duplicate
    /// node identities.
    pub fn set_style_state_evidence(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    ) -> EngineResult<()> {
        let mut candidate = self.state.clone();
        candidate.replace_style_state_evidence(evidence)?;
        self.state = candidate;
        Ok(())
    }

    /// Configure runtime style evidence while constructing an engine.
    #[must_use]
    pub fn with_style_cache_context(mut self, context: StyleCacheContext) -> Self {
        self.set_style_cache_context(context);
        self
    }

    /// Returns whether the engine has no retained nodes.
    pub fn is_empty(&self) -> bool {
        self.state.nodes.is_empty()
    }

    /// Returns the number of retained nodes.
    pub fn node_count(&self) -> usize {
        self.state.nodes.len()
    }

    /// Returns the session currently owning this tree.
    pub const fn session(&self) -> Option<SessionId> {
        self.state.session
    }

    /// Returns the most recently accepted transaction, if any.
    pub const fn last_transaction(&self) -> Option<sytui_protocol::TransactionId> {
        self.state.last_transaction
    }

    /// Returns the bounded committed revision of retained invalidation state.
    pub const fn revision(&self) -> InvalidationRevision {
        self.state.revision
    }

    #[cfg(test)]
    pub(crate) fn set_revision_for_test(&mut self, revision: InvalidationRevision) {
        self.state.revision = revision;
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

    /// Clears selected dirty categories for one retained handle.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale, foreign, or absent.
    pub fn clear_dirty(&mut self, handle: HostHandle, flags: DirtyFlags) -> EngineResult<()> {
        let id = self.state.require_handle(handle)?;
        self.state
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .dirty
            .clear(flags);
        Ok(())
    }

    /// Clears selected dirty categories for every retained node.
    pub fn clear_dirty_all(&mut self, flags: DirtyFlags) {
        for node in self.state.nodes.values_mut() {
            node.dirty.clear(flags);
        }
    }

    /// Clears every dirty category for every retained node.
    pub fn clear_all_dirty(&mut self) {
        self.clear_dirty_all(DirtyFlags::ALL);
    }

    /// Returns root handles in retained creation order.
    pub fn roots(&self) -> Vec<HostHandle> {
        self.state
            .roots
            .iter()
            .filter_map(|id| self.state.nodes.get(id).map(|node| node.handle))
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

    /// Reserve one generation-checked handle for an owner-thread mutation
    /// transaction.
    pub(crate) fn reserve_host_handle(&mut self, session: SessionId) -> EngineResult<HostHandle> {
        self.state.reserve_host_handle(session)
    }

    /// Abandon handles reserved by an owner-thread transaction.
    pub(crate) fn abandon_host_handles(
        &mut self,
        session: SessionId,
        handles: &[HostHandle],
    ) -> EngineResult<()> {
        self.state.abandon_host_handles(session, handles)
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
        if dirty_ids.is_empty() && self.state.layout_revision == self.state.revision {
            if let Some(result) = self.state.layout_cache.no_op_result_for_viewport(viewport) {
                return Ok(result);
            }
        }
        let (root, mapped_nodes) = LayoutMapper::new(limits)
            .map_state_with_count(&self.state, &BTreeMap::new(), viewport)
            .map_err(LayoutError::from)?;
        let request =
            LayoutRequest { viewport, root, conditions: Vec::new(), overlays: Vec::new() };
        let result = LayoutAdapter::with_limits_and_measurement_limits(
            limits,
            self.state.intrinsic_measurements.limits(),
        )
        .solve_incremental_with_cache(
            &request,
            &mut self.state.layout_cache,
            &dirty_ids,
            &mut self.state.intrinsic_measurements,
        )?;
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
        let result = LayoutAdapter::with_limits_and_measurement_limits(
            limits,
            self.state.intrinsic_measurements.limits(),
        )
        .solve_incremental_with_cache(
            &request,
            &mut self.state.layout_cache,
            &dirty_ids,
            &mut self.state.intrinsic_measurements,
        )?;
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
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile);
        let composite = if let Some(composite) = self.state.render_cache.get(key) {
            composite
        } else {
            let composite = crate::frame_pipeline::build_composite(&self.state, &options)?;
            self.state.render_cache.insert(key, composite.clone());
            composite
        };
        let frame = crate::frame_pipeline::finish_frame(
            self.state.last_screen.as_ref(),
            self.state.revision,
            composite,
            &options,
        )?;
        self.state.last_screen = Some(frame.screen().clone());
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
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile);
        let composite = if let Some(composite) = self.state.render_cache.get(key) {
            composite
        } else {
            let composite = crate::frame_pipeline::build_composite(&self.state, &options)?;
            self.state.render_cache.insert(key, composite.clone());
            composite
        };
        let graphics = match crate::retained_render::derive_graphics_plan_with_budget(
            &self.state,
            &layout,
            &geometry,
            self.state.last_graphics.as_ref(),
            profile,
            self.state.revision,
            budget,
        ) {
            Ok(graphics) => graphics,
            Err(FramePipelineError::Graphics(error)) if error.is_cell_safe_limit() => {
                GraphicsFramePlan::cell_fallback_with_budget(
                    self.state.revision,
                    Some(&geometry),
                    error,
                    budget,
                )
            }
            Err(error) => return Err(error),
        };
        let frame = crate::frame_pipeline::finish_frame(
            self.state.last_screen.as_ref(),
            self.state.revision,
            composite,
            &options,
        )?
        .with_graphics(graphics);
        self.state.last_screen = Some(frame.screen().clone());
        self.state.last_graphics = Some(frame.graphics().clone());
        Ok(frame)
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
        let frame = self.commit_frame_with_options(options)?.with_graphics(graphics);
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
        self.state.last_screen = None;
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

#[derive(Clone, Debug)]
pub(crate) struct EngineState {
    limits: Limits,
    pub(crate) nodes: BTreeMap<NodeId, RetainedNode>,
    pub(crate) roots: Vec<NodeId>,
    session: Option<SessionId>,
    handles: Option<HandleArena>,
    detached: BTreeSet<NodeId>,
    hit_test: HitTestIndex,
    intrinsic_measurements: IntrinsicMeasurementCache,
    layout_cache: LayoutCache,
    layout_revision: InvalidationRevision,
    render_cache: RenderCache,
    last_screen: Option<ScreenBuffer>,
    last_graphics: Option<GraphicsFramePlan>,
    last_transaction: Option<sytui_protocol::TransactionId>,
    revision: InvalidationRevision,
    style_programs: BTreeMap<StyleProgramId, StyleProgram>,
    style_compiler: Option<StyleDynamicClassCompiler<'static>>,
    style_cache_context: StyleCacheContext,
    style_state_evidence: BTreeMap<u64, (u64, StyleLocalVariantContext)>,
    style_context_changed: bool,
    style_state_changed: bool,
    style_theme: StyleTheme,
    custom_paint_registry: crate::CustomPaintRegistry,
}

impl Default for EngineState {
    fn default() -> Self {
        Self::new(Limits::default(), IntrinsicMeasurementLimits::default())
    }
}

impl EngineState {
    fn new(limits: Limits, measurement_limits: IntrinsicMeasurementLimits) -> Self {
        let max_hit_regions =
            usize::try_from(limits.max_records()).unwrap_or(MAX_HIT_REGIONS).min(MAX_HIT_REGIONS);
        Self {
            limits,
            session: None,
            handles: None,
            nodes: BTreeMap::new(),
            roots: Vec::new(),
            detached: BTreeSet::new(),
            hit_test: HitTestIndex::with_max_regions(max_hit_regions),
            intrinsic_measurements: IntrinsicMeasurementCache::unvalidated(measurement_limits),
            layout_cache: LayoutCache::new(),
            layout_revision: 0,
            render_cache: RenderCache::default(),
            last_screen: None,
            last_graphics: None,
            last_transaction: None,
            revision: 0,
            style_programs: BTreeMap::new(),
            style_compiler: crate::canonical_style_catalog()
                .ok()
                .map(StyleDynamicClassCompiler::new),
            style_cache_context: StyleCacheContext::new(),
            style_state_evidence: BTreeMap::new(),
            style_context_changed: false,
            style_state_changed: false,
            style_theme: StyleTheme::new(),
            custom_paint_registry: crate::CustomPaintRegistry::new(),
        }
    }

    fn layout_limits(&self) -> LayoutLimits {
        LayoutLimits {
            max_nodes: usize::try_from(self.limits.max_records())
                .unwrap_or(usize::MAX)
                .saturating_add(1)
                .min(crate::layout::MAX_LAYOUT_NODE_CAPACITY),
            max_depth: crate::layout::MAX_LAYOUT_DEPTH,
            max_dimension: crate::layout::MAX_LAYOUT_DIMENSION,
        }
    }

    fn apply_batch(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        CURRENT_PROTOCOL_REVISION.require_compatible(batch.revision()).map_err(protocol_error)?;
        let operations = batch.operations();
        if operations.is_empty() {
            return Err(EngineError::invalid_input("mutation batch must not be empty"));
        }

        let mut pending_dirty = BTreeMap::new();
        let mut style_parameter_changed = false;
        let mut commit = None;
        for (index, operation) in operations.iter().enumerate() {
            if matches!(operation, Mutation::Commit { .. }) {
                if index + 1 != operations.len() || commit.is_some() {
                    return Err(EngineError::invalid_input(
                        "mutation commit must occur exactly once and be last",
                    ));
                }
                if let Mutation::Commit { transaction } = operation {
                    commit = Some(*transaction);
                }
                continue;
            }
            if commit.is_some() {
                return Err(EngineError::invalid_input("mutation occurs after commit"));
            }
            self.style_context_changed |= matches!(
                operation,
                Mutation::CreateRoot { .. }
                    | Mutation::CreateView { .. }
                    | Mutation::CreateText { .. }
                    | Mutation::Append { .. }
                    | Mutation::Remove { .. }
                    | Mutation::Delete { .. }
                    | Mutation::InsertBefore { .. }
            );
            let targets = self.operation_targets(operation);
            self.invalidate_intrinsic_before(operation);
            if self.apply_operation(operation)? {
                style_parameter_changed |= matches!(operation, Mutation::SetStyleParameter { .. });
                self.invalidate_intrinsic_measurements(operation, &targets);
                let flags = dirty_flags(operation);
                for target in targets {
                    self.collect_dirty(target, flags, &mut pending_dirty);
                }
            }
        }

        let Some(transaction) = commit else {
            return Err(EngineError::invalid_input("mutation batch is missing commit"));
        };
        if self.style_context_changed || self.style_state_changed {
            self.refresh_style_classes(&mut pending_dirty)?;
        }
        if !pending_dirty.is_empty() || style_parameter_changed {
            self.render_cache.clear();
            let revision = self.next_revision()?;
            for ((node_id, generation), flags) in pending_dirty {
                if let Some(node) = self.nodes.get_mut(&node_id) {
                    if node.handle.generation() == generation {
                        node.dirty.mark(flags, revision);
                    }
                }
            }
            self.revision = revision;
        }
        self.last_transaction = Some(transaction);
        self.validate_invariants()
    }

    fn replace_style_state_evidence(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    ) -> EngineResult<()> {
        let maximum = usize::try_from(self.limits.max_records()).unwrap_or(usize::MAX);
        if evidence.len() > maximum {
            return Err(EngineError::invalid_input(
                "style state evidence exceeds the retained node limit",
            ));
        }
        let mut next = BTreeMap::new();
        for (identity, context) in evidence {
            if identity.id == 0 || identity.generation == 0 {
                return Err(EngineError::invalid_input(
                    "style state evidence identities must be non-zero",
                ));
            }
            if next.insert(identity.id, (identity.generation, context.clone())).is_some() {
                return Err(EngineError::invalid_input(
                    "style state evidence contains duplicate node identities",
                ));
            }
        }
        self.style_state_changed |= self.style_state_evidence != next;
        self.style_state_evidence = next;
        Ok(())
    }

    fn refresh_style_classes(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) -> EngineResult<()> {
        self.validate_style_state_evidence()?;
        let sources = self
            .nodes
            .values()
            .filter(|node| !node.class_source.is_empty())
            .map(|node| (node.handle, node.class_source.clone()))
            .collect::<Vec<_>>();
        let mut updates = Vec::with_capacity(sources.len());
        for (handle, source) in sources {
            let context = self.style_context_for_node(handle.node())?;
            let source = self.style_source_for_node(handle.node(), &source)?;
            let compiler = self.style_compiler.as_mut().ok_or_else(|| {
                EngineError::invalid_state("canonical style catalog is unavailable")
            })?;
            let program =
                compiler.compile(&source, &self.style_theme, context).map_err(|error| {
                    EngineError::invalid_input(format!("style class compilation failed: {error}"))
                })?;
            let styles = style_program_values(compiler.catalog(), &program)?;
            updates.push((handle, styles));
        }

        for (handle, styles) in updates {
            let Some(node) = self.nodes.get_mut(&handle.node()) else {
                return Err(EngineError::internal("validated style node disappeared"));
            };
            if node.class_styles == styles {
                continue;
            }
            node.class_styles = styles;
            rebuild_styles(node);
            pending_dirty
                .entry((handle.node(), handle.generation()))
                .and_modify(|flags| *flags |= STYLE_CLASS_DIRTY_FLAGS)
                .or_insert(STYLE_CLASS_DIRTY_FLAGS);
        }
        self.style_context_changed = false;
        self.style_state_changed = false;
        Ok(())
    }

    fn validate_style_state_evidence(&self) -> EngineResult<()> {
        for (node_id, (generation, _)) in &self.style_state_evidence {
            let Some(node) = self.nodes.get(&NodeId::new(*node_id).map_err(|_| {
                EngineError::invalid_input("style state evidence node ID is invalid")
            })?) else {
                return Err(EngineError::invalid_input(
                    "style state evidence references an absent node",
                ));
            };
            if node.handle.generation().get() != *generation {
                return Err(EngineError::invalid_input(
                    "style state evidence references a stale node generation",
                ));
            }
        }
        Ok(())
    }

    fn style_context_for_node(&self, node_id: NodeId) -> EngineResult<StyleCacheContext> {
        let node = self
            .nodes
            .get(&node_id)
            .ok_or_else(|| EngineError::invalid_input("style state target node is absent"))?;
        let generation = node.handle.generation().get();
        let identity = StyleCacheNodeIdentity::new(node_id.get(), generation);
        let relationship = RelationshipNode::new(node_id, node.handle.generation());
        let mut context = self
            .style_cache_context
            .with_state(identity, generation)
            .with_relationship(relationship, generation);
        if let Some((evidence_generation, evidence)) = self.style_state_evidence.get(&node_id.get())
        {
            if *evidence_generation != generation {
                return Err(EngineError::invalid_input(
                    "style state evidence references a stale node generation",
                ));
            }
            for state in StyleLocalStateKey::ALL {
                if let Some(value) = evidence.state(state) {
                    context = context.with_local_variant_state(state, value);
                }
            }
        }

        let ancestors = self.ancestor_ids(node.parent);
        let peers = self
            .nodes
            .get(&node_id)
            .and_then(|entry| entry.parent)
            .and_then(|parent| self.nodes.get(&parent))
            .and_then(|parent| {
                parent
                    .children
                    .iter()
                    .position(|child| *child == node_id)
                    .map(|index| &parent.children[..index])
            })
            .unwrap_or(&[]);
        for state in StyleLocalStateKey::ALL {
            let group = ancestors.iter().any(|source| self.state_active(*source, state));
            let peer = peers.iter().any(|source| self.state_active(*source, state));
            context = context
                .with_relationship_variant_state(StyleRelationshipKind::Group, state, group)
                .with_relationship_variant_state(StyleRelationshipKind::Peer, state, peer);
        }
        Ok(context)
    }

    fn state_active(&self, node_id: NodeId, state: StyleLocalStateKey) -> bool {
        let Some((_, evidence)) = self.style_state_evidence.get(&node_id.get()) else {
            return false;
        };
        evidence.state(state) == Some(true)
            && (!matches!(state, StyleLocalStateKey::Hover)
                || evidence.mouse == Some(true)
                || self.style_cache_context.local_mouse() == Some(true))
    }

    fn style_source_for_node(&self, node_id: NodeId, source: &str) -> EngineResult<String> {
        let classes = crate::tokenize_utility_list(source).map_err(|error| {
            EngineError::invalid_input(format!("style class compilation failed: {error}"))
        })?;
        let relationship_program =
            crate::compile_style_relationship_variants(&classes).map_err(|error| {
                EngineError::invalid_input(format!(
                    "style relationship compilation failed: {error}"
                ))
            })?;
        let mut active_tokens = Vec::with_capacity(classes.len());
        for (index, token) in classes.iter().enumerate() {
            let variant = relationship_program.variants().get(index).ok_or_else(|| {
                EngineError::internal("style relationship program lost token provenance")
            })?;
            if !variant
                .predicates()
                .iter()
                .all(|predicate| self.relationship_predicate_active(node_id, predicate))
            {
                continue;
            }
            if token
                .prefixes()
                .iter()
                .filter_map(parse_local_data_prefix)
                .any(|(key, value)| !self.local_data_predicate_active(node_id, &key, &value))
            {
                continue;
            }
            let prefixes = token
                .prefixes()
                .iter()
                .filter(|prefix| {
                    let name = prefix.unescaped();
                    !name.starts_with("group-")
                        && !name.starts_with("peer-")
                        && parse_local_data_prefix(prefix).is_none()
                })
                .map(crate::UtilityVariantPrefix::raw)
                .collect::<Vec<_>>();
            if prefixes.is_empty() {
                active_tokens.push(token.body().to_owned());
            } else {
                active_tokens.push(format!("{}:{}", prefixes.join(":"), token.body()));
            }
        }
        Ok(active_tokens.join(" "))
    }

    fn relationship_predicate_active(
        &self,
        target: NodeId,
        predicate: &StyleRelationshipPredicate,
    ) -> bool {
        let sources = match predicate.kind() {
            StyleRelationshipKind::Group => {
                self.ancestor_ids(self.nodes.get(&target).and_then(|node| node.parent))
            }
            StyleRelationshipKind::Peer => self.preceding_sibling_ids(target),
        };
        sources.iter().any(|source| self.local_predicate_active(*source, predicate.local()))
    }

    fn local_predicate_active(
        &self,
        node: NodeId,
        predicate: &crate::StyleLocalVariantPredicate,
    ) -> bool {
        match predicate {
            crate::StyleLocalVariantPredicate::State(state) => self.state_active(node, *state),
            crate::StyleLocalVariantPredicate::Data { key, value } => {
                self.style_state_evidence
                    .get(&node.get())
                    .and_then(|(_, evidence)| evidence.data_state(key))
                    == Some(value.as_str())
            }
        }
    }

    fn local_data_predicate_active(&self, node: NodeId, key: &str, value: &str) -> bool {
        self.style_state_evidence
            .get(&node.get())
            .and_then(|(_, evidence)| evidence.data_state(key))
            == Some(value)
    }

    fn preceding_sibling_ids(&self, target: NodeId) -> Vec<NodeId> {
        let Some(parent) = self.nodes.get(&target).and_then(|node| node.parent) else {
            return Vec::new();
        };
        let Some(parent) = self.nodes.get(&parent) else { return Vec::new() };
        let Some(position) = parent.children.iter().position(|child| *child == target) else {
            return Vec::new();
        };
        parent.children[..position].to_vec()
    }

    fn ancestor_ids(&self, mut current: Option<NodeId>) -> Vec<NodeId> {
        let mut ancestors = Vec::new();
        let mut seen = BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) || ancestors.len() >= crate::MAX_LAYOUT_DEPTH {
                break;
            }
            ancestors.push(id);
            current = self.nodes.get(&id).and_then(|node| node.parent);
        }
        ancestors
    }

    fn register_style_program(
        &mut self,
        catalog: &StyleCatalog,
        program: StyleProgram,
    ) -> EngineResult<StyleProgramId> {
        if program.catalog_identity() != crate::StyleCatalogIdentity::from_catalog(catalog) {
            return Err(EngineError::invalid_input(
                "style program was compiled against a different catalog revision",
            ));
        }
        if self.style_programs.len() >= crate::style_program::MAX_STYLE_PROGRAMS {
            return Err(EngineError::invalid_state("style program registry limit exceeded"));
        }
        let id = program.id();
        if self.style_programs.contains_key(&id) {
            return Err(EngineError::invalid_state("style program identity is already registered"));
        }
        self.style_programs.insert(id, program);
        Ok(id)
    }

    fn invalidate_intrinsic_before(&mut self, operation: &Mutation) {
        if let Mutation::Delete { handle } = operation {
            let mut subtree = Vec::new();
            if self.collect_subtree(handle.node(), &mut subtree).is_ok() {
                for id in subtree.drain(..) {
                    self.intrinsic_measurements.invalidate_identity(id.get());
                }
            } else {
                self.intrinsic_measurements.invalidate_identity(handle.node().get());
            }
        }
    }

    fn layout_dirty_ids(&self) -> Vec<u64> {
        if !self.layout_cache.has_result() {
            return self
                .nodes
                .values()
                .filter(|node| !self.is_detached_node(node.handle.node()))
                .map(|node| node.handle.node().get())
                .collect();
        }
        self.nodes
            .values()
            .filter(|node| {
                if self.is_detached_node(node.handle.node()) {
                    return false;
                }
                let revision = node
                    .dirty
                    .structural_revision()
                    .max(node.dirty.layout_revision())
                    .max(node.dirty.text_revision());
                revision > self.layout_revision
            })
            .map(|node| node.handle.node().get())
            .collect()
    }

    fn is_detached_node(&self, id: NodeId) -> bool {
        let mut current = Some(id);
        while let Some(current_id) = current {
            if self.detached.contains(&current_id) {
                return true;
            }
            current = self.nodes.get(&current_id).and_then(|node| node.parent);
        }
        false
    }

    fn validate_overlay_owners(&self, overlays: &[LayoutOverlay]) -> Result<(), LayoutError> {
        for overlay in overlays {
            if overlay.owner_id == SYNTHETIC_LAYOUT_ROOT_ID {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    "overlay owner cannot be the synthetic layout root",
                ));
            }
            let owner_id = NodeId::new(overlay.owner_id).map_err(|_| {
                LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!("overlay owner {} is not a valid retained node", overlay.owner_id),
                )
            })?;
            let Some(owner) = self.nodes.get(&owner_id) else {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!("overlay owner {} does not exist", overlay.owner_id),
                ));
            };
            if owner.handle.node() != owner_id || owner.handle.generation().get() == 0 {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!(
                        "overlay owner {} has an invalid retained generation",
                        overlay.owner_id
                    ),
                ));
            }
            if self.detached.contains(&owner_id) {
                return Err(LayoutError::mapped(
                    crate::LayoutErrorKind::InvalidInput,
                    format!("overlay owner {} is detached from the layout tree", overlay.owner_id),
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn current_layout_for_columns(&self, columns: u16) -> Option<LayoutResult> {
        (self.layout_revision == self.revision)
            .then(|| self.layout_cache.result_for_columns(columns))
            .flatten()
    }

    fn invalidate_intrinsic_measurements(&mut self, operation: &Mutation, targets: &[HostHandle]) {
        if matches!(operation, Mutation::CallbackToken { .. }) {
            return;
        }
        self.intrinsic_measurements
            .invalidate_identity(crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID);
        for target in targets {
            self.invalidate_intrinsic_node_and_ancestors(target.node());
        }
        match operation {
            Mutation::CreateView { parent, .. } | Mutation::CreateText { parent, .. } => {
                self.invalidate_intrinsic_node_and_ancestors(parent.node());
            }
            Mutation::CreateRoot { handle } | Mutation::Delete { handle } => {
                self.intrinsic_measurements.invalidate_identity(handle.node().get());
            }
            Mutation::SetText { .. }
            | Mutation::InsertText { .. }
            | Mutation::DeleteText { .. }
            | Mutation::Append { .. }
            | Mutation::Remove { .. }
            | Mutation::InsertBefore { .. }
            | Mutation::SetProperty { .. }
            | Mutation::RemoveProperty { .. }
            | Mutation::SetStyle { .. }
            | Mutation::RemoveStyle { .. }
            | Mutation::SetStyleParameter { .. }
            | Mutation::SetStyleClasses { .. }
            | Mutation::SetCustomPaint { .. }
            | Mutation::CallbackToken { .. }
            | Mutation::Commit { .. } => {}
        }
    }

    fn invalidate_intrinsic_node_and_ancestors(&mut self, id: NodeId) {
        let mut current = Some(id);
        while let Some(current_id) = current {
            let parent = self.nodes.get(&current_id).and_then(|node| node.parent);
            self.intrinsic_measurements.invalidate_identity(current_id.get());
            current = parent;
        }
    }

    fn replace_hit_regions(&mut self, regions: &[HitRegion]) -> EngineResult<bool> {
        for region in regions {
            self.require_handle(region.target)?;
            self.require_handle(region.owner)?;
            if let Some(scope) = region.modal_scope {
                self.require_handle(scope)?;
            }
        }
        self.hit_test.replace(regions)
    }

    fn hit_test(&self, column: i64, row: i64) -> EngineResult<Option<HitTestResult>> {
        let Some(result) = self.hit_test.hit_test(column, row)? else {
            return Ok(None);
        };
        self.require_handle(result.target())?;
        self.require_handle(result.owner())?;
        Ok(Some(result))
    }

    fn resolve_pointer_hit(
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

    fn set_modal_scope(&mut self, scope: Option<HostHandle>) -> EngineResult<()> {
        if let Some(scope) = scope {
            self.require_handle(scope)?;
        }
        self.hit_test.set_modal_scope(scope);
        Ok(())
    }

    fn capture_pointer(&mut self, pointer_id: u64, target: HostHandle) -> EngineResult<()> {
        self.require_handle(target)?;
        self.hit_test.capture(pointer_id, target)
    }

    fn captured_pointer(&self, pointer_id: u64) -> Option<HostHandle> {
        let captured = self.hit_test.captured(pointer_id)?;
        self.require_handle(captured).ok().map(|_| captured)
    }

    fn apply_operation(&mut self, operation: &Mutation) -> EngineResult<bool> {
        match operation {
            Mutation::CreateRoot { handle } => self.create_root(*handle),
            Mutation::CreateView { handle, parent } => {
                self.create_child(*handle, *parent, NodeKind::View, None)
            }
            Mutation::CreateText { handle, parent, text } => {
                self.create_child(*handle, *parent, NodeKind::Text, Some(text.as_str()))
            }
            Mutation::SetText { handle, text } => self.set_text(*handle, text.as_str()),
            Mutation::Append { parent, child } => self.append(*parent, *child),
            Mutation::CallbackToken { handle, token } => self.set_callback(*handle, *token),
            Mutation::Remove { parent, child } => self.remove(*parent, *child),
            Mutation::Delete { handle } => self.delete(*handle),
            Mutation::InsertBefore { parent, child, before } => {
                self.insert_before(*parent, *child, *before)
            }
            Mutation::SetProperty { handle, name, value } => {
                self.set_property(*handle, name.as_str(), value)
            }
            Mutation::RemoveProperty { handle, name } => {
                self.remove_property(*handle, name.as_str())
            }
            Mutation::SetStyle { handle, name, value } => {
                self.set_style(*handle, name.as_str(), value)
            }
            Mutation::RemoveStyle { handle, name } => self.remove_style(*handle, name.as_str()),
            Mutation::SetStyleClasses { handle, source } => {
                self.set_style_classes(*handle, source.as_str())
            }
            Mutation::SetCustomPaint { handle, value } => {
                self.set_custom_paint(*handle, value.as_ref())
            }
            Mutation::InsertText { handle, offset, text } => {
                self.insert_text(*handle, *offset, text.as_str())
            }
            Mutation::DeleteText { handle, offset, length } => {
                self.delete_text(*handle, *offset, *length)
            }
            Mutation::SetStyleParameter { parameter, value } => {
                self.set_style_parameter(*parameter, value)
            }
            Mutation::Commit { .. } => {
                Err(EngineError::invalid_input("commit is not an apply operation"))
            }
        }
    }

    fn operation_targets(&self, operation: &Mutation) -> Vec<HostHandle> {
        let mut targets = Vec::new();
        let add_parent = |targets: &mut Vec<HostHandle>, id: NodeId| {
            if let Some(node) = self.nodes.get(&id) {
                if let Some(parent) = node.parent.and_then(|parent| self.nodes.get(&parent)) {
                    push_target(targets, parent.handle);
                }
            }
        };
        match operation {
            Mutation::CreateRoot { handle }
            | Mutation::SetText { handle, .. }
            | Mutation::CallbackToken { handle, .. }
            | Mutation::SetProperty { handle, .. }
            | Mutation::RemoveProperty { handle, .. }
            | Mutation::SetStyle { handle, .. }
            | Mutation::RemoveStyle { handle, .. }
            | Mutation::InsertText { handle, .. }
            | Mutation::DeleteText { handle, .. }
            | Mutation::CreateView { handle, .. }
            | Mutation::CreateText { handle, .. }
            | Mutation::SetStyleClasses { handle, .. }
            | Mutation::SetCustomPaint { handle, .. } => {
                push_target(&mut targets, *handle);
            }
            Mutation::Delete { handle } => {
                push_target(&mut targets, *handle);
                add_parent(&mut targets, handle.node());
            }
            Mutation::Append { parent, child } | Mutation::Remove { parent, child } => {
                push_target(&mut targets, *parent);
                push_target(&mut targets, *child);
                add_parent(&mut targets, parent.node());
                add_parent(&mut targets, child.node());
                if let Some(node) = self.nodes.get(&child.node()) {
                    if let Some(old_parent) = node.parent.and_then(|id| self.nodes.get(&id)) {
                        push_target(&mut targets, old_parent.handle);
                    }
                }
            }
            Mutation::InsertBefore { parent, child, before } => {
                push_target(&mut targets, *parent);
                push_target(&mut targets, *child);
                push_target(&mut targets, *before);
                add_parent(&mut targets, parent.node());
                add_parent(&mut targets, child.node());
                if let Some(node) = self.nodes.get(&child.node()) {
                    if let Some(old_parent) = node.parent.and_then(|id| self.nodes.get(&id)) {
                        push_target(&mut targets, old_parent.handle);
                    }
                }
            }
            Mutation::SetStyleParameter { .. } | Mutation::Commit { .. } => {}
        }
        targets
    }

    fn collect_dirty(
        &self,
        target: HostHandle,
        flags: DirtyFlags,
        pending: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) {
        let Some(node) = self.nodes.get(&target.node()) else {
            return;
        };
        if node.handle != target {
            return;
        }
        let mut current = Some(target.node());
        let mut current_flags = flags;
        while let Some(id) = current {
            let Some(node) = self.nodes.get(&id) else {
                break;
            };
            let key = (node.handle.node(), node.handle.generation());
            pending
                .entry(key)
                .and_modify(|existing| *existing |= current_flags)
                .or_insert(current_flags);
            current_flags = current_flags.difference(DirtyFlags::TEXT);
            current = node.parent;
        }
    }

    fn next_revision(&self) -> EngineResult<InvalidationRevision> {
        self.revision
            .checked_add(1)
            .ok_or_else(|| EngineError::invalid_state("invalidation revision exhausted"))
    }

    fn create_root(&mut self, handle: HostHandle) -> EngineResult<bool> {
        self.check_or_set_session(handle.session())?;
        self.ensure_capacity()?;
        if self.nodes.contains_key(&handle.node()) {
            return Err(EngineError::invalid_state("retained node already exists"));
        }
        self.admit_new_handle(handle)?;
        self.nodes.insert(handle.node(), RetainedNode::new(handle, NodeKind::Root, None));
        self.roots.push(handle.node());
        Ok(true)
    }

    fn create_child(
        &mut self,
        handle: HostHandle,
        parent: HostHandle,
        kind: NodeKind,
        text: Option<&str>,
    ) -> EngineResult<bool> {
        self.check_or_set_session(handle.session())?;
        self.check_session(parent)?;
        if self.nodes.contains_key(&handle.node()) {
            return Err(EngineError::invalid_state("retained node already exists"));
        }
        let parent_id = self.require_handle(parent)?;
        self.ensure_container(parent_id)?;
        let parent_depth = self.depth(parent_id)?;
        if parent_depth >= usize::from(self.limits.max_nesting_depth()) {
            return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
        }
        self.ensure_capacity()?;
        if let Some(text) = text {
            self.ensure_text_limit(text)?;
        }
        self.admit_new_handle(handle)?;

        let mut node = RetainedNode::new(handle, kind, text.map(str::to_owned));
        node.parent = Some(parent_id);
        self.nodes.insert(handle.node(), node);
        self.nodes
            .get_mut(&parent.node())
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .push(handle.node());
        Ok(true)
    }

    fn set_text(&mut self, handle: HostHandle, text: &str) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.text.as_deref() == Some(text) {
            return Ok(false);
        }
        node.text = Some(text.to_owned());
        Ok(true)
    }

    fn set_callback(&mut self, handle: HostHandle, callback: CallbackToken) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.callback == Some(callback) {
            return Ok(false);
        }
        node.callback = Some(callback);
        Ok(true)
    }

    fn append(&mut self, parent: HostHandle, child: HostHandle) -> EngineResult<bool> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        if parent_id == child_id {
            return Err(EngineError::invalid_state("retained tree cannot contain a self-child"));
        }
        self.ensure_container(parent_id)?;
        if self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .kind
            == NodeKind::Root
        {
            return Err(EngineError::invalid_state("a root cannot be appended"));
        }
        self.ensure_not_descendant(parent_id, child_id)?;
        self.ensure_reparent_depth(parent_id, child_id)?;

        let old_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if old_parent == Some(parent_id)
            && self
                .nodes
                .get(&parent_id)
                .is_some_and(|node| node.children.last() == Some(&child_id))
        {
            return Ok(false);
        }
        if let Some(old_parent) = old_parent {
            self.nodes
                .get_mut(&old_parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|id| *id != child_id);
        } else {
            self.detached.remove(&child_id);
        }
        self.nodes
            .get_mut(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = Some(parent_id);
        self.nodes
            .get_mut(&parent_id)
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .push(child_id);
        Ok(true)
    }

    fn remove(&mut self, parent: HostHandle, child: HostHandle) -> EngineResult<bool> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        self.ensure_container(parent_id)?;
        if parent_id == child_id {
            return Err(EngineError::invalid_state("retained tree cannot contain a self-child"));
        }
        let child_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if child_parent != Some(parent_id) {
            return Err(EngineError::invalid_state("retained child is not attached to parent"));
        }
        let mut subtree = Vec::new();
        self.collect_subtree(child_id, &mut subtree)?;
        self.hit_test.remove_nodes(&subtree);
        self.nodes
            .get_mut(&parent_id)
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .retain(|id| *id != child_id);
        self.nodes
            .get_mut(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = None;
        self.detached.insert(child_id);
        Ok(true)
    }

    fn delete(&mut self, handle: HostHandle) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let parent = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .parent;
        if let Some(parent) = parent {
            self.nodes
                .get_mut(&parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|child| *child != id);
        }
        self.roots.retain(|root| *root != id);
        self.detached.remove(&id);
        let mut subtree = Vec::new();
        self.collect_subtree(id, &mut subtree)?;
        self.hit_test.remove_nodes(&subtree);
        for child in subtree.iter().rev() {
            let node = self
                .nodes
                .remove(child)
                .ok_or_else(|| EngineError::internal("retained subtree node disappeared"))?;
            self.handles
                .as_mut()
                .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
                .release(node.handle)?;
            if self
                .style_state_evidence
                .get(&child.get())
                .is_some_and(|(generation, _)| *generation == node.handle.generation().get())
            {
                self.style_state_evidence.remove(&child.get());
            }
        }
        Ok(true)
    }

    fn collect_subtree(&self, id: NodeId, output: &mut Vec<NodeId>) -> EngineResult<()> {
        output.push(id);
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        for child in &node.children {
            self.collect_subtree(*child, output)?;
        }
        Ok(())
    }

    fn insert_before(
        &mut self,
        parent: HostHandle,
        child: HostHandle,
        before: HostHandle,
    ) -> EngineResult<bool> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        let before_id = self.require_handle(before)?;
        self.ensure_container(parent_id)?;
        if parent_id == child_id || parent_id == before_id || child_id == before_id {
            return Err(EngineError::invalid_state("insert-before handles must be distinct"));
        }
        if self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .kind
            == NodeKind::Root
        {
            return Err(EngineError::invalid_state("a root cannot be inserted as a child"));
        }
        self.ensure_not_descendant(parent_id, child_id)?;
        self.ensure_reparent_depth(parent_id, child_id)?;
        let before_parent = self
            .nodes
            .get(&before_id)
            .ok_or_else(|| EngineError::internal("validated before node disappeared"))?
            .parent;
        if before_parent != Some(parent_id) {
            return Err(EngineError::invalid_state("before node is not attached to parent"));
        }
        let old_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if old_parent == Some(parent_id)
            && self.nodes.get(&parent_id).and_then(|node| {
                node.children
                    .iter()
                    .position(|id| *id == child_id)
                    .and_then(|index| node.children.get(index + 1))
            }) == Some(&before_id)
        {
            return Ok(false);
        }
        if let Some(old_parent) = old_parent {
            self.nodes
                .get_mut(&old_parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|id| *id != child_id);
        } else {
            self.detached.remove(&child_id);
        }
        let before_index = self
            .nodes
            .get(&parent_id)
            .and_then(|node| node.children.iter().position(|id| *id == before_id))
            .ok_or_else(|| EngineError::internal("before node disappeared from parent"))?;
        self.nodes
            .get_mut(&parent_id)
            .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
            .children
            .insert(before_index, child_id);
        self.nodes
            .get_mut(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = Some(parent_id);
        Ok(true)
    }

    fn set_property(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.properties.get(name) == Some(value) {
            return Ok(false);
        }
        node.properties.insert(name.to_owned(), value.clone());
        Ok(true)
    }

    fn remove_property(&mut self, handle: HostHandle, name: &str) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        Ok(node.properties.remove(name).is_some())
    }

    fn set_style(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.inline_styles.get(name) == Some(value) {
            return Ok(false);
        }
        node.inline_styles.insert(name.to_owned(), value.clone());
        rebuild_styles(node);
        Ok(true)
    }

    fn remove_style(&mut self, handle: HostHandle, name: &str) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let removed = node.inline_styles.remove(name).is_some();
        if removed {
            rebuild_styles(node);
        }
        Ok(removed)
    }

    fn set_style_classes(&mut self, handle: HostHandle, source: &str) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(source)?;
        let context = self.style_context_for_node(id)?;
        let compiled_source =
            if source.is_empty() { String::new() } else { self.style_source_for_node(id, source)? };
        let styles = if compiled_source.is_empty() {
            BTreeMap::new()
        } else {
            let compiler = self.style_compiler.as_mut().ok_or_else(|| {
                EngineError::invalid_state("canonical style catalog is unavailable")
            })?;
            let program = compiler.compile(&compiled_source, &self.style_theme, context).map_err(
                |error| {
                    EngineError::invalid_input(format!("style class compilation failed: {error}"))
                },
            )?;
            style_program_values(compiler.catalog(), &program)?
        };
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let source_changed = node.class_source != source;
        if node.class_styles == styles && !source_changed {
            return Ok(false);
        }
        node.class_source = String::from(source);
        node.class_styles = styles;
        rebuild_styles(node);
        Ok(true)
    }

    fn set_custom_paint(
        &mut self,
        handle: HostHandle,
        value: Option<&ProtocolCustomPaintNodeValue>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let custom = value.map(|value| self.admit_custom_paint(value)).transpose()?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.custom_paint == custom {
            return Ok(false);
        }
        node.custom_paint = custom;
        Ok(true)
    }

    fn admit_custom_paint(
        &mut self,
        value: &ProtocolCustomPaintNodeValue,
    ) -> EngineResult<crate::CustomPaintNode> {
        let fallback = value.fallback.as_ref().ok_or_else(|| {
            EngineError::invalid_input("custom paint mutation requires an explicit fallback")
        })?;
        let registration = crate::CustomPaintRegistration::new(
            value.id.as_str(),
            value.revision,
            protocol_payload_kind(&value.payload),
            protocol_fallback(fallback),
        )
        .map_err(|error| EngineError::invalid_input(error.message()))?;
        if let Some(existing) = self.custom_paint_registry.get(value.id.as_str()) {
            if existing != &registration {
                return Err(EngineError::invalid_input(
                    "custom paint identity has a conflicting registration",
                ));
            }
        } else {
            self.custom_paint_registry
                .register(registration)
                .map_err(|error| EngineError::invalid_input(error.message()))?;
        }
        self.custom_paint_registry
            .instantiate(
                value.id.as_str(),
                value.revision,
                protocol_payload(&value.payload),
                crate::CustomPaintGeometry::new(
                    protocol_rect(value.bounds),
                    value.clip.map(protocol_rect),
                    protocol_rect(value.damage),
                ),
                protocol_semantics(&value.semantics)?,
            )
            .map_err(|error| EngineError::invalid_input(error.message()))
    }

    fn set_style_parameter(
        &mut self,
        parameter: sytui_protocol::StyleParameterId,
        value: &sytui_protocol::StyleParameterValue,
    ) -> EngineResult<bool> {
        let program_id = crate::StyleProgramId::new(parameter.program()).ok_or_else(|| {
            EngineError::invalid_input("style parameter program identity is zero")
        })?;
        let program = self.style_programs.get_mut(&program_id).ok_or_else(|| {
            EngineError::invalid_state("style parameter program is not registered")
        })?;
        let invalidation =
            program.update_protocol_parameter(parameter, value).map_err(|error| {
                EngineError::invalid_input(format!("style parameter update rejected: {error}"))
            })?;
        Ok(!invalidation.parameters().is_empty())
    }

    fn ensure_property_limit(&self, name: &str, value: &PropertyValue) -> EngineResult<()> {
        let value_bytes = match value {
            PropertyValue::Bool(_) | PropertyValue::Integer(_) => 0,
            PropertyValue::Text(text) => text.len(),
            PropertyValue::Bytes(bytes) => bytes.len(),
        };
        let total = name
            .len()
            .checked_add(value_bytes)
            .ok_or_else(|| EngineError::invalid_input("retained property size overflow"))?;
        if total > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_input("retained property limit exceeded"));
        }
        Ok(())
    }

    fn insert_text(&mut self, handle: HostHandle, offset: u32, text: &str) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let offset = usize::try_from(offset).unwrap_or(usize::MAX);
        if offset > current.len() || !current.is_char_boundary(offset) {
            return Err(EngineError::invalid_input(
                "text insertion offset is not a UTF-8 boundary",
            ));
        }
        if current.len().saturating_add(text.len())
            > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX)
        {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        current.insert_str(offset, text);
        Ok(true)
    }

    fn delete_text(&mut self, handle: HostHandle, offset: u32, length: u32) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let node = self
            .nodes
            .get_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let start = usize::try_from(offset).unwrap_or(usize::MAX);
        let end = start.saturating_add(usize::try_from(length).unwrap_or(usize::MAX));
        if start >= end
            || end > current.len()
            || !current.is_char_boundary(start)
            || !current.is_char_boundary(end)
        {
            return Err(EngineError::invalid_input("text deletion range is not a UTF-8 boundary"));
        }
        current.replace_range(start..end, "");
        Ok(true)
    }

    fn ensure_capacity(&self) -> EngineResult<()> {
        if self.nodes.len() >= usize::try_from(self.limits.max_records()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_state("retained tree node limit exceeded"));
        }
        Ok(())
    }

    fn ensure_text_limit(&self, text: &str) -> EngineResult<()> {
        if text.len() > usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX) {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        Ok(())
    }

    fn check_or_set_session(&mut self, session: SessionId) -> EngineResult<()> {
        if let Some(current) = self.session {
            if current != session {
                return Err(EngineError::invalid_state("mutation belongs to another session"));
            }
        } else {
            self.session = Some(session);
            self.handles = Some(HandleArena::new(session));
        }
        Ok(())
    }

    fn check_session(&self, handle: HostHandle) -> EngineResult<()> {
        match self.session {
            Some(session) if session != handle.session() => {
                Err(EngineError::invalid_state("mutation belongs to another session"))
            }
            None => Err(EngineError::invalid_state("retained tree has no session")),
            Some(_) => Ok(()),
        }
    }

    fn require_handle(&self, handle: HostHandle) -> EngineResult<NodeId> {
        self.check_session(handle)?;
        let node = self
            .nodes
            .get(&handle.node())
            .ok_or_else(|| EngineError::invalid_state("retained node does not exist"))?;
        if node.handle.generation() != handle.generation() {
            return Err(EngineError::invalid_state("retained node generation is stale"));
        }
        self.handles
            .as_ref()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .validate(handle)?;
        Ok(handle.node())
    }

    fn admit_new_handle(&mut self, handle: HostHandle) -> EngineResult<()> {
        self.handles
            .as_mut()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .register(handle)
    }

    fn reserve_host_handle(&mut self, session: SessionId) -> EngineResult<HostHandle> {
        self.check_or_set_session(session)?;
        self.handles
            .as_mut()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
            .reserve()
    }

    fn abandon_host_handles(
        &mut self,
        session: SessionId,
        handles: &[HostHandle],
    ) -> EngineResult<()> {
        if self.session != Some(session) {
            return Err(EngineError::invalid_state("mutation belongs to another session"));
        }
        let arena = self
            .handles
            .as_mut()
            .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?;
        let mut first_error = None;
        for handle in handles {
            if let Err(error) = arena.abandon_reservation(*handle) {
                if first_error.is_none() {
                    first_error = Some(error);
                }
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    fn ensure_container(&self, id: NodeId) -> EngineResult<()> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.kind == NodeKind::Text {
            return Err(EngineError::invalid_state("text nodes cannot contain children"));
        }
        Ok(())
    }

    fn depth(&self, id: NodeId) -> EngineResult<usize> {
        let mut depth = 1_usize;
        let mut current = id;
        while let Some(parent) = self
            .nodes
            .get(&current)
            .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
            .parent
        {
            depth = depth.saturating_add(1);
            if depth > usize::from(self.limits.max_nesting_depth()) {
                return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
            }
            current = parent;
        }
        Ok(depth)
    }

    fn ensure_not_descendant(&self, parent: NodeId, child: NodeId) -> EngineResult<()> {
        let mut current = Some(parent);
        while let Some(id) = current {
            if id == child {
                return Err(EngineError::invalid_state(
                    "retained tree append would create a cycle",
                ));
            }
            current = self
                .nodes
                .get(&id)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .parent;
        }
        Ok(())
    }

    fn ensure_reparent_depth(&self, parent: NodeId, child: NodeId) -> EngineResult<()> {
        let parent_depth = self.depth(parent)?;
        let child_height = self.subtree_height(child)?;
        if parent_depth.saturating_add(child_height) > usize::from(self.limits.max_nesting_depth())
        {
            return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
        }
        Ok(())
    }

    fn subtree_height(&self, id: NodeId) -> EngineResult<usize> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        let child_height = node
            .children
            .iter()
            .map(|child| self.subtree_height(*child))
            .collect::<EngineResult<Vec<_>>>()?
            .into_iter()
            .max()
            .unwrap_or(0);
        Ok(child_height.saturating_add(1))
    }

    fn snapshot(&self, id: NodeId) -> EngineResult<NodeSnapshot> {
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

    fn validate_invariants(&self) -> EngineResult<()> {
        let mut reachable = BTreeSet::new();
        for root in &self.roots {
            let root_node = self
                .nodes
                .get(root)
                .ok_or_else(|| EngineError::internal("retained root disappeared"))?;
            if root_node.parent.is_some() || root_node.kind != NodeKind::Root {
                return Err(EngineError::internal("retained root invariant is broken"));
            }
            self.walk_reachable(*root, &mut reachable)?;
            self.validate_depth(*root, 1)?;
        }
        for detached in &self.detached {
            let detached_node = self
                .nodes
                .get(detached)
                .ok_or_else(|| EngineError::internal("retained detached node disappeared"))?;
            if detached_node.parent.is_some() || detached_node.kind == NodeKind::Root {
                return Err(EngineError::internal("retained detached invariant is broken"));
            }
            self.walk_reachable(*detached, &mut reachable)?;
            self.validate_depth(*detached, 1)?;
        }
        if self.nodes.values().any(|node| {
            node.parent.is_none()
                && !self.roots.contains(&node.handle.node())
                && !self.detached.contains(&node.handle.node())
        }) {
            return Err(EngineError::internal("retained top-level node is not indexed"));
        }
        if reachable.len() != self.nodes.len() {
            return Err(EngineError::internal("retained tree contains an unreachable node"));
        }
        Ok(())
    }

    fn walk_reachable(&self, id: NodeId, reachable: &mut BTreeSet<NodeId>) -> EngineResult<()> {
        if !reachable.insert(id) {
            return Err(EngineError::internal("retained tree contains a cycle or duplicate child"));
        }
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained child disappeared"))?;
        if node.kind == NodeKind::Text && !node.children.is_empty() {
            return Err(EngineError::internal("text node has retained children"));
        }
        for child in &node.children {
            let child_node = self
                .nodes
                .get(child)
                .ok_or_else(|| EngineError::internal("retained child disappeared"))?;
            if child_node.parent != Some(id) {
                return Err(EngineError::internal("retained parent link is broken"));
            }
            self.walk_reachable(*child, reachable)?;
        }
        Ok(())
    }

    fn validate_depth(&self, id: NodeId, depth: usize) -> EngineResult<()> {
        if depth > usize::from(self.limits.max_nesting_depth()) {
            return Err(EngineError::internal("retained tree nesting depth exceeded"));
        }
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        for child in &node.children {
            self.validate_depth(*child, depth.saturating_add(1))?;
        }
        Ok(())
    }
}

fn parse_local_data_prefix(prefix: &crate::UtilityVariantPrefix) -> Option<(String, String)> {
    let name = prefix.unescaped();
    let inner = name.strip_prefix("data-[")?.strip_suffix(']')?;
    let (key, value) = inner.split_once('=')?;
    if key.is_empty() || value.is_empty() || value.contains('=') {
        return None;
    }
    Some((key.to_owned(), value.to_owned()))
}

fn protocol_error(error: sytui_protocol::RevisionError) -> EngineError {
    EngineError::invalid_input(ProtocolError::from(error).to_string())
}

fn protocol_payload_kind(payload: &ProtocolCustomPaintPayload) -> crate::CustomPaintPayloadKind {
    match payload {
        ProtocolCustomPaintPayload::Solid { .. } => crate::CustomPaintPayloadKind::Solid,
        ProtocolCustomPaintPayload::Text { .. } => crate::CustomPaintPayloadKind::Text,
        ProtocolCustomPaintPayload::Path { .. } => crate::CustomPaintPayloadKind::Path,
    }
}

fn protocol_payload(payload: &ProtocolCustomPaintPayload) -> crate::CustomPaintPayload {
    match payload {
        ProtocolCustomPaintPayload::Solid { color } => {
            crate::CustomPaintPayload::Solid { color: protocol_color(*color) }
        }
        ProtocolCustomPaintPayload::Text { text } => {
            crate::CustomPaintPayload::Text { text: text.as_str().to_owned() }
        }
        ProtocolCustomPaintPayload::Path { commands, fill } => crate::CustomPaintPayload::Path {
            commands: commands.iter().copied().map(protocol_path_command).collect(),
            fill: protocol_color(*fill),
        },
    }
}

fn protocol_path_command(command: ProtocolCustomPaintPathCommand) -> crate::CustomPaintPathCommand {
    match command {
        ProtocolCustomPaintPathCommand::MoveTo(point) => {
            crate::CustomPaintPathCommand::MoveTo(protocol_point(point))
        }
        ProtocolCustomPaintPathCommand::LineTo(point) => {
            crate::CustomPaintPathCommand::LineTo(protocol_point(point))
        }
        ProtocolCustomPaintPathCommand::QuadTo { control, to } => {
            crate::CustomPaintPathCommand::QuadTo {
                control: protocol_point(control),
                to: protocol_point(to),
            }
        }
        ProtocolCustomPaintPathCommand::CubicTo { control_a, control_b, to } => {
            crate::CustomPaintPathCommand::CubicTo {
                control_a: protocol_point(control_a),
                control_b: protocol_point(control_b),
                to: protocol_point(to),
            }
        }
        ProtocolCustomPaintPathCommand::Close => crate::CustomPaintPathCommand::Close,
    }
}

fn protocol_color(color: sytui_protocol::CustomPaintColor) -> crate::PaintColor {
    crate::PaintColor::rgba(color.red, color.green, color.blue, color.alpha)
}

fn protocol_point(point: sytui_protocol::CustomPaintPoint) -> crate::PaintPoint {
    crate::PaintPoint::new(point.x, point.y)
}

fn protocol_rect(rect: sytui_protocol::ClipRect) -> crate::PaintRect {
    crate::PaintRect::new(rect.x, rect.y, rect.width, rect.height)
}

fn protocol_fallback(fallback: &ProtocolCustomPaintFallback) -> crate::CustomPaintFallback {
    match fallback {
        ProtocolCustomPaintFallback::Cell(value) => crate::CustomPaintFallback::Cell(match value {
            ProtocolCustomPaintCellFallback::Solid { color } => {
                crate::CustomPaintCellFallback::Solid { color: protocol_color(*color) }
            }
            ProtocolCustomPaintCellFallback::Text { text, foreground, background } => {
                crate::CustomPaintCellFallback::Text {
                    text: text.as_str().to_owned(),
                    foreground: protocol_color(*foreground),
                    background: protocol_color(*background),
                }
            }
        }),
        ProtocolCustomPaintFallback::Unsupported { capability } => {
            crate::CustomPaintFallback::Unsupported {
                capability: match capability {
                    ProtocolCustomPaintCapability::KittyGraphics => {
                        crate::CustomPaintCapability::KittyGraphics
                    }
                },
            }
        }
    }
}

fn protocol_semantics(
    semantics: &sytui_protocol::CustomPaintSemantics,
) -> EngineResult<crate::CustomPaintSemantics> {
    let role = match semantics.role {
        ProtocolCustomPaintSemanticRole::Graphic => crate::CustomPaintSemanticRole::Graphic,
        ProtocolCustomPaintSemanticRole::Text => crate::CustomPaintSemanticRole::Text,
        ProtocolCustomPaintSemanticRole::Status => crate::CustomPaintSemanticRole::Status,
        ProtocolCustomPaintSemanticRole::Image => crate::CustomPaintSemanticRole::Image,
    };
    let mut converted = crate::CustomPaintSemantics::with_role(role, semantics.label.as_str())
        .map_err(|error| EngineError::invalid_input(error.message()))?;
    if let Some(value) = &semantics.value {
        converted = converted
            .with_value(value.as_str())
            .map_err(|error| EngineError::invalid_input(error.message()))?;
    }
    if let Some(description) = &semantics.description {
        converted = converted
            .with_description(description.as_str())
            .map_err(|error| EngineError::invalid_input(error.message()))?;
    }
    Ok(converted)
}

fn push_target(targets: &mut Vec<HostHandle>, target: HostHandle) {
    if !targets.contains(&target) {
        targets.push(target);
    }
}

fn dirty_flags(operation: &Mutation) -> DirtyFlags {
    const STRUCTURAL_IMPACT: DirtyFlags = DirtyFlags::STRUCTURAL
        .union(DirtyFlags::LAYOUT)
        .union(DirtyFlags::PAINT)
        .union(DirtyFlags::SEMANTICS)
        .union(DirtyFlags::HIT_TEST);
    const TEXT_IMPACT: DirtyFlags = DirtyFlags::TEXT
        .union(DirtyFlags::LAYOUT)
        .union(DirtyFlags::PAINT)
        .union(DirtyFlags::SEMANTICS)
        .union(DirtyFlags::HIT_TEST);
    const PROPERTY_IMPACT: DirtyFlags = DirtyFlags::LAYOUT
        .union(DirtyFlags::PAINT)
        .union(DirtyFlags::SEMANTICS)
        .union(DirtyFlags::HIT_TEST);
    const STYLE_IMPACT: DirtyFlags =
        DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST);
    const STYLE_TEXT_IMPACT: DirtyFlags =
        DirtyFlags::TEXT.union(DirtyFlags::LAYOUT).union(DirtyFlags::PAINT);
    match operation {
        Mutation::CreateRoot { .. }
        | Mutation::CreateView { .. }
        | Mutation::Append { .. }
        | Mutation::Remove { .. }
        | Mutation::Delete { .. }
        | Mutation::InsertBefore { .. } => STRUCTURAL_IMPACT,
        Mutation::CreateText { .. } => TEXT_IMPACT | DirtyFlags::STRUCTURAL,
        Mutation::SetText { .. } | Mutation::InsertText { .. } | Mutation::DeleteText { .. } => {
            TEXT_IMPACT
        }
        Mutation::CallbackToken { .. } => DirtyFlags::SEMANTICS | DirtyFlags::HIT_TEST,
        Mutation::SetProperty { name, .. } | Mutation::RemoveProperty { name, .. } => {
            property_dirty_flags(name.as_str(), PROPERTY_IMPACT, TEXT_IMPACT)
        }
        Mutation::SetStyle { name, .. } | Mutation::RemoveStyle { name, .. } => {
            property_dirty_flags(name.as_str(), STYLE_IMPACT, STYLE_TEXT_IMPACT)
        }
        Mutation::SetStyleParameter { .. } | Mutation::SetStyleClasses { .. } => STYLE_IMPACT,
        Mutation::SetCustomPaint { .. } => {
            DirtyFlags::PAINT.union(DirtyFlags::SEMANTICS).union(DirtyFlags::HIT_TEST)
        }
        Mutation::Commit { .. } => DirtyFlags::NONE,
    }
}

fn property_dirty_flags(name: &str, default: DirtyFlags, text_impact: DirtyFlags) -> DirtyFlags {
    if name == "text" || name.starts_with("text-") {
        return text_impact;
    }
    if name == "role" || name == "label" || name == "description" || name.starts_with("aria-") {
        return DirtyFlags::SEMANTICS | DirtyFlags::HIT_TEST;
    }
    default
}

fn rebuild_styles(node: &mut RetainedNode) {
    node.styles.clear();
    node.styles.extend(node.class_styles.iter().map(|(name, value)| (name.clone(), value.clone())));
    node.styles
        .extend(node.inline_styles.iter().map(|(name, value)| (name.clone(), value.clone())));
}

fn style_program_values(
    catalog: &StyleCatalog,
    program: &StyleProgram,
) -> EngineResult<BTreeMap<String, PropertyValue>> {
    let mut properties = BTreeSet::new();
    for declaration in program.declarations() {
        let entry = catalog.get(declaration.property()).ok_or_else(|| {
            EngineError::internal("style program property is absent from its catalog")
        })?;
        if !entry.is_supported() || !crate::style_ir::is_retained_property(entry.name()) {
            return Err(EngineError::invalid_input(format!(
                "style property {} cannot be represented by the retained renderer",
                entry.name()
            )));
        }
        properties.insert(declaration.property());
    }
    let style = StyleIR::try_from_theme(catalog, program.computed()).map_err(|error| {
        EngineError::invalid_input(format!("style class lowering failed: {error}"))
    })?;
    let mut styles =
        style.retained_styles(catalog, program.computed(), &properties).map_err(|error| {
            EngineError::invalid_input(format!("style class lowering failed: {error}"))
        })?;
    let has_border_width = properties.iter().any(|property| {
        catalog.get(*property).is_some_and(|entry| entry.name().ends_with("border-width"))
    });
    if has_border_width {
        let widths = style.paint().border().widths();
        for (name, value) in [
            ("borderTopWidth", widths.top),
            ("borderRightWidth", widths.right),
            ("borderBottomWidth", widths.bottom),
            ("borderLeftWidth", widths.left),
        ] {
            styles.insert(name.to_owned(), PropertyValue::Integer(i64::from(value)));
        }
    }
    for name in ["width", "height"] {
        let Some(property) = catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name) else {
            continue;
        };
        let Some(length) = program.contextual_length(property.id()) else {
            continue;
        };
        styles.insert(name.to_owned(), PropertyValue::Text(retained_style_length(length)?));
    }
    Ok(styles)
}

fn retained_style_length(value: &crate::StyleLength) -> EngineResult<sytui_protocol::BoundedText> {
    let value = retained_style_length_string(value)?;
    sytui_protocol::BoundedText::try_from_str(&value, sytui_protocol::MAX_TEXT_BYTES)
        .map_err(|_| EngineError::invalid_input("style length exceeds its text limit"))
}

fn retained_style_length_string(value: &crate::StyleLength) -> EngineResult<String> {
    let value = match value {
        crate::StyleLength::Layout(value) => return Ok(retained_layout_length(*value)),
        crate::StyleLength::PixelLogical(value) => format!("pixels:{value}"),
        crate::StyleLength::Viewport { axis, basis_points } => {
            format!("viewport-{}:{basis_points}", retained_style_axis(*axis))
        }
        crate::StyleLength::Container { axis, basis_points } => {
            format!("container-{}:{basis_points}", retained_style_axis(*axis))
        }
        crate::StyleLength::MinMax { minimum, maximum } => {
            let minimum = retained_style_length_string(minimum)?;
            let maximum = retained_style_length_string(maximum)?;
            format!("minmax({minimum},{maximum})")
        }
    };
    Ok(value)
}

fn retained_style_axis(axis: crate::StyleUnitAxis) -> &'static str {
    match axis {
        crate::StyleUnitAxis::Width => "width",
        crate::StyleUnitAxis::Height => "height",
    }
}

fn retained_layout_length(value: crate::LayoutLength) -> String {
    match value {
        crate::LayoutLength::Auto => "auto".to_owned(),
        crate::LayoutLength::Fixed(value) => format!("cells:{value}"),
        crate::LayoutLength::Percent(value) => format!("percent:{value}"),
        crate::LayoutLength::Flex { grow, .. } => format!("fraction:{grow}"),
    }
}
