//! Limits, errors and working state shared while retained styles are lowered into layout input.

use std::collections::HashSet;
use std::rc::Rc;

use crate::tree::EngineState;
use crate::{
    LayoutAlign, LayoutAxis, LayoutDisplay, LayoutLimits, LayoutNode, LayoutSize, LayoutViewport,
};

/// The reserved identity used when several retained roots share one viewport.
pub(crate) const SYNTHETIC_LAYOUT_ROOT_ID: u64 = u64::MAX;

/// Classification for retained style mapping failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LayoutMappingErrorKind {
    /// A style key or value is not part of the closed layout contract.
    InvalidInput,
    /// A mapped value exceeds the adapter's injected bounds.
    LimitExceeded,
    /// A retained node required by the root tree is absent.
    MissingNode,
}

/// Error returned while lowering retained values into layout input.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LayoutMappingError {
    pub(super) kind: LayoutMappingErrorKind,
    pub(super) message: String,
}

impl LayoutMappingError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::InvalidInput, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::LimitExceeded, message: message.into() }
    }

    pub(super) fn missing(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::MissingNode, message: message.into() }
    }
}

impl std::fmt::Display for LayoutMappingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for LayoutMappingError {}

/// Bounded retained-style lowering with the same limits as the layout adapter.
#[derive(Clone, Debug)]
pub(crate) struct LayoutMapper {
    pub(super) limits: LayoutLimits,
    pub(super) pixel_metrics: Option<crate::PixelDimensions>,
    /// The engine's fonts and the device cell, present on the pixel route:
    /// display text reserves the width its shaped ink takes.
    pub(super) display_fonts: Option<DisplayFonts>,
    /// The terminal reported its default foreground, so text in it can be drawn as pixels.
    pub(super) foreground_known: bool,
}

pub(crate) type DisplayFonts =
    (std::rc::Rc<std::cell::RefCell<crate::retained_render::TextFonts>>, crate::PixelDimensions);

#[derive(Clone, Copy)]
pub(super) struct MeasuredIntrinsic {
    pub(super) size: LayoutSize,
    pub(super) baseline: Option<u32>,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct MappingContext {
    pub(super) depth: usize,
    pub(super) parent_axis: LayoutAxis,
    /// The parent's `align-items`, which places a content-sized child unless it is `stretch`.
    pub(super) parent_align: LayoutAlign,
    pub(super) containing: Containing,
    /// How the parent sizes a child whose width is `auto`.
    pub(super) auto_width: AutoWidth,
    pub(super) container: Option<LayoutSize>,
    pub(super) viewport: LayoutViewport,
}

/// The containing content box while mapping. An axis is `None` where its size follows from
/// siblings or content and is known only after the solve.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct Containing {
    pub(super) width: Option<u32>,
    pub(super) height: Option<u32>,
}

impl Containing {
    pub(super) const fn viewport(viewport: LayoutViewport) -> Self {
        Self { width: Some(viewport.columns), height: Some(viewport.rows) }
    }

    /// The size when both axes are known.
    pub(super) fn known(self) -> Option<LayoutSize> {
        Some(LayoutSize { width: self.width?, height: self.height? })
    }

    /// The size with unknown axes at zero; `axes` says which of them may be read.
    pub(super) fn size(self) -> LayoutSize {
        LayoutSize { width: self.width.unwrap_or(0), height: self.height.unwrap_or(0) }
    }

    pub(super) const fn axes(self) -> KnownAxes {
        KnownAxes { width: self.width.is_some(), height: self.height.is_some() }
    }
}

/// Which axes of the containing content box percentages can resolve against.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct KnownAxes {
    pub(super) width: bool,
    pub(super) height: bool,
}

impl KnownAxes {
    pub(super) const BOTH: Self = Self { width: true, height: true };

    pub(super) const fn on(self, axis: crate::StyleUnitAxis) -> bool {
        match axis {
            crate::StyleUnitAxis::Width => self.width,
            crate::StyleUnitAxis::Height => self.height,
        }
    }
}

