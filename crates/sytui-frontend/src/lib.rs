//! Synchronous Rust authoring for the retained SyTUI runtime.
//!
//! [`Ui`] is deliberately a thin owner-thread facade. It allocates typed
//! [`ViewId`] values, records protocol mutations in [`UiTransaction`], and
//! submits one [`sytui_protocol::MutationBatch`] through
//! [`sytui_engine::Runtime`]. Scene, layout, style, and focus semantics remain
//! engine-owned; [`SemanticDispatcher`] keeps callback execution in the
//! frontend owner.

use std::{collections::BTreeSet, fmt, marker::PhantomData, rc::Rc};

mod callbacks;
mod dispatch;

pub use callbacks::{
    CallbackHandle, CallbackLimits, CallbackRegistration, CallbackRegistry, CallbackRegistryError,
    CallbackReservation, DEFAULT_MAX_DISPATCH, EventCallback, MAX_CALLBACKS, MAX_PENDING_CALLBACKS,
};
pub use dispatch::{
    DispatchError, DispatchOutcome, DispatchReport, EventDispatcher, SemanticDispatcher,
    SemanticEventDispatcher,
};

pub use sytui_engine::{
    DomainHandle, Engine, EngineError, EngineErrorKind, Runtime, RuntimeCommitReceipt,
    RuntimeError, RuntimeSessionOptions, SessionHandle,
};
pub use sytui_protocol::{
    BoundedBytes, BoundedText, CallbackToken, CommandOutcome, EventBatch, EventKind, EventSequence,
    HostHandle, KeyPhase, Modifiers, Mutation, MutationBatch, NodeGeneration, NodeId,
    PointerButton, PointerId, PointerPhase, PropertyValue, ProtocolError, SemanticEvent, SessionId,
    TransactionId, ValueError,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, LimitError, LimitKind, MAX_BATCH_BYTES, MAX_RECORDS, MAX_TEXT_BYTES,
};

/// A generation-checked retained node identity owned by one runtime session.
///
/// The facade uses one type for roots, views, and text nodes because the
/// protocol's retained operations all address the same generation-checked
/// [`HostHandle`]. The node kind remains an engine concern.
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
    ///
    /// The handle is still checked against the attached [`Ui`] before it can
    /// be used in a transaction.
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

/// Metadata for one callback-token binding emitted by a transaction.
///
/// The facade only carries the generation-checked target and token. Callback
/// registration, dispatch, replacement, and invocation belong to the host.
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

/// Errors returned by the authoring facade.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UiError {
    /// The attached runtime session is stale or no longer open.
    Runtime(RuntimeError),
    /// A protocol value or batch failed bounded validation.
    Protocol(ProtocolError),
    /// The retained engine rejected a handle or operation.
    Engine(EngineError),
    /// A view belongs to another runtime session.
    ForeignHandle { expected: SessionId, actual: SessionId },
    /// A view has not been accepted by the attached runtime, or its generation
    /// is no longer live.
    StaleHandle(ViewId),
    /// The transaction identifier space is exhausted.
    TransactionExhausted,
    /// The retained node identifier space is exhausted.
    NodeExhausted,
    /// A caller supplied an invalid authoring value.
    InvalidInput(&'static str),
}

impl UiError {
    /// Return `true` when this error is a stale or foreign handle rejection.
    #[must_use]
    pub const fn is_handle_error(&self) -> bool {
        matches!(self, Self::ForeignHandle { .. } | Self::StaleHandle(_))
    }
}

impl fmt::Display for UiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Runtime(error) => error.fmt(formatter),
            Self::Protocol(error) => error.fmt(formatter),
            Self::Engine(error) => error.fmt(formatter),
            Self::ForeignHandle { expected, actual } => write!(
                formatter,
                "view belongs to session {}, expected session {}",
                actual.get(),
                expected.get()
            ),
            Self::StaleHandle(view) => {
                write!(formatter, "view handle {} is stale or unknown", view.handle)
            }
            Self::TransactionExhausted => {
                formatter.write_str("transaction identifier space is exhausted")
            }
            Self::NodeExhausted => {
                formatter.write_str("retained node identifier space is exhausted")
            }
            Self::InvalidInput(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for UiError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Runtime(error) => Some(error),
            Self::Protocol(error) => Some(error),
            Self::Engine(error) => Some(error),
            Self::ForeignHandle { .. }
            | Self::StaleHandle(_)
            | Self::TransactionExhausted
            | Self::NodeExhausted
            | Self::InvalidInput(_) => None,
        }
    }
}

