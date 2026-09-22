use sha2::{Digest, Sha256};

use super::model::{
    CleanupJournalOutcome, JOURNAL_FILE_PREFIX, JournalPayload, LOCK_HEADER, RootIdentity,
};

pub(super) fn payload_checksum(payload: &JournalPayload) -> Result<String, CleanupJournalOutcome> {
    // Keep the v1 checksum stable for readers that ignore additive stage fields.
    let mut compatible = payload.clone();
    for stage in &mut compatible.live {
        stage.preserved = false;
    }
    let bytes = serde_json::to_vec(&compatible).map_err(|_| CleanupJournalOutcome::Unknown)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(super) fn preservation_checksum(
    payload: &JournalPayload,
) -> Result<Option<String>, CleanupJournalOutcome> {
    if !payload.live.iter().any(|stage| stage.preserved) {
        return Ok(None);
    }
    let bytes = serde_json::to_vec(payload).map_err(|_| CleanupJournalOutcome::Unknown)?;
    Ok(Some(format!("{:x}", Sha256::digest(bytes))))
}

pub(super) fn journal_slot_name(slot: usize) -> String {
    format!("{JOURNAL_FILE_PREFIX}{slot}")
}

pub(super) fn lock_header(root: RootIdentity) -> String {
    format!("{LOCK_HEADER}\nroot-dev={}\nroot-ino={}\nuid={}\n", root.device, root.inode, root.uid)
}
