//! Deterministic retained composition over native text frames and screens.
//!
//! Composition is deliberately cell-native: layers contain already
//! materialized [`TextFrame`] values, so transparent cells do not erase lower
//! surfaces and a clipped wide grapheme is either painted whole or omitted.

use std::fmt;

use crate::{
    CursorLocation, LayoutRect, ScreenBuffer, ScreenBufferError, TextFrame, TextStyle, VisualLayer,
};

/// A bounded clip in terminal-cell coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CompositeClip {
    /// Horizontal origin.
    pub x: i32,
    /// Vertical origin.
    pub y: i32,
    /// Number of covered columns.
    pub width: u32,
    /// Number of covered rows.
    pub height: u32,
}

impl CompositeClip {
    /// Construct a clip rectangle.
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    fn contains_span(self, row: usize, column: usize, width: usize) -> bool {
        crate::cross_plane_clip::cell_span_fits(
            Some(crate::PaintRect::new(self.x, self.y, self.width, self.height)),
            row,
            column,
            width,
            (0, 0),
        )
    }
}

impl From<LayoutRect> for CompositeClip {
    fn from(rect: LayoutRect) -> Self {
        Self::new(rect.x, rect.y, rect.width, rect.height)
    }
}

/// One retained paint surface. Portals and overlays use the same surface
/// contract, with their visual layer and paint order determining precedence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintSurface {
    frame: TextFrame,
    clip: Option<CompositeClip>,
    visibility: Option<crate::CrossPlaneLogicalVisibility>,
    mask: Option<crate::CrossPlaneClipMask>,
    background: Option<(LayoutRect, TextStyle)>,
    empty: bool,
    layer: VisualLayer,
    z_index: i32,
    paint_order: u64,
    origin_x: i32,
    origin_y: i32,
    positioned: bool,
}

impl PaintSurface {
    /// Create a surface with no additional clip.
    pub fn new(frame: TextFrame, layer: VisualLayer, paint_order: u64) -> Self {
        Self {
            frame,
            clip: None,
            visibility: None,
            mask: None,
            background: None,
            empty: false,
            layer,
            z_index: 0,
            paint_order,
            origin_x: 0,
            origin_y: 0,
            positioned: false,
        }
    }

    /// Attach a retained clip to this surface.
    #[must_use]
    pub fn with_clip(mut self, clip: CompositeClip) -> Self {
        self.clip = Some(clip);
        self.mask = None;
        self.visibility = Some(crate::CrossPlaneLogicalVisibility::from_resolved_bound(
            LayoutRect { x: clip.x, y: clip.y, width: clip.width, height: clip.height },
            Some(LayoutRect { x: clip.x, y: clip.y, width: clip.width, height: clip.height }),
            Some(LayoutRect { x: clip.x, y: clip.y, width: clip.width, height: clip.height }),
            false,
            None,
        ));
        self.empty = clip.width == 0 || clip.height == 0;
        self
    }

    /// Attach one already resolved cross-plane visibility result.
    #[must_use]
    pub fn with_cross_plane_visibility(mut self, visibility: crate::CrossPlaneClipResult) -> Self {
        let logical = visibility.logical_visibility();
        self.clip = visibility
            .visible_bounds()
            .map(|rect| CompositeClip::new(rect.x, rect.y, rect.width, rect.height));
        self.visibility = Some(logical);
        self.mask = None;
        self.empty = visibility.is_empty() || visibility.requires_mask();
        self
    }

    /// Attach an exact rounded-aware cross-plane visibility token.
    #[must_use]
    pub fn with_cross_plane_clip_visibility(
        mut self,
        visibility: &crate::CrossPlaneClipVisibility,
    ) -> Self {
        self.clip = visibility
            .visible_bounds()
            .map(|rect| CompositeClip::new(rect.x, rect.y, rect.width, rect.height));
        self.visibility = Some(visibility.logical_visibility());
        self.mask = visibility.mask().cloned();
        self.empty = visibility.is_empty();
        self
    }

    /// Attach one typed logical-cell visibility result.
    #[must_use]
    pub fn with_logical_visibility(
        mut self,
        visibility: crate::CrossPlaneLogicalVisibility,
    ) -> Self {
        self.clip = visibility.visible_bounds().map(CompositeClip::from);
        self.visibility = Some(visibility);
        self.mask = None;
        self.empty = visibility.is_empty() || visibility.requires_mask();
        self
    }

