//! Typed compilation for the bounded utility grammar.
//!
//! Tokenization and value compilation are separate boundaries. The scanner
//! owns source spans; this module maps an already-tokenized utility to a
//! catalog property and typed value. Values which need a later runtime
//! binding are represented by bounded slots instead of rebuilt CSS strings.

mod admission;
mod color;
mod compilation;
mod model;
mod parsing;
mod residency;
mod rich;
mod validation;

pub(crate) use color::xterm_color;

pub use compilation::{
    StyleValueCompiler, compile_style_source, compile_style_source_with_extensions,
    compile_style_utilities, compile_style_utilities_with_extensions, compile_style_utility,
    compile_style_utility_with_extensions,
};
pub use model::{
    CompiledStyleDeclaration, CompiledStyleValue, MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES,
    MAX_STYLE_VALUE_FUNCTION_ARGUMENTS, MAX_STYLE_VALUE_FUNCTION_DEPTH, MAX_STYLE_VALUE_SLOTS,
    StyleCatalogIdentity, StyleValueCompilation, StyleValueCompileError,
    StyleValueCompileErrorKind, StyleValueSlot, StyleValueSlotExpression, StyleValueSlotId,
};

pub use admission::compile_single_admitted;
pub use admission::compiled_bytes;