impl From<RuntimeError> for UiError {
    fn from(error: RuntimeError) -> Self {
        Self::Runtime(error)
    }
}

impl From<ProtocolError> for UiError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

impl From<ValueError> for UiError {
    fn from(error: ValueError) -> Self {
        Self::Protocol(ProtocolError::from(error))
    }
}

impl From<EngineError> for UiError {
    fn from(error: EngineError) -> Self {
        Self::Engine(error)
    }
}

/// Values accepted by property and style authoring methods.
///
/// Existing protocol [`PropertyValue`] values are accepted directly. The
/// primitive implementations are convenience conversions that still apply
/// the protocol text and byte bounds before a mutation enters a transaction.
pub trait IntoPropertyValue {
    /// Convert this value into a bounded protocol property value.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when the value cannot satisfy protocol bounds.
    fn into_property_value(self) -> Result<PropertyValue, UiError>;
}

impl IntoPropertyValue for PropertyValue {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(self)
    }
}

impl IntoPropertyValue for BoundedText {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Text(self))
    }
}

impl IntoPropertyValue for BoundedBytes {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Bytes(self))
    }
}

impl IntoPropertyValue for &str {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Text(bounded_text(self)?))
    }
}

impl IntoPropertyValue for String {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        self.as_str().into_property_value()
    }
}

impl IntoPropertyValue for &String {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        self.as_str().into_property_value()
    }
}

impl IntoPropertyValue for Vec<u8> {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        BoundedBytes::try_from_vec(self, MAX_BATCH_BYTES)
            .map(PropertyValue::Bytes)
            .map_err(ProtocolError::from)
            .map_err(UiError::from)
    }
}

impl IntoPropertyValue for &[u8] {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        BoundedBytes::try_from_slice(self, MAX_BATCH_BYTES)
            .map(PropertyValue::Bytes)
            .map_err(ProtocolError::from)
            .map_err(UiError::from)
    }
}

impl IntoPropertyValue for bool {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Bool(self))
    }
}

impl IntoPropertyValue for i64 {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        Ok(PropertyValue::Integer(self))
    }
}

impl IntoPropertyValue for u64 {
    fn into_property_value(self) -> Result<PropertyValue, UiError> {
        i64::try_from(self)
            .map(PropertyValue::Integer)
            .map_err(|_| UiError::InvalidInput("integer value exceeds the protocol i64 range"))
    }
}

macro_rules! impl_small_integer_property_values {
    ($($type:ty),+ $(,)?) => {
        $(
            impl IntoPropertyValue for $type {
                fn into_property_value(self) -> Result<PropertyValue, UiError> {
                    Ok(PropertyValue::Integer(i64::from(self)))
                }
            }
        )+
    };
}

impl_small_integer_property_values!(i8, i16, i32, u8, u16, u32);

/// A synchronous authoring owner attached to one runtime session.
///
/// The mutable runtime borrow makes the owner explicit. The `Rc` marker keeps
/// the facade owner-thread-only without adding a lock, worker, or dispatcher.
pub struct Ui<'runtime> {
    runtime: &'runtime mut Runtime,
    session: SessionHandle,
    session_id: SessionId,
    next_transaction: u64,
    _owner_thread: PhantomData<Rc<()>>,
}

impl fmt::Debug for Ui<'_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Ui")
            .field("session", &self.session)
            .field("session_id", &self.session_id)
            .field("next_transaction", &self.next_transaction)
            .finish_non_exhaustive()
    }
}

impl<'runtime> Ui<'runtime> {
    /// Attach an authoring owner to an already-open runtime session.
    ///
    /// Existing retained nodes are left untouched. New identities are
    /// reserved by each transaction from the session's authoritative handle
    /// arena, and the first transaction follows the runtime's last
    /// acknowledged transaction.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when the session is stale or an identifier space is
    /// exhausted.
    pub fn new(runtime: &'runtime mut Runtime, session: SessionHandle) -> Result<Self, UiError> {
        let session_id = runtime.session_id(session)?;
        let next_transaction = match runtime.last_transaction(session)? {
            None => 1,
            Some(transaction) => {
                transaction.get().checked_add(1).ok_or(UiError::TransactionExhausted)?
            }
        };
        Ok(Self { runtime, session, session_id, next_transaction, _owner_thread: PhantomData })
    }

