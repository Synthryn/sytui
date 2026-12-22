//! Declarative `StyleIR` extensions. JavaScript passes records that are parsed into the engine's
//! registry types at once, so it never becomes a second implementation of style semantics.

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
