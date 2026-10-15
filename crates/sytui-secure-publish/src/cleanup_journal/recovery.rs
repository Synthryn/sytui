use std::cmp::Reverse;
use std::collections::HashSet;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::Path;

use rustix::fs::{AtFlags, Dir, FileType, statat};
use rustix::process::geteuid;

use super::encoding::journal_slot_name;
use super::model::{
    CleanupBudget, CleanupCursor, CleanupJournalOutcome, CleanupJournalResult,
    CleanupJournalTransaction, CleanupStageKind, JOURNAL_TEMP_PREFIX, LOCK_FILE, LOCK_TEMP_PREFIX,
    LiveStage, MAX_BOOTSTRAP_TEMPS, MAX_STAGE_TRANSACTIONS, QUARANTINE_PREFIX, REMOVE_PREFIX,
    RUNTIME_PREFIX, StageCandidate, TRASH_RECEIPT_STAGE_PREFIX,
};
#[cfg(test)]
use super::persistence::{JournalIoFailurePoint, run_journal_io_hook};
use super::validation::{
    metadata_matches_stage, nested_stage_kind, root_stage_kind, valid_protocol_temp_name,
    valid_relative_stage_path, valid_trash_stage_name, validate_stage_contents,
};

pub(super) fn protocol_root_entry(name: &str) -> bool {
    name == LOCK_FILE
        || name == journal_slot_name(0)
        || name == journal_slot_name(1)
        || valid_protocol_temp_name(name)
}
impl CleanupJournalTransaction {
    /// Return the attested root used by this transaction.
    #[must_use]
    pub fn root(&self) -> &Path {
        &self.root_path
    }

    /// Reconcile crash residue and finish recorded stages within the fixed budget.
    pub fn reconcile(&mut self) -> CleanupJournalResult {
        if self.invalidated {
            return self.result(CleanupJournalOutcome::Unknown);
        }
        let outcome = self.reconcile_inner();
        self.result(outcome)
    }

    /// Reserve capacity before one recognized stage is created.
    pub fn reserve(&mut self, kind: CleanupStageKind) -> CleanupJournalResult {
        if self.cursor_root && kind != CleanupStageKind::Remove {
            return self.result(CleanupJournalOutcome::Conflict);
        }
        if self.invalidated {
            return self.result(CleanupJournalOutcome::Unknown);
        }
        let reconciled = self.reconcile_inner();
        if self.invalidated {
            return self.result(CleanupJournalOutcome::Unknown);
        }
        if !matches!(
            reconciled,
            CleanupJournalOutcome::Disposed
                | CleanupJournalOutcome::Retained
                | CleanupJournalOutcome::Preserved
        ) {
            return self.result(reconciled);
        }
        let Some(total) = self.journal.reserved.len().checked_add(self.journal.live.len()) else {
            return self.result(CleanupJournalOutcome::Cap);
        };
        if total >= MAX_STAGE_TRANSACTIONS {
            return self.result(CleanupJournalOutcome::Cap);
        }
        self.journal.reserved.push(kind);
        match self.publish() {
            Ok(()) => self.result(CleanupJournalOutcome::Retained),
            Err(outcome) => self.result(outcome),
        }
    }

    /// Transition one durable recognized stage from reserved to live.
    pub fn commit(
        &mut self,
        kind: CleanupStageKind,
        device: u64,
        inode: u64,
    ) -> CleanupJournalResult {
        if self.cursor_root && kind != CleanupStageKind::Remove {
            return self.result(CleanupJournalOutcome::Conflict);
        }
        if self.invalidated {
            return self.result(CleanupJournalOutcome::Unknown);
        }
        let mut budget = CleanupBudget::new();
        let candidates = match self.scan_candidates(&budget) {
            Ok(candidates) => candidates,
            Err(outcome) => return self.result(outcome),
        };
        let mut matches = candidates
            .into_iter()
            .filter(|candidate| {
                candidate.record.kind == kind
                    && candidate.record.device == device
                    && candidate.record.inode == inode
            })
            .collect::<Vec<_>>();
        if matches.len() != 1 {
            return self.result(if matches.is_empty() {
                CleanupJournalOutcome::Unknown
            } else {
                CleanupJournalOutcome::Conflict
            });
        }
        let Some(candidate) = matches.pop() else {
            return self.result(CleanupJournalOutcome::Unknown);
        };
        if self.journal.live.iter().any(|stage| {
            stage.device == device
                && stage.inode == inode
                && stage.relative_path != candidate.record.relative_path
        }) {
            return self.result(CleanupJournalOutcome::Conflict);
        }
        if self.journal.live.iter().any(|stage| stage.device == device && stage.inode == inode) {
            return self.result(CleanupJournalOutcome::Retained);
        }
        let Some(reservation) = self.journal.reserved.iter().position(|value| *value == kind)
        else {
            return self.result(CleanupJournalOutcome::Conflict);
        };
        if budget.consume().is_err() {
            return self.result(CleanupJournalOutcome::Budget);
        }
        self.journal.reserved.remove(reservation);
        self.journal.live.push(candidate.record);
        match self.publish() {
            Ok(()) => self.result(CleanupJournalOutcome::Retained),
            Err(outcome) => self.result(outcome),
        }
    }

