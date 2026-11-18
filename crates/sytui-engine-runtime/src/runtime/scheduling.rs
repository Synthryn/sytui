use std::{
    collections::BTreeMap,
    num::NonZeroU64,
    sync::atomic::{AtomicU64, Ordering},
};

use sytui_protocol::{HostHandle, SessionId};

use crate::Engine;

use super::model::{
    DomainHandle, DomainState, RuntimeError, RuntimeId, RuntimeIdentifierKind, RuntimeResult,
    RuntimeSessionOptions, SessionHandle, SessionState,
};

static NEXT_RUNTIME_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

/// Direct, synchronous Rust runtime over the retained engine.
///
/// `Runtime` is intentionally synchronous: a successful submission applies
/// one complete protocol batch or admits one complete external cell frame,
/// then publishes one event in order. This gives Rust callers the same commit
/// boundary as the asynchronous Node session without introducing a second
/// renderer or a binding-owned worker.
#[derive(Debug)]
pub struct Runtime {
    pub(super) identity: RuntimeId,
    pub(super) live: bool,
    pub(super) next_domain: u64,
    pub(super) domains: BTreeMap<DomainHandle, DomainState>,
}

impl Default for Runtime {
    fn default() -> Self {
        Self::new()
    }
}

impl Runtime {
    /// Construct an empty runtime with no domains or sessions.
    #[must_use]
    pub fn new() -> Self {
        Self::try_new().unwrap_or_else(|_| Self {
            identity: RuntimeId(NonZeroU64::MAX),
            live: false,
            next_domain: 1,
            domains: BTreeMap::new(),
        })
    }

    /// Construct a runtime or report exhaustion of the process-wide runtime
    /// identity space.
    ///
    /// [`Self::new`] remains a convenient infallible constructor; an
    /// exhausted runtime returned by it is inert and rejects all admissions.
    /// Use this constructor when the caller must distinguish that condition.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::IdentifierExhausted`] after the process-wide
    /// runtime identity space is exhausted.
    pub fn try_new() -> RuntimeResult<Self> {
        Ok(Self {
            identity: next_runtime_id()?,
            live: true,
            next_domain: 1,
            domains: BTreeMap::new(),
        })
    }

    /// Return the globally unique identity bound to this runtime.
    #[must_use]
    pub const fn identity(&self) -> RuntimeId {
        self.identity
    }

    /// Return whether this runtime owns a live global identity.
    #[must_use]
    pub const fn is_live(&self) -> bool {
        self.live
    }

