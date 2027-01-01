//! Canonical typed values produced by CSS lowering.
//!
//! Lengths stay unquantized: the layout-time resolver converts `px`, `%`, viewport and
//! font-relative components to cells once geometry is known.

use super::filter::FilterList;

/// Late-bound theme variable lookup (`--name` to CSS value text).
pub type ThemeVariables<'a> = &'a dyn Fn(&str) -> Option<String>;

/// Bound for any finite numeric component retained by a lowered value.
pub(super) const MAX_COMPONENT: f64 = 16_000_000.0;
/// Maximum nodes of one `min()`/`max()`/`clamp()` tree.
pub(super) const MAX_EXPR_NODES: usize = 32;
/// Maximum nesting of one `min()`/`max()`/`clamp()` tree.
pub(super) const MAX_EXPR_DEPTH: usize = 4;
/// Maximum stops of one lowered gradient.
pub(super) const MAX_GRADIENT_STOPS: usize = 256;
/// Maximum visible shadows of one lowered `box-shadow`.
pub(super) const MAX_SHADOWS: usize = 16;

/// Linear length: `px + percent% + vw + vh + em + ch` with all absolute units folded to `px`.
///
/// `percent`, `vw` and `vh` are stored in percentage points (`50%` is `50.0`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LengthSum {
    /// CSS pixels (`1rem` is 16, absolute units use the CSS reference pixel).
    pub px: f64,
    /// Percentage of the property's containing basis.
    pub percent: f64,
    /// Percentage of the viewport width.
    pub vw: f64,
    /// Percentage of the viewport height.
    pub vh: f64,
    /// Multiples of the element's computed font size.
    pub em: f64,
    /// Terminal character cells (`1ch` is one cell: the cell grid is the monospace advance).
    pub ch: f64,
}

/// Bounded length expression whose terms are resolved at layout time.
#[derive(Clone, Debug, PartialEq)]
pub enum LengthExpr {
    /// Linear combination of units.
    Sum(LengthSum),
    /// CSS `min()`; `clamp(a, b, c)` lowers to `Max([a, Min([b, c])])`.
    Min(Vec<LengthExpr>),
    /// CSS `max()`.
    Max(Vec<LengthExpr>),
}

/// A lowered `<length-percentage>` or sizing keyword.
#[derive(Clone, Debug, PartialEq)]
pub enum Length {
    /// The `auto` keyword: the size comes from content and context.
    Auto,
    /// The `min-content` keyword: the smallest size that does not overflow its content.
    MinContent,
    /// The `max-content` keyword: the size that fits the content without wrapping.
    MaxContent,
    /// The `fit-content` keyword: `max-content` clamped to the available space.
    FitContent,
    /// `none` (maximum sizes only).
    None,
    /// Unbounded radius (`calc(infinity * 1px)`); clamps to half the shorter side.
    Full,
    /// Unquantized expression.
    Expr(LengthExpr),
}

/// Non-premultiplied sRGB colour with 8-bit channels.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Rgba {
    /// Red.
    pub r: u8,
    /// Green.
    pub g: u8,
    /// Blue.
    pub b: u8,
    /// Alpha (`255` opaque).
    pub a: u8,
}

/// A lowered colour.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Color {
    /// Concrete sRGB colour (gamut-mapped when authored out of gamut).
    Rgba(Rgba),
    /// `currentColor`, optionally with a constant alpha multiplier (`255` is plain currentColor).
    CurrentColor {
        /// Alpha multiplier applied when the inherited colour is substituted.
        alpha: u8,
    },
    /// One of the terminal's own sixteen colours (`ansi16-red`), which its colour scheme decides.
    Ansi16(u8),
    /// A colour of the terminal's 256 (`ansi256-208`).
    Ansi256(u8),
}

/// Colour interpolation space of a gradient.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InterpolationSpace {
    /// `srgb`, the CSS default.
    Srgb,
    /// Interpolate in the Oklab color space (`in oklab`).
    Oklab,
    /// Interpolate in the Oklch color space (`in oklch`).
    Oklch,
    /// Interpolate in HSL (`in hsl`).
    Hsl,
}

/// Linear gradient direction.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum LinearDirection {
    /// Angle in degrees, normalized to `[0, 360)` (0 is up, 90 is right).
    Angle(f64),
    /// `to top right` style corner; the angle depends on the box aspect ratio.
    Corner(&'static str),
}

