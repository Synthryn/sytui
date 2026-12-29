//! Typed layout fields beyond the flex vocabulary: display, grid and text flow.

use std::rc::Rc;
use std::sync::Arc;

/// Maximum expanded tracks per grid template and the largest line or span.
pub const MAX_LAYOUT_GRID_TRACKS: usize = 256;

/// Preferred width-to-height ratio of a node's box in cell space (`aspect-ratio`).
///
/// Cells are not square, so a pixel ratio is converted with the cell metrics before it reaches
/// the layout: `16 / 9` pixels on 8x16 cells is `32 / 9` cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct LayoutAspectRatio {
    /// Cell-space width term (non-zero).
    pub width: u64,
    /// Cell-space height term (non-zero).
    pub height: u64,
}

/// Formatting context a node establishes for its in-flow children.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutDisplay {
    /// A flex container along `direction`.
    #[default]
    Flex,
    /// Block flow: children stack vertically at their natural size, never grow
    /// or shrink, ignore gaps/justify and stretch horizontally.
    Block,
    /// Grid container laid out from [`LayoutGrid`].
    Grid,
    /// No box at all: the subtree is neither laid out, painted nor hit-tested,
    /// but keeps zero-sized placements so node identity survives.
    None,
}

/// Signed margin in cells. Negative values pull the box over its neighbours.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutMargin {
    /// Top margin.
    pub top: i32,
    /// Right margin.
    pub right: i32,
    /// Bottom margin.
    pub bottom: i32,
    /// Left margin.
    pub left: i32,
}

/// Per-side `margin: auto` flags. An auto side overrides the fixed value.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "the flags vary independently; an enum would add states that cannot occur"
)]
pub struct LayoutAutoMargin {
    /// Top margin is `auto`.
    pub top: bool,
    /// Right margin is `auto`.
    pub right: bool,
    /// Bottom margin is `auto`.
    pub bottom: bool,
    /// Left margin is `auto`.
    pub left: bool,
}

/// The property a [`LayoutCalc`] finishes.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutCalcProperty {
    /// `width`.
    Width,
    /// `height`.
    Height,
    /// `min-width`.
    MinWidth,
    /// `min-height`.
    MinHeight,
    /// `max-width`.
    MaxWidth,
    /// `max-height`.
    MaxHeight,
    /// `flex-basis`.
    FlexBasis,
    /// `margin-top`.
    MarginTop,
    /// `margin-right`.
    MarginRight,
    /// `margin-bottom`.
    MarginBottom,
    /// `margin-left`.
    MarginLeft,
    /// `padding-top`.
    PaddingTop,
    /// `padding-right`.
    PaddingRight,
    /// `padding-bottom`.
    PaddingBottom,
    /// `padding-left`.
    PaddingLeft,
    /// `top`.
    Top,
    /// `right`.
    Right,
    /// `bottom`.
    Bottom,
    /// `left`.
    Left,
    /// `row-gap`, a share of the node's own content box.
    RowGap,
    /// `column-gap`, a share of the node's own content box.
    ColumnGap,
}

/// A length with a percentage whose basis is known only after the solve.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutCalc {
    /// What the length sizes.
    pub property: LayoutCalcProperty,
    /// The length.
    pub length: LayoutCalcLength,
}

/// `calc()`, `min()` or `max()` over shares of the containing size.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutCalcLength {
    /// A share of the containing size, plus cells.
    Sum {
        /// Signed basis points of the containing size.
        basis_points: i32,
        /// Signed cells in units of [`Self::OFFSET_SCALE`].
        offset: i64,
    },
    /// The smallest of the parts.
    Min(Arc<[Self]>),
    /// The largest of the parts.
    Max(Arc<[Self]>),
}

impl LayoutCalcLength {
    /// Units of a [`Self::Sum`] offset in one cell.
    pub const OFFSET_SCALE: i64 = 100_000;
}

