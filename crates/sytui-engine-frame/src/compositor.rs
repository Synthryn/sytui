//! Deterministic retained composition over native text frames and screens.
//!
//! Composition is deliberately cell-native: layers contain already
//! materialized [`TextFrame`] values, so transparent cells do not erase lower
//! surfaces and a clipped wide grapheme is either painted whole or omitted.

use std::fmt;

use crate::{
    CursorLocation, LayoutRect, ScreenBuffer, ScreenBufferError, TextFrame, TextStyle, VisualLayer,
};

/// Maximum admitted background overdraw relative to the destination viewport.
pub const MAX_COMPOSITE_BACKGROUND_OVERDRAW: usize = 8;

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
    #[must_use]
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    fn contains_span(self, row: usize, column: usize, width: usize) -> bool {
        crate::cell_span_fits(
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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct SurfaceBackground {
    bounds: LayoutRect,
    clip: Option<CompositeClip>,
    style: TextStyle,
}

/// One retained paint surface. Portals and overlays use the same surface
/// contract, with their visual layer and paint order determining precedence.
#[derive(Clone, Debug, Eq, PartialEq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "the flags vary independently; an enum would add states that cannot occur"
)]
pub struct PaintSurface {
    frame: TextFrame,
    clip: Option<CompositeClip>,
    visibility: Option<crate::CrossPlaneLogicalVisibility>,
    mask: Option<crate::CrossPlaneClipMask>,
    background: Option<SurfaceBackground>,
    empty: bool,
    layer: VisualLayer,
    z_index: i32,
    paint_order: u64,
    origin_x: i32,
    origin_y: i32,
    positioned: bool,
    inverse_hidden: bool,
    concealed: bool,
    fill_hidden: bool,
    fade: Option<Fade>,
    veil: Option<Veil>,
}

/// The colours the terminal uses for cells that name none, where it has reported them.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct DefaultColors {
    /// The colour of glyphs without a foreground.
    pub foreground: Option<(u8, u8, u8)>,
    /// The colour of cells without a background.
    pub background: Option<(u8, u8, u8)>,
}

/// A translucent colour over a box that the graphics layer draws as an image.
///
/// The image covers the cell backgrounds beneath it but glyphs stay above every image, so the
/// veil fades the foreground of the text cells under it, in the surfaces painted before it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Veil {
    /// The cells the veil covers.
    pub bounds: LayoutRect,
    /// The colour of the veil.
    pub color: (u8, u8, u8),
    /// How much of the glyph colour shows through, `0..=255`.
    pub alpha: u8,
    /// The color depth the faded colors are quantized to.
    pub depth: crate::AnsiColorDepth,
    /// Whether the veil also fades the cell backgrounds. An image veil leaves them to its
    /// image; the cell route has no image, so its veil fades them itself.
    pub background: bool,
    /// What cells without a colour of their own show under the veil.
    pub defaults: DefaultColors,
}

impl Veil {
    pub(crate) fn covers(&self, row: usize, column: usize) -> bool {
        let (Ok(row), Ok(column)) = (i64::try_from(row), i64::try_from(column)) else {
            return false;
        };
        (i64::from(self.bounds.y)..i64::from(self.bounds.y) + i64::from(self.bounds.height))
            .contains(&row)
            && (i64::from(self.bounds.x)..i64::from(self.bounds.x) + i64::from(self.bounds.width))
                .contains(&column)
    }
}

/// Group opacity applied to a surface's own text colors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Fade {
    /// The opaque color the group composites against.
    pub backdrop: (u8, u8, u8),
    /// The group's opacity, `0..=255`.
    pub alpha: u8,
    /// The color depth the faded colors are quantized to.
    pub depth: crate::AnsiColorDepth,
    /// Whether the cells show the text's own background; an image above them may hold it.
    pub background: bool,
    /// The colour that text without a foreground fades from; unknown, it stays unfaded.
    pub foreground: Option<(u8, u8, u8)>,
}

