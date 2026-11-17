use sytui_protocol::{CodecError, HostHandle, Mutation, MutationBatch, SessionId, TransactionId};

use crate::CommittedFrame;

use super::model::{RuntimeError, RuntimeFrame, RuntimeResult};

pub(super) fn is_commit_only(batch: &MutationBatch) -> bool {
    batch.operations().iter().all(|operation| matches!(operation, Mutation::Commit { .. }))
}

pub(super) fn runtime_frame(frame: &CommittedFrame, output_bytes: usize) -> RuntimeFrame {
    RuntimeFrame {
        revision: frame.revision(),
        columns: frame.ansi().columns(),
        rows: frame.ansi().rows(),
        output_bytes,
        noop: frame.is_noop(),
    }
}

pub(super) fn batch_transaction(batch: &MutationBatch) -> RuntimeResult<TransactionId> {
    match batch.operations().last() {
        Some(Mutation::Commit { transaction }) => Ok(*transaction),
        _ => Err(RuntimeError::Protocol(CodecError::CommitMissing.into())),
    }
}

pub(super) fn validate_batch_session(
    batch: &MutationBatch,
    expected: SessionId,
) -> RuntimeResult<()> {
    for operation in batch.operations() {
        let validate = |handle: HostHandle| {
            if handle.session() == expected {
                Ok(())
            } else {
                Err(RuntimeError::ForeignSession { expected, actual: handle.session() })
            }
        };
        match operation {
            Mutation::CreateRoot { handle }
            | Mutation::SetText { handle, .. }
            | Mutation::CallbackToken { handle, .. }
            | Mutation::Delete { handle }
            | Mutation::SetProperty { handle, .. }
            | Mutation::RemoveProperty { handle, .. }
            | Mutation::SetStyle { handle, .. }
            | Mutation::RemoveStyle { handle, .. }
            | Mutation::InsertText { handle, .. }
            | Mutation::DeleteText { handle, .. }
            | Mutation::SetStyleClasses { handle, .. }
            | Mutation::SetStyleAuthoring { handle, .. }
            | Mutation::SetCustomPaint { handle, .. }
            | Mutation::AttachPrograms { handle, .. } => validate(*handle)?,
            Mutation::CreateView { handle, parent }
            | Mutation::CreateText { handle, parent, .. } => {
                validate(*handle)?;
                validate(*parent)?;
            }
            Mutation::Append { parent, child } | Mutation::Remove { parent, child } => {
                validate(*parent)?;
                validate(*child)?;
            }
            Mutation::InsertBefore { parent, child, before } => {
                validate(*parent)?;
                validate(*child)?;
                validate(*before)?;
            }
            Mutation::SetStyleAuthoringTheme { session, .. } => {
                if *session != expected {
                    return Err(RuntimeError::ForeignSession { expected, actual: *session });
                }
            }
            Mutation::SetStyleParameter { .. }
            | Mutation::RegisterPrograms { .. }
            | Mutation::RetirePrograms { .. }
            | Mutation::SetThemeScope { .. }
            | Mutation::RemoveThemeScope { .. }
            | Mutation::Commit { .. } => {}
        }
    }
    Ok(())
}
