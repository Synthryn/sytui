//! Generation-checked arena that issues and retires host handles for retained nodes.

use std::{
    collections::{BTreeMap, BTreeSet},
    num::NonZeroU64,
};

use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

use crate::{ChunkedMap, EngineError, EngineResult};

/// Released slots kept exactly (with their generation); older ones are folded into `retired`.
const MAX_RELEASED_SLOTS: usize = 256;
/// Folded id ranges kept; past this the oldest range absorbs its successor, gaps included.
const MAX_RETIRED_RANGES: usize = 1024;

/// A session-owned arena for opaque host-node handles.
///
/// Node identifiers may be reused after release, but their generation always
/// advances. A handle from an earlier generation therefore cannot address a
/// later occupant of the same slot.
///
/// Hosts that mint a fresh node id per mount never reuse one, so released slots are not kept
/// forever: past `MAX_RELEASED_SLOTS` the oldest fold into `retired` id ranges that remember
/// only the highest released generation.
#[derive(Clone, Debug)]
pub struct HandleArena {
    session: SessionId,
    next_node: u64,
    slots: ChunkedMap<HandleSlot>,
    free: BTreeSet<NodeId>,
    /// Release sequence to node, oldest first; one entry per `Released` slot.
    released: BTreeMap<u64, NodeId>,
    release_sequence: u64,
    /// Folded ranges: start id to (end id, highest generation released inside).
    retired: BTreeMap<u64, (u64, u64)>,
    disposed: bool,
}

impl HandleArena {
    /// Creates an empty arena for one native session.
    #[must_use]
    pub fn new(session: SessionId) -> Self {
        Self::with_next_node(session, NodeId::from(NonZeroU64::MIN))
    }

    /// Creates an empty arena whose first fresh identifier is `next_node`.
    ///
    /// This constructor keeps allocation deterministic for hosts that restore
    /// an existing identifier range and makes the `u64` boundary explicit.
    #[must_use]
    pub fn with_next_node(session: SessionId, next_node: NodeId) -> Self {
        Self {
            session,
            next_node: next_node.get(),
            slots: ChunkedMap::default(),
            free: BTreeSet::new(),
            released: BTreeMap::new(),
            release_sequence: 0,
            retired: BTreeMap::new(),
            disposed: false,
        }
    }

    /// Returns the session that owns every handle in this arena.
    #[must_use]
    pub const fn session(&self) -> SessionId {
        self.session
    }

    /// Returns whether the arena has completed disposal.
    #[must_use]
    pub const fn is_disposed(&self) -> bool {
        self.disposed
    }

    /// Returns the number of currently live handles.
    #[must_use]
    pub fn active_count(&self) -> usize {
        self.slots.values().filter(|slot| slot.state == SlotState::Live).count()
    }

    /// Allocates a fresh handle, reusing the lowest available node slot.
    ///
    /// # Errors
    ///
    /// Returns an error when the arena is disposed or its identifier space is exhausted.
    pub fn allocate(&mut self) -> EngineResult<HostHandle> {
        self.allocate_with_state(SlotState::Live)
    }