impl PaintSurface {
    /// Create a surface with no additional clip.
    #[must_use]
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
            inverse_hidden: false,
            concealed: false,
            fill_hidden: false,
            fade: None,
            veil: None,
        }
    }

    /// Attach a retained clip to this surface.
    #[must_use]
    pub fn with_clip(mut self, clip: CompositeClip) -> Self {
        self.clip = Some(clip);
        self.mask = None;
        let bound = LayoutRect { x: clip.x, y: clip.y, width: clip.width, height: clip.height };
        self.visibility = Some(crate::CrossPlaneLogicalVisibility::from_resolved_bound(
            bound,
            Some(bound),
            Some(bound),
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
        self.background = Some(SurfaceBackground { bounds, clip: None, style });
        self
    }

    /// Clip the background independently from this surface's content.
    #[must_use]
    pub const fn with_background_clip(mut self, clip: CompositeClip) -> Self {
        if let Some(background) = &mut self.background {
            background.clip = Some(clip);
        }
        self
    }

    /// Return the materialized frame owned by this surface.
    #[must_use]
    pub const fn frame(&self) -> &TextFrame {
        &self.frame
    }

    /// Return the surface's visual layer.
    #[must_use]
    pub const fn layer(&self) -> VisualLayer {
        self.layer
    }

    /// Replace the surface's intra-layer z-index.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Paint text without inverse video. A graphics layer covers the cell
    /// backgrounds beneath this surface, so an inverted cell background would
    /// be hidden and leave glyphs in the background color.
    #[must_use]
    pub const fn with_inverse_hidden(mut self) -> Self {
        self.inverse_hidden = true;
        self
    }

    /// Keep this surface's text in the cells for selection and copy, but
    /// conceal the glyphs: another layer draws them.
    #[must_use]
    pub const fn with_concealed(mut self) -> Self {
        self.concealed = true;
        self
    }

    /// Paint text without a background of its own: a graphics layer draws the fill of the box
    /// it sits on, so a cell's background would square the corners that image rounds.
    #[must_use]
    pub const fn with_fill_hidden(mut self) -> Self {
        self.fill_hidden = true;
        self
    }

    /// Blend this surface's own foreground and background colors toward a
    /// backdrop, as a translucent group composites its text.
    #[must_use]
    pub const fn with_fade(mut self, fade: Fade) -> Self {
        self.fade = Some(fade);
        self
    }

    /// Make this surface a veil over the text cells of the surfaces painted before it.
    #[must_use]
    pub const fn with_veil(mut self, veil: Veil) -> Self {
        self.veil = Some(veil);
        self
    }

    /// Return the surface's intra-layer z-index.
    #[must_use]
    pub const fn z_index(&self) -> i32 {
        self.z_index
    }

    /// Return the stable intra-layer paint order.
    #[must_use]
    pub const fn paint_order(&self) -> u64 {
        self.paint_order
    }

    /// Return the optional clip.
    #[must_use]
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
    #[must_use]
    pub const fn origin(&self) -> (i32, i32) {
        (self.origin_x, self.origin_y)
    }
}

/// The composed screen and the top-most visible cursor.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompositeFrame {
    pub(crate) screen: ScreenBuffer,
    pub(crate) cursor: Option<CursorLocation>,
    warnings: Vec<crate::FrameWarning>,
    selection_colors: crate::SelectionColors,
    /// The cells as the terminal is sent them.
    pub(crate) sent: crate::screen::SentCells,
}

impl CompositeFrame {
    /// Return the frame with the given warnings attached.
    #[must_use]
    pub fn with_warnings(mut self, warnings: Vec<crate::FrameWarning>) -> Self {
        self.warnings = warnings;
        self
    }

    /// Records the selection colours; true when `previous` wrote selected cells in others.
    pub(crate) fn restyles_selection(
        &mut self,
        colors: crate::SelectionColors,
        previous: Option<&Self>,
    ) -> bool {
        self.selection_colors = colors;
        previous.is_some_and(|previous| previous.selection_colors != colors)
    }

    /// Return the non-fatal warnings raised while lowering this frame.
    #[must_use]
    pub fn warnings(&self) -> &[crate::FrameWarning] {
        &self.warnings
    }

