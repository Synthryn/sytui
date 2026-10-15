//! Crash-consistent private-runtime cleanup-stage journal.

mod encoding;
mod model;
mod persistence;
mod recovery;
mod validation;

#[cfg(test)]
mod tests;

pub use model::CleanupJournalTransaction;
pub use model::{CleanupJournalOutcome, CleanupJournalResult, CleanupStageKind};
pub use persistence::{
    begin_cleanup_journal, begin_scavenge_cursor_cleanup_journal,
    ensure_private_runtime_journal_root, private_runtime_journal_root,
};