    /// Alias for [`Self::new`] emphasizing that the runtime session is reused.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::new`].
    pub fn attach(runtime: &'runtime mut Runtime, session: SessionHandle) -> Result<Self, UiError> {
        Self::new(runtime, session)
    }

    /// Open a fresh runtime session in `domain` and attach an authoring owner.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when the domain or a runtime identifier is stale or
    /// exhausted.
    pub fn open(runtime: &'runtime mut Runtime, domain: DomainHandle) -> Result<Self, UiError> {
        let session = runtime.create_session(domain)?;
        Self::new(runtime, session)
    }

    /// Return the attached runtime session handle.
    #[must_use]
    pub const fn session(&self) -> SessionHandle {
        self.session
    }

    /// Return the protocol session identity used by authored view handles.
    #[must_use]
    pub const fn session_id(&self) -> SessionId {
        self.session_id
    }

    /// Borrow the attached runtime for read-only queue or engine inspection.
    #[must_use]
    pub fn runtime(&self) -> &Runtime {
        self.runtime
    }

    /// Borrow the attached runtime mutably for host-owned queue operations.
    pub fn runtime_mut(&mut self) -> &mut Runtime {
        self.runtime
    }

    /// Return the attached retained engine.
    ///
    /// # Errors
    ///
    /// Returns [`UiError::Runtime`] when the attached session is stale.
    pub fn engine(&self) -> Result<&Engine, UiError> {
        self.runtime.engine(self.session).map_err(UiError::Runtime)
    }

    /// Begin one transaction with the next monotonic protocol identifier.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when the session or transaction identifier is
    /// stale or exhausted.
    pub fn transaction(&mut self) -> Result<UiTransaction<'_, 'runtime>, UiError> {
        self.runtime.session_id(self.session)?;
        let value = self.next_transaction;
        let transaction = TransactionId::new(value).map_err(|_| UiError::TransactionExhausted)?;
        self.next_transaction = value.checked_add(1).unwrap_or(0);
        Ok(UiTransaction {
            ui: self,
            transaction,
            operations: Vec::new(),
            pending: BTreeSet::new(),
            reserved: Vec::new(),
            reservation_finalized: false,
        })
    }

    /// Alias for [`Self::transaction`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::transaction`].
    pub fn begin(&mut self) -> Result<UiTransaction<'_, 'runtime>, UiError> {
        self.transaction()
    }
}

/// A bounded, atomic collection of authoring operations.
///
/// Operations are held locally until [`Self::commit`] builds a protocol batch
/// and submits it to the attached runtime. A rejected batch therefore cannot
/// partially update the retained scene.
pub struct UiTransaction<'ui, 'runtime> {
    ui: &'ui mut Ui<'runtime>,
    transaction: TransactionId,
    operations: Vec<Mutation>,
    pending: BTreeSet<ViewId>,
    reserved: Vec<HostHandle>,
    reservation_finalized: bool,
}

impl fmt::Debug for UiTransaction<'_, '_> {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("UiTransaction")
            .field("transaction", &self.transaction)
            .field("operations", &self.operations.len())
            .field("pending", &self.pending.len())
            .field("reserved", &self.reserved.len())
            .finish_non_exhaustive()
    }
}

impl UiTransaction<'_, '_> {
    /// Return this transaction's protocol identity.
    #[must_use]
    pub const fn id(&self) -> TransactionId {
        self.transaction
    }

    /// Return authored operations before the final commit record is appended.
    #[must_use]
    pub fn operations(&self) -> &[Mutation] {
        &self.operations
    }