/// Percentage minimum/maximum sizes in basis points of the containing block.
///
/// The solver resolves
/// them against the definite containing size, so they need no containing context while mapping;
/// a side set here replaces the fixed bound of the same name on [`super::LayoutNode`].
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutPercentBounds {
    /// Minimum width.
    pub min_width: Option<u32>,
    /// Maximum width.
    pub max_width: Option<u32>,
    /// Minimum height.
    pub min_height: Option<u32>,
    /// Maximum height.
    pub max_height: Option<u32>,
}

/// A size taken from the content of a box.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutContentSize {
    /// `min-content`: as narrow as the content can wrap.
    Min,
    /// `max-content`: as wide as the content is without wrapping.
    Max,
    /// `fit-content`: `max-content`, up to the space there is and at least `min-content`.
    Fit,
}

/// The size properties a node gives as a content size; the length beside each is then `Auto`.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutContentSizes {
    /// `width`.
    pub width: Option<LayoutContentSize>,
    /// `height`.
    pub height: Option<LayoutContentSize>,
    /// `flex-basis`.
    pub flex_basis: Option<LayoutContentSize>,
    /// `min-width`.
    pub min_width: Option<LayoutContentSize>,
    /// `max-width`.
    pub max_width: Option<LayoutContentSize>,
    /// `min-height`.
    pub min_height: Option<LayoutContentSize>,
    /// `max-height`.
    pub max_height: Option<LayoutContentSize>,
}

/// One bound of a grid track.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutGridBound {
    /// Content-sized (`auto`).
    Auto,
    /// Smallest content size.
    MinContent,
    /// Largest content size.
    MaxContent,
    /// Fixed cells.
    Fixed(u32),
    /// Basis points of the grid content box on the track axis.
    Percent(u32),
    /// Flexible weight in thousandths of `fr`.
    Fr(u32),
    /// `fit-content(<cells>)`: the content size, up to this many cells.
    FitContent(u32),
    /// `fit-content(<percentage>)` in basis points.
    FitContentPercent(u32),
}

/// A grid track: `minmax(min, max)`; a plain size is `min == max` except
/// `fr`, whose minimum is `auto`.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutGridTrack {
    /// Lower bound.
    pub min: LayoutGridBound,
    /// Upper bound.
    pub max: LayoutGridBound,
}

impl LayoutGridTrack {
    /// Fixed-cell track.
    #[must_use]
    pub const fn fixed(cells: u32) -> Self {
        Self { min: LayoutGridBound::Fixed(cells), max: LayoutGridBound::Fixed(cells) }
    }

    /// Percentage track in basis points.
    #[must_use]
    pub const fn percent(basis_points: u32) -> Self {
        Self {
            min: LayoutGridBound::Percent(basis_points),
            max: LayoutGridBound::Percent(basis_points),
        }
    }

    /// `<n>fr` track with the weight in thousandths.
    #[must_use]
    pub const fn fr(milli: u32) -> Self {
        Self { min: LayoutGridBound::Auto, max: LayoutGridBound::Fr(milli) }
    }

    /// `minmax(min, max)`.
    #[must_use]
    pub const fn minmax(min: LayoutGridBound, max: LayoutGridBound) -> Self {
        Self { min, max }
    }
}

/// One grid line reference.
#[derive(Clone, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutGridLine {
    /// Automatic placement.
    #[default]
    Auto,
    /// Non-zero 1-based line; negative lines count back from the explicit end.
    Line(i32),
    /// Span this many tracks.
    Span(u32),
    /// A named line or area edge; `0` when no index is written.
    Named(Box<str>, i32),
    /// Span up to the nth line of this name.
    NamedSpan(Box<str>, u32),
}

/// Grid item placement on both axes.
#[derive(Clone, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutGridArea {
    /// `grid-column-start`.
    pub column_start: LayoutGridLine,
    /// `grid-column-end`.
    pub column_end: LayoutGridLine,
    /// `grid-row-start`.
    pub row_start: LayoutGridLine,
    /// `grid-row-end`.
    pub row_end: LayoutGridLine,
}

