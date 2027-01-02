use std::sync::{Arc, Mutex};

use sytui_engine::{Engine, EngineError, EngineResult, RichStyleBudget};

use super::super::types::SessionState;
use super::runtime::WorkerRuntime;
use crate::{BindingError, BindingErrorKind, BindingResult};

/// Declared before pending/candidate/frame locals so their storage drops first.
pub(super) struct RichExecutionBudget {
    state: Arc<Mutex<SessionState>>,
    queued: usize,
    execution: usize,
}

impl RichExecutionBudget {
    pub(super) fn new(state: &Arc<Mutex<SessionState>>, queued: usize) -> Self {
        Self { state: Arc::clone(state), queued, execution: 0 }
    }

    pub(super) fn prepare_candidate(
        &self,
        state: &SessionState,
        candidate: &Engine,
    ) -> BindingResult<RichCandidateCharge> {
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        let bytes = candidate
            .rich_style_resident_bytes()
            .map_err(|error| BindingError::internal(error.to_string()))?;
        let execution = self.execution.checked_sub(bytes).ok_or_else(|| {
            BindingError::internal("native candidate rich ownership was not reserved")
        })?;
        let state_execution = state.rich_execution_bytes.checked_sub(bytes).ok_or_else(|| {
            BindingError::internal("native rich execution ownership was inconsistent")
        })?;
        Ok(RichCandidateCharge { bytes, execution, state_execution })
    }

    /// The worker is the sole execution-ledger writer. Preparation precedes
    /// terminal output. Gives back the engines it replaces, whose charges end here: the caller
    /// frees them next, once it has released the session, as that takes as long as the page is.
    pub(super) fn retain_candidate(
        &mut self,
        state: &mut SessionState,
        runtime: &mut WorkerRuntime,
        candidate: Engine,
        RichCandidateCharge { bytes, execution, state_execution }: RichCandidateCharge,
        discarded: bool,
    ) -> ReplacedEngines {
        let replaced = if discarded {
            state.rich_discarded_bytes = bytes;
            ReplacedEngines {
                _presented: None,
                _pending: runtime.pending_engine.replace(candidate),
            }
        } else {
            state.rich_presented_bytes = bytes;
            state.rich_discarded_bytes = 0;
            ReplacedEngines {
                _presented: Some(std::mem::replace(&mut runtime.engine, candidate)),
                _pending: runtime.pending_engine.take(),
            }
        };
        self.execution = execution;
        state.rich_execution_bytes = state_execution;
        replaced
    }
}

/// Kept only to be dropped outside the session's lock.
#[must_use = "dropped at once, the engines are freed while the session is held"]
pub(super) struct ReplacedEngines {
    _presented: Option<Engine>,
    _pending: Option<Engine>,
}

pub(super) struct RichCandidateCharge {
    bytes: usize,
    execution: usize,
    state_execution: usize,
}

impl RichStyleBudget for RichExecutionBudget {
    fn reserve(&mut self, additional: usize) -> EngineResult<()> {
        let execution = self
            .execution
            .checked_add(additional)
            .ok_or_else(|| EngineError::internal("native rich execution reservation overflowed"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| EngineError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(EngineError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available().map_err(|error| engine_error(&error))?;
        state.reserve_rich_execution(additional).map_err(|error| engine_error(&error))?;
        self.execution = execution;
        Ok(())
    }

    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()> {
        let execution = self.execution.checked_sub(bytes).ok_or_else(|| {
            EngineError::internal("native rich execution reservation underflowed")
        })?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| EngineError::internal("native session state lock is poisoned"))?;
        state.release_rich_execution(bytes).map_err(|error| engine_error(&error))?;
        self.execution = execution;
        Ok(())
    }
}

impl Drop for RichExecutionBudget {
    fn drop(&mut self) {
        // Cleanup retains poisoned state as failed; it does not reopen admission.
        let mut state = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Err(error) = state.release_rich_execution(self.execution) {
            state.worker_failure.get_or_insert(error);
        }
        if let Err(error) = state.release_rich_queued(self.queued) {
            state.worker_failure.get_or_insert(error);
        }
    }
}

fn engine_error(error: &BindingError) -> EngineError {
    match error.kind() {
        BindingErrorKind::Internal => EngineError::internal(error.message()),
        BindingErrorKind::InvalidState | BindingErrorKind::StaleGeneration => {
            EngineError::invalid_state(error.message())
        }
        _ => EngineError::invalid_input(error.message()),
    }
}
