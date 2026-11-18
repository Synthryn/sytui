use std::sync::Mutex;

use napi::bindgen_prelude::Object;
use sytui_engine::{CURRENT_STYLE_EXTENSION_REVISION, CURRENT_STYLE_REGISTRY_REVISION};

use super::admission::parse_registration;
use super::lookup::build_snapshot;
use super::model::{NativeStyleRegistrySnapshot, ParsedRegistration, RegistryState};
use crate::{BindingError, BindingResult};

/// Host-owned, Rust-validated declarative style registry.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeStyleRegistry {
    state: Mutex<Option<RegistryState>>,
}

impl NativeStyleRegistry {
    /// Create an empty registry. The first registration supplies its namespace.
    #[must_use]
    pub fn new() -> Self {
        Self { state: Mutex::new(None) }
    }

    /// Admit one or more typed property, utility, range, or variant records.
    ///
    /// A successful call replaces no existing declarations; the input is
    /// appended to this handle's immutable native snapshot. Failed calls leave
    /// the previous snapshot untouched.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the declaration is malformed, exceeds a
    /// bound, conflicts with existing metadata, or is rejected by the Rust
    /// style registry.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn register(&self, registration: Object<'_>) -> napi::Result<NativeStyleRegistrySnapshot> {
        let parsed = parse_registration(&registration)?;
        let mut guard = self.state.lock().map_err(|_| {
            napi::Error::from(BindingError::internal("style registry lock is poisoned"))
        })?;
        let candidate = append_registration(guard.as_ref(), parsed)?;
        let snapshot = build_snapshot(&candidate)?;
        *guard = Some(candidate);
        Ok(snapshot)
    }
}

impl Default for NativeStyleRegistry {
    fn default() -> Self {
        Self::new()
    }
}

pub(super) fn append_registration(
    state: Option<&RegistryState>,
    registration: ParsedRegistration,
) -> BindingResult<RegistryState> {
    let namespace = match (state.map(|value| value.namespace.as_str()), registration.namespace) {
        (Some(current), Some(next)) if current != next => {
            return Err(BindingError::invalid_input(
                "style registry namespace cannot change after admission",
            ));
        }
        (Some(current), _) => current.to_owned(),
        (None, Some(next)) => next,
        (None, None) => {
            return Err(BindingError::invalid_input("style registry namespace is required"));
        }
    };
    let revision = match (state.map(|value| value.revision), registration.revision) {
        (Some(current), Some(next)) if current != next => {
            return Err(BindingError::invalid_input(
                "style registry revision cannot change after admission",
            ));
        }
        (Some(current), _) => current,
        (None, Some(next)) => next,
        (None, None) => CURRENT_STYLE_REGISTRY_REVISION,
    };
    let extension_revision =
        match (state.map(|value| value.extension_revision), registration.extension_revision) {
            (Some(current), Some(next)) if current != next => {
                return Err(BindingError::invalid_input(
                    "style extension revision cannot change after admission",
                ));
            }
            (Some(current), _) => current,
            (None, Some(next)) => next,
            (None, None) => CURRENT_STYLE_EXTENSION_REVISION,
        };
    let mut next = state.cloned().unwrap_or_else(|| RegistryState {
        namespace,
        revision,
        extension_revision,
        ranges: Vec::new(),
        properties: Vec::new(),
        utilities: Vec::new(),
        variants: Vec::new(),
    });
    next.ranges.extend(registration.ranges);
    next.properties.extend(registration.properties);
    next.utilities.extend(registration.utilities);
    next.variants.extend(registration.variants);
    Ok(next)
}