    /// Return the composed screen.
    #[must_use]
    pub const fn screen(&self) -> &ScreenBuffer {
        &self.screen
    }

    /// Colour a cursor that has no colour of its own.
    #[must_use]
    pub fn with_default_cursor_color(mut self, color: Option<[u8; 3]>) -> Self {
        self.cursor = self.cursor.map(|cursor| cursor.or_color(color));
        self
    }

    /// Return the composed cursor, if the frame has one.
    #[must_use]
    pub const fn cursor(&self) -> Option<CursorLocation> {
        self.cursor
    }

    /// Replace the renderer-wide selection while preserving source selections.
    pub fn apply_selection(&mut self, selection: Option<crate::ScreenSelection>) {
        self.screen.apply_selection(selection);
    }

    /// Extract visible text for one renderer-wide cell selection.
    #[must_use]
    pub fn copy_selection(&self, selection: crate::ScreenSelection) -> String {
        self.screen.copy_selection(selection)
    }
}

/// Errors returned while admitting or composing retained surfaces.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum CompositorError {
    /// The viewport has invalid dimensions.
    Screen(ScreenBufferError),
    /// A surface frame does not match the viewport.
    FrameDimensions {
        /// Frame columns.
        columns: usize,
        /// Frame rows.
        rows: usize,
    },
    /// A clip rectangle overflows its signed coordinate domain.
    InvalidClip(CompositeClip),
    /// Aggregate clipped background work exceeds the bounded overdraw budget.
    BackgroundCellLimitExceeded {
        /// Background cells required.
        actual: usize,
        /// Overdraw budget.
        maximum: usize,
    },
}

impl fmt::Display for CompositorError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Screen(error) => error.fmt(f),
            Self::FrameDimensions { columns, rows } => {
                write!(f, "surface frame dimensions {columns}x{rows} do not match viewport")
            }
            Self::InvalidClip(clip) => write!(
                f,
                "surface clip at ({},{}) has invalid {}x{} bounds",
                clip.x, clip.y, clip.width, clip.height
            ),
            Self::BackgroundCellLimitExceeded { actual, maximum } => {
                write!(f, "compositor background work exceeds {maximum} cells (got {actual})")
            }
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
    preflight_background_work(columns, rows, surfaces)?;
    let mut order = (0..surfaces.len()).collect::<Vec<_>>();
    order.sort_by_key(|index| {
        let surface = &surfaces[*index];
        (surface.layer().rank(), surface.z_index(), surface.paint_order(), *index)
    });

    let veils: Vec<(usize, Veil)> = order
        .iter()
        .enumerate()
        .filter_map(|(position, index)| surfaces[*index].veil.map(|veil| (position, veil)))
        .collect();
    let mut cursor = None;
    for (position, index) in order.into_iter().enumerate() {
        let surface = &surfaces[index];
        if let Some(veil) = surface.veil {
            if veil.background {
                let above: Vec<Veil> =
                    veils.iter().filter(|(at, _)| *at > position).map(|(_, veil)| *veil).collect();
                fill_missing_background(&mut screen, veil, &above)?;
            }
            continue;
        }
        if surface.is_empty() && surface.background.is_none() {
            continue;
        }
        if !surface.positioned
            && (surface.frame().columns() != columns || surface.frame().rows() != rows)
        {
            return Err(CompositorError::FrameDimensions {
                columns: surface.frame().columns(),
                rows: surface.frame().rows(),
            });
        }
        if let Some(visibility) = surface.visibility()
            && !visibility.is_valid()
        {
            return Err(CompositorError::InvalidClip(
                surface.clip().unwrap_or(CompositeClip::new(0, 0, 0, 0)),
            ));
        }
        let above: Vec<Veil> =
            veils.iter().filter(|(at, _)| *at > position).map(|(_, veil)| *veil).collect();
        if let Some(background) = surface.background {
            paint_background(&mut screen, surface, background, &above)?;
        }
        if surface.is_empty() {
            continue;
        }
        composite_surface_spans(&mut screen, surface, (columns, rows), &above)?;
        if let Some(translated) = surface_cursor_location(surface, columns, rows) {
            cursor = Some(translated);
        }
    }
    let selection_colors = crate::SelectionColors::default();
    let sent = crate::screen::SentCells::AsRead;
    Ok(CompositeFrame { screen, cursor, warnings: Vec::new(), selection_colors, sent })
}

