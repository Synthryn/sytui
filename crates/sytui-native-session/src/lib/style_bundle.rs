use sytui_engine::{MAX_STYLE_BUNDLE_BYTES, StyleBundle, canonical_style_catalog};

use crate::{BindingError, BindingResult, NativeStyleBundleMetadata};

/// Validate an embedded style bundle without depending on a host binding.
pub fn validate_style_bundle_bytes(bytes: &[u8]) -> BindingResult<NativeStyleBundleMetadata> {
    if bytes.len() > MAX_STYLE_BUNDLE_BYTES {
        return Err(BindingError::invalid_input("style bundle exceeds its byte limit"));
    }
    let bundle = StyleBundle::from_bytes(bytes)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    let catalog = canonical_style_catalog().map_err(|error| {
        BindingError::internal(format!("canonical style catalog is unavailable: {error}"))
    })?;
    bundle
        .validate_against(catalog)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    let bytes = u32::try_from(bytes.len())
        .map_err(|_| BindingError::internal("style bundle size exceeds Node-API range"))?;
    Ok(NativeStyleBundleMetadata {
        revision: bundle.revision().to_string(),
        bytes,
        input_identity: format!("{:016x}", bundle.input_identity().digest()),
    })
}