/// Radial gradient shape.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RadialShape {
    /// `circle` when true, `ellipse` otherwise.
    pub circle: bool,
    /// Ending-shape extent keyword (`farthest-corner` default).
    pub extent: &'static str,
    /// Explicit horizontal and vertical radius, which replaces the extent.
    pub size: Option<[RadialRadius; 2]>,
    /// Centre as `(x, y)` percentages of the box.
    pub at: (f64, f64),
}

/// One explicit radius of a radial gradient.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum RadialRadius {
    /// CSS pixels.
    Px(f64),
    /// Percent of the box along the radius's own axis.
    Percent(f64),
}

/// Conic gradient geometry.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ConicShape {
    /// `from <angle>` start angle in degrees, normalized to `[0, 360)` (0 is up, clockwise).
    pub from: f64,
    /// Centre as `(x, y)` percentages of the box.
    pub at: (f64, f64),
}

/// Gradient geometry kind.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum GradientKind {
    /// `linear-gradient()`.
    Linear(LinearDirection),
    /// `radial-gradient()`.
    Radial(RadialShape),
    /// `conic-gradient()`; stop positions are percentages of the full turn.
    Conic(ConicShape),
}

/// One resolved colour stop; positions are percentages and never descend.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GradientStop {
    /// Stop colour.
    pub color: Color,
    /// Position in percent of the gradient line.
    pub position: f64,
}

/// Lowered gradient image.
#[derive(Clone, Debug, PartialEq)]
pub struct Gradient {
    /// Geometry.
    pub kind: GradientKind,
    /// Interpolation space.
    pub space: InterpolationSpace,
    /// Ordered stops (at least two). With `lengths`, those of a line of 100 pixels.
    pub stops: Vec<GradientStop>,
    /// The stops as text for [`super::stops_on_line`], where a position is a length.
    pub lengths: Option<String>,
}

/// One lowered visible shadow; lengths in CSS pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shadow {
    /// `inset` shadow.
    pub inset: bool,
    /// Horizontal offset.
    pub x: f64,
    /// Vertical offset.
    pub y: f64,
    /// Blur radius (non-negative).
    pub blur: f64,
    /// Spread radius.
    pub spread: f64,
    /// Shadow colour (`currentColor` when omitted).
    pub color: Color,
}

/// Canonical lowered value of one retained field.
#[derive(Clone, Debug, PartialEq)]
pub enum LoweredValue {
    /// Canonical keyword.
    Keyword(&'static str),
    /// Canonical bounded text (tracks, placements, font families, identifiers).
    Text(String),
    /// Signed integer (`order`, `z-index`, `font-weight`, `line-clamp`).
    Integer(i64),
    /// Unitless number (`flex-grow`, `opacity`, unitless `line-height`).
    Number(f64),
    /// Unquantized length.
    Length(Length),
    /// Colour.
    Color(Color),
    /// `background-image`; `None` is an explicit `none`.
    Gradient(Option<Gradient>),
    /// `box-shadow`; empty is an explicit `none` (fully transparent shadows are dropped).
    Shadows(Vec<Shadow>),
    /// `filter`: colour functions applied to the element's subtree.
    Filter(FilterList),
}

/// One lowered retained declaration with the CSS cascade metadata of its source declaration.
#[derive(Clone, Debug, PartialEq)]
pub struct LoweredDeclaration {
    /// Source program identity.
    pub program_id: u32,
    /// Inline origin outranks class origin at equal importance.
    pub inline: bool,
    /// Retained field key (kebab-case CSS name; shorthands are expanded to longhands).
    pub key: &'static str,
    /// Canonical value.
    pub value: LoweredValue,
    /// `!important` of the source declaration.
    pub important: bool,
    /// Full dotted CSS layer; empty is unlayered.
    pub css_layer: String,
    /// CSS selector specificity `[ids, classes, types]`.
    pub specificity: [u32; 3],
    /// Global official rule order.
    pub rule_order: u32,
    /// Position within the lowered output of its program (shorthand expansion order).
    pub order: u32,
}

/// Stable reason class of one lowering diagnostic.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Reason {
    /// Property is not supported.
    UnsupportedProperty,
    /// Property is supported but this value has no terminal meaning.
    UnsupportedValue,
    /// A real CSS effect the cell route cannot draw (`blur`, `mix-blend-mode`, `text-shadow`);
    /// the declaration is dropped and reported, never counted as honoured.
    RouteLimited,
    /// Value is syntactically or semantically invalid for the property.
    InvalidValue,
    /// A `var()` reference has no value and no fallback.
    UnresolvedVariable,
    /// Variable substitution is cyclic.
    VariableCycle,
    /// A bound (tokens, nodes, depth, magnitude, tracks, stops) was exceeded.
    LimitExceeded,
}