/// How a container sizes an in-flow child whose width is `auto`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum AutoWidth {
    /// A block: the child fills the content width.
    Block,
    /// A single-line flex column: a stretched child fills it, and that width is definite
    /// (CSS Flexbox 9.8).
    Column(LayoutAlign),
    /// A grid: the width depends on the tracks, and percentages refer to the grid area.
    Grid,
    /// A flex row: the width depends on siblings.
    Content,
}

impl AutoWidth {
    pub(super) fn of(node: &LayoutNode) -> Self {
        match (node.display, node.direction) {
            (LayoutDisplay::Block, _) => Self::Block,
            (LayoutDisplay::Grid, _) => Self::Grid,
            (LayoutDisplay::Flex, LayoutAxis::Column) if !node.wrap => Self::Column(node.align),
            _ => Self::Content,
        }
    }
}

impl LayoutMapper {
    pub(crate) const fn new(limits: LayoutLimits) -> Self {
        Self { limits, pixel_metrics: None, display_fonts: None, foreground_known: false }
    }

    /// Measure display-size text with the fonts a raster surface draws it in,
    /// given the device pixels of one cell. Without them (the cell route) such
    /// text measures one column per character, as cells draw it.
    #[must_use]
    pub(crate) fn with_display_fonts(
        mut self,
        fonts: std::rc::Rc<std::cell::RefCell<crate::retained_render::TextFonts>>,
        cell: Option<crate::PixelDimensions>,
        foreground_known: bool,
    ) -> Self {
        self.display_fonts = cell.map(|cell| (fonts, cell));
        self.foreground_known = foreground_known;
        self
    }

    /// Resolve pixel-derived lengths against the measured cell geometry; without
    /// it the 8x16 fallback applies.
    ///
    /// An authored pixel is 1/16 of a cell's height, as it is for paint, so a
    /// layout does not shrink on a terminal whose cells hold more device
    /// pixels. The measurement only decides how many of those pixels a column
    /// is wide: the cell is 16 pixels high and keeps its measured proportions.
    #[must_use]
    pub(crate) fn with_pixel_metrics(
        mut self,
        pixel_metrics: Option<crate::PixelDimensions>,
    ) -> Self {
        self.pixel_metrics = pixel_metrics.and_then(|device| {
            let height = u64::from(crate::retained_render::LOGICAL_PIXELS_PER_CELL_HEIGHT);
            let width = (u64::from(device.width()) * height + u64::from(device.height()) / 2)
                / u64::from(device.height().max(1));
            crate::PixelDimensions::try_new(
                u32::try_from(width.max(1)).ok()?,
                crate::retained_render::LOGICAL_PIXELS_PER_CELL_HEIGHT,
            )
            .ok()
        });
        self
    }
}

/// Which retained nodes must be lowered again: the changed ones and, because their children
/// differ, every ancestor of a changed one.
pub(super) struct MappingReuse {
    pub(super) dirty: HashSet<u64>,
    pub(super) touched: HashSet<u64>,
}

impl MappingReuse {
    pub(super) fn new(state: &EngineState, dirty: &[u64]) -> Self {
        let mut touched = HashSet::with_capacity(dirty.len());
        for id in dirty {
            let mut current = sytui_protocol::NodeId::new(*id).ok();
            while let Some(node_id) = current {
                if !touched.insert(node_id.get()) {
                    break;
                }
                current = state.nodes.get(&node_id).and_then(|node| node.parent);
            }
        }
        Self { dirty: dirty.iter().copied().collect(), touched }
    }
}

/// The earlier mapping of one retained node, and whether its mapping context is unchanged.
#[derive(Clone, Copy)]
pub(super) struct PriorMapping<'a> {
    pub(super) reuse: &'a MappingReuse,
    pub(super) node: &'a Rc<LayoutNode>,
    pub(super) same_context: bool,
}
