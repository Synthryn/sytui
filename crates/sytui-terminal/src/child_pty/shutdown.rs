use std::io;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};
use std::thread::{self, JoinHandle};

#[cfg(test)]
use super::CLEANUP_TASK_SPAWN_FAILURES_REMAINING;
use super::io::ChildPtyProcess;
use super::lifecycle::ChildPty;
use super::validation::{ChildPtyError, ChildPtyState, ChildPtyStopReason};
use super::{CHILD_PTY_CLEANUP_CHECKS, CHILD_PTY_POLL_INTERVAL};

pub(super) const MAX_PENDING_CONSTRUCTION_CLEANUP: usize = 8;
static PENDING_CONSTRUCTION_CLEANUP: OnceLock<Mutex<ConstructionRegistry>> = OnceLock::new();

enum PendingConstructionCleanup {
    // A constructor owns one slot before spawning any child resources.
    Reserved,
    Task(JoinHandle<()>),
    // Keep the process slot when a reaper thread cannot be started; pruning
    // retries the kill/reaper handoff before admitting another construction.
    Process(ConstructionProcessSlot),
    Reaping,
}

type ConstructionProcessSlot = Arc<Mutex<Option<Box<dyn ChildPtyProcess>>>>;

struct ConstructionRegistry {
    next_id: u64,
    entries: Vec<(u64, PendingConstructionCleanup)>,
}

pub(super) struct ConstructionPermit {
    slot_id: Option<u64>,
}

impl Drop for ConstructionPermit {
    fn drop(&mut self) {
        let Some(slot_id) = self.slot_id.take() else {
            return;
        };
        let Some(pending) = PENDING_CONSTRUCTION_CLEANUP.get() else {
            return;
        };
        let mut pending = match pending.lock() {
            Ok(pending) => pending,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(index) = pending.entries.iter().position(|(id, cleanup)| {
            *id == slot_id && matches!(cleanup, PendingConstructionCleanup::Reserved)
        }) {
            pending.entries.remove(index);
        }
    }
}
fn spawn_construction_cleanup_task<F>(task: F) -> io::Result<JoinHandle<()>>
where
    F: FnOnce() + Send + 'static,
{
    #[cfg(test)]
    if CLEANUP_TASK_SPAWN_FAILURES_REMAINING.with(|remaining| {
        let count = remaining.get();
        if count == 0 {
            false
        } else {
            remaining.set(count - 1);
            count == 1
        }
    }) {
        return Err(io::Error::from(io::ErrorKind::WouldBlock));
    }
    thread::Builder::new().name("sytui-child-pty-construction-cleanup".into()).spawn(task)
}

fn construction_registry() -> &'static Mutex<ConstructionRegistry> {
    PENDING_CONSTRUCTION_CLEANUP
        .get_or_init(|| Mutex::new(ConstructionRegistry { next_id: 1, entries: Vec::new() }))
}

fn next_construction_slot_id(registry: &mut ConstructionRegistry) -> u64 {
    let mut candidate = registry.next_id.max(1);
    loop {
        let used = registry.entries.iter().any(|(id, _)| *id == candidate);
        let next = candidate.wrapping_add(1);
        registry.next_id = if next == 0 { 1 } else { next };
        if !used {
            return candidate;
        }
        candidate = registry.next_id;
    }
}

fn take_finished_construction_task() -> Option<JoinHandle<()>> {
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    let index = registry.entries.iter().position(|(_, cleanup)| {
        matches!(cleanup, PendingConstructionCleanup::Task(task) if task.is_finished())
    })?;
    match registry.entries.remove(index).1 {
        PendingConstructionCleanup::Task(task) => Some(task),
        _ => None,
    }
}

fn take_process_for_reaping() -> Option<(u64, ConstructionProcessSlot)> {
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    let index = registry
        .entries
        .iter()
        .position(|(_, cleanup)| matches!(cleanup, PendingConstructionCleanup::Process(_)))?;
    let slot_id = registry.entries[index].0;
    let cleanup = &mut registry.entries[index].1;
    let cleanup = std::mem::replace(cleanup, PendingConstructionCleanup::Reserved);
    let PendingConstructionCleanup::Process(process_slot) = cleanup else {
        return None;
    };
    registry.entries[index].1 = PendingConstructionCleanup::Reaping;
    Some((slot_id, process_slot))
}

pub(super) fn finish_process_reaping(
    slot_id: u64,
    task: Result<JoinHandle<()>, ConstructionProcessSlot>,
) {
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    let Some((_, cleanup)) = registry.entries.iter_mut().find(|(id, _)| *id == slot_id) else {
        return;
    };
    *cleanup = match task {
        Ok(task) => PendingConstructionCleanup::Task(task),
        Err(process_slot) => PendingConstructionCleanup::Process(process_slot),
    };
}

