//! Node-API record for per-token style class classification.

use napi_derive::napi;
use sytui_engine::classify_style_classes;

use crate::{BindingError, BindingResult};

/// One token the native style compiler rejects.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeUnsupportedStyleClass {
    pub token: String,
    pub reason: String,
}

/// A class list split into the tokens `set-style-classes` accepts and the rest.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleClassClassification {
    /// Accepted tokens joined by single spaces; applying it never fails on a token.
    pub accepted: String,
    pub unsupported: Vec<NativeUnsupportedStyleClass>,
}

/// Classify one class list with the compiler `set-style-classes` uses.
///
/// A pure query over the default theme: it reads no session and retains nothing.
///
/// # Errors
///
/// Returns an invalid-input error when the accepted tokens together are rejected.
pub fn native_classify_style_classes(
    source: &str,
) -> BindingResult<NativeStyleClassClassification> {
    let classified = classify_style_classes(source)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    Ok(NativeStyleClassClassification {
        accepted: classified.accepted,
        unsupported: classified
            .unsupported
            .into_iter()
            .map(|entry| NativeUnsupportedStyleClass { token: entry.token, reason: entry.reason })
            .collect(),
    })
}