    /// Return whether no semantic operations have been authored.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.operations.is_empty()
    }

    /// Build the revisioned protocol batch without submitting it.
    ///
    /// # Errors
    ///
    /// Returns [`UiError::Protocol`] when the authored operations are invalid.
    pub fn batch(&self) -> Result<MutationBatch, UiError> {
        let mut operations = self.operations.clone();
        operations.push(Mutation::Commit { transaction: self.transaction });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).map_err(UiError::Protocol)
    }

    /// Create one retained root.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when the node or transaction bounds are exhausted.
    pub fn root(&mut self) -> Result<ViewId, UiError> {
        let view = self.allocate_view()?;
        if let Err(error) = self.push(Mutation::CreateRoot { handle: view.handle }) {
            self.abandon_view(view);
            return Err(error);
        }
        Ok(view)
    }

    /// Alias for [`Self::root`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::root`].
    pub fn create_root(&mut self) -> Result<ViewId, UiError> {
        self.root()
    }

    /// Create one retained view beneath `parent`.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `parent` is stale or foreign, or a bound is
    /// exceeded.
    pub fn view(&mut self, parent: ViewId) -> Result<ViewId, UiError> {
        let parent = self.validate_view(parent)?;
        let view = self.allocate_view()?;
        if let Err(error) = self.push(Mutation::CreateView { handle: view.handle, parent }) {
            self.abandon_view(view);
            return Err(error);
        }
        Ok(view)
    }

    /// Alias for [`Self::view`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::view`].
    pub fn create_view(&mut self, parent: ViewId) -> Result<ViewId, UiError> {
        self.view(parent)
    }

    /// Create one retained text node beneath `parent`.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `parent` is stale or foreign, or `text` exceeds
    /// the protocol text bound.
    pub fn text(&mut self, parent: ViewId, text: impl AsRef<str>) -> Result<ViewId, UiError> {
        let parent = self.validate_view(parent)?;
        let text = bounded_text(text.as_ref())?;
        let view = self.allocate_view()?;
        if let Err(error) = self.push(Mutation::CreateText { handle: view.handle, parent, text }) {
            self.abandon_view(view);
            return Err(error);
        }
        Ok(view)
    }

    /// Alias for [`Self::text`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::text`].
    pub fn create_text(
        &mut self,
        parent: ViewId,
        text: impl AsRef<str>,
    ) -> Result<ViewId, UiError> {
        self.text(parent, text)
    }

    /// Replace the text payload of one retained node.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `view` is stale or foreign, or `text` exceeds
    /// the protocol text bound.
    pub fn set_text(&mut self, view: ViewId, text: impl AsRef<str>) -> Result<(), UiError> {
        let view = self.validate_view(view)?;
        self.push(Mutation::SetText { handle: view, text: bounded_text(text.as_ref())? })
    }

    /// Append an already-retained node beneath a container.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when either view is stale or foreign, or the
    /// operation is rejected by the runtime during commit.
    pub fn append(&mut self, parent: ViewId, child: ViewId) -> Result<(), UiError> {
        let parent = self.validate_view(parent)?;
        let child = self.validate_view(child)?;
        self.push(Mutation::Append { parent, child })
    }

    /// Remove a child relationship while retaining the node and descendants.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when either view is stale or foreign, or the
    /// operation is rejected by the runtime during commit.
    pub fn remove(&mut self, parent: ViewId, child: ViewId) -> Result<(), UiError> {
        let parent = self.validate_view(parent)?;
        let child = self.validate_view(child)?;
        self.push(Mutation::Remove { parent, child })
    }

    /// Delete one retained node and its descendants.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `view` is stale or foreign, or the operation is
    /// rejected by the runtime during commit.
    pub fn delete(&mut self, view: ViewId) -> Result<(), UiError> {
        let view = self.validate_view(view)?;
        self.push(Mutation::Delete { handle: view })
    }

    /// Set one bounded typed host property.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `view`, `name`, or `value` violates a boundary.
    pub fn set_property<V: IntoPropertyValue>(
        &mut self,
        view: ViewId,
        name: impl AsRef<str>,
        value: V,
    ) -> Result<(), UiError> {
        let view = self.validate_view(view)?;
        let name = bounded_name(name.as_ref())?;
        self.push(Mutation::SetProperty { handle: view, name, value: value.into_property_value()? })
    }

    /// Remove one host property.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `view` is stale or foreign, or `name` is empty
    /// or exceeds the protocol text bound.
    pub fn remove_property(&mut self, view: ViewId, name: impl AsRef<str>) -> Result<(), UiError> {
        let view = self.validate_view(view)?;
        self.push(Mutation::RemoveProperty { handle: view, name: bounded_name(name.as_ref())? })
    }

    /// Set one bounded typed style value.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `view`, `name`, or `value` violates a boundary.
    pub fn set_style<V: IntoPropertyValue>(
        &mut self,
        view: ViewId,
        name: impl AsRef<str>,
        value: V,
    ) -> Result<(), UiError> {
        let view = self.validate_view(view)?;
        let name = bounded_name(name.as_ref())?;
        self.push(Mutation::SetStyle { handle: view, name, value: value.into_property_value()? })
    }

    /// Remove one style value.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `view` is stale or foreign, or `name` is empty
    /// or exceeds the protocol text bound.
    pub fn remove_style(&mut self, view: ViewId, name: impl AsRef<str>) -> Result<(), UiError> {
        let view = self.validate_view(view)?;
        self.push(Mutation::RemoveStyle { handle: view, name: bounded_name(name.as_ref())? })
    }

    /// Bind a callback token to one retained node.
    ///
    /// This only emits callback-token metadata. Invocation and callback
    /// registry ownership remain outside this facade.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when `view` is stale or foreign, or the transaction
    /// record bound is exhausted.
    pub fn bind_callback(
        &mut self,
        view: ViewId,
        token: CallbackToken,
    ) -> Result<CallbackBinding, UiError> {
        let view_handle = self.validate_view(view)?;
        self.push(Mutation::CallbackToken { handle: view_handle, token })?;
        Ok(CallbackBinding { view, token })
    }

    /// Alias for [`Self::bind_callback`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::bind_callback`].
    pub fn set_callback(
        &mut self,
        view: ViewId,
        token: CallbackToken,
    ) -> Result<CallbackBinding, UiError> {
        self.bind_callback(view, token)
    }

    /// Submit the complete transaction atomically to the attached runtime.
    ///
    /// # Errors
    ///
    /// Returns [`UiError`] when protocol validation or runtime admission fails.
    pub fn commit(mut self) -> Result<RuntimeCommitReceipt, UiError> {
        let batch = self.batch()?;
        let created = self
            .operations
            .iter()
            .filter(|operation| {
                matches!(
                    operation,
                    Mutation::CreateRoot { .. }
                        | Mutation::CreateView { .. }
                        | Mutation::CreateText { .. }
                )
            })
            .count();
        if created != self.reserved.len() {
            return Err(UiError::InvalidInput("transaction handle reservation is incomplete"));
        }
        let receipt =
            self.ui.runtime.submit_batch(self.ui.session, &batch).map_err(UiError::Runtime)?;
        self.reservation_finalized = true;
        Ok(receipt)
    }

    fn allocate_view(&mut self) -> Result<ViewId, UiError> {
        let handle = self.ui.runtime.reserve_host_handle(self.ui.session)?;
        let view = ViewId::from_handle(handle);
        self.pending.insert(view);
        self.reserved.push(handle);
        Ok(view)
    }

    fn abandon_view(&mut self, view: ViewId) {
        self.pending.remove(&view);
        let Some(index) = self.reserved.iter().position(|handle| *handle == view.handle) else {
            return;
        };
        let handle = self.reserved.swap_remove(index);
        if self.ui.runtime.abandon_host_handles(self.ui.session, &[handle]).is_err() {
            self.reserved.push(handle);
        }
    }

    fn validate_view(&self, view: ViewId) -> Result<HostHandle, UiError> {
        if view.session_id() != self.ui.session_id {
            return Err(UiError::ForeignHandle {
                expected: self.ui.session_id,
                actual: view.session_id(),
            });
        }
        if self.pending.contains(&view) {
            return Ok(view.handle);
        }
        let engine = self.ui.runtime.engine(self.ui.session).map_err(UiError::Runtime)?;
        match engine.node(view.handle) {
            Ok(_) => Ok(view.handle),
            Err(error) if error.kind() == EngineErrorKind::InvalidState => {
                Err(UiError::StaleHandle(view))
            }
            Err(error) => Err(UiError::Engine(error)),
        }
    }

    fn push(&mut self, operation: Mutation) -> Result<(), UiError> {
        if self.operations.len() >= (MAX_RECORDS as usize).saturating_sub(1) {
            return Err(UiError::Protocol(ProtocolError::from(LimitError::Exceeded {
                kind: LimitKind::Records,
                actual: u64::try_from(self.operations.len() + 2).unwrap_or(u64::MAX),
                maximum: u64::from(MAX_RECORDS),
            })));
        }
        self.operations.push(operation);
        Ok(())
    }
}