/// Auto-placement order and packing.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutGridFlow {
    /// Fill columns first (`grid-auto-flow: column`).
    pub column: bool,
    /// Backfill earlier holes (`dense`).
    pub dense: bool,
}

/// `repeat(auto-fill | auto-fit, ...)`: one copy of the group sits in the flat track list and the
/// solver repeats it to fit the container.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutGridRepeat {
    /// Index of the first track of the group.
    pub start: usize,
    /// Tracks in the group.
    pub len: usize,
    /// `auto-fit`: collapse repetitions that hold no item.
    pub fit: bool,
    /// Line names inside one repetition: empty, or one set per line (`len + 1`).
    pub names: Vec<Vec<String>>,
}

/// One rectangle named by `grid-template-areas`, in 1-based grid lines.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutGridNamedArea {
    /// Area name.
    pub name: String,
    /// First row line.
    pub row_start: u16,
    /// Last row line.
    pub row_end: u16,
    /// First column line.
    pub column_start: u16,
    /// Last column line.
    pub column_end: u16,
}

/// `grid-template-areas`: the named rectangles and the grid they are drawn on, whose last rows
/// and columns may name nothing.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutGridAreas {
    /// Every named rectangle.
    pub named: Vec<LayoutGridNamedArea>,
    /// Rows written.
    pub rows: u16,
    /// Columns written.
    pub columns: u16,
}

/// The template of one grid axis.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutGridTemplate {
    /// Explicit tracks; integer repeats are expanded.
    pub tracks: Vec<LayoutGridTrack>,
    /// Line names: empty when no line is named, else one set per line of the template, where an
    /// auto repeat counts as one track.
    pub names: Vec<Vec<String>>,
    /// The auto-repeated group, if any.
    pub repeat: Option<LayoutGridRepeat>,
}

/// Grid container tracks. Integer repeats are expanded by lowering.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct LayoutGrid {
    /// `grid-template-columns`.
    pub columns: LayoutGridTemplate,
    /// `grid-template-rows`.
    pub rows: LayoutGridTemplate,
    /// `grid-template-areas`.
    pub areas: LayoutGridAreas,
    /// Implicit column track cycle.
    pub auto_columns: Vec<LayoutGridTrack>,
    /// Implicit row track cycle.
    pub auto_rows: Vec<LayoutGridTrack>,
    /// Auto-placement mode.
    pub flow: LayoutGridFlow,
}

/// `white-space` keyword. `Unauthored` preserves newlines and spaces and wraps lines.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutWhiteSpace {
    /// Unauthored: preserve, wrap.
    #[default]
    Unauthored,
    /// Collapse all whitespace, wrap.
    Normal,
    /// Collapse all whitespace, never wrap.
    NoWrap,
    /// Preserve, never wrap.
    Pre,
    /// Preserve, wrap (`break-spaces` shares this model: cells cannot hang).
    PreWrap,
    /// Collapse spaces, keep newlines, wrap.
    PreLine,
}

/// `text-wrap` keyword.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutTextWrap {
    /// Wrap greedily.
    #[default]
    Wrap,
    /// Never wrap.
    NoWrap,
    /// `balance`: approximated by greedy wrapping.
    Balance,
    /// `pretty`: approximated by greedy wrapping.
    Pretty,
}

/// `overflow-wrap` keyword. `Unauthored` breaks an over-long word at the edge.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutOverflowWrap {
    /// Unauthored: break long words.
    #[default]
    Unauthored,
    /// Long words overflow instead of breaking.
    Normal,
    /// Break long words only when nothing else fits.
    BreakWord,
    /// Break anywhere.
    Anywhere,
}

/// `word-break` keyword.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutWordBreak {
    /// Ordinary break opportunities.
    #[default]
    Normal,
    /// Break between any two grapheme clusters.
    BreakAll,
    /// Suppress CJK-only breaks; identical to `Normal` for this engine.
    KeepAll,
}