impl Reason {
    /// Stable machine-readable code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::UnsupportedProperty => "SYTUI_CSS_UNSUPPORTED_PROPERTY",
            Self::UnsupportedValue => "SYTUI_CSS_UNSUPPORTED_VALUE",
            Self::RouteLimited => "SYTUI_STYLE_ROUTE_LIMITED",
            Self::InvalidValue => "SYTUI_CSS_INVALID_VALUE",
            Self::UnresolvedVariable => "SYTUI_CSS_UNRESOLVED_VARIABLE",
            Self::VariableCycle => "SYTUI_CSS_VARIABLE_CYCLE",
            Self::LimitExceeded => "SYTUI_CSS_LIMIT_EXCEEDED",
        }
    }

    const fn remedy(self) -> &'static str {
        match self {
            Self::UnsupportedProperty => {
                "remove the utility or use a supported property (layout, spacing, sizing, position, overflow, typography, colour, border, radius, shadow, gradient, opacity)"
            }
            Self::UnsupportedValue => {
                "use a value with a terminal meaning (see the property's supported keywords and units in the diagnostic detail)"
            }
            Self::RouteLimited => "remove the utility; the cell route has no equivalent",
            Self::InvalidValue => "fix the value so it matches the property grammar",
            Self::UnresolvedVariable => {
                "define the custom property in the theme/candidate set or add a var() fallback"
            }
            Self::VariableCycle => "break the custom property reference cycle",
            Self::LimitExceeded => "simplify the value to fit the documented bound",
        }
    }
}

/// Structured diagnostic for a declaration that was not lowered. Never silently dropped.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Diagnostic {
    /// Source program identity.
    pub program_id: u32,
    /// CSS property text.
    pub property: String,
    /// Original (pre-substitution) CSS value text.
    pub value: String,
    /// Reason class.
    pub reason: Reason,
    /// Human-readable explanation.
    pub detail: String,
    /// Suggested remedy.
    pub remedy: &'static str,
}

impl Diagnostic {
    pub(super) fn new(
        program_id: u32,
        property: &str,
        value: &str,
        reason: Reason,
        detail: String,
    ) -> Self {
        Self {
            program_id,
            property: property.to_owned(),
            value: value.to_owned(),
            reason,
            detail,
            remedy: reason.remedy(),
        }
    }
}

/// Result of lowering one candidate set.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LoweredSet {
    /// Lowered declarations in program then declaration order.
    pub declarations: Vec<LoweredDeclaration>,
    /// Declarations that could not be lowered.
    pub diagnostics: Vec<Diagnostic>,
}

/// Internal failure before program/property context is attached.
#[derive(Clone, Debug)]
pub(super) struct Fail {
    pub(super) reason: Reason,
    pub(super) detail: String,
}

pub(super) type Res<T> = Result<T, Fail>;

pub(super) fn fail<T>(reason: Reason, detail: impl Into<String>) -> Res<T> {
    Err(Fail { reason, detail: detail.into() })
}

pub(super) fn invalid<T>(detail: impl Into<String>) -> Res<T> {
    fail(Reason::InvalidValue, detail)
}

pub(super) fn unsupported<T>(detail: impl Into<String>) -> Res<T> {
    fail(Reason::UnsupportedValue, detail)
}

impl Color {
    /// `ansi16-<name>` and `ansi256-<index>`.
    pub(super) fn terminal(name: &str) -> Option<Self> {
        const NAMES: [&str; 8] =
            ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
        if let Some(index) = name.strip_prefix("ansi256-") {
            let digits = !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit());
            return index.parse().ok().filter(|_| digits).map(Self::Ansi256);
        }
        let name = name.strip_prefix("ansi16-")?;
        let (base, name) = name.strip_prefix("bright-").map_or((0, name), |name| (8, name));
        let index = NAMES.iter().position(|known| *known == name)?;
        u8::try_from(index).ok().map(|index| Self::Ansi16(base + index))
    }
}
