//! Session-owned store of official Tailwind program records, per-node attachments and theme
//! scopes (native wire 0.16 program mutations).
//!
//! Records arrive as frozen `sytui.tailwind.records` packets. Each packet is decoded once for
//! admission and kept as an owned, reference-counted copy, so cloning the store for an atomic
//! batch candidate shares the packet bytes. Registering an identity again replaces its record and
//! marks every node attached to it dirty. A node's attachment replaces its previous program set;
//! an empty set detaches. Retirement refuses unknown, duplicate and still-attached identities, so
//! a live attachment can never miss its declarations.
//!
//! Evaluation and cascade integration read this store through [`ProgramStore::attached`] and
//! [`ProgramStore::scope_of`] and drain [`ProgramStore::take_dirty`].
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use sytui_protocol::{BoundedText, NodeId};

use crate::style_css::contract::{ContractError, ProgramRecord, decode_program_record};
use crate::{
    EngineError, EngineResult, MAX_THEME_SCOPE_DEPTH, ROOT_THEME_SCOPE, ThemeScopeError,
    ThemeScopeId, ThemeScopeUpdate, ThemeScopes,
};

/// Maximum registered program identities per session.
pub const MAX_REGISTERED_PROGRAMS: usize = 65_536;
/// Maximum owned packet bytes across all registered programs.
pub const MAX_PROGRAM_STORE_BYTES: usize = 33_554_432;
/// Maximum program references across all node attachments.
pub const MAX_PROGRAM_ATTACHMENTS: usize = 1_048_576;

/// One registered program: its identity and an owned copy of its validated packet.
#[derive(Debug, Eq, PartialEq)]
pub struct OwnedProgramRecord {
    id: u32,
    packet: Box<[u8]>,
}

impl OwnedProgramRecord {
    /// Program identity (never zero).
    #[must_use]
    pub fn program_id(&self) -> u32 {
        self.id
    }

    /// The frozen wire packet this record was admitted from.
    #[must_use]
    pub fn packet(&self) -> &[u8] {
        &self.packet
    }

    /// Decode the packet into its borrowed record view.
    ///
    /// # Errors
    /// Never fails for a registered record; the packet was decoded at admission.
    pub fn record(&self) -> Result<ProgramRecord<'_>, ContractError> {
        decode_program_record(&self.packet)
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
struct Attachment {
    scope: u32,
    programs: Vec<u32>,
}

/// Programs, attachments and theme scopes of one session.
#[derive(Clone, Debug, Default)]
pub struct ProgramStore {
    programs: BTreeMap<u32, Arc<OwnedProgramRecord>>,
    packet_bytes: usize,
    attachments: sytui_engine_core::ChunkedMap<Attachment>,
    attachment_count: usize,
    /// Shared sets: a clone of the store copies a set only when an attachment edit reaches it.
    by_program: BTreeMap<u32, Arc<BTreeSet<NodeId>>>,
    scopes: ThemeScopes,
    dirty: BTreeSet<NodeId>,
    /// Nodes the style evaluator must re-evaluate: attachment and program changes plus only the
    /// nodes whose resolved theme variables changed.
    restyle: BTreeSet<NodeId>,
}

fn scope_error(error: ThemeScopeError) -> EngineError {
    match error {
        ThemeScopeError::Limit => EngineError::invalid_state(error.code()),
        _ => EngineError::invalid_input(error.code()),
    }
}

/// Program identity from a packet already admitted by the protocol layer.
fn packet_id(packet: &[u8]) -> EngineResult<u32> {
    decode_program_record(packet)
        .map(|record| record.program_id)
        .map_err(|error| EngineError::invalid_input(error.code()))
}

impl ProgramStore {
    /// Registered program count.
    #[must_use]
    pub fn len(&self) -> usize {
        self.programs.len()
    }

    /// Whether no program is registered.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.programs.is_empty()
    }