/// `text-transform` keyword, applied to the text before measurement and paint alike.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum LayoutTextTransform {
    /// Text as authored.
    #[default]
    None,
    /// Every letter upper-cased.
    Uppercase,
    /// Every letter lower-cased.
    Lowercase,
    /// The first letter of every word upper-cased.
    Capitalize,
}

/// Text-flow policy shared by measurement and cell paint.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct LayoutTextPolicy {
    /// How whitespace collapses and whether lines wrap (`white-space`).
    pub white_space: LayoutWhiteSpace,
    /// `text-wrap`.
    pub wrap: LayoutTextWrap,
    /// Whether an over-long word may break (`overflow-wrap`).
    pub overflow_wrap: LayoutOverflowWrap,
    /// Where words may break (`word-break`).
    pub word_break: LayoutWordBreak,
    /// `text-transform`.
    pub transform: LayoutTextTransform,
    /// `truncate`: single line, clipped with an ellipsis.
    pub truncate: bool,
    /// `line-clamp`: at most this many rows, last row ellipsized.
    pub line_clamp: Option<u32>,
    /// A run of a longer line: its leading and trailing spaces are part of that line, not
    /// trimmed as the ends of a block of text are.
    pub keep_edge_spaces: bool,
    /// The content of its parent box rather than a box of its own: where words may break it
    /// shrinks below its longest word, so a long token breaks at the parent's width.
    pub inline: bool,
}

impl LayoutTextPolicy {
    /// Whether any flow property was authored; unauthored text keeps its measured intrinsic size.
    #[must_use]
    pub fn is_authored(&self) -> bool {
        *self != Self::default()
    }
}

/// The width of text whose glyphs are not one column each.
///
/// Proportional text reserves the cells its shaped advances cover, and wraps and
/// clips by them, instead of counting a column per grapheme.
pub trait LineMeasure: std::fmt::Debug {
    /// Width of `text` laid out on one line, in cells and fractions of a cell.
    fn advance(&self, text: &str) -> f32;

    /// Identity of the measure: equal keys measure every text equally.
    fn key(&self) -> u64;
}

/// A shared [`LineMeasure`], compared and hashed by its key.
#[derive(Clone, Debug)]
pub struct TextMeasure(pub Rc<dyn LineMeasure>);

impl PartialEq for TextMeasure {
    fn eq(&self, other: &Self) -> bool {
        self.0.key() == other.0.key()
    }
}

impl Eq for TextMeasure {}

impl std::hash::Hash for TextMeasure {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        self.0.key().hash(state);
    }
}

/// A proportional text leaf's place in a line of consecutive runs laid out as one: the runs are
/// cells wide by cumulative rounding, and each is drawn at its exact shaped offset.
///
/// A run's box ends where the line so far rounds to; its glyphs start where the line so far
/// ends exactly, so no gap or overlap accumulates from rounding each run up to whole cells.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct LayoutInline {
    /// The first run of the line; every run of one line shares it.
    pub group: u64,
    /// Exact advance of the runs before this one, in 64ths of a cell.
    pub before: u32,
    /// Exact advance of this run, in 64ths of a cell.
    pub advance: u32,
    /// Cells this run's single row reserves.
    pub columns: u32,
    /// Cells tall that single row is; a taller measure means the run wrapped and is laid out alone.
    pub height: u32,
}

/// Text content whose height depends on the available width.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub struct LayoutText {
    /// Display text.
    pub content: Arc<str>,
    /// Flow policy.
    pub policy: LayoutTextPolicy,
    /// Display size in whole cell multiples: each glyph cell is this many
    /// columns wide and rows tall.
    pub size: u32,
    /// Proportional glyph widths on the pixel route; `None` counts a column per grapheme.
    pub measure: Option<TextMeasure>,
}
