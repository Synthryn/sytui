//! Node-API records and the native owner for declarative `StyleIR` extensions.
//!
//! The binding deliberately accepts records rather than exposing Rust enums to
//! JavaScript.  Values are parsed into the engine's registry types immediately;
//! JavaScript never becomes a second style semantic implementation.

mod admission;
mod lifecycle;
mod lookup;
mod model;
mod validation;

pub use lifecycle::NativeStyleRegistry;
pub use model::{
    NativeStyleColor, NativeStyleExtensionRange, NativeStyleGradient, NativeStyleGradientStop,
    NativeStyleInitialValue, NativeStyleLengthValue, NativeStylePoint, NativeStyleProperty,
    NativeStylePropertyReference, NativeStyleRegistryProvenance, NativeStyleRegistrySnapshot,
    NativeStyleSemanticColor, NativeStyleShadow, NativeStyleUtility, NativeStyleValueType,
    NativeStyleVariant, NativeStyleVariantSource,
};
pub(crate) use validation::parse_style_value;
