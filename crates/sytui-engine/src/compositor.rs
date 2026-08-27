//! Deterministic retained composition over native text frames and screens.
//!
//! Composition is deliberately cell-native: layers contain already
//! materialized [`TextFrame`] values, so transparent cells do not erase lower
//! surfaces and a clipped wide grapheme is either painted whole or omitted.

use std::fmt;

use crate::{CursorLocation, LayoutRect, ScreenBuffer, ScreenBufferError, TextFrame, VisualLayer};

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
        let Ok(row) = i32::try_from(row) else { return false };
        let Ok(column) = i32::try_from(column) else { return false };
        let Ok(width) = i32::try_from(width) else { return false };
        let Ok(clip_width) = i32::try_from(self.width) else { return false };
        let Ok(clip_height) = i32::try_from(self.height) else { return false };
        let Some(right) = column.checked_add(width) else { return false };
        let Some(bottom) = row.checked_add(1) else { return false };
        let Some(clip_right) = self.x.checked_add(clip_width) else { return false };
        let Some(clip_bottom) = self.y.checked_add(clip_height) else { return false };
        column >= self.x && right <= clip_right && row >= self.y && bottom <= clip_bottom
    }

    fn contains_cursor(self, cursor: CursorLocation) -> bool {
        let Ok(row) = i32::try_from(cursor.row()) else { return false };
        let Ok(column) = i32::try_from(cursor.column()) else { return false };
        let Ok(clip_width) = i32::try_from(self.width) else { return false };
        let Ok(clip_height) = i32::try_from(self.height) else { return false };
        let Some(right) = self.x.checked_add(clip_width) else { return false };
        let Some(bottom) = self.y.checked_add(clip_height) else { return false };
        column >= self.x && column < right && row >= self.y && row < bottom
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
    pub const fn with_clip(mut self, clip: CompositeClip) -> Self {
        self.clip = Some(clip);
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
        if !surface.is_positioned()
            && (surface.frame().columns() != columns || surface.frame().rows() != rows)
        {
            return Err(CompositorError::FrameDimensions {
                columns: surface.frame().columns(),
                rows: surface.frame().rows(),
            });
        }
        if let Some(clip) = surface.clip() {
            let right = clip.x.checked_add(
                i32::try_from(clip.width).map_err(|_| CompositorError::InvalidClip(clip))?,
            );
            let bottom = clip.y.checked_add(
                i32::try_from(clip.height).map_err(|_| CompositorError::InvalidClip(clip))?,
            );
            if right.is_none() || bottom.is_none() {
                return Err(CompositorError::InvalidClip(clip));
            }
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
            if surface.clip().is_some_and(|clip| !clip.contains_span(row, column, span.width())) {
                continue;
            }
            screen.write_span(&span.translated(row, column))?;
        }
        if let Some(surface_cursor) = surface.frame().cursor() {
            if let (Some(row), Some(column)) = (
                translated_coordinate(surface_cursor.row(), surface.origin().1),
                translated_coordinate(surface_cursor.column(), surface.origin().0),
            ) {
                let translated_cursor = surface_cursor.translated(row, column);
                if translated_cursor.visible()
                    && span_fits_screen(row, column, 1, rows, columns)
                    && surface.clip().is_none_or(|clip| clip.contains_cursor(translated_cursor))
                {
                    cursor = Some(translated_cursor);
                }
            }
        }
    }
    Ok(CompositeFrame { screen, cursor })
}

fn translated_coordinate(value: usize, offset: i32) -> Option<usize> {
    let value = i64::try_from(value).ok()?.checked_add(i64::from(offset))?;
    usize::try_from(value).ok()
}

fn span_fits_screen(row: usize, column: usize, width: usize, rows: usize, columns: usize) -> bool {
    row < rows && column < columns && width > 0 && width <= columns.saturating_sub(column)
}
