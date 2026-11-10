//! Shared official CSS record boundary and native lowering contracts.
//!
//! [`lower_programs`] lowers the declarations of one candidate set (the programs of one
//! official Tailwind candidate whose conditions passed) to canonical typed retained fields
//! ([`LoweredValue`]). Lengths stay unquantized for the layout-time D-05 resolver.
mod color;
pub mod contract;
mod filter;
mod grid;
mod length;
mod lower;
mod math;
mod paint;
mod props;
mod supports;
mod tokens;
mod transform;
mod value;

pub use filter::{FilterFn, FilterList};
pub(crate) use filter::{MAX_FILTER_FUNCTIONS, apply_chain, chain_text, parse_chain};
pub use lower::{declared_custom_properties, lower_programs};
pub use supports::supports_query;
pub use value::{
    Color, ConicShape, Diagnostic, Gradient, GradientKind, GradientStop, InterpolationSpace,
    Length, LengthExpr, LengthSum, LinearDirection, LoweredDeclaration, LoweredSet, LoweredValue,
    RadialShape, Reason, Rgba, Shadow, ThemeVariables,
};
