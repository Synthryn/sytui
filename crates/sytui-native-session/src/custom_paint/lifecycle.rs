use super::admission::{preflight_node, preflight_registration};
use super::lowering::{
    materialize_node, materialize_registration, native_node, native_registration,
};
use super::validation::{custom_paint_error, parse_revision};
use super::{
    BindingError, CustomPaintGeometry, CustomPaintRegistry, Mutex, NativeCustomPaintNode,
    NativeCustomPaintNodeRequest, NativeCustomPaintRect, NativeCustomPaintRegistration,
    NativeCustomPaintRegistrationInput, NativeCustomPaintRegistry, Object,
};

impl NativeCustomPaintRegistry {
    /// Create an empty registry whose authority is minted by the engine.
    pub fn new() -> Self {
        Self { registry: Mutex::new(CustomPaintRegistry::new()) }
    }

    /// Admit one typed registration through the canonical engine validator.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the registration is malformed or rejected
    /// by the engine's version, identity, fallback, or registry limits.
    pub fn register(
        &self,
        registration: Object<'_>,
    ) -> napi::Result<NativeCustomPaintRegistration> {
        let raw = preflight_registration(&registration)?;
        self.register_record(materialize_registration(raw)?)
    }

    pub(super) fn register_record(
        &self,
        registration: NativeCustomPaintRegistrationInput,
    ) -> napi::Result<NativeCustomPaintRegistration> {
        let registration = registration.into_engine()?;
        let mut registry = self.registry.lock().map_err(|_| {
            napi::Error::from(BindingError::internal("custom paint registry lock is poisoned"))
        })?;
        registry.register(registration.clone()).map_err(custom_paint_error)?;
        Ok(native_registration(&registration))
    }

    /// Instantiate a node through the registry-owned engine authority.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the node declaration is malformed or does
    /// not match an admitted registration.
    pub fn instantiate(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        let raw = preflight_node(&request)?;
        self.instantiate_record(materialize_node(raw)?, false)
    }

    /// Instantiate a node using the engine's separate bounds, clip, and damage
    /// operation while retaining the same registry authority.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the node declaration is malformed or does
    /// not match an admitted registration.
    pub fn node(&self, request: Object<'_>) -> napi::Result<NativeCustomPaintNode> {
        let raw = preflight_node(&request)?;
        self.instantiate_record(materialize_node(raw)?, true)
    }

    pub(super) fn instantiate_record(
        &self,
        request: NativeCustomPaintNodeRequest,
        use_node_operation: bool,
    ) -> napi::Result<NativeCustomPaintNode> {
        let id = request.id.clone();
        let revision = parse_revision(&request.revision)?;
        let payload = request.payload.into_engine()?;
        let bounds = request.bounds.into_engine();
        let clip = request.clip.map(NativeCustomPaintRect::into_engine);
        let damage = request.damage.into_engine();
        let semantics = request.semantics.into_engine()?;
        let registry = self.registry.lock().map_err(|_| {
            napi::Error::from(BindingError::internal("custom paint registry lock is poisoned"))
        })?;
        let node = if use_node_operation {
            registry
                .node(&id, revision, payload, bounds, clip, damage, semantics)
                .map_err(custom_paint_error)?
        } else {
            registry
                .instantiate(
                    &id,
                    revision,
                    payload,
                    CustomPaintGeometry::new(bounds, clip, damage),
                    semantics,
                )
                .map_err(custom_paint_error)?
        };
        native_node(&node).map_err(napi::Error::from)
    }
}

impl Default for NativeCustomPaintRegistry {
    fn default() -> Self {
        Self::new()
    }
}