    /// Attach a logical visibility together with its exact rounded mask.
    #[must_use]
    pub fn with_logical_visibility_and_mask(
        mut self,
        visibility: crate::CrossPlaneLogicalVisibility,
        mask: Option<crate::CrossPlaneClipMask>,
    ) -> Self {
        self.clip = visibility.visible_bounds().map(CompositeClip::from);
        self.visibility = Some(visibility);
        self.mask = mask;
        self.empty = visibility.visible_bounds().is_none()
            || (visibility.requires_mask() && self.mask.is_none())
            || self.mask.as_ref().is_some_and(crate::CrossPlaneClipMask::is_empty)
            || self.mask.as_ref().is_some_and(|mask| {
                visibility
                    .visible_bounds()
                    .map(|rect| crate::PaintRect::new(rect.x, rect.y, rect.width, rect.height))
                    != Some(mask.bounds())
                    || (visibility.requires_mask()
                        && mask.shape_generation() != visibility.shape_generation())
            });
        self
    }

    /// Place the surface's local frame at a viewport-relative origin.
    #[must_use]
    pub const fn with_origin(mut self, x: i32, y: i32) -> Self {
        self.origin_x = x;
        self.origin_y = y;
        self.positioned = true;
        self
    }

    /// Paint a style behind this surface's text across absolute cell bounds.
    #[must_use]
    pub const fn with_background(mut self, bounds: LayoutRect, style: TextStyle) -> Self {
        self.background = Some((bounds, style));
        self
    }

    /// Return the materialized frame owned by this surface.
    #[must_use]
    pub const fn frame(&self) -> &TextFrame {
        &self.frame
    }

    /// Return the surface's visual layer.
    pub const fn layer(&self) -> VisualLayer {
        self.layer
    }

    /// Replace the surface's intra-layer z-index.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Return the surface's intra-layer z-index.
    pub const fn z_index(&self) -> i32 {
        self.z_index
    }

    /// Return the stable intra-layer paint order.
    pub const fn paint_order(&self) -> u64 {
        self.paint_order
    }

    /// Return the optional clip.
    pub const fn clip(&self) -> Option<CompositeClip> {
        self.clip
    }

    /// Return whether the surface has no visible cross-plane intersection.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.empty
    }

    /// Return the retained cross-plane logical visibility.
    #[must_use]
    pub const fn visibility(&self) -> Option<crate::CrossPlaneLogicalVisibility> {
        self.visibility
    }

    /// Return the exact rounded coverage token, if one is attached.
    #[must_use]
    pub const fn mask(&self) -> Option<&crate::CrossPlaneClipMask> {
        self.mask.as_ref()
    }

    /// Return the surface's viewport-relative origin.
    pub const fn origin(&self) -> (i32, i32) {
        (self.origin_x, self.origin_y)
    }

    const fn is_positioned(&self) -> bool {
        self.positioned
    }
}

/// The composed screen and the top-most visible cursor.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompositeFrame {
    screen: ScreenBuffer,
    cursor: Option<CursorLocation>,
}

impl CompositeFrame {
    /// Return the composed screen.
    pub const fn screen(&self) -> &ScreenBuffer {
        &self.screen
    }

    /// Return the composed cursor, if one is visible.
    pub const fn cursor(&self) -> Option<CursorLocation> {
        self.cursor
    }

    /// Return the bounded resident storage estimate for the composed screen.
    #[must_use]
    pub fn memory_bytes(&self) -> usize {
        self.screen.memory_bytes()
    }
}

/// Errors returned while admitting or composing retained surfaces.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CompositorError {
    /// The viewport has invalid dimensions.
    Screen(ScreenBufferError),
    /// A surface frame does not match the viewport.
    FrameDimensions { columns: usize, rows: usize },
    /// A clip rectangle overflows its signed coordinate domain.
    InvalidClip(CompositeClip),
}

impl fmt::Display for CompositorError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Screen(error) => error.fmt(formatter),
            Self::FrameDimensions { columns, rows } => {
                write!(formatter, "surface frame dimensions {columns}x{rows} do not match viewport")
            }
            Self::InvalidClip(clip) => write!(
                formatter,
                "surface clip at ({},{}) has invalid {}x{} bounds",
                clip.x, clip.y, clip.width, clip.height
            ),
        }
    }
}

impl std::error::Error for CompositorError {}

impl From<ScreenBufferError> for CompositorError {
    fn from(error: ScreenBufferError) -> Self {
        Self::Screen(error)
    }
}