    /// Create one domain that can own independent sessions.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::IdentifierExhausted`] when the domain identity
    /// space is exhausted.
    pub fn create_domain(&mut self) -> RuntimeResult<DomainHandle> {
        if !self.live {
            return Err(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Domain));
        }
        let id = allocate_identifier(&mut self.next_domain, RuntimeIdentifierKind::Domain)?;
        let handle = DomainHandle { runtime: self.identity, id, generation: 1 };
        self.domains.insert(handle, DomainState { sessions: BTreeMap::new() });
        Ok(handle)
    }

    /// Close one domain and all sessions it owns.
    ///
    /// Closing invalidates every retained session handle.  Queued events and
    /// output are deliberately discarded with the closed domain.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidDomain`] for a stale or unknown handle.
    pub fn close_domain(&mut self, domain: DomainHandle) -> RuntimeResult<()> {
        self.domains.remove(&domain).map(|_| ()).ok_or(RuntimeError::InvalidDomain(domain))
    }

    /// Return whether a domain handle is currently live.
    #[must_use]
    pub fn is_domain_open(&self, domain: DomainHandle) -> bool {
        self.domains.contains_key(&domain)
    }

    /// Create a session using default frame and protocol options.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidDomain`] for a stale domain or
    /// [`RuntimeError::IdentifierExhausted`] when the session identity space
    /// is exhausted.
    pub fn create_session(&mut self, domain: DomainHandle) -> RuntimeResult<SessionHandle> {
        self.create_session_with_options(domain, RuntimeSessionOptions::default())
    }

    /// Create a session with explicit frame and protocol options.
    ///
    /// # Errors
    ///
    /// Returns a structured runtime error when the domain is stale or the
    /// session identity space is exhausted.
    pub fn create_session_with_options(
        &mut self,
        domain: DomainHandle,
        options: RuntimeSessionOptions,
    ) -> RuntimeResult<SessionHandle> {
        if !self.live {
            return Err(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session));
        }
        if !self.domains.contains_key(&domain) {
            return Err(RuntimeError::InvalidDomain(domain));
        }
        let session_id = next_session_id()?;
        let id = NonZeroU64::new(session_id.get())
            .ok_or(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session))?;
        let handle =
            SessionHandle { runtime: self.identity, domain, id, generation: 1, session_id };
        let state = SessionState::new(session_id, options);
        let domain_state =
            self.domains.get_mut(&domain).ok_or(RuntimeError::InvalidDomain(domain))?;
        domain_state.sessions.insert(handle, state);
        Ok(handle)
    }

    /// Alias for [`Self::create_session`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::create_session`].
    pub fn open_session(&mut self, domain: DomainHandle) -> RuntimeResult<SessionHandle> {
        self.create_session(domain)
    }

    /// Close one session and discard its pending event/output records.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn close_session(&mut self, session: SessionHandle) -> RuntimeResult<()> {
        let domain =
            self.domains.get_mut(&session.domain).ok_or(RuntimeError::InvalidSession(session))?;
        domain.sessions.remove(&session).map(|_| ()).ok_or(RuntimeError::InvalidSession(session))
    }

    /// Return whether a session handle is currently live.
    #[must_use]
    pub fn is_session_open(&self, session: SessionHandle) -> bool {
        self.domains
            .get(&session.domain)
            .is_some_and(|domain| domain.sessions.contains_key(&session))
    }

    /// Return the protocol identity used by a session's retained handles.
    ///
    /// This method validates the handle so a closed session cannot be used to
    /// fabricate fresh protocol identities.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn session_id(&self, session: SessionHandle) -> RuntimeResult<SessionId> {
        Ok(self.session(session)?.session_id)
    }

    /// Return the retained engine through a read-only reference.
    ///
    /// Mutable scene internals are never exposed; callers that need to change
    /// the scene must submit a protocol mutation batch.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn engine(&self, session: SessionHandle) -> RuntimeResult<&Engine> {
        Ok(&self.session(session)?.engine)
    }

    /// Reserve one generation-checked handle for an owner-thread transaction.
    ///
    /// The reservation is authoritative immediately, but remains invalid to
    /// ordinary engine lookups until the transaction commits it. Dropping or
    /// rejecting the transaction advances the slot generation before it can
    /// be allocated again.
    ///
    /// # Errors
    ///
    /// Returns a runtime error when the session is stale or the handle space
    /// is exhausted.
    pub fn reserve_host_handle(&mut self, session: SessionHandle) -> RuntimeResult<HostHandle> {
        let state = self.session_mut(session)?;
        state.engine.reserve_host_handle(state.session_id).map_err(RuntimeError::Engine)
    }

    /// Abandon handles reserved by an owner-thread transaction.
    ///
    /// # Errors
    ///
    /// Returns a runtime error when the session is stale or a reservation is
    /// no longer pending.
    pub fn abandon_host_handles(
        &mut self,
        session: SessionHandle,
        handles: &[HostHandle],
    ) -> RuntimeResult<()> {
        let state = self.session_mut(session)?;
        state.engine.abandon_host_handles(state.session_id, handles).map_err(RuntimeError::Engine)
    }

    pub(super) fn session(&self, handle: SessionHandle) -> RuntimeResult<&SessionState> {
        self.domains
            .get(&handle.domain)
            .and_then(|domain| domain.sessions.get(&handle))
            .ok_or(RuntimeError::InvalidSession(handle))
    }

    pub(super) fn session_mut(
        &mut self,
        handle: SessionHandle,
    ) -> RuntimeResult<&mut SessionState> {
        self.domains
            .get_mut(&handle.domain)
            .and_then(|domain| domain.sessions.get_mut(&handle))
            .ok_or(RuntimeError::InvalidSession(handle))
    }
}

fn allocate_identifier(next: &mut u64, kind: RuntimeIdentifierKind) -> RuntimeResult<NonZeroU64> {
    let id = NonZeroU64::new(*next).ok_or(RuntimeError::IdentifierExhausted(kind))?;
    *next = next.checked_add(1).unwrap_or(0);
    Ok(id)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn next_runtime_id() -> RuntimeResult<RuntimeId> {
    let value = NEXT_RUNTIME_ID
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| value.checked_add(1))
        .map_err(|_| RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Domain))?;
    let id = NonZeroU64::new(value)
        .ok_or(RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Domain))?;
    Ok(RuntimeId(id))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn next_session_id() -> RuntimeResult<SessionId> {
    let value = NEXT_SESSION_ID
        .fetch_update(Ordering::AcqRel, Ordering::Acquire, |value| value.checked_add(1))
        .map_err(|_| RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session))?;
    SessionId::new(value)
        .map_err(|_| RuntimeError::IdentifierExhausted(RuntimeIdentifierKind::Session))
}