    /// One registered program.
    #[must_use]
    pub fn program(&self, id: u32) -> Option<&OwnedProgramRecord> {
        self.programs.get(&id).map(|program| &**program)
    }

    /// Whether any node currently references the program.
    #[must_use]
    pub fn is_attached(&self, id: u32) -> bool {
        self.by_program.contains_key(&id)
    }

    /// Programs attached to a node, in attachment order.
    pub fn attached(&self, node: NodeId) -> impl Iterator<Item = &OwnedProgramRecord> + '_ {
        self.attachments
            .get(&node)
            .into_iter()
            .flat_map(|attachment| attachment.programs.iter())
            .filter_map(|id| self.programs.get(id).map(|program| &**program))
    }

    /// Theme scope a node was attached with; the root scope when none was assigned.
    ///
    /// Inheritance from ancestor nodes is the evaluator's concern.
    #[must_use]
    pub fn scope_of(&self, node: NodeId) -> ThemeScopeId {
        self.attachments
            .get(&node)
            .map_or(ROOT_THEME_SCOPE, |attachment| ThemeScopeId::new(attachment.scope))
    }

    /// The session's theme scopes.
    #[must_use]
    pub fn scopes(&self) -> &ThemeScopes {
        &self.scopes
    }

    /// Drain the nodes whose attached programs or scope variables changed since the last drain.
    pub fn take_dirty(&mut self) -> BTreeSet<NodeId> {
        std::mem::take(&mut self.dirty)
    }

    /// Programs attached to a node, shared so the evaluator can keep them across store updates.
    #[must_use]
    pub fn attached_shared(&self, node: NodeId) -> Vec<Arc<OwnedProgramRecord>> {
        self.attachments
            .get(&node)
            .into_iter()
            .flat_map(|attachment| attachment.programs.iter())
            .filter_map(|id| self.programs.get(id).cloned())
            .collect()
    }

    /// Whether the node has at least one attached program.
    #[must_use]
    pub fn has_programs(&self, node: NodeId) -> bool {
        self.attachments.get(&node).is_some_and(|attachment| !attachment.programs.is_empty())
    }

    /// Nodes that currently have an attachment record.
    pub fn attached_nodes(&self) -> impl Iterator<Item = NodeId> + '_ {
        self.attachments.iter().filter(|(_, a)| !a.programs.is_empty()).map(|(node, _)| *node)
    }

    /// Whether any node has an attached program.
    #[must_use]
    pub fn any_attached(&self) -> bool {
        self.attachment_count > 0
    }

    /// Drain the nodes the evaluator must re-evaluate.
    pub fn take_restyle(&mut self) -> BTreeSet<NodeId> {
        std::mem::take(&mut self.restyle)
    }

    /// Replace the theme variable reads of one evaluated node.
    ///
    /// # Errors
    /// The per-consumer read limit.
    pub fn rewatch(&mut self, node: NodeId, reads: &[crate::ThemeRead]) -> EngineResult<()> {
        let consumer = crate::ThemeConsumer(node.get());
        self.scopes.unwatch(consumer);
        self.scopes.watch(consumer, reads).map_err(scope_error)
    }

    /// Nodes currently attached to a program identity.
    pub(crate) fn nodes_of_program(&self, id: u32) -> impl Iterator<Item = NodeId> + '_ {
        self.by_program.get(&id).into_iter().flat_map(|nodes| nodes.iter()).copied()
    }

    /// Program identity of a packet; used to find the nodes a re-registration affects.
    #[must_use]
    pub fn nodes_of_packet(&self, packet: &[u8]) -> Vec<NodeId> {
        packet_id(packet).map_or_else(|_| Vec::new(), |id| self.nodes_of_program(id).collect())
    }

    /// Nodes whose scope is `scope` or a descendant of it.
    #[must_use]
    pub fn nodes_under_scope(&self, scope: ThemeScopeId) -> Vec<NodeId> {
        self.attachments
            .iter()
            .filter(|(_, attachment)| {
                self.scope_reaches(ThemeScopeId::new(attachment.scope), scope)
            })
            .map(|(node, _)| *node)
            .collect()
    }

    fn scope_reaches(&self, from: ThemeScopeId, ancestor: ThemeScopeId) -> bool {
        let mut current = from;
        for _ in 0..=MAX_THEME_SCOPE_DEPTH {
            if current == ancestor {
                return true;
            }
            match self.scopes.parent(current) {
                Some(parent) if parent != current => current = parent,
                _ => return false,
            }
        }
        false
    }

    /// Register or replace programs. Returns whether anything changed.
    ///
    /// # Errors
    /// Malformed packets and the registry limits; nothing is stored on failure.
    pub fn register(&mut self, packets: &[Vec<u8>]) -> EngineResult<bool> {
        let mut admitted: Vec<(u32, &[u8])> = Vec::with_capacity(packets.len());
        let mut sizes: BTreeMap<u32, usize> = BTreeMap::new();
        let mut count = self.programs.len();
        let mut bytes = self.packet_bytes;
        for packet in packets {
            let id = packet_id(packet)?;
            let previous = match sizes.get(&id) {
                Some(size) => Some(*size),
                None => self.programs.get(&id).map(|program| program.packet.len()),
            };
            match previous {
                Some(size) => bytes -= size,
                None => count += 1,
            }
            bytes += packet.len();
            sizes.insert(id, packet.len());
            admitted.push((id, packet));
        }
        if count > MAX_REGISTERED_PROGRAMS || bytes > MAX_PROGRAM_STORE_BYTES {
            return Err(EngineError::invalid_state("style program registry limit exceeded"));
        }
        let mut changed = false;
        for (id, packet) in admitted {
            if self.programs.get(&id).is_some_and(|existing| *existing.packet == *packet) {
                continue;
            }
            self.programs.insert(id, Arc::new(OwnedProgramRecord { id, packet: packet.into() }));
            if let Some(nodes) = self.by_program.get(&id) {
                self.dirty.extend(nodes.iter().copied());
                self.restyle.extend(nodes.iter().copied());
            }
            changed = true;
        }
        self.packet_bytes = bytes;
        Ok(changed)
    }

    /// Replace a node's attached program set and scope; an empty set detaches.
    ///
    /// # Errors
    /// Unknown program or scope identities and the attachment limit.
    pub fn attach(&mut self, node: NodeId, program_ids: &[u32], scope: u32) -> EngineResult<bool> {
        if program_ids.iter().any(|id| !self.programs.contains_key(id)) {
            return Err(EngineError::invalid_input("attached style program is not registered"));
        }
        if !self.scopes.contains(ThemeScopeId::new(scope)) {
            return Err(EngineError::invalid_input("attached theme scope is not defined"));
        }
        let next = Attachment { scope, programs: program_ids.to_vec() };
        let previous = self.attachments.get(&node);
        if previous.map_or(Attachment::default(), Clone::clone) == next {
            return Ok(false);
        }
        let previous_count = previous.map_or(0, |attachment| attachment.programs.len());
        let count = self.attachment_count - previous_count + next.programs.len();
        if count > MAX_PROGRAM_ATTACHMENTS {
            return Err(EngineError::invalid_state("style program attachment limit exceeded"));
        }
        self.unindex(node);
        for id in &next.programs {
            Arc::make_mut(self.by_program.entry(*id).or_default()).insert(node);
        }
        self.attachment_count = count;
        if next.programs.is_empty() && next.scope == ROOT_THEME_SCOPE.get() {
            self.attachments.remove(&node);
        } else {
            self.attachments.insert(node, next);
        }
        self.dirty.insert(node);
        self.restyle.insert(node);
        Ok(true)
    }

    /// Retire registered, unattached programs.
    ///
    /// # Errors
    /// Unknown, duplicate or still-attached identities; nothing is retired on failure.
    pub fn retire(&mut self, program_ids: &[u32]) -> EngineResult<bool> {
        let mut seen = BTreeSet::new();
        for id in program_ids {
            if !seen.insert(*id) {
                return Err(EngineError::invalid_input("retired style program is duplicated"));
            }
            if !self.programs.contains_key(id) {
                return Err(EngineError::invalid_input("retired style program is not registered"));
            }
            if self.by_program.contains_key(id) {
                return Err(EngineError::invalid_state("retired style program is still attached"));
            }
        }
        for id in program_ids {
            if let Some(program) = self.programs.remove(id) {
                self.packet_bytes -= program.packet.len();
            }
        }
        Ok(!program_ids.is_empty())
    }

    /// Create or replace a theme scope. Returns whether anything changed.
    ///
    /// # Errors
    /// Malformed or over-limit scopes, unknown parents and parent cycles.
    pub fn set_scope(
        &mut self,
        scope: u32,
        parent: u32,
        variables: &[(BoundedText, BoundedText)],
    ) -> EngineResult<bool> {
        let mut map = BTreeMap::new();
        for (name, value) in variables {
            if map.insert(name.as_str().to_owned(), value.as_str().to_owned()).is_some() {
                return Err(EngineError::invalid_input("theme scope variable is duplicated"));
            }
        }
        let scope = ThemeScopeId::new(scope);
        let invalidation = self
            .scopes
            .apply(ThemeScopeUpdate { scope, parent: ThemeScopeId::new(parent), variables: map })
            .map_err(scope_error)?;
        if invalidation.changed {
            let nodes = self.nodes_under_scope(scope);
            self.dirty.extend(nodes);
            self.restyle.extend(
                invalidation.dirty.iter().filter_map(|consumer| NodeId::new(consumer.0).ok()),
            );
        }
        Ok(invalidation.changed)
    }

    /// Remove a leaf theme scope no node is attached with.
    ///
    /// # Errors
    /// The root, unknown or non-leaf scopes, and scopes still used by an attachment.
    pub fn remove_scope(&mut self, scope: u32) -> EngineResult<bool> {
        if self.attachments.values().any(|attachment| attachment.scope == scope) {
            return Err(EngineError::invalid_state("theme scope is still attached"));
        }
        self.scopes.remove(ThemeScopeId::new(scope)).map_err(scope_error)?;
        Ok(true)
    }

    /// Drop a deleted node's attachment.
    pub fn forget_node(&mut self, node: NodeId) {
        self.unindex(node);
        if let Some(attachment) = self.attachments.remove(&node) {
            self.attachment_count -= attachment.programs.len();
        }
        self.dirty.remove(&node);
        self.restyle.remove(&node);
        // `rewatch` registered this node as a theme-variable consumer; a deleted node never will be.
        self.scopes.unwatch(crate::ThemeConsumer(node.get()));
    }

    fn unindex(&mut self, node: NodeId) {
        let Some(attachment) = self.attachments.get(&node) else { return };
        for id in &attachment.programs {
            if let Some(shared) = self.by_program.get_mut(id) {
                let nodes = Arc::make_mut(shared);
                nodes.remove(&node);
                if nodes.is_empty() {
                    self.by_program.remove(id);
                }
            }
        }
    }
}

mod eval;
mod limits;
mod motion;
mod project;

pub use eval::FLEX_ONLY_PROPERTIES;
pub use eval::InheritedPrograms;
pub use eval::ProgramEval;
pub use eval::cascade_rank;
pub use eval::condition_evidence;
pub use eval::{ProgramEnvironment, ProgramStyleStats, StyleDiagnostic};
pub use limits::Limit;
pub(crate) use motion::ProgramMotion;
pub use project::SHADOW_KEYS;
pub use project::{Projection, project_winners};
