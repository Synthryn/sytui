use std::{
    collections::{BTreeMap, BTreeSet},
    num::NonZeroU64,
};

use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

use crate::{EngineError, EngineResult};

/// A session-owned arena for opaque host-node handles.
///
/// Node identifiers may be reused after release, but their generation always
/// advances. A handle from an earlier generation therefore cannot address a
/// later occupant of the same slot.
#[derive(Clone, Debug)]
pub struct HandleArena {
    session: SessionId,
    next_node: u64,
    slots: BTreeMap<NodeId, HandleSlot>,
    free: BTreeSet<NodeId>,
    disposed: bool,
}

impl HandleArena {
    /// Creates an empty arena for one native session.
    pub fn new(session: SessionId) -> Self {
        Self::with_next_node(session, NodeId::from(NonZeroU64::MIN))
    }

    /// Creates an empty arena whose first fresh identifier is `next_node`.
    ///
    /// This constructor keeps allocation deterministic for hosts that restore
    /// an existing identifier range and makes the `u64` boundary explicit.
    pub fn with_next_node(session: SessionId, next_node: NodeId) -> Self {
        Self {
            session,
            next_node: next_node.get(),
            slots: BTreeMap::new(),
            free: BTreeSet::new(),
            disposed: false,
        }
    }

    /// Returns the session that owns every handle in this arena.
    pub const fn session(&self) -> SessionId {
        self.session
    }

    /// Returns whether the arena has completed disposal.
    pub const fn is_disposed(&self) -> bool {
        self.disposed
    }

    /// Returns the number of currently live handles.
    pub fn active_count(&self) -> usize {
        self.slots.values().filter(|slot| slot.state == SlotState::Live).count()
    }

    /// Allocates a fresh handle, reusing the lowest available node slot.
    ///
    /// # Errors
    ///
    /// Returns an error when the arena is disposed or its identifier space is exhausted.
    pub fn allocate(&mut self) -> EngineResult<HostHandle> {
        self.ensure_open()?;
        if let Some(node) = self.free.pop_first() {
            let slot = self
                .slots
                .get_mut(&node)
                .ok_or_else(|| EngineError::internal("handle arena free slot disappeared"))?;
            let generation = next_generation(slot.generation)?;
            slot.generation = generation;
            slot.state = SlotState::Live;
            return Ok(HostHandle::new(self.session, node, generation));
        }

        let node = NodeId::new(self.next_node)
            .map_err(|_| EngineError::invalid_state("node handle identifier overflow"))?;
        if self.next_node == u64::MAX {
            self.next_node = 0;
        } else {
            self.next_node += 1;
        }
        let generation = NodeGeneration::new(1)
            .map_err(|_| EngineError::internal("initial node generation is invalid"))?;
        self.slots.insert(node, HandleSlot::new(generation));
        Ok(HostHandle::new(self.session, node, generation))
    }

    /// Registers a handle received from the protocol mutation boundary.
    ///
    /// A new node identifier may use any non-zero initial generation. A
    /// released identifier must use exactly its next generation; this lets a
    /// native tree admit externally reconciled identities without allowing
    /// stale handles to become live again.
    ///
    /// # Errors
    ///
    /// Returns an error when the arena is disposed, the session differs, or the generation is invalid.
    pub fn register(&mut self, handle: HostHandle) -> EngineResult<()> {
        self.ensure_open()?;
        self.check_session(handle.session())?;
        match self.slots.get_mut(&handle.node()) {
            None => {
                self.slots.insert(handle.node(), HandleSlot::new(handle.generation()));
                if handle.node().get() >= self.next_node && handle.node().get() < u64::MAX {
                    self.next_node = handle.node().get() + 1;
                } else if handle.node().get() == u64::MAX {
                    self.next_node = 0;
                }
                Ok(())
            }
            Some(slot) if slot.state == SlotState::Live => {
                if slot.generation == handle.generation() {
                    Err(EngineError::invalid_state("node handle is already active"))
                } else {
                    Err(EngineError::invalid_state("node handle generation is stale"))
                }
            }
            Some(slot) if slot.state == SlotState::Retired => {
                Err(EngineError::invalid_state("node handle generation is exhausted"))
            }
            Some(slot) => {
                let expected = next_generation(slot.generation)?;
                if handle.generation() != expected {
                    return Err(EngineError::invalid_state(
                        "node handle generation cannot be reused",
                    ));
                }
                slot.generation = expected;
                slot.state = SlotState::Live;
                self.free.remove(&handle.node());
                Ok(())
            }
        }
    }

    /// Validates that a handle is live in this session and generation.
    ///
    /// # Errors
    ///
    /// Returns an error when the arena is disposed or `handle` is stale or foreign.
    pub fn validate(&self, handle: HostHandle) -> EngineResult<()> {
        self.ensure_open()?;
        self.check_session(handle.session())?;
        let slot = self
            .slots
            .get(&handle.node())
            .ok_or_else(|| EngineError::invalid_state("node handle does not exist"))?;
        if slot.generation != handle.generation() {
            return Err(EngineError::invalid_state("node handle generation is stale"));
        }
        if slot.state != SlotState::Live {
            return Err(EngineError::invalid_state("node handle is not active"));
        }
        Ok(())
    }

