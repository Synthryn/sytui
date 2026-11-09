//! Program and theme-scope mutations applied to the candidate engine state.
use super::{EngineResult, EngineState, HostHandle, Mutation, NodeId};

impl EngineState {
    pub(super) fn register_programs(&mut self, packets: &[Vec<u8>]) -> EngineResult<bool> {
        self.programs.register(packets)
    }

    pub(super) fn attach_programs(
        &mut self,
        handle: HostHandle,
        program_ids: &[u32],
        theme_scope_id: u32,
    ) -> EngineResult<bool> {
        let node = self.require_handle(handle)?;
        self.programs.attach(node, program_ids, theme_scope_id)
    }

    /// Nodes whose style an operation re-evaluates, found before it applies.
    pub(super) fn program_operation_nodes(&self, operation: &Mutation) -> Vec<NodeId> {
        match operation {
            Mutation::RegisterPrograms { packets } => {
                packets.iter().flat_map(|packet| self.programs.nodes_of_packet(packet)).collect()
            }
            Mutation::SetThemeScope { scope_id, .. } => {
                self.programs.nodes_under_scope(crate::ThemeScopeId::new(*scope_id))
            }
            _ => Vec::new(),
        }
    }

    /// Drop the attachments of a subtree about to be deleted; an invalid delete fails later.
    pub(super) fn forget_deleted_programs(&mut self, operation: &Mutation) {
        let Mutation::Delete { handle } = operation else { return };
        if self.require_handle(*handle).is_err() {
            return;
        }
        let mut subtree = Vec::new();
        if self.collect_subtree(handle.node(), &mut subtree).is_ok() {
            for id in subtree {
                self.programs.forget_node(id);
            }
        }
    }
}