    /// Reserves a fresh handle for an owner-thread transaction.
    ///
    /// Reservations occupy their slot immediately, but are not valid for
    /// ordinary handle validation until the transaction promotes them. This
    /// keeps abandoned identities from being reused with the same generation.
    ///
    /// # Errors
    ///
    /// Returns an error when the arena is disposed or its identifier space is
    /// exhausted.
    pub fn reserve(&mut self) -> EngineResult<HostHandle> {
        self.allocate_with_state(SlotState::Reserved)
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn allocate_with_state(&mut self, state: SlotState) -> EngineResult<HostHandle> {
        self.ensure_open()?;
        if let Some(&node) = self.free.first() {
            let slot = self
                .slots
                .get_mut(&node)
                .ok_or_else(|| EngineError::internal("handle arena free slot disappeared"))?;
            let generation = next_generation(slot.generation)?;
            self.free.remove(&node);
            self.released.remove(&slot.released_at);
            slot.generation = generation;
            slot.state = state;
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
        self.slots.insert(node, HandleSlot::with_state(generation, state));
        Ok(HostHandle::new(self.session, node, generation))
    }

    /// Abandons one transaction reservation without reusing its generation.
    ///
    /// # Errors
    ///
    /// Returns an error when the handle is foreign, stale, or not reserved by
    /// this arena.
    pub fn abandon_reservation(&mut self, handle: HostHandle) -> EngineResult<()> {
        self.ensure_open()?;
        self.check_session(handle.session())?;
        let slot = self
            .slots
            .get_mut(&handle.node())
            .ok_or_else(|| EngineError::invalid_state("node handle does not exist"))?;
        if slot.generation != handle.generation() {
            return Err(EngineError::invalid_state("node handle generation is stale"));
        }
        if slot.state != SlotState::Reserved {
            return Err(EngineError::invalid_state("node handle is not reserved"));
        }
        if slot.generation.get() == u64::MAX {
            slot.state = SlotState::Retired;
            return Ok(());
        }
        self.mark_released(handle.node());
        Ok(())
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
                if self
                    .retired_generation(handle.node())
                    .is_some_and(|floor| handle.generation().get() <= floor)
                {
                    return Err(EngineError::invalid_state(
                        "node handle generation cannot be reused",
                    ));
                }
                self.slots.insert(handle.node(), HandleSlot::new(handle.generation()));
                if handle.node().get() >= self.next_node && handle.node().get() < u64::MAX {
                    self.next_node = handle.node().get() + 1;
                } else if handle.node().get() == u64::MAX {
                    self.next_node = 0;
                }
                Ok(())
            }
            Some(slot) if slot.state == SlotState::Reserved => {
                if slot.generation == handle.generation() {
                    slot.state = SlotState::Live;
                    Ok(())
                } else {
                    Err(EngineError::invalid_state("node handle generation is stale"))
                }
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
                self.released.remove(&slot.released_at);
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
        self.mark_released(handle.node());
        Ok(())
    }

    /// Marks a slot released, then folds the oldest released slots past the retention bound.
    fn mark_released(&mut self, node: NodeId) {
        self.release_sequence += 1;
        if let Some(slot) = self.slots.get_mut(&node) {
            slot.state = SlotState::Released;
            slot.released_at = self.release_sequence;
        }
        self.free.insert(node);
        self.released.insert(self.release_sequence, node);
        while self.released.len() > MAX_RELEASED_SLOTS {
            let Some((_, oldest)) = self.released.pop_first() else { break };
            self.free.remove(&oldest);
            if let Some(slot) = self.slots.remove(&oldest) {
                self.retire(oldest.get(), slot.generation.get());
            }
        }
    }

    /// Folds one dropped id into the retired ranges, merging adjacent ones.
    fn retire(&mut self, id: u64, generation: u64) {
        let (mut start, mut end, mut floor) = (id, id, generation);
        if let Some((&before, &(before_end, before_floor))) = self.retired.range(..=id).next_back()
        {
            if before_end >= id {
                if let Some((_, range_floor)) = self.retired.get_mut(&before) {
                    *range_floor = (*range_floor).max(generation);
                }
                return;
            }
            if before_end.checked_add(1) == Some(id) {
                (start, floor) = (before, floor.max(before_floor));
                self.retired.remove(&before);
            }
        }
        if let Some((after_end, after_floor)) =
            id.checked_add(1).and_then(|next| self.retired.remove(&next))
        {
            (end, floor) = (after_end, floor.max(after_floor));
        }
        self.retired.insert(start, (end, floor));
        while self.retired.len() > MAX_RETIRED_RANGES {
            let (Some((first, (_, first_floor))), Some((_, (next_end, next_floor)))) =
                (self.retired.pop_first(), self.retired.pop_first())
            else {
                break;
            };
            self.retired.insert(first, (next_end, first_floor.max(next_floor)));
        }
    }

    fn retired_generation(&self, node: NodeId) -> Option<u64> {
        let (_, &(end, floor)) = self.retired.range(..=node.get()).next_back()?;
        (end >= node.get()).then_some(floor)
    }

    /// Entries retained across every table; stays bounded for hosts that never reuse ids.
    #[must_use]
    pub fn retained_entries(&self) -> usize {
        self.slots.len() + self.free.len() + self.released.len() + self.retired.len()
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
        self.released.clear();
        self.retired.clear();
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
    Reserved,
    Released,
    Retired,
}

#[derive(Clone, Copy, Debug)]
struct HandleSlot {
    generation: NodeGeneration,
    state: SlotState,
    /// Release sequence while `Released`; keys this slot in `HandleArena::released`.
    released_at: u64,
}

impl HandleSlot {
    const fn new(generation: NodeGeneration) -> Self {
        Self::with_state(generation, SlotState::Live)
    }

    const fn with_state(generation: NodeGeneration, state: SlotState) -> Self {
        Self { generation, state, released_at: 0 }
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
    fn fragmented_release_keeps_retired_ranges_bounded() {
        let mut arena = HandleArena::new(session_id(1));
        // Odd ids stay live, so no two released ids are ever adjacent.
        for node in (1..=20_000).step_by(2) {
            arena.register(handle(1, node, 1)).expect("live");
            arena.register(handle(1, node + 1, 1)).expect("churned");
            arena.release(handle(1, node + 1, 1)).expect("release");
        }
        assert!(arena.retained_entries() <= 10_000 + super::MAX_RELEASED_SLOTS * 3 + 1_025);
        assert!(arena.register(handle(1, 2, 1)).is_err());
    }

    #[test]
    fn fresh_id_churn_keeps_arena_bounded_and_stale_ids_unregistrable() {
        let mut arena = HandleArena::new(session_id(1));
        for node in 1..=5_000 {
            let live = handle(1, node, 1);
            arena.register(live).expect("fresh id registers");
            arena.release(live).expect("release");
        }
        assert!(arena.retained_entries() <= super::MAX_RELEASED_SLOTS * 3 + 1);
        let old = arena.register(handle(1, 10, 1)).expect_err("folded id keeps its generation");
        assert!(old.message().contains("cannot be reused"));
        arena.register(handle(1, 10, 2)).expect("a later generation of a folded id registers");
        let recent = handle(1, 5_000, 1);
        arena
            .register(handle(1, 5_000, 2))
            .expect("recent released id keeps exact next generation");
        assert!(arena.validate(recent).is_err());
    }

    #[test]
    fn abandoned_reservations_cannot_validate_after_reuse() {
        let mut arena = HandleArena::new(session_id(1));
        let abandoned = arena.reserve().expect("reserved handle");
        assert!(arena.validate(abandoned).is_err());
        arena.abandon_reservation(abandoned).expect("abandon reservation");
        let reused = arena.reserve().expect("reused reservation");

        assert_eq!(reused.node(), abandoned.node());
        assert_eq!(reused.generation().get(), abandoned.generation().get() + 1);
        assert!(arena.validate(abandoned).is_err());
        arena.register(reused).expect("commit reservation");
        assert_eq!(arena.validate(reused), Ok(()));
    }

    #[test]
    fn abandoned_max_generation_reservation_retires_slot() {
        let mut arena = HandleArena::new(session_id(1));
        let before_maximum = handle(1, 1, u64::MAX - 1);
        arena.register(before_maximum).expect("maximum-minus-one handle");
        arena.release(before_maximum).expect("release maximum-minus-one handle");

        let maximum = arena.reserve().expect("maximum-generation reservation");
        assert_eq!(maximum.node(), before_maximum.node());
        assert_eq!(maximum.generation().get(), u64::MAX);
        arena.abandon_reservation(maximum).expect("abandon maximum-generation reservation");

        let replacement = arena.allocate().expect("another slot remains allocatable");
        assert_eq!(replacement.node().get(), 2);
        assert_eq!(replacement.generation().get(), 1);
        assert!(arena.validate(maximum).is_err());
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