impl Drop for UiTransaction<'_, '_> {
    fn drop(&mut self) {
        if !self.reservation_finalized && !self.reserved.is_empty() {
            let _ = self.ui.runtime.abandon_host_handles(self.ui.session, &self.reserved);
        }
    }
}

fn bounded_text(value: &str) -> Result<BoundedText, UiError> {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES)
        .map_err(ProtocolError::from)
        .map_err(UiError::from)
}

fn bounded_name(value: &str) -> Result<BoundedText, UiError> {
    let value = bounded_text(value)?;
    if value.is_empty() {
        return Err(UiError::InvalidInput("property and style names must not be empty"));
    }
    Ok(value)
}

/// Transaction-facing exports for hosts that keep authoring code in a
/// dedicated module.
pub mod transaction {
    pub use super::{CallbackBinding, IntoPropertyValue, Ui, UiError, UiTransaction, ViewId};
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runtime_session() -> Result<(Runtime, DomainHandle, SessionHandle), UiError> {
        let mut runtime = Runtime::new();
        let domain = runtime.create_domain()?;
        let session = runtime.create_session(domain)?;
        Ok((runtime, domain, session))
    }

    #[test]
    fn authoring_batch_renders_and_retains_typed_metadata() -> Result<(), UiError> {
        let (mut runtime, _domain, session) = runtime_session()?;
        let (text, panel, binding) = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut transaction = ui.transaction()?;
            let root = transaction.root()?;
            let panel = transaction.view(root)?;
            let text = transaction.text(panel, "ready")?;
            transaction.set_property(panel, "role", "status")?;
            transaction.set_style(panel, "width", 12_i64)?;
            let binding = transaction.bind_callback(panel, CallbackToken::new(7)?)?;
            assert_eq!(binding.view(), panel);
            let receipt = transaction.commit()?;
            assert!(receipt.accepted);
            (text, panel, binding)
        };