    /// Finish one exact recorded stage. Missing stages are finalized durably.
    pub fn finalize(&mut self, device: u64, inode: u64) -> CleanupJournalResult {
        if self.invalidated {
            return self.result(CleanupJournalOutcome::Unknown);
        }
        let Some(index) = self
            .journal
            .live
            .iter()
            .position(|stage| stage.device == device && stage.inode == inode)
        else {
            return self.result(CleanupJournalOutcome::Conflict);
        };
        let mut budget = CleanupBudget::new();
        let outcome = self.finish_stage(index, &mut budget);
        self.result(outcome)
    }

    /// Mark one exact, still-attested live stage for manual recovery.
    pub fn preserve(&mut self, device: u64, inode: u64) -> CleanupJournalResult {
        if self.invalidated {
            return self.result(CleanupJournalOutcome::Unknown);
        }
        let Some(index) = self
            .journal
            .live
            .iter()
            .position(|stage| stage.device == device && stage.inode == inode)
        else {
            return self.result(CleanupJournalOutcome::Conflict);
        };
        let mut budget = CleanupBudget::new();
        if let Err(outcome) = budget.consume() {
            return self.result(outcome);
        }
        match self.attest_stage(&self.journal.live[index], &budget) {
            Ok(true) => {}
            Ok(false) => return self.result(CleanupJournalOutcome::Conflict),
            Err(outcome) => return self.result(outcome),
        }
        if self.journal.live[index].preserved {
            return self.result(CleanupJournalOutcome::Preserved);
        }
        self.journal.live[index].preserved = true;
        self.journal.cursor = None;
        match self.publish() {
            Ok(()) => self.result(CleanupJournalOutcome::Preserved),
            Err(outcome) => self.result(outcome),
        }
    }

    /// Re-attest the exact stage before accepting its durable manual-recovery marker.
    pub fn attest_preserved(&self, device: u64, inode: u64) -> CleanupJournalResult {
        if self.invalidated {
            return self.result(CleanupJournalOutcome::Unknown);
        }
        let Some(stage) =
            self.journal.live.iter().find(|stage| stage.device == device && stage.inode == inode)
        else {
            return self.result(CleanupJournalOutcome::Conflict);
        };
        if !stage.preserved {
            return self.result(CleanupJournalOutcome::Retained);
        }
        let mut budget = CleanupBudget::new();
        if let Err(outcome) = budget.consume() {
            return self.result(outcome);
        }
        let outcome = match self.attest_stage(stage, &budget) {
            Ok(true) => CleanupJournalOutcome::Preserved,
            Ok(false) => CleanupJournalOutcome::Conflict,
            Err(outcome) => outcome,
        };
        self.result(outcome)
    }