pub(super) fn prune_pending_construction_cleanup() {
    for _ in 0..MAX_PENDING_CONSTRUCTION_CLEANUP {
        if let Some(task) = take_finished_construction_task() {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "teardown join; a worker panic has no caller left to report to"
            )]
            let _ = task.join();
            continue;
        }
        let Some((slot_id, process_slot)) = take_process_for_reaping() else {
            break;
        };
        let killer = match process_slot.lock() {
            Ok(slot) => slot.as_ref().map(|process| process.killer()),
            Err(poisoned) => poisoned.into_inner().as_ref().map(|process| process.killer()),
        };
        if let Some(killer) = killer {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = killer.kill();
        }
        let task = spawn_process_cleanup_task(Arc::clone(&process_slot));
        let retry = task.is_err();
        finish_process_reaping(slot_id, task);
        if retry {
            break;
        }
    }
}

#[cfg(test)]
pub(super) fn pending_construction_cleanup_len() -> usize {
    let registry = construction_registry();
    let pending = match registry.lock() {
        Ok(pending) => pending,
        Err(poisoned) => poisoned.into_inner(),
    };
    pending.entries.len()
}

pub(super) fn acquire_construction_permit() -> Result<ConstructionPermit, ChildPtyError> {
    prune_pending_construction_cleanup();
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    if registry.entries.len() >= MAX_PENDING_CONSTRUCTION_CLEANUP {
        return Err(ChildPtyError::Cleanup("construction-cleanup-capacity"));
    }
    let slot_id = next_construction_slot_id(&mut registry);
    registry.entries.push((slot_id, PendingConstructionCleanup::Reserved));
    Ok(ConstructionPermit { slot_id: Some(slot_id) })
}

