//! CSS parsing and lowering of compiled program records.
//!
//! [`lower_programs`] lowers the programs of one Tailwind candidate whose conditions passed to
//! typed retained fields ([`LoweredValue`]). Lengths stay unquantized for the layout-time resolver.
mod color;
pub mod contract;
mod filter;
mod grid;
mod length;
mod lower;
mod math;
mod mirror;
mod paint;
mod props;
mod supports;
mod tokens;
mod transform;
mod value;

pub use color::transition_sample;
pub use filter::{FilterFn, FilterList};
pub use filter::{MAX_FILTER_FUNCTIONS, apply_chain, chain_text, parse_chain};
pub use lower::{declared_custom_properties, lower_programs};
pub use paint::stops_on_line;
pub use supports::supports_query;
/// The sRGB colour a CSS value such as `#3b4f9c`, `oklch(...)` or a colour keyword names;
/// `None` where it is not one concrete colour.
#[must_use]
pub fn css_color(text: &str) -> Option<Rgba> {
    let mut tokens = tokens::tokenize(text).ok()?;
    tokens::fold_case(&mut tokens, "color");
    match color::parse_color(&tokens).ok()? {
        Color::Rgba(color) => Some(color),
        Color::CurrentColor { .. } | Color::Ansi16(_) | Color::Ansi256(_) => None,
    }
}

pub use value::{
    Color, ConicShape, Diagnostic, Gradient, GradientKind, GradientStop, InterpolationSpace,
    Length, LengthExpr, LengthSum, LinearDirection, LoweredDeclaration, LoweredSet, LoweredValue,
    RadialRadius, RadialShape, Reason, Rgba, Shadow, ThemeVariables,
};