    /// Releases a live handle so its node slot can be reused safely.
    ///
    /// # Errors
    ///
    /// Returns an error when the arena is disposed or `handle` is stale or foreign.
    pub fn release(&mut self, handle: HostHandle) -> EngineResult<()> {
        self.ensure_open()?;
        self.check_session(handle.session())?;
        let slot = self
            .slots
            .get_mut(&handle.node())
            .ok_or_else(|| EngineError::invalid_state("node handle does not exist"))?;
        if slot.generation != handle.generation() {
            return Err(EngineError::invalid_state("node handle generation is stale"));
        }
        if slot.state != SlotState::Live {
            return Err(EngineError::invalid_state("node handle is not active"));
        }
        if slot.generation.get() == u64::MAX {
            slot.state = SlotState::Retired;
            return Err(EngineError::invalid_state("node handle generation overflow"));
        }
        slot.state = SlotState::Released;
        self.free.insert(handle.node());
        Ok(())
    }

    /// Disposes the arena and invalidates every outstanding handle.
    ///
    /// # Errors
    ///
    /// Returns an error when the arena has already been disposed.
    pub fn dispose(&mut self) -> EngineResult<()> {
        if self.disposed {
            return Err(EngineError::invalid_state("handle arena is already disposed"));
        }
        self.disposed = true;
        self.slots.clear();
        self.free.clear();
        Ok(())
    }

    fn ensure_open(&self) -> EngineResult<()> {
        if self.disposed {
            Err(EngineError::invalid_state("handle arena is disposed"))
        } else {
            Ok(())
        }
    }

    fn check_session(&self, session: SessionId) -> EngineResult<()> {
        if self.session == session {
            Ok(())
        } else {
            Err(EngineError::invalid_state("node handle belongs to another session"))
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum SlotState {
    Live,
    Released,
    Retired,
}

#[derive(Clone, Copy, Debug)]
struct HandleSlot {
    generation: NodeGeneration,
    state: SlotState,
}

impl HandleSlot {
    const fn new(generation: NodeGeneration) -> Self {
        Self { generation, state: SlotState::Live }
    }
}

fn next_generation(generation: NodeGeneration) -> EngineResult<NodeGeneration> {
    let next = generation
        .get()
        .checked_add(1)
        .ok_or_else(|| EngineError::invalid_state("node handle generation overflow"))?;
    NodeGeneration::new(next)
        .map_err(|_| EngineError::invalid_state("node handle generation overflow"))
}

#[cfg(test)]
mod tests {
    use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

    use super::HandleArena;
    use crate::EngineErrorKind;

    fn session_id(value: u64) -> SessionId {
        SessionId::new(value).expect("session")
    }

    fn handle(session: u64, node: u64, generation: u64) -> HostHandle {
        HostHandle::new(
            session_id(session),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    #[test]
    fn release_reuses_node_with_a_new_generation() {
        let mut arena = HandleArena::new(session_id(1));
        let first = arena.allocate().expect("first handle");
        arena.release(first).expect("release");
        let reused = arena.allocate().expect("reused handle");

        assert_eq!(reused.node(), first.node());
        assert_eq!(reused.generation().get(), first.generation().get() + 1);
        assert_eq!(arena.validate(reused), Ok(()));
        let stale = arena.validate(first).expect_err("old generation must be stale");
        assert_eq!(stale.kind(), EngineErrorKind::InvalidState);
        assert!(stale.message().contains("stale"));
    }

    #[test]
    fn external_reuse_requires_the_next_generation() {
        let mut arena = HandleArena::new(session_id(1));
        let first = handle(1, 1, 4);
        arena.register(first).expect("external handle");
        arena.release(first).expect("release");

        let stale = handle(1, 1, 4);
        let error = arena.register(stale).expect_err("stale generation must not reactivate");
        assert!(error.message().contains("cannot be reused"));
        let next = handle(1, 1, 5);
        arena.register(next).expect("next generation reactivates slot");
        assert_eq!(arena.validate(next), Ok(()));
    }

    #[test]
    fn cross_session_handles_are_rejected_before_lookup() {
        let mut arena = HandleArena::new(session_id(1));
        let foreign = handle(2, 1, 1);

        let error = arena.register(foreign).expect_err("foreign registration");
        assert!(error.message().contains("another session"));
        let error = arena.validate(foreign).expect_err("foreign validation");
        assert!(error.message().contains("another session"));
    }

    #[test]
    fn node_identifier_overflow_is_reported_without_wraparound() {
        let mut arena =
            HandleArena::with_next_node(session_id(1), NodeId::new(u64::MAX).expect("node"));
        let last = arena.allocate().expect("maximum identifier remains valid");
        assert_eq!(last.node().get(), u64::MAX);
        let error = arena.allocate().expect_err("fresh identifier must not wrap");
        assert_eq!(error.kind(), EngineErrorKind::InvalidState);
        assert!(error.message().contains("identifier overflow"));
    }

    #[test]
    fn generation_overflow_retires_a_slot() {
        let mut arena = HandleArena::new(session_id(1));
        let maximum = handle(1, u64::MAX, u64::MAX);
        arena.register(maximum).expect("maximum generation registration");
        let error = arena.release(maximum).expect_err("generation must not wrap");
        assert!(error.message().contains("generation overflow"));
        let error = arena.validate(maximum).expect_err("retired handle must be invalid");
        assert!(error.message().contains("not active"));
        let error = arena.allocate().expect_err("retired slot cannot be reused");
        assert!(error.message().contains("identifier overflow"));
    }

    #[test]
    fn disposal_invalidates_handles_and_rejects_repeated_disposal() {
        let mut arena = HandleArena::new(session_id(1));
        let handle = arena.allocate().expect("handle");
        arena.dispose().expect("dispose");
        assert!(arena.is_disposed());
        assert_eq!(arena.active_count(), 0);
        let error = arena.validate(handle).expect_err("disposed validation");
        assert!(error.message().contains("disposed"));
        let error = arena.dispose().expect_err("repeated dispose");
        assert!(error.message().contains("already disposed"));
    }
}
