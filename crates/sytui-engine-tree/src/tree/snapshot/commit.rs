//! Frame commit: cells, diff, ANSI and graphics for one retained revision.

use std::borrow::Cow;

use super::{
    BTreeSet, CommittedFrame, Engine, EngineError, FramePipelineError, FramePipelineOptions,
    GraphicsBudget, GraphicsFramePlan, PixelGeometry, RasterPromotionProfile, RenderCacheKey,
    reserve_paint_cache, retained_paint_bytes,
};
use sytui_engine_css::style_css::{Rgba, css_color};
use sytui_protocol::NodeId;

use crate::{
    LayoutRect, LayoutResult, PictureCaret, ROOT_THEME_SCOPE, SelectionColors, ThemeScopeId,
    ansi_text_color,
};

const SELECTION: &str = "--color-selection";
const SELECTION_FOREGROUND: &str = "--color-selection-foreground";

/// Rasterized surfaces (`None` for a cell fallback) with the plan that places them.
type PlannedFrame = (
    (GraphicsFramePlan, Option<crate::retained_render::PlannedRasters>),
    Option<crate::frame_pipeline::CellSidecar>,
);

fn holds(rect: LayoutRect, (row, column): (usize, usize)) -> bool {
    let within = |cell: usize, start: i32, length: u32| {
        i64::try_from(cell)
            .is_ok_and(|cell| (0..i64::from(length)).contains(&(cell - i64::from(start))))
    };
    within(row, rect.y, rect.height) && within(column, rect.x, rect.width)
}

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
    pub fn commit_frame_with_options(
        &mut self,
        mut options: FramePipelineOptions,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.theme_selection(&mut options);
        self.commit_cells_with_rich_budget(&options, None)
    }

    /// The theme the selection of the frame is in: that of the topmost box where a selection on
    /// the screen starts, else that of the text field with selected text.
    fn selection_scope(&self, options: &FramePipelineOptions) -> ThemeScopeId {
        let state = &self.state;
        if !state.programs.scopes().declares_below_root(&[SELECTION, SELECTION_FOREGROUND]) {
            return ROOT_THEME_SCOPE;
        }
        let node = match options.selection {
            Some(selection) => {
                let start = selection.start();
                let cell = (start.row(), start.column());
                state.current_layout_for_columns(options.columns).and_then(|layout| {
                    let under = layout.placements.shown().map(|(_, placement)| placement);
                    under
                        .filter(|placement| {
                            placement.clipped_rect.is_some_and(|rect| holds(rect, cell))
                        })
                        .max_by_key(|placement| {
                            (placement.is_overlay, placement.z_index, placement.source_order)
                        })
                        .and_then(crate::LayoutPlacement::paint_source_id)
                        .and_then(|id| NodeId::new(id).ok())
                })
            }
            None => state.nodes.input_selection(),
        };
        node.map_or(ROOT_THEME_SCOPE, |node| state.effective_scope(node))
    }

    /// Selected cells take the selection pair of the theme they are in where it has one.
    fn theme_selection(&self, options: &mut FramePipelineOptions) {
        let scope = self.selection_scope(options);
        let color = |name: &str, fallback| {
            let scopes = self.state.programs.scopes();
            let value = scopes.resolve_variable(scope, name).ok().and_then(|r| r.value);
            value
                .as_deref()
                .and_then(|value| {
                    ansi_text_color(value).or_else(|| {
                        let Rgba { r, g, b, .. } = css_color(value)?;
                        ansi_text_color(&format!("truecolor:{r:02x}{g:02x}{b:02x}"))
                    })
                })
                .unwrap_or(fallback)
        };
        let fallback = SelectionColors::default();
        options.ansi.selection_colors = SelectionColors {
            background: color(SELECTION, fallback.background),
            foreground: color(SELECTION_FOREGROUND, fallback.foreground),
        };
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
        self.state.brought_in.clear();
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
                (&layout, &layout),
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

    /// Assemble a frame with graphics derived from the same retained layout. A graphics budget
    /// rejection publishes a cell-only frame with a diagnostic.
    ///
    /// # Errors
    ///
    /// Returns an error when the geometry is stale or the frame or graphics cannot be built.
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

    /// [`Self::commit_frame_with_pixel_geometry`] with an explicit promotion profile.
    ///
    /// # Errors
    ///
    /// As [`Self::commit_frame_with_pixel_geometry`].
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

    /// [`Self::commit_frame_with_pixel_geometry_profile`] with an explicit graphics budget.
    ///
    /// # Errors
    ///
    /// As [`Self::commit_frame_with_pixel_geometry`].
    #[expect(
        clippy::needless_pass_by_value,
        reason = "The public frame boundary consumes one immutable geometry snapshot."
    )]
    pub fn commit_frame_with_pixel_geometry_profile_and_budget(
        &mut self,
        mut options: FramePipelineOptions,
        geometry: PixelGeometry,
        profile: RasterPromotionProfile,
        budget: GraphicsBudget,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.theme_selection(&mut options);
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
        mut options: FramePipelineOptions,
        geometry: Option<&PixelGeometry>,
        budget: &mut dyn crate::RichStyleBudget,
        deferral: &dyn crate::GraphicsDeferral,
    ) -> Result<CommittedFrame, FramePipelineError> {
        self.theme_selection(&mut options);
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

    /// What the page laid out in `layout` asks of the graphics layer, where `geometry` shows it;
    /// `None` when it cannot be painted.
    #[must_use]
    pub fn picture_demand(
        &self,
        layout: &crate::LayoutResult,
        geometry: &PixelGeometry,
    ) -> Option<crate::PictureDemand> {
        let paint = crate::retained_render::build_retained_paint(
            &self.state,
            layout,
            Some(geometry),
            &mut None,
        );
        Some(crate::PictureDemand::of(paint.ok()?.paint(), geometry))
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

    /// Rasterize the graphics surfaces for a frame, `None` when a cell-safe limit leaves cells to
    /// draw it, and return the text sidecar the cell layer reuses.
    fn plan_graphics(
        &self,
        paint: &crate::FramePaintSnapshot,
        layout: &crate::LayoutResult,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        (profile, budget): (RasterPromotionProfile, GraphicsBudget),
        rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> Result<PlannedFrame, FramePipelineError> {
        let mut raster_cache = self.raster_cache.borrow_mut();
        let mut text = crate::retained_render::TextRaster::new(
            &self.state,
            layout,
            options,
            (&self.text_fonts, &self.text_frames),
            geometry.identity().cell_dimensions(),
        );
        let planned = crate::retained_render::derive_graphics_plan_with_budget(
            paint,
            crate::retained_render::SurfaceGrid {
                geometry,
                whole_cells: options.one_image_per_cell,
                edge_cells_fill_margin: options.edge_cells_fill_margin,
            },
            profile,
            self.state.revision,
            (budget, rich_budget),
            &mut crate::retained_render::RasterResources {
                text: &mut text,
                cache: &mut raster_cache,
            },
        )
        .and_then(|rasters| Ok((rasters.placed()?, rasters)));
        let planned = match planned {
            Ok((placed, rasters)) => (placed, Some(rasters)),
            Err(error) => (self.cell_fallback_plan(error, geometry, budget)?, None),
        };
        Ok((planned, text.into_sidecar()))
    }

    /// The plan that leaves the frame to cells, for a graphics failure that allows it.
    fn cell_fallback_plan(
        &self,
        error: FramePipelineError,
        geometry: &PixelGeometry,
        budget: GraphicsBudget,
    ) -> Result<GraphicsFramePlan, FramePipelineError> {
        match error {
            FramePipelineError::Graphics(error) if error.is_cell_safe_limit() => {
                Ok(GraphicsFramePlan::cell_fallback_with_budget(
                    self.state.revision,
                    Some(geometry),
                    error,
                    budget,
                ))
            }
            error => Err(error),
        }
    }

    /// The cell layer under `graphics`, complete when that plan fell back to cells.
    fn cell_composite(
        &mut self,
        key: RenderCacheKey,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        layout: &crate::LayoutResult,
        (paint, graphics, deferred): (
            &crate::FramePaintSnapshot,
            &GraphicsFramePlan,
            &BTreeSet<usize>,
        ),
        sidecar: Option<crate::frame_pipeline::CellSidecar>,
    ) -> Result<crate::CompositeFrame, FramePipelineError> {
        let under_graphics = !graphics.is_cell_only_fallback();
        // A composite with placements left to cells is specific to that verdict, so it bypasses
        // the cache.
        let cached = deferred.is_empty();
        if let Some(composite) = self.state.render_cache.get(key).filter(|_| cached) {
            return Ok(composite);
        }
        // The cell layer needs its own paint: bounds, length scale and implicit border width
        // differ from device pixels, and pixel-to-cell inference cannot recover them. The
        // device-pixel paint only says which placements graphics owns.
        self.diagnostics.enter(crate::FramePhase::Style);
        // A picture takes the letters under it, so the cells hold a box where its picture is, in the
        // size it is drawn in.
        let cell = geometry.identity().cell_dimensions();
        let moved = under_graphics
            .then(|| super::cells_under::under_pictures(&self.state, layout, cell))
            .flatten();
        let painted = moved.map_or(Cow::Borrowed(layout), |placements| {
            Cow::Owned(LayoutResult { placements, ..layout.clone() })
        });
        let cell_paint =
            crate::retained_render::build_retained_paint(&self.state, &painted, None, &mut None)?;
        let proportional = crate::retained_render::ProportionalText::new(
            std::rc::Rc::clone(&self.text_fonts),
            geometry.identity().cell_dimensions(),
            self.state.foreground_known(),
        )
        .in_units(self.state.layout_units());
        self.diagnostics.enter(crate::FramePhase::Composition);
        let layer = if under_graphics {
            crate::frame_pipeline::CellLayer::UnderGraphics {
                pixel_paint: paint.paint(),
                graphics,
                deferred,
            }
        } else {
            crate::frame_pipeline::CellLayer::Complete
        };
        let mut composite = crate::frame_pipeline::build_composite(
            &self.state,
            options,
            layer,
            (layout, &painted),
            cell_paint.paint(),
            sidecar,
            ((under_graphics && self.state.pixel_text).then_some(&proportional), &self.text_frames),
        )?;
        // The picture of the caret takes over from the terminal's cursor, unless the terminal does
        // not show it yet.
        if graphics.caret().is_some_and(
            |caret| !matches!(caret, PictureCaret::Drawn(order) if deferred.contains(&order)),
        ) {
            composite.hide_cursor();
        }
        if cached {
            self.state.render_cache.insert(key, composite.clone());
        }
        Ok(composite)
    }

    /// Let "in view" of `layout` be where transforms draw the boxes, for paint, text and covers alike.
    /// Returns the geometry of what is in view then, when that is more than `geometry` has.
    fn show_where_drawn(
        &mut self,
        layout: &mut crate::LayoutResult,
        geometry: &PixelGeometry,
    ) -> Result<Option<PixelGeometry>, FramePipelineError> {
        self.state.brought_in.clear();
        let cell = geometry.identity().cell_dimensions();
        let Some(drawn) = crate::retained_render::as_drawn(&self.state, &layout.placements, cell)
        else {
            return Ok(None);
        };
        let brought = drawn.shown().filter(|(_, placement)| !placement.visible);
        self.state.brought_in = brought
            .filter_map(|(_, placement)| NodeId::new(placement.paint_source_id()?).ok())
            .collect();
        // A transform only ever adds to what layout has in view.
        let is_more = drawn.in_view().len() > layout.placements.in_view().len();
        layout.placements = drawn;
        if !is_more {
            return Ok(None);
        }
        geometry.of_view(layout).map(Some).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
        })
    }

    fn build_graphics_frame(
        &mut self,
        options: &FramePipelineOptions,
        geometry: &PixelGeometry,
        (profile, budget): (RasterPromotionProfile, GraphicsBudget),
        rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
        deferral: &dyn crate::GraphicsDeferral,
    ) -> Result<(CommittedFrame, GraphicsFramePlan), FramePipelineError> {
        let mut layout =
            self.state.current_layout_for_columns(options.columns).ok_or_else(|| {
                FramePipelineError::Engine(EngineError::invalid_state(
                    "graphics frame requires a current retained layout",
                ))
            })?;
        geometry.require_layout(&layout).map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "graphics frame geometry is stale: {error}"
            )))
        })?;
        let widened = self.show_where_drawn(&mut layout, geometry)?;
        let geometry = widened.as_ref().unwrap_or(geometry);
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
        let ((mut graphics, rasters), mut sidecar) =
            self.plan_graphics(&paint, &layout, options, geometry, (profile, budget), rich_budget)?;
        let key = RenderCacheKey::new(self.state.revision, options.columns, options.profile)
            .with_color_depth(options.ansi.capabilities.color_depth);
        let none = BTreeSet::new();
        let mut composite = None;
        if let Some(rasters) = rasters {
            // Translucent pixels blend over the cell backgrounds, so the cells come first.
            let mut cells = self.cell_composite(
                key.with_graphics_layer(true),
                options,
                geometry,
                &layout,
                (&paint, &graphics, &none),
                sidecar.take(),
            )?;
            let cursor = graphics.caret().is_none();
            let finished = rasters.finish(
                graphics,
                (&cells, options),
                &mut self.raster_cache.borrow_mut(),
                self.state.last_graphics.as_ref(),
                geometry,
                (rich_budget, paint.validation_scratch),
            );
            graphics = match finished {
                Ok(graphics) => {
                    if cursor && graphics.caret().is_some() {
                        cells.hide_cursor();
                    }
                    composite = Some(cells);
                    graphics
                }
                Err(error) => self.cell_fallback_plan(error, geometry, budget)?,
            };
        }
        // A graphics plan that fell back to cells needs the complete cell layer.
        let under_graphics = !graphics.is_cell_only_fallback();
        // Placements the terminal will not display this frame are drawn by cells.
        let mut deferred = if under_graphics {
            deferral.deferred_source_orders(&graphics)
        } else {
            BTreeSet::new()
        };
        if let Some(caret) = graphics.release_caret(&deferred) {
            // What it leaves may let another image go.
            deferred = deferral.deferred_source_orders(&graphics);
            deferred.insert(caret);
        }
        let mut composite = match composite.filter(|_| deferred.is_empty()) {
            Some(composite) => composite,
            None => self.cell_composite(
                key.with_graphics_layer(under_graphics),
                options,
                geometry,
                &layout,
                (&paint, &graphics, &deferred),
                sidecar,
            )?,
        };
        if under_graphics && options.sent_text == crate::SentText::UnderPictures {
            crate::frame_pipeline::hide_words(&mut composite, &mut graphics, &deferred);
        }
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