fn remember_construction_cleanup(
    permit: &mut ConstructionPermit,
    cleanup: PendingConstructionCleanup,
) {
    let Some(slot_id) = permit.slot_id.take() else {
        debug_assert!(false, "construction cleanup slot already consumed");
        return;
    };
    let registry = construction_registry();
    let mut registry = match registry.lock() {
        Ok(registry) => registry,
        Err(poisoned) => poisoned.into_inner(),
    };
    if let Some((_, slot)) = registry.entries.iter_mut().find(|(id, _)| *id == slot_id) {
        debug_assert!(matches!(slot, PendingConstructionCleanup::Reserved));
        *slot = cleanup;
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn finish_construction_cleanup(
    task: JoinHandle<()>,
    operation: &'static str,
    permit: &mut ConstructionPermit,
) -> Result<(), ChildPtyError> {
    for _ in 0..CHILD_PTY_CLEANUP_CHECKS {
        if task.is_finished() {
            break;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    if !task.is_finished() {
        remember_construction_cleanup(permit, PendingConstructionCleanup::Task(task));
        return Err(ChildPtyError::Cleanup(operation));
    }
    task.join().map_err(|_| ChildPtyError::Cleanup(operation))
}

fn spawn_process_cleanup_task(
    process_slot: ConstructionProcessSlot,
) -> Result<JoinHandle<()>, ConstructionProcessSlot> {
    let cleanup_slot = Arc::clone(&process_slot);
    let task = spawn_construction_cleanup_task(move || {
        let process = match cleanup_slot.lock() {
            Ok(mut slot) => slot.take(),
            Err(poisoned) => poisoned.into_inner().take(),
        };
        if let Some(mut process) = process {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = process.wait();
        }
    });
    match task {
        Ok(task) => Ok(task),
        Err(_) => Err(process_slot),
    }
}

pub(super) fn spawn_process_cleanup(
    process: Box<dyn ChildPtyProcess>,
    operation: &'static str,
    permit: &mut ConstructionPermit,
) -> Result<(), ChildPtyError> {
    let process_slot = Arc::new(Mutex::new(Some(process)));
    let task = match spawn_process_cleanup_task(Arc::clone(&process_slot)) {
        Ok(task) => task,
        Err(process_slot) => {
            remember_construction_cleanup(
                permit,
                PendingConstructionCleanup::Process(process_slot),
            );
            return Err(ChildPtyError::Cleanup(operation));
        }
    };
    finish_construction_cleanup(task, operation, permit)
}
impl ChildPty {
    pub(super) fn cleanup_pending(&self) -> bool {
        self.receiver.is_some()
            || self.reader_task.is_some()
            || self.reader_control.is_some()
            || self.waiter_task.is_some()
            || self.writer.is_some()
            || self.resizer.is_some()
            || self.killer.is_some()
    }

    pub(super) fn finish_pending_cleanup(&mut self) -> Result<(), ChildPtyError> {
        let mut cleanup_error = None;
        if let Some(task) = self.reader_task.take() {
            if task.is_finished() {
                self.reader_wake = None;
                self.reader_active.store(false, Ordering::Release);
                if task.join().is_err() {
                    let error = ChildPtyError::Cleanup("reader-task");
                    self.error.get_or_insert(error);
                    cleanup_error = Some(error);
                }
                self.reader_control = None;
            } else {
                self.reader_task = Some(task);
            }
        } else {
            self.reader_wake = None;
            self.reader_control = None;
            self.reader_active.store(false, Ordering::Release);
        }
        if let Some(task) = self.waiter_task.take() {
            if !task.is_finished() {
                self.waiter_task = Some(task);
            } else if task.join().is_err() {
                let error = ChildPtyError::Cleanup("waiter-task");
                self.error.get_or_insert(error);
                cleanup_error.get_or_insert(error);
            } else {
                self.killer = None;
                self.child_active.store(false, Ordering::Release);
                if self.exit.is_none() {
                    {
                        let mut slot = self
                            .exit_slot
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        self.exit = slot.take();
                    }
                }
            }
        } else {
            self.killer = None;
            self.child_active.store(false, Ordering::Release);
        }
        cleanup_error.map_or(Ok(()), Err)
    }
}

impl ChildPty {
    pub(super) fn terminate_resources(&mut self, kill: bool) -> Result<(), ChildPtyError> {
        self.cancelled.store(true, Ordering::Release);
        let reader_wake = self.reader_wake.take();
        if let Some(reader_wake) = reader_wake.as_ref() {
            reader_wake.unpark();
        }
        self.writer = None;
        self.resizer = None;
        self.input_pending.clear();
        self.input_backpressured = false;
        self.input_poisoned = true;
        self.receiver = None;
        self.backpressured.store(false, Ordering::Release);
        self.buffered_output_bytes.store(0, Ordering::Release);
        let mut cleanup_error = None;
        let mut kill_failed = false;
        if let Some(reader_control) = self.reader_control.as_ref() {
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| reader_control.interrupt()))
                .is_err()
            {
                let failure = ChildPtyError::Cleanup("reader-control");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            }
        }
        if kill {
            if let Some(killer) = self.killer.as_ref() {
                if let Err(error) = killer.kill() {
                    if error.kind() != io::ErrorKind::NotFound {
                        kill_failed = true;
                        let failure = ChildPtyError::Kill(error.kind());
                        self.error.get_or_insert(failure);
                        cleanup_error = Some(failure);
                    }
                }
            }
        }
        if let Some(task) = self.reader_task.take() {
            for _ in 0..CHILD_PTY_CLEANUP_CHECKS {
                if task.is_finished() {
                    break;
                }
                thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
            }
            if !task.is_finished() {
                self.reader_task = Some(task);
                self.reader_wake = reader_wake;
                let failure = ChildPtyError::Cleanup("reader-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            } else if task.join().is_err() {
                let failure = ChildPtyError::Cleanup("reader-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            } else {
                self.reader_control = None;
            }
        } else {
            self.reader_control = None;
        }
        if let Some(task) = self.waiter_task.take() {
            if kill_failed {
                for _ in 0..CHILD_PTY_CLEANUP_CHECKS {
                    if task.is_finished() {
                        break;
                    }
                    thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
                }
            }
            if kill_failed && !task.is_finished() {
                self.waiter_task = Some(task);
            } else if task.join().is_err() {
                let failure = ChildPtyError::Cleanup("waiter-task");
                self.error.get_or_insert(failure);
                cleanup_error = Some(failure);
            }
        }
        if self.waiter_task.is_none() {
            self.killer = None;
        }
        if self.exit.is_none() && self.waiter_task.is_none() {
            {
                let mut slot =
                    self.exit_slot.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                self.exit = slot.take();
            }
        }
        if self.reader_task.is_none() {
            self.reader_active.store(false, Ordering::Release);
        }
        if self.waiter_task.is_none() {
            self.child_active.store(false, Ordering::Release);
        }
        if let Some(error) = cleanup_error { Err(error) } else { Ok(()) }
    }
}

impl Drop for ChildPty {
    fn drop(&mut self) {
        if self.cleanup_pending() {
            self.stop_reason.get_or_insert(ChildPtyStopReason::Shutdown);
            self.state = ChildPtyState::Stopping;
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.terminate_resources(true);
            self.state = ChildPtyState::Closed;
        }
    }
}

/// Alias naming the child PTY owner as a session.
pub type ChildPtySession = ChildPty;