/// Compose retained surfaces in canonical visual and traversal order.
///
/// # Errors
///
/// Returns an error when the requested dimensions or composed surface exceed engine bounds.
pub fn compose(
    columns: usize,
    rows: usize,
    surfaces: &[PaintSurface],
) -> Result<CompositeFrame, CompositorError> {
    let mut screen = ScreenBuffer::new(columns, rows)?;
    let mut order = (0..surfaces.len()).collect::<Vec<_>>();
    order.sort_by_key(|index| {
        let surface = &surfaces[*index];
        (surface.layer().rank(), surface.z_index(), surface.paint_order(), *index)
    });

    let mut cursor = None;
    for index in order {
        let surface = &surfaces[index];
        if surface.is_empty() {
            continue;
        }
        if !surface.is_positioned()
            && (surface.frame().columns() != columns || surface.frame().rows() != rows)
        {
            return Err(CompositorError::FrameDimensions {
                columns: surface.frame().columns(),
                rows: surface.frame().rows(),
            });
        }
        if let Some(visibility) = surface.visibility() {
            if !visibility.is_valid() {
                return Err(CompositorError::InvalidClip(
                    surface.clip().unwrap_or(CompositeClip::new(0, 0, 0, 0)),
                ));
            }
        }
        if let Some((bounds, style)) = surface.background {
            paint_background(&mut screen, surface, bounds, style)?;
        }
        for span in surface.frame().spans() {
            let Some(row) = translated_coordinate(span.row(), surface.origin().1) else {
                continue;
            };
            let Some(column) = translated_coordinate(span.column(), surface.origin().0) else {
                continue;
            };
            if !span_fits_screen(row, column, span.width(), rows, columns) {
                continue;
            }
            let logical_reject = surface.visibility().is_some_and(|visibility| {
                surface.mask().is_none()
                    && !visibility.contains_cell_span_at(span, surface.origin())
            });
            let mask_reject = surface
                .mask()
                .is_some_and(|mask| !mask.contains_cell_span_at(span, surface.origin()));
            let clip_reject = surface.visibility().is_none()
                && surface
                    .clip()
                    .is_some_and(|clip| !clip.contains_span(row, column, span.width()));
            if logical_reject || mask_reject || clip_reject {
                continue;
            }
            screen.composite_span_at(span, row, column)?;
        }
        if let Some(surface_cursor) = surface.frame().cursor() {
            if let (Some(row), Some(column)) = (
                translated_coordinate(surface_cursor.row(), surface.origin().1),
                translated_coordinate(surface_cursor.column(), surface.origin().0),
            ) {
                let translated_cursor = surface_cursor.translated(row, column);
                if translated_cursor.visible()
                    && span_fits_screen(row, column, 1, rows, columns)
                    && surface.mask().is_none_or(|mask| {
                        mask.contains_at(
                            i32::try_from(surface_cursor.column())
                                .ok()
                                .and_then(|column| column.checked_add(surface.origin().0))
                                .unwrap_or(i32::MAX),
                            i32::try_from(surface_cursor.row())
                                .ok()
                                .and_then(|row| row.checked_add(surface.origin().1))
                                .unwrap_or(i32::MAX),
                        )
                    })
                    && surface.visibility().is_none_or(|visibility| {
                        surface.mask().is_some()
                            || visibility.contains_cell_at(
                                surface_cursor.row(),
                                surface_cursor.column(),
                                1,
                                surface.origin(),
                            )
                    })
                {
                    cursor = Some(translated_cursor);
                }
            }
        }
    }
    Ok(CompositeFrame { screen, cursor })
}

fn paint_background(
    screen: &mut ScreenBuffer,
    surface: &PaintSurface,
    bounds: LayoutRect,
    style: TextStyle,
) -> Result<(), ScreenBufferError> {
    let left = i64::from(bounds.x).max(0);
    let top = i64::from(bounds.y).max(0);
    let right = (i64::from(bounds.x) + i64::from(bounds.width))
        .min(i64::try_from(screen.columns()).unwrap_or(i64::MAX));
    let bottom = (i64::from(bounds.y) + i64::from(bounds.height))
        .min(i64::try_from(screen.rows()).unwrap_or(i64::MAX));
    if left >= right || top >= bottom {
        return Ok(());
    }
    for row in usize::try_from(top).unwrap_or(0)..usize::try_from(bottom).unwrap_or(0) {
        for column in usize::try_from(left).unwrap_or(0)..usize::try_from(right).unwrap_or(0) {
            let visible = if let Some(mask) = surface.mask() {
                mask.contains_at(
                    i32::try_from(column).unwrap_or(i32::MAX),
                    i32::try_from(row).unwrap_or(i32::MAX),
                )
            } else if let Some(visibility) = surface.visibility() {
                visibility.contains_cell_at(row, column, 1, (0, 0))
            } else {
                surface.clip().is_none_or(|clip| clip.contains_span(row, column, 1))
            };
            if visible {
                screen.write_empty_style_at(row, column, style)?;
            }
        }
    }
    Ok(())
}

fn translated_coordinate(value: usize, offset: i32) -> Option<usize> {
    let value = i64::try_from(value).ok()?.checked_add(i64::from(offset))?;
    usize::try_from(value).ok()
}

fn span_fits_screen(row: usize, column: usize, width: usize, rows: usize, columns: usize) -> bool {
    row < rows && column < columns && width > 0 && width <= columns.saturating_sub(column)
}
