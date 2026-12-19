//! Commit of a retained revision into one coherent cell, diff and ANSI outcome.

use super::{
    BTreeSet, CommittedFrame, Engine, EngineError, FramePipelineError, FramePipelineOptions,
    GraphicsBudget, GraphicsFramePlan, PixelGeometry, RasterPromotionProfile, RenderCacheKey,
    reserve_paint_cache, retained_paint_bytes,
};

impl Engine {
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
            let mut scope = crate::RichStyleScope::new(&mut rich_budget);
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

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
        crate::validate_unicode_profile(options.profile)
            .map_err(|_| FramePipelineError::Text(crate::TextRunError::InvalidProfile))?;
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile)
            .with_color_depth(options.ansi.capabilities.color_depth);
        self.diagnostics.enter(crate::FramePhase::Style);
        let paint =
            crate::retained_render::build_retained_paint(&self.state, &layout, None, rich_budget)?;
        self.diagnostics.enter(crate::FramePhase::Composition);
        // A pending frame hides the fallbacks the same revision shows once graphics settle.
        let cached = if options.graphics_pending { None } else { self.state.render_cache.get(key) };
        let composite = if let Some(composite) = cached {
            composite
        } else {
            let composite = crate::frame_pipeline::build_composite(
                &self.state,
                options,
                crate::frame_pipeline::CellLayer::Complete,
                paint.paint(),
                None,
                (None, &self.text_frames),
            )?;
            if !options.graphics_pending {
                self.state.render_cache.insert(key, composite.clone());
            }
            composite
        };
        let frame = crate::finish_frame(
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
    #[expect(
        clippy::needless_pass_by_value,
        reason = "public entry point; native-session callers hand over their per-frame options"
    )]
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
            let mut scope = crate::RichStyleScope::new(&mut rich_budget);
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

    /// Derive the graphics plan for a frame, falling back to cells on a cell-safe limit, and
    /// return the text sidecar the cell layer reuses.
    fn plan_graphics(
        &self,
        paint: &crate::FramePaintSnapshot,
        layout: &crate::LayoutResult,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        (profile, budget): (RasterPromotionProfile, GraphicsBudget),
        rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<(GraphicsFramePlan, Option<crate::frame_pipeline::CellSidecar>), FramePipelineError>
    {
        let mut raster_cache = self.raster_cache.borrow_mut();
        let mut text = crate::retained_render::TextRaster::new(
            &self.state,
            layout,
            options,
            (&self.text_fonts, &self.text_frames),
            geometry.identity().cell_dimensions(),
        );
        let graphics = match crate::retained_render::derive_graphics_plan_with_budget(
            paint,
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
        Ok((graphics, text.into_sidecar()))
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
        crate::validate_unicode_profile(options.profile)
            .map_err(|_| FramePipelineError::Text(crate::TextRunError::InvalidProfile))?;
        self.diagnostics.enter(crate::FramePhase::Style);
        let paint = crate::retained_render::build_retained_paint(
            &self.state,
            &layout,
            Some(geometry),
            rich_budget,
        )?;
        self.diagnostics.enter(crate::FramePhase::Composition);
        let (graphics, sidecar) =
            self.plan_graphics(&paint, &layout, options, geometry, (profile, budget), rich_budget)?;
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
            let proportional = crate::retained_render::ProportionalText::new(
                std::rc::Rc::clone(&self.text_fonts),
                geometry.identity().cell_dimensions(),
            );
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
                (
                    (under_graphics && self.state.pixel_text).then_some(&proportional),
                    &self.text_frames,
                ),
            )?;
            if cached {
                self.state.render_cache.insert(key, composite.clone());
            }
            composite
        };
        let frame = crate::finish_frame(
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
}
