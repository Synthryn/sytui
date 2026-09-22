use sha2::{Digest, Sha256};

use super::model::{
    CleanupJournalOutcome, JOURNAL_FILE_PREFIX, JournalPayload, LOCK_HEADER, RootIdentity,
};

pub(super) fn payload_checksum(payload: &JournalPayload) -> Result<String, CleanupJournalOutcome> {
    let bytes = serde_json::to_vec(payload).map_err(|_| CleanupJournalOutcome::Unknown)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(super) fn journal_slot_name(slot: usize) -> String {
    format!("{JOURNAL_FILE_PREFIX}{slot}")
}

pub(super) fn lock_header(root: RootIdentity) -> String {
    format!("{LOCK_HEADER}\nroot-dev={}\nroot-ino={}\nuid={}\n", root.device, root.inode, root.uid)
}
