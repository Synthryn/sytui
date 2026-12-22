//! Owner-thread callback registry and semantic event dispatch for SyTUI hosts.
#![deny(missing_docs)]

mod callbacks;
mod dispatch;

pub use callbacks::{
    CallbackHandle, CallbackLimits, CallbackRegistry, CallbackRegistryError, DEFAULT_MAX_DISPATCH,
    EventCallback, MAX_CALLBACKS, MAX_PENDING_CALLBACKS,
};
pub use dispatch::{DispatchOutcome, DispatchReport, SemanticDispatcher};

pub use sytui_protocol::{CallbackToken, SemanticEvent};
use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

/// A generation-checked retained node identity owned by one runtime session.
///
/// Roots, views and text nodes share this type because protocol operations all
/// address the same generation-checked [`HostHandle`].
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct ViewId {
    handle: HostHandle,
}

impl PartialOrd for ViewId {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ViewId {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        (self.session_id().get(), self.node_id().get(), self.generation().get()).cmp(&(
            other.session_id().get(),
            other.node_id().get(),
            other.generation().get(),
        ))
    }
}

impl ViewId {
    /// Construct an authoring identity from a protocol handle.
    #[must_use]
    pub const fn from_handle(handle: HostHandle) -> Self {
        Self { handle }
    }

    /// Return the underlying generation-checked protocol handle.
    #[must_use]
    pub const fn handle(self) -> HostHandle {
        self.handle
    }

    /// Return the protocol session identity carried by this view.
    #[must_use]
    pub const fn session_id(self) -> SessionId {
        self.handle.session()
    }

    /// Return the retained node identity carried by this view.
    #[must_use]
    pub const fn node_id(self) -> NodeId {
        self.handle.node()
    }

    /// Return the generation used to reject stale identities.
    #[must_use]
    pub const fn generation(self) -> NodeGeneration {
        self.handle.generation()
    }
}

impl From<HostHandle> for ViewId {
    fn from(handle: HostHandle) -> Self {
        Self::from_handle(handle)
    }
}

impl From<ViewId> for HostHandle {
    fn from(view: ViewId) -> Self {
        view.handle
    }
}

/// A callback token bound to one generation-checked target.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct CallbackBinding {
    view: ViewId,
    token: CallbackToken,
}

impl CallbackBinding {
    /// Construct callback metadata from a retained target and protocol token.
    #[must_use]
    pub const fn new(view: ViewId, token: CallbackToken) -> Self {
        Self { view, token }
    }

    /// Return the retained target for this binding.
    #[must_use]
    pub const fn view(self) -> ViewId {
        self.view
    }

    /// Return the opaque callback token carried by this binding.
    #[must_use]
    pub const fn token(self) -> CallbackToken {
        self.token
    }
}