fn composite_surface_spans(
    screen: &mut ScreenBuffer,
    surface: &PaintSurface,
    (columns, rows): (usize, usize),
    veils: &[Veil],
) -> Result<(), CompositorError> {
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
            surface.mask().is_none() && !visibility.contains_cell_span_at(span, surface.origin())
        });
        let mask_reject =
            surface.mask().is_some_and(|mask| !mask.contains_cell_span_at(span, surface.origin()));
        let clip_reject = surface.visibility().is_none()
            && surface.clip().is_some_and(|clip| !clip.contains_span(row, column, span.width()));
        if logical_reject || mask_reject || clip_reject {
            continue;
        }
        screen.cover((row, column), span.width(), surface.paint_order());
        screen.composite_span_at(
            span,
            row,
            column,
            (surface.inverse_hidden, surface.concealed, surface.fill_hidden),
            surface.fade,
            veils,
        )?;
    }
    Ok(())
}

/// Where the surface's caret lands on the composed screen, when it is shown.
fn surface_cursor_location(
    surface: &PaintSurface,
    columns: usize,
    rows: usize,
) -> Option<CursorLocation> {
    let surface_cursor = surface.frame().cursor()?;
    let row = translated_coordinate(surface_cursor.row(), surface.origin().1)?;
    let column = translated_coordinate(surface_cursor.column(), surface.origin().0)?;
    // The terminal has no column past its last: a caret after text that fills the row sits on
    // the last column, over the final character.
    let at_right_edge = column == columns && row < rows;
    let translated_cursor = surface_cursor
        .translated(row, if at_right_edge { columns.saturating_sub(1) } else { column });
    // A caret at the end of a line sits one cell past the surface's last cell; it
    // shows when that last cell does.
    let past_end =
        surface_cursor.column() > 0 && surface_cursor.column() == surface.frame().columns();
    let shown_at = |column: usize| {
        let (origin_column, origin_row) = surface.origin();
        surface.mask().is_none_or(|mask| {
            mask.contains_at(
                i32::try_from(column)
                    .ok()
                    .and_then(|column| column.checked_add(origin_column))
                    .unwrap_or(i32::MAX),
                i32::try_from(surface_cursor.row())
                    .ok()
                    .and_then(|row| row.checked_add(origin_row))
                    .unwrap_or(i32::MAX),
            )
        }) && surface.visibility().is_none_or(|visibility| {
            surface.mask().is_some()
                || visibility.contains_cell_at(surface_cursor.row(), column, 1, surface.origin())
        })
    };
    (translated_cursor.visible()
        && (at_right_edge || span_fits_screen(row, column, 1, rows, columns))
        && (shown_at(surface_cursor.column())
            || (past_end && shown_at(surface_cursor.column() - 1))))
    .then_some(translated_cursor)
}

/// Give the cells under a background veil that still have no background the veil's own color:
/// the fill shows over the terminal default, and the page glyphs painted before it stay.
fn fill_missing_background(
    screen: &mut ScreenBuffer,
    veil: Veil,
    above: &[Veil],
) -> Result<(), ScreenBufferError> {
    let (red, green, blue) = veil.color;
    let fill = veil.defaults.background.map_or_else(
        || crate::render::compact_rgb_style(red, green, blue, true, veil.depth),
        |(red, green, blue)| {
            let under = crate::render::compact_rgb_style(
                red,
                green,
                blue,
                true,
                crate::AnsiColorDepth::TrueColor,
            );
            crate::render::fade_compact_style(under, veil.color, veil.alpha, veil.depth, None, true)
        },
    );
    for row in 0..screen.rows() {
        for column in 0..screen.columns() {
            if !veil.covers(row, column) {
                continue;
            }
            let style = above
                .iter()
                .filter(|above| above.background && above.covers(row, column))
                .fold(fill, |style, above| {
                    crate::render::fade_compact_style(
                        style,
                        above.color,
                        above.alpha,
                        above.depth,
                        None,
                        true,
                    )
                });
            screen.fill_missing_background_at(row, column, style)?;
        }
    }
    Ok(())
}

