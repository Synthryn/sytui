//! Frame baseline and snapshot bookkeeping for presented revisions.

use std::collections::BTreeSet;

use super::{
    BTreeMap, CommittedFrame, DirtyFlags, DirtyState, Engine, EngineError, EngineResult,
    EngineState, FramePipelineError, FramePipelineOptions, GraphicsBudget, GraphicsFramePlan,
    HitRegion, HitTestIndex, HitTestResult, HostHandle, IntrinsicMeasurementStats, LayoutAdapter,
    LayoutError, LayoutGrid, LayoutLimits, LayoutMapper, LayoutOverlay, LayoutRequest,
    LayoutResult, LayoutViewport, LayoutVisibleChildAnchor, LayoutWorkStats, NodeId, NodeSnapshot,
    NodeSnapshotRef, PixelGeometry, RasterPromotionProfile, RenderCacheKey, RenderCacheStats,
    TextSizing,
};

mod cell_translate;
mod cells_under;
mod commit;
mod computed;
mod detached;
mod layout;

pub(crate) use cell_translate::Translated;
pub use cells_under::DrawnHit;
pub use computed::{ComputedLength, ComputedValue};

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
        crate::reserve_rich(budget, bytes).map_err(FramePipelineError::Engine)?;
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

    /// Visits every node in id order with no per-node handle check. A visited view has no
    /// [`NodeSnapshotRef::parent`] handle; [`NodeSnapshotRef::parent_id`] names the parent.
    pub fn visit_nodes(&self, mut visit: impl FnMut(NodeSnapshotRef<'_>)) {
        for node in self.state.nodes.values() {
            visit(NodeSnapshotRef::from_retained(node, None));
        }
    }

    /// Set the measured cell size frames draw pixels on; `None` where they draw cells only. A
    /// change drops the retained layout.
    pub fn set_cell_pixel_metrics(&mut self, metrics: Option<crate::PixelDimensions>) {
        if self.state.cell_pixel_metrics == metrics {
            return;
        }
        self.state.cell_pixel_metrics = metrics;
        // Hit slop is a pixel size, so the regions it grows cover other cells now.
        self.state.hit_style_revision += 1;
        self.state.layout_cache.clear_snapshot();
        self.state.render_cache.clear();
    }

    /// Set the cell size the terminal's window size gives. It resolves lengths where frames draw
    /// cells only; `None` assumes 8x16 pixels there. A change drops the retained layout.
    pub fn set_reported_cell_size(&mut self, cell: Option<crate::PixelDimensions>) {
        let before = self.state.layout_cell();
        self.state.reported_cell = cell;
        if self.state.layout_cell() != before {
            self.state.layout_cache.clear_snapshot();
            self.state.render_cache.clear();
        }
    }

    /// Set the terminal's default foreground and background, which text drawn as pixels uses where
    /// it has no colour of its own; `None` falls back to the colour scheme's. Whether the
    /// foreground is known decides how wide such text is, so that change drops the retained layout.
    pub fn set_default_colors(&mut self, foreground: Option<[u8; 3]>, background: Option<[u8; 3]>) {
        let colors = [foreground, background];
        if self.state.default_colors == colors {
            return;
        }
        if self.state.foreground_known() != foreground.is_some() {
            self.state.layout_cache.clear_snapshot();
        }
        let refill = self.state.default_colors[1] != background;
        self.state.default_colors = colors;
        if refill {
            self.state.refresh_backdrops();
        }
        self.state.render_cache.clear();
    }

    /// Whether cells show a stand-in for any graphics: a cell-fallback container, a picture or a
    /// canvas. Such a stand-in stays blank while graphics are being proved.
    #[must_use]
    pub fn has_cell_fallbacks(&self) -> bool {
        self.state.has_cell_fallback_node() || self.state.has_picture_node()
    }

    /// Set whether graphics draw this terminal's surfaces, whatever draws its text: `pixel:`
    /// applies where they do, `cell:` and `@media (grid)` where they do not. Limits of the cell
    /// route are reported there, though the cell size is known. A change drops the retained
    /// layout.
    pub fn set_pixel_route(&mut self, pixel_route: bool) {
        let frame_route =
            if pixel_route { super::FrameRoute::Graphics } else { super::FrameRoute::Cells };
        if self.state.frame_route == frame_route {
            return;
        }
        self.state.frame_route = frame_route;
        self.state.layout_cache.clear_snapshot();
        self.state.render_cache.clear();
    }

    /// Set whether committed frames draw display typography as pixels.
    ///
    /// Only a graphics route with proven placement can show pixel text; a host may also turn it
    /// off there to keep the terminal's font. A change drops the retained layout.
    pub fn set_pixel_text(&mut self, pixel_text: bool) {
        if self.state.pixel_text == pixel_text {
            return;
        }
        self.state.pixel_text = pixel_text;
        self.state.layout_cache.clear_snapshot();
        self.state.render_cache.clear();
    }

    /// Set whether the terminal draws `textScale` text at twice the size (Kitty text sizing).
    /// A change drops the retained layout.
    pub fn set_text_sizing(&mut self, text_sizing: bool) {
        let value = if text_sizing { TextSizing::On } else { TextSizing::Off };
        if self.state.text_sizing == value {
            return;
        }
        self.state.text_sizing = value;
        let ids: Vec<NodeId> = self.state.nodes.iter().map(|(id, _)| *id).collect();
        for id in ids {
            let scaled = text_sizing && self.state.scale_requested_above(id);
            if let Some(node) = self.state.node_mut(id) {
                node.resolved_text_scale = scaled;
            }
        }
        self.state.layout_cache.clear_snapshot();
        self.state.render_cache.clear();
    }

    /// Whether layout reserves doubled text; see [`Self::set_text_sizing`].
    #[must_use]
    pub fn text_sizing(&self) -> bool {
        self.state.text_sizing == TextSizing::On
    }

    /// Set whether layout is solved in fractions of a device pixel where graphics draw the frames
    /// and their text; elsewhere it stays on the cell grid. A change drops the retained layout.
    pub fn set_pixel_layout(&mut self, pixel_layout: bool) {
        let layout_grid = if pixel_layout { LayoutGrid::Pixels } else { LayoutGrid::Cells };
        if self.state.layout_grid == layout_grid {
            return;
        }
        self.state.layout_grid = layout_grid;
        self.state.layout_cache.clear_snapshot();
        self.state.render_cache.clear();
    }

    /// Whether text is laid out and drawn as pixels where it needs them; see [`Self::set_pixel_text`].
    #[must_use]
    pub fn pixel_text(&self) -> bool {
        self.state.pixel_text
    }

    /// The half rows `layout` is painted with, where text is drawn as pixels; `None` where every
    /// box is painted on its cells.
    #[must_use]
    pub fn half_rows<'a>(&'a self, layout: &'a LayoutResult) -> Option<crate::HalfRows<'a>> {
        crate::retained_render::half_rows(&self.state, layout)
    }

    /// Return the measured terminal cell size, or `None` while the 8x16 fallback applies.
    #[must_use]
    pub fn cell_pixel_metrics(&self) -> Option<crate::PixelDimensions> {
        self.state.cell_pixel_metrics
    }

    /// Whether a node may hold a callback token: `false` once means no walk can find one.
    #[must_use]
    pub const fn callbacks_registered(&self) -> bool {
        self.state.last_callback.is_some()
    }

    /// Hits, misses and evictions of the shaped-line memo, the glyph atlas and the raster cache
    /// since this engine and the ones it was cloned from started.
    #[must_use]
    pub fn pixel_cache_stats(&self) -> crate::PixelCacheStats {
        let raster = self.raster_cache.borrow().stats();
        let (lines, glyphs) = self.text_fonts.borrow().cache_counters();
        crate::PixelCacheStats {
            lines,
            glyphs,
            rasters: crate::CacheCounters {
                hits: raster.hits as u64,
                misses: raster.rasters as u64,
                evictions: raster.evictions as u64,
            },
        }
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

    /// The cells the next frame is compared with; `None` before the first and after a reset.
    #[must_use]
    pub fn shown_screen(&self) -> Option<&sytui_engine_frame::ScreenBuffer> {
        self.state.last_composite.as_ref().map(crate::CompositeFrame::screen)
    }

    /// The column of the text that the terminal shows at `column` of `row`: another one where the
    /// last frame was sent with its right-to-left text turned.
    #[must_use]
    pub fn text_column(&self, column: i64, row: i64) -> i64 {
        let Some(frame) = self.state.last_composite.as_ref() else { return column };
        let (Ok(from_left), Ok(from_top)) = (usize::try_from(column), usize::try_from(row)) else {
            return column;
        };
        i64::try_from(frame.text_column(from_top, from_left)).unwrap_or(column)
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
        self.state.replace_hit_regions(regions.to_vec())
    }

    /// [`Self::replace_hit_regions`] taking the regions, so none is copied.
    ///
    /// # Errors
    ///
    /// Returns an error when a hit region is invalid or exceeds the retained bound.
    pub fn replace_hit_regions_owned(&mut self, regions: Vec<HitRegion>) -> EngineResult<bool> {
        self.state.replace_hit_regions(regions)
    }

    /// Takes the hit regions of a page that only moved; see [`HitTestIndex::move_regions`].
    ///
    /// # Errors
    ///
    /// Returns an error when a hit region is invalid or exceeds the retained bound.
    pub fn move_hit_regions(&mut self, regions: Vec<HitRegion>) -> EngineResult<()> {
        let eligible = self.state.eligible_hit_regions(regions)?;
        self.state.hit_test.move_regions(eligible)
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
        self.state.resolve_pointer_hit(pointer_id, column, row, (0, 0))
    }

    /// [`Self::resolve_pointer_hit`] for a pointer whose position inside the cell is known, see
    /// `hit_test_within`.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinates or retained hit map are invalid.
    pub fn resolve_pointer_hit_within(
        &self,
        pointer_id: u64,
        column: i64,
        row: i64,
        offset: (u8, u8),
    ) -> EngineResult<Option<HitTestResult>> {
        self.state.resolve_pointer_hit(pointer_id, column, row, offset)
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
                .min(crate::MAX_LAYOUT_TOTAL_NODES),
            max_depth: crate::MAX_LAYOUT_DEPTH,
            max_dimension: crate::MAX_LAYOUT_DIMENSION,
        }
    }

    pub(crate) fn current_layout_for_columns(&self, columns: u16) -> Option<LayoutResult> {
        (self.layout_revision == self.revision)
            .then(|| self.layout_cache.result_for_columns(columns))
            .flatten()
            .map(|result| self.as_drawn(result))
    }

    /// The last solve, which `result` is, with its boxes where the cell route draws them.
    fn as_drawn(&self, result: LayoutResult) -> LayoutResult {
        match &self.translated {
            Some(drawn) if self.frame_route == super::FrameRoute::Cells => {
                LayoutResult { placements: drawn.moved().clone(), ..result }
            }
            _ => result,
        }
    }

    pub(super) fn replace_hit_regions(&mut self, regions: Vec<HitRegion>) -> EngineResult<bool> {
        let eligible = self.eligible_hit_regions(regions)?;
        self.hit_test.replace_owned(eligible)
    }

    /// `regions` without those of what stands in for a picture on cells.
    fn eligible_hit_regions(&self, mut regions: Vec<HitRegion>) -> EngineResult<Vec<HitRegion>> {
        for region in &regions {
            self.require_live_handle(region.target)?;
            if region.owner != region.target {
                self.require_live_handle(region.owner)?;
            }
            if let Some(scope) = region.modal_scope {
                self.require_live_handle(scope)?;
            }
        }
        regions.retain(|region| {
            self.cell_fallback_ancestor(region.target.node()).is_none()
                && self.cell_fallback_ancestor(region.owner.node()).is_none()
        });
        Ok(regions)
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
        offset: (u8, u8),
    ) -> EngineResult<Option<HitTestResult>> {
        let Some(result) = self.hit_test.resolve_pointer_hit(pointer_id, column, row, offset)?
        else {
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
            text: node.shown_text().map(str::to_owned),
            callback: node.callback,
            properties: node.properties.clone(),
            styles: node.styles.clone(),
            class_source: node.class_source.clone(),
            custom_paint: node.custom_paint.clone(),
            dirty: node.dirty,
        })
    }
}