        let event = runtime
            .drain_events(session, 1)?
            .pop()
            .ok_or(UiError::InvalidInput("transaction event was not queued"))?;
        assert!(event.frame().output_bytes() > 0);
        let engine = runtime.engine(session)?;
        assert_eq!(engine.node(text.handle())?.text(), Some("ready"));
        assert_eq!(engine.node(panel.handle())?.callback_token(), Some(binding.token()));
        Ok(())
    }

    #[test]
    fn stale_and_foreign_views_are_rejected_before_commit() -> Result<(), UiError> {
        let (mut runtime, domain, session) = runtime_session()?;
        let second_session = runtime.create_session(domain)?;
        let mut ui = Ui::new(&mut runtime, session)?;
        let stale = {
            let mut transaction = ui.transaction()?;
            transaction.root()?
        };
        let foreign = ViewId::from_handle(HostHandle::new(
            second_session.session_id(),
            NodeId::new(1)?,
            NodeGeneration::new(1)?,
        ));

        let mut transaction = ui.transaction()?;
        assert!(matches!(transaction.set_text(stale, "stale"), Err(UiError::StaleHandle(_))));
        assert!(matches!(
            transaction.set_text(foreign, "foreign"),
            Err(UiError::ForeignHandle { .. })
        ));
        Ok(())
    }

    #[test]
    fn rejected_commit_does_not_publish_partial_scene() -> Result<(), UiError> {
        let (mut runtime, _domain, session) = runtime_session()?;
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut transaction = ui.transaction()?;
        let root = transaction.root()?;
        transaction.set_text(root, "invalid on root is still bounded")?;
        let missing = ViewId::from_handle(HostHandle::new(
            session.session_id(),
            NodeId::new(99)?,
            NodeGeneration::new(1)?,
        ));
        assert!(matches!(
            transaction.set_property(missing, "role", true),
            Err(UiError::StaleHandle(_))
        ));
        drop(transaction);
        assert_eq!(ui.runtime().pending_events(session)?, 0);
        Ok(())
    }

    #[test]
    fn dropped_transaction_reservations_are_stale_after_later_commit() -> Result<(), UiError> {
        let (mut runtime, domain, session) = runtime_session()?;
        let abandoned = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut transaction = ui.transaction()?;
            transaction.root()?
        };
        let committed = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut transaction = ui.transaction()?;
            let root = transaction.root()?;
            transaction.commit()?;
            root
        };

        assert_eq!(abandoned.node_id(), committed.node_id());
        assert_ne!(abandoned.generation(), committed.generation());
        assert!(runtime.engine(session)?.node(abandoned.handle()).is_err());
        assert!(runtime.engine(session)?.node(committed.handle()).is_ok());
        runtime.close_session(session)?;
        runtime.close_domain(domain)?;
        Ok(())
    }

    #[test]
    fn rejected_transaction_reservations_are_stale_after_later_commit() -> Result<(), UiError> {
        let (mut runtime, domain, session) = runtime_session()?;
        let rejected = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut transaction = ui.transaction()?;
            let root = transaction.root()?;
            transaction.append(root, root)?;
            assert!(transaction.commit().is_err());
            root
        };
        let committed = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut transaction = ui.transaction()?;
            let root = transaction.root()?;
            transaction.commit()?;
            root
        };

        assert_eq!(rejected.node_id(), committed.node_id());
        assert_ne!(rejected.generation(), committed.generation());
        assert!(runtime.engine(session)?.node(rejected.handle()).is_err());
        assert!(runtime.engine(session)?.node(committed.handle()).is_ok());
        runtime.close_session(session)?;
        runtime.close_domain(domain)?;
        Ok(())
    }

    #[test]
    fn maximum_transaction_reservations_are_unique_with_one_allocation_per_create()
    -> Result<(), UiError> {
        let (mut runtime, domain, session) = runtime_session()?;
        let count = MAX_RECORDS as usize - 1;
        let handles = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut transaction = ui.transaction()?;
            let mut handles = BTreeSet::new();
            for _ in 0..count {
                assert!(handles.insert(transaction.root()?));
            }
            assert_eq!(transaction.operations().len(), count);
            assert_eq!(transaction.reserved.len(), count);
            handles
        };

        assert_eq!(handles.len(), count);
        let first = handles.iter().next().copied().ok_or(UiError::NodeExhausted)?;
        assert!(runtime.engine(session)?.node(first.handle()).is_err());
        runtime.close_session(session)?;
        runtime.close_domain(domain)?;
        Ok(())
    }

    #[test]
    fn reattach_preserves_detached_handles_and_high_water_allocation() -> Result<(), UiError> {
        let (mut runtime, domain, session) = runtime_session()?;
        let (root, detached) = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut create = ui.transaction()?;
            let root = create.root()?;
            let detached = create.view(root)?;
            create.commit()?;

            let mut remove = ui.transaction()?;
            remove.remove(root, detached)?;
            remove.commit()?;
            (root, detached)
        };

        let (new_view, receipt) = {
            let mut reattached = Ui::new(&mut runtime, session)?;
            let mut transaction = reattached.transaction()?;
            let new_view = transaction.view(root)?;
            let receipt = transaction.commit()?;
            (new_view, receipt)
        };

        assert!(receipt.accepted);
        assert_eq!(detached.generation(), new_view.generation());
        assert!(new_view.node_id().get() > detached.node_id().get());
        assert!(runtime.engine(session)?.node(detached.handle()).is_ok());
        assert!(runtime.engine(session)?.node(new_view.handle()).is_ok());
        runtime.close_session(session)?;
        runtime.close_domain(domain)?;
        Ok(())
    }

    #[test]
    fn reattach_reuses_deleted_slot_with_next_generation() -> Result<(), UiError> {
        let (mut runtime, domain, session) = runtime_session()?;
        let (root, deleted) = {
            let mut ui = Ui::new(&mut runtime, session)?;
            let mut create = ui.transaction()?;
            let root = create.root()?;
            let deleted = create.view(root)?;
            create.commit()?;

            let mut delete = ui.transaction()?;
            delete.delete(deleted)?;
            delete.commit()?;
            (root, deleted)
        };

        let (reused, receipt) = {
            let mut reattached = Ui::new(&mut runtime, session)?;
            let mut transaction = reattached.transaction()?;
            let reused = transaction.view(root)?;
            let receipt = transaction.commit()?;
            (reused, receipt)
        };

        assert!(receipt.accepted);
        assert_eq!(reused.node_id(), deleted.node_id());
        assert_eq!(reused.generation().get(), deleted.generation().get() + 1);
        assert!(runtime.engine(session)?.node(reused.handle()).is_ok());
        assert!(runtime.engine(session)?.node(deleted.handle()).is_err());
        runtime.close_session(session)?;
        runtime.close_domain(domain)?;
        Ok(())
    }
}