fn paint_background(
    screen: &mut ScreenBuffer,
    surface: &PaintSurface,
    background: SurfaceBackground,
    veils: &[Veil],
) -> Result<(), ScreenBufferError> {
    let Some(bounds) =
        clipped_background_bounds(screen.columns(), screen.rows(), surface, background)
    else {
        return Ok(());
    };
    for row in bounds.top..bounds.bottom {
        for column in bounds.left..bounds.right {
            let visible = if let Some(clip) = background.clip {
                clip.contains_span(row, column, 1)
            } else if let Some(mask) = surface.mask() {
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
                let style = veils
                    .iter()
                    .filter(|veil| veil.background && veil.covers(row, column))
                    .fold(background.style, |style, veil| {
                        crate::render::fade_compact_style(
                            style, veil.color, veil.alpha, veil.depth, None, true,
                        )
                    });
                screen.write_empty_style_at(row, column, style, surface.paint_order())?;
            }
        }
    }
    Ok(())
}

fn preflight_background_work(
    columns: usize,
    rows: usize,
    surfaces: &[PaintSurface],
) -> Result<(), CompositorError> {
    let maximum = columns
        .checked_mul(rows)
        .and_then(|cells| cells.checked_mul(MAX_COMPOSITE_BACKGROUND_OVERDRAW))
        .unwrap_or(usize::MAX);
    let mut actual = 0_usize;
    for surface in surfaces {
        let Some(background) = surface.background else {
            continue;
        };
        let Some(bounds) = clipped_background_bounds(columns, rows, surface, background) else {
            continue;
        };
        let cells = bounds
            .right
            .saturating_sub(bounds.left)
            .saturating_mul(bounds.bottom.saturating_sub(bounds.top));
        actual = actual.saturating_add(cells);
        if actual > maximum {
            return Err(CompositorError::BackgroundCellLimitExceeded { actual, maximum });
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct BackgroundBounds {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

fn clipped_background_bounds(
    columns: usize,
    rows: usize,
    surface: &PaintSurface,
    background: SurfaceBackground,
) -> Option<BackgroundBounds> {
    let viewport = LayoutRect {
        x: 0,
        y: 0,
        width: u32::try_from(columns).ok()?,
        height: u32::try_from(rows).ok()?,
    };
    let mut bounds = crate::intersect_layout_rects(background.bounds, viewport)?;
    let clip = background.clip.or_else(|| {
        surface
            .mask()
            .map(|mask| {
                CompositeClip::new(
                    mask.bounds().x,
                    mask.bounds().y,
                    mask.bounds().width,
                    mask.bounds().height,
                )
            })
            .or_else(|| {
                surface
                    .visibility()
                    .and_then(|visibility| visibility.visible_bounds().map(CompositeClip::from))
            })
            .or_else(|| surface.clip())
    });
    if let Some(clip) = clip {
        bounds = crate::intersect_layout_rects(
            bounds,
            LayoutRect { x: clip.x, y: clip.y, width: clip.width, height: clip.height },
        )?;
    }
    let left = usize::try_from(bounds.x).ok()?;
    let top = usize::try_from(bounds.y).ok()?;
    Some(BackgroundBounds {
        left,
        top,
        right: left.checked_add(usize::try_from(bounds.width).ok()?)?,
        bottom: top.checked_add(usize::try_from(bounds.height).ok()?)?,
    })
}

fn translated_coordinate(value: usize, offset: i32) -> Option<usize> {
    let value = i64::try_from(value).ok()?.checked_add(i64::from(offset))?;
    usize::try_from(value).ok()
}

fn span_fits_screen(row: usize, column: usize, width: usize, rows: usize, columns: usize) -> bool {
    row < rows && column < columns && width > 0 && width <= columns.saturating_sub(column)
}