    fn attest_stage(
        &self,
        stage: &LiveStage,
        budget: &CleanupBudget,
    ) -> Result<bool, CleanupJournalOutcome> {
        let path = self.root_path.join(&stage.relative_path);
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(CleanupJournalOutcome::Retained),
        };
        if !metadata_matches_stage(&metadata, stage) {
            return Err(CleanupJournalOutcome::Conflict);
        }
        validate_stage_contents(&path, stage, budget)?;
        Ok(true)
    }

    fn attest_preserved_stages(&self, budget: &CleanupBudget) -> Result<(), CleanupJournalOutcome> {
        for stage in self.journal.live.iter().filter(|stage| stage.preserved) {
            budget.check_time()?;
            let _ = self.attest_stage(stage, budget)?;
        }
        Ok(())
    }

    fn reconcile_inner(&mut self) -> CleanupJournalOutcome {
        if self.validate_authority().is_err() {
            return CleanupJournalOutcome::Unknown;
        }
        let mut budget = CleanupBudget::new();
        if let Err(outcome) = self.cleanup_temporary_files(&mut budget) {
            return outcome;
        }
        let candidates = match self.scan_candidates(&budget) {
            Ok(candidates) => candidates,
            Err(outcome) => return outcome,
        };
        let live_keys = self
            .journal
            .live
            .iter()
            .map(|stage| (stage.device, stage.inode))
            .collect::<HashSet<_>>();
        let untracked = candidates
            .iter()
            .filter(|candidate| {
                !live_keys.contains(&(candidate.record.device, candidate.record.inode))
            })
            .collect::<Vec<_>>();
        if untracked.len() > 1 {
            // Migrate one exact legacy stage per durable transaction.
            return self.migrate_candidate(untracked[0], &mut budget, true);
        }
        if let Some(candidate) = untracked.first() {
            return self.migrate_candidate(candidate, &mut budget, false);
        }
        if !self.journal.reserved.is_empty() {
            self.journal.reserved.clear();
            if let Err(outcome) = self.publish() {
                return outcome;
            }
        }
        self.reconcile_live_stages(&mut budget)
    }

    fn reconcile_live_stages(&mut self, budget: &mut CleanupBudget) -> CleanupJournalOutcome {
        let mut changed = self.remove_missing_preserved_stages();
        let mut ordered_indices = self
            .journal
            .live
            .iter()
            .enumerate()
            .filter_map(|(index, stage)| {
                (!stage.preserved)
                    .then_some((index, Path::new(&stage.relative_path).components().count()))
            })
            .collect::<Vec<_>>();
        ordered_indices.sort_unstable_by_key(|(index, depth)| (Reverse(*depth), Reverse(*index)));
        let mut missing_indices = HashSet::new();
        for (index, _) in ordered_indices {
            if let Err(outcome) = budget.consume() {
                changed |= self.remove_stage_indices(&missing_indices);
                return if changed { self.publish().err().unwrap_or(outcome) } else { outcome };
            }
            let stage = self.journal.live[index].clone();
            let path = self.root_path.join(&stage.relative_path);
            match fs::symlink_metadata(&path) {
                Ok(metadata) => {
                    if !metadata_matches_stage(&metadata, &stage) {
                        changed |= self.remove_stage_indices(&missing_indices);
                        if changed && self.publish().is_err() {
                            return CleanupJournalOutcome::Retained;
                        }
                        return CleanupJournalOutcome::Conflict;
                    }
                    if let Err(outcome) = validate_stage_contents(&path, &stage, budget) {
                        changed |= self.remove_stage_indices(&missing_indices);
                        return if changed {
                            self.publish().err().unwrap_or(outcome)
                        } else {
                            outcome
                        };
                    }
                    self.journal.cursor =
                        Some(CleanupCursor { device: stage.device, inode: stage.inode });
                    changed |= self.remove_stage_indices(&missing_indices);
                    if changed && self.publish().is_err() {
                        return CleanupJournalOutcome::Retained;
                    }
                    if let Err(outcome) = self.attest_preserved_stages(budget) {
                        return outcome;
                    }
                    return CleanupJournalOutcome::Retained;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    missing_indices.insert(index);
                }
                Err(_) => {
                    changed |= self.remove_stage_indices(&missing_indices);
                    return if changed {
                        self.publish().err().unwrap_or(CleanupJournalOutcome::Retained)
                    } else {
                        CleanupJournalOutcome::Retained
                    };
                }
            }
        }
        changed |= self.remove_stage_indices(&missing_indices);
        if let Err(outcome) = self.attest_preserved_stages(budget) {
            return outcome;
        }
        if changed {
            match self.publish() {
                Ok(()) if self.journal.live.iter().any(|stage| stage.preserved) => {
                    CleanupJournalOutcome::Preserved
                }
                Ok(()) => CleanupJournalOutcome::Disposed,
                Err(outcome) => outcome,
            }
        } else if self.journal.live.iter().any(|stage| stage.preserved) {
            CleanupJournalOutcome::Preserved
        } else {
            CleanupJournalOutcome::Disposed
        }
    }

    fn remove_stage_indices(&mut self, indices: &HashSet<usize>) -> bool {
        if indices.is_empty() {
            return false;
        }
        let cursor = self.journal.cursor.as_ref().map(|value| (value.device, value.inode));
        let mut index = 0;
        let mut cursor_removed = false;
        self.journal.live.retain(|stage| {
            let keep = !indices.contains(&index);
            index += 1;
            if !keep && cursor == Some((stage.device, stage.inode)) {
                cursor_removed = true;
            }
            keep
        });
        if cursor_removed {
            self.journal.cursor = None;
        }
        true
    }

    fn remove_missing_preserved_stages(&mut self) -> bool {
        let cursor = self.journal.cursor.as_ref().map(|value| (value.device, value.inode));
        let mut changed = false;
        let mut cursor_removed = false;
        self.journal.live.retain(|stage| {
            if !stage.preserved {
                return true;
            }
            let path = self.root_path.join(&stage.relative_path);
            let missing = matches!(
                fs::symlink_metadata(path),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound
            );
            if missing {
                changed = true;
                cursor_removed |= cursor == Some((stage.device, stage.inode));
            }
            !missing
        });
        if cursor_removed {
            self.journal.cursor = None;
        }
        changed
    }

    fn migrate_candidate(
        &mut self,
        candidate: &StageCandidate,
        budget: &mut CleanupBudget,
        more_pending: bool,
    ) -> CleanupJournalOutcome {
        let Some(total) = self.journal.reserved.len().checked_add(self.journal.live.len()) else {
            return CleanupJournalOutcome::Cap;
        };
        if total >= MAX_STAGE_TRANSACTIONS {
            return CleanupJournalOutcome::Cap;
        }
        if budget.consume().is_err() {
            return CleanupJournalOutcome::Budget;
        }
        if let Some(reservation) =
            self.journal.reserved.iter().position(|kind| *kind == candidate.record.kind)
        {
            self.journal.reserved.remove(reservation);
        }
        self.journal.live.push(candidate.record.clone());
        match self.publish() {
            Ok(()) if more_pending => CleanupJournalOutcome::Budget,
            Ok(()) => CleanupJournalOutcome::Retained,
            Err(outcome) => outcome,
        }
    }

    fn finish_stage(&mut self, index: usize, budget: &mut CleanupBudget) -> CleanupJournalOutcome {
        let Some(stage) = self.journal.live.get(index).cloned() else {
            return CleanupJournalOutcome::Conflict;
        };
        if stage.preserved {
            return match self.attest_stage(&stage, budget) {
                Ok(true) => CleanupJournalOutcome::Preserved,
                Ok(false) => {
                    self.journal.live.remove(index);
                    self.journal.cursor = None;
                    match self.publish() {
                        Ok(()) => CleanupJournalOutcome::Disposed,
                        Err(outcome) => outcome,
                    }
                }
                Err(outcome) => outcome,
            };
        }
        self.journal.cursor = Some(CleanupCursor { device: stage.device, inode: stage.inode });
        if let Err(outcome) = self.publish() {
            return outcome;
        }
        let path = self.root_path.join(&stage.relative_path);
        match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                if !metadata_matches_stage(&metadata, &stage) {
                    return CleanupJournalOutcome::Conflict;
                }
                if let Err(outcome) = validate_stage_contents(&path, &stage, budget) {
                    return outcome;
                }
                return CleanupJournalOutcome::Retained;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return CleanupJournalOutcome::Retained,
        }
        self.journal.live.remove(index);
        self.journal.cursor = None;
        match self.publish() {
            Ok(()) => CleanupJournalOutcome::Disposed,
            Err(outcome) => outcome,
        }
    }

    fn cleanup_temporary_files(
        &self,
        budget: &mut CleanupBudget,
    ) -> Result<(), CleanupJournalOutcome> {
        #[cfg(test)]
        run_journal_io_hook(JournalIoFailurePoint::CleanupScan);

        let mut temporaries = Vec::new();
        for entry in Dir::read_from(&self.root_fd).map_err(|_| CleanupJournalOutcome::Unknown)? {
            budget.check_time()?;
            let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
            let name = entry.file_name().to_str().map_err(|_| CleanupJournalOutcome::Unknown)?;
            if name.starts_with(LOCK_TEMP_PREFIX) || name.starts_with(JOURNAL_TEMP_PREFIX) {
                if !valid_protocol_temp_name(name) {
                    return Err(CleanupJournalOutcome::Unknown);
                }
                temporaries.push(name.to_owned());
            }
        }
        if temporaries.len() > MAX_BOOTSTRAP_TEMPS {
            return Err(CleanupJournalOutcome::Budget);
        }
        if let Some(name) = temporaries.into_iter().next() {
            budget.consume()?;
            let stat = statat(&self.root_fd, name.as_str(), AtFlags::SYMLINK_NOFOLLOW)
                .map_err(|_| CleanupJournalOutcome::Unknown)?;
            if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
                || stat.st_uid != self.root_identity.uid
                || stat.st_nlink != 1
            {
                return Err(CleanupJournalOutcome::Unknown);
            }
            #[cfg(test)]
            run_journal_io_hook(JournalIoFailurePoint::TemporaryCleanupAfterCheck);
            self.validate_authority()?;
            // POSIX cannot unlink by inode. Keep the mutable name for manual
            // recovery instead of deleting a replacement after this check.
            return Err(CleanupJournalOutcome::Retained);
        }
        self.validate_authority()
    }

    fn scan_candidates(
        &self,
        budget: &CleanupBudget,
    ) -> Result<Vec<StageCandidate>, CleanupJournalOutcome> {
        self.attest_preserved_stages(budget)?;
        let mut candidates = Vec::new();
        let preserved_paths = self
            .journal
            .live
            .iter()
            .filter(|stage| stage.preserved)
            .map(|stage| stage.relative_path.as_str())
            .collect::<HashSet<_>>();
        for entry in fs::read_dir(&self.root_path).map_err(|_| CleanupJournalOutcome::Unknown)? {
            budget.check_time()?;
            let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else {
                return Err(CleanupJournalOutcome::Unknown);
            };
            if protocol_root_entry(name) {
                continue;
            }
            if is_preserved_path(&self.root_path, &entry.path(), &preserved_paths) {
                continue;
            }
            if self.cursor_root {
                if name.starts_with(REMOVE_PREFIX) {
                    let Some(CleanupStageKind::Remove) = root_stage_kind(name)? else {
                        return Err(CleanupJournalOutcome::Unknown);
                    };
                    let mut candidate =
                        stage_candidate(&self.root_path, &entry.path(), CleanupStageKind::Remove)?;
                    // An incomplete relocation keeps its reservation and blocks allocation.
                    validate_stage_contents(&candidate.path, &candidate.record, budget).map_err(
                        |outcome| {
                            if outcome == CleanupJournalOutcome::Retained {
                                CleanupJournalOutcome::Unknown
                            } else {
                                outcome
                            }
                        },
                    )?;
                    candidate.record.preserved = true;
                    candidates.push(candidate);
                }
                continue;
            }
            if let Some(kind) = root_stage_kind(name)? {
                let candidate = stage_candidate(&self.root_path, &entry.path(), kind)?;
                admit_candidate(candidate.clone(), budget, &mut candidates)?;
                if kind == CleanupStageKind::Ownerless {
                    scan_ownerless_nested_removals(
                        &self.root_path,
                        &candidate.path,
                        budget,
                        &mut candidates,
                        &preserved_paths,
                    )?;
                }
                continue;
            }
            if name.starts_with(RUNTIME_PREFIX)
                && entry.file_type().map_err(|_| CleanupJournalOutcome::Unknown)?.is_dir()
            {
                scan_nested_stages(
                    &self.root_path,
                    &entry.path(),
                    budget,
                    &mut candidates,
                    0,
                    name.starts_with(QUARANTINE_PREFIX),
                    &preserved_paths,
                )?;
            }
        }
        let mut identities = HashSet::new();
        let mut paths = HashSet::new();
        for candidate in &candidates {
            if !identities.insert((candidate.record.device, candidate.record.inode))
                || !paths.insert(candidate.record.relative_path.clone())
            {
                return Err(CleanupJournalOutcome::Conflict);
            }
        }
        Ok(candidates)
    }
}
pub(super) fn scan_nested_stages(
    root: &Path,
    directory: &Path,
    budget: &CleanupBudget,
    candidates: &mut Vec<StageCandidate>,
    depth: usize,
    quarantine: bool,
    preserved_paths: &HashSet<&str>,
) -> Result<(), CleanupJournalOutcome> {
    if depth > 64 {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let metadata = fs::symlink_metadata(directory).map_err(|_| CleanupJournalOutcome::Unknown)?;
    if !metadata.is_dir() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    for entry in fs::read_dir(directory).map_err(|_| CleanupJournalOutcome::Unknown)? {
        budget.check_time()?;
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        if is_preserved_path(root, &entry.path(), preserved_paths) {
            continue;
        }
        if let Some(kind) = nested_stage_kind(name, quarantine && depth == 0)? {
            admit_candidate(stage_candidate(root, &entry.path(), kind)?, budget, candidates)?;
        } else if name.starts_with(TRASH_RECEIPT_STAGE_PREFIX) {
            if !quarantine || depth != 0 || !valid_trash_stage_name(name) {
                return Err(CleanupJournalOutcome::Unknown);
            }
            admit_candidate(
                stage_candidate(root, &entry.path(), CleanupStageKind::TrashReceipt)?,
                budget,
                candidates,
            )?;
        } else {
            let entry_metadata =
                fs::symlink_metadata(entry.path()).map_err(|_| CleanupJournalOutcome::Unknown)?;
            if depth == 0 && entry_metadata.is_dir() && matches!(name, "payload" | ".sytui-trash") {
                scan_nested_stages(
                    root,
                    &entry.path(),
                    budget,
                    candidates,
                    depth + 1,
                    quarantine,
                    preserved_paths,
                )?;
            }
        }
    }
    Ok(())
}

pub(super) fn scan_ownerless_nested_removals(
    root: &Path,
    ownerless: &Path,
    budget: &CleanupBudget,
    candidates: &mut Vec<StageCandidate>,
    preserved_paths: &HashSet<&str>,
) -> Result<(), CleanupJournalOutcome> {
    for entry in fs::read_dir(ownerless).map_err(|_| CleanupJournalOutcome::Unknown)? {
        budget.check_time()?;
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        if entry.file_name() == "directory"
            || is_preserved_path(root, &entry.path(), preserved_paths)
        {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        if nested_stage_kind(name, false)? != Some(CleanupStageKind::Remove) {
            return Err(CleanupJournalOutcome::Unknown);
        }
        admit_candidate(
            stage_candidate(root, &entry.path(), CleanupStageKind::Remove)?,
            budget,
            candidates,
        )?;
    }
    let directory = ownerless.join("directory");
    let metadata = match fs::symlink_metadata(&directory) {
        Ok(metadata) if metadata.is_dir() => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Ok(_) | Err(_) => return Err(CleanupJournalOutcome::Unknown),
    };
    if metadata.uid() != geteuid().as_raw() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    for entry in fs::read_dir(&directory).map_err(|_| CleanupJournalOutcome::Unknown)? {
        budget.check_time()?;
        let entry = entry.map_err(|_| CleanupJournalOutcome::Unknown)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        if is_preserved_path(root, &entry.path(), preserved_paths) {
            continue;
        }
        let Some(kind) = nested_stage_kind(name, false)? else {
            return Err(CleanupJournalOutcome::Unknown);
        };
        if kind != CleanupStageKind::Remove {
            return Err(CleanupJournalOutcome::Unknown);
        }
        admit_candidate(stage_candidate(root, &entry.path(), kind)?, budget, candidates)?;
    }
    Ok(())
}

fn is_preserved_path(root: &Path, path: &Path, preserved_paths: &HashSet<&str>) -> bool {
    path.strip_prefix(root)
        .ok()
        .and_then(Path::to_str)
        .is_some_and(|relative_path| preserved_paths.contains(relative_path))
}

pub(super) fn stage_candidate(
    root: &Path,
    path: &Path,
    kind: CleanupStageKind,
) -> Result<StageCandidate, CleanupJournalOutcome> {
    let metadata = fs::symlink_metadata(path).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let directory = metadata.file_type().is_dir();
    if !directory && !metadata.file_type().is_file() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    if metadata.uid() != geteuid().as_raw() {
        return Err(CleanupJournalOutcome::Unknown);
    }
    let relative = path.strip_prefix(root).map_err(|_| CleanupJournalOutcome::Unknown)?;
    let relative_path = relative.to_str().ok_or(CleanupJournalOutcome::Unknown)?.to_owned();
    if !valid_relative_stage_path(&relative_path, kind) {
        return Err(CleanupJournalOutcome::Unknown);
    }
    Ok(StageCandidate {
        path: path.to_path_buf(),
        record: LiveStage {
            kind,
            relative_path,
            device: metadata.dev(),
            inode: metadata.ino(),
            directory,
            preserved: false,
        },
    })
}

pub(super) fn admit_candidate(
    candidate: StageCandidate,
    budget: &CleanupBudget,
    candidates: &mut Vec<StageCandidate>,
) -> Result<(), CleanupJournalOutcome> {
    match validate_stage_contents(&candidate.path, &candidate.record, budget) {
        Ok(()) => candidates.push(candidate),
        Err(CleanupJournalOutcome::Retained) => {}
        Err(outcome) => return Err(outcome),
    }
    Ok(())
}
