//! Lifecycle and wake coordination for one native session.

use std::collections::VecDeque;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};

use napi::{
    Status,
    bindgen_prelude::Function,
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;
use sytui_engine::{
    AnsiCapabilities, AnsiColorDepth, Engine, FramePipelineOptions, HitRegion, InteractionRect,
    LayoutViewport, PointerEvents, ScrollOffset, VisualLayer,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, EventBatch, HostHandle, MAX_PENDING_COMMITS, Mutation,
    MutationBatch, NodeGeneration, NodeId, SemanticEvent as ProtocolSemanticEvent, SessionId,
};
use sytui_terminal::{InputParser, MAX_INPUT_BUFFER_BYTES, TerminalEventAssembler, TerminalSize};

use crate::terminal::{DEFAULT_COLUMNS, DEFAULT_OUTPUT_BYTES, DEFAULT_ROWS, NativeTerminal};
use crate::{
    BindingError, BindingResult, CommitAck, NativeAppliedCommit, NativeCommitContext, NativeEvent,
    NativeGeometryHitRegion, NativeGeometryTarget, NativeInputAdmission, NativeInteractionGeometry,
    NativeResizeAck, TargetBinding,
};

const DEFAULT_EVENT_LIMIT: usize = MAX_PENDING_COMMITS as usize;
const MAX_TARGET_BINDINGS: usize = 65_536;

pub(super) enum WakeHandlerInner {
    Native(ThreadsafeFunction<(), (), (), Status>),
    #[cfg(test)]
    Test(Arc<AtomicU64>),
}

pub(super) type WakeHandler = Arc<WakeHandlerInner>;

#[cfg(test)]
pub(super) struct WakeDispatchHook {
    pub(super) armed: AtomicBool,
    pub(super) entered: Arc<std::sync::Barrier>,
    pub(super) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl WakeDispatchHook {
    fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SemanticEvent {
    pub(super) transaction: u64,
    pub(super) node_count: usize,
}

#[derive(Debug, Clone)]
pub(super) struct CommitContext {
    pub(super) session_generation: u64,
    pub(super) scene_revision: u64,
    pub(super) root_epoch: u64,
    pub(super) columns: u16,
    pub(super) rows: u16,
    pub(super) target_bindings: Vec<TargetBinding>,
}

/// Dimensions captured when a commit is admitted. The native layout and
/// frame encoder must consume this same immutable snapshot even if a resize
/// is admitted before the deferred commit is drained.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ViewportSnapshot {
    columns: u16,
    rows: u16,
}

impl ViewportSnapshot {
    fn layout(self) -> LayoutViewport {
        LayoutViewport { columns: u32::from(self.columns), rows: u32::from(self.rows) }
    }
}

impl Default for CommitContext {
    fn default() -> Self {
        Self {
            session_generation: 1,
            scene_revision: 0,
            root_epoch: 0,
            columns: DEFAULT_COLUMNS,
            rows: DEFAULT_ROWS,
            target_bindings: Vec::new(),
        }
    }
}

impl CommitContext {
    const fn viewport(&self) -> ViewportSnapshot {
        ViewportSnapshot { columns: self.columns, rows: self.rows }
    }

    fn from_napi(context: NativeCommitContext) -> BindingResult<Self> {
        let parse = |value: String, label: &str| {
            value.parse::<u64>().map_err(|_| {
                BindingError::invalid_input(format!("{label} must be an unsigned 64-bit integer"))
            })
        };
        let columns = u16::try_from(context.columns)
            .map_err(|_| BindingError::invalid_input("commit context columns are out of range"))?;
        let rows = u16::try_from(context.rows)
            .map_err(|_| BindingError::invalid_input("commit context rows are out of range"))?;
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("commit context dimensions must be non-zero"));
        }
        let target_bindings = context.target_bindings.unwrap_or_default();
        if target_bindings.len() > MAX_TARGET_BINDINGS {
            return Err(BindingError::invalid_input(
                "commit context target bindings exceed the bounded target limit",
            ));
        }
        let mut public_nodes = std::collections::BTreeSet::new();
        let mut native_nodes = std::collections::BTreeSet::new();
        let target_bindings = target_bindings
            .into_iter()
            .map(|binding| {
                let public_node =
                    parse_binding_id(&binding.public_node, "public target node", true)?;
                let native_node =
                    parse_binding_id(&binding.native_node, "native target node", false)?;
                let generation = parse_binding_id(&binding.generation, "target generation", false)?;
                if !public_nodes.insert(public_node) {
                    return Err(BindingError::invalid_input(
                        "commit context target bindings contain duplicate public nodes",
                    ));
                }
                if !native_nodes.insert(native_node) {
                    return Err(BindingError::invalid_input(
                        "commit context target bindings contain duplicate native nodes",
                    ));
                }
                Ok(TargetBinding { public_node, native_node, generation })
            })
            .collect::<BindingResult<Vec<_>>>()?;
        Ok(Self {
            session_generation: parse(
                context.session_generation,
                "commit context session generation",
            )?,
            scene_revision: parse(context.scene_revision, "commit context scene revision")?,
            root_epoch: parse(context.root_epoch, "commit context root epoch")?,
            columns,
            rows,
            target_bindings,
        })
    }

    fn applied(
        self,
        transaction: u64,
        geometry: &NativeInteractionGeometry,
    ) -> BindingResult<NativeAppliedCommit> {
        if !geometry.witness_matches(
            transaction,
            self.session_generation,
            self.scene_revision,
            self.root_epoch,
            self.columns,
            self.rows,
        ) {
            return Err(BindingError::internal(
                "native geometry witness does not match the applied commit",
            ));
        }
        Ok(NativeAppliedCommit {
            transaction: transaction.to_string(),
            session_generation: self.session_generation.to_string(),
            scene_revision: self.scene_revision.to_string(),
            root_epoch: self.root_epoch.to_string(),
            columns: u32::from(self.columns),
            rows: u32::from(self.rows),
            geometry: geometry.bind_targets(&self.target_bindings)?,
        })
    }
}

fn parse_binding_id(value: &str, label: &str, allow_zero: bool) -> BindingResult<u64> {
    if !value.chars().all(|character| character.is_ascii_digit())
        || (value.len() > 1 && value.starts_with('0'))
    {
        return Err(BindingError::invalid_input(format!(
            "{label} must be a canonical unsigned 64-bit integer"
        )));
    }
    let parsed = value
        .parse::<u64>()
        .map_err(|_| BindingError::invalid_input(format!("{label} is out of range")))?;
    if !allow_zero && parsed == 0 {
        return Err(BindingError::invalid_input(format!("{label} must be non-zero")));
    }
    Ok(parsed)
}

#[derive(Debug, Clone)]
struct PendingCommit {
    batch: MutationBatch,
    context: CommitContext,
    viewport: ViewportSnapshot,
}

#[derive(Debug, Clone)]
struct PendingInput {
    event: ProtocolSemanticEvent,
    admission_id: u64,
    transaction: u64,
    context: CommitContext,
}

#[derive(Debug, Clone)]
struct AppliedCommit {
    transaction: u64,
    context: CommitContext,
    geometry: NativeInteractionGeometry,
}

#[derive(Debug)]
pub(super) struct InputDrain {
    pub(super) bytes: Vec<u8>,
    pub(super) admissions: Vec<NativeInputAdmission>,
}

#[derive(Debug)]
pub(super) struct InputFeedAck {
    pub(super) count: u32,
    pub(super) admission_id: Option<String>,
}

pub(super) struct SessionState {
    disposed: bool,
    pub(super) engine: Engine,
    pending: VecDeque<PendingCommit>,
    pending_input: VecDeque<PendingInput>,
    event_limit: usize,
    terminal: Option<NativeTerminal>,
    assembler: Option<TerminalEventAssembler>,
    input_parser: InputParser,
    frame_columns: u16,
    frame_rows: u16,
    next_input_admission: u64,
    last_frame_revision: Option<u64>,
    last_applied_commit: Option<AppliedCommit>,
}

impl Default for SessionState {
    fn default() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }
}

impl SessionState {
    fn with_event_limit(event_limit: usize) -> Self {
        let terminal =
            NativeTerminal::new(DEFAULT_COLUMNS, DEFAULT_ROWS, DEFAULT_OUTPUT_BYTES).ok();
        let assembler =
            SessionId::new(1).ok().and_then(|session| TerminalEventAssembler::new(session).ok());
        Self {
            disposed: false,
            engine: Engine::new(),
            pending: VecDeque::new(),
            pending_input: VecDeque::new(),
            event_limit: event_limit.max(1),
            terminal,
            assembler,
            input_parser: InputParser::new(),
            frame_columns: DEFAULT_COLUMNS,
            frame_rows: DEFAULT_ROWS,
            next_input_admission: 1,
            last_frame_revision: None,
            last_applied_commit: None,
        }
    }
}

impl SessionState {
    fn dispose(&mut self) -> BindingResult<()> {
        if self.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }

        if let Some(terminal) = self.terminal.as_mut() {
            terminal.close()?;
        }
        self.disposed = true;
        self.pending = VecDeque::new();
        self.pending_input = VecDeque::new();
        self.input_parser.clear();
        self.assembler = None;
        self.terminal = None;
        self.last_frame_revision = None;
        self.last_applied_commit = None;
        self.next_input_admission = 1;
        self.engine = Engine::new();
        Ok(())
    }

    fn has_pending_work(&self) -> bool {
        !self.pending.is_empty() || !self.pending_input.is_empty()
    }

    fn pending_work_len(&self) -> usize {
        self.pending.len().saturating_add(self.pending_input.len())
    }

    fn terminal(&self) -> BindingResult<&NativeTerminal> {
        self.terminal
            .as_ref()
            .ok_or_else(|| BindingError::internal("native terminal is unavailable"))
    }

    fn terminal_mut(&mut self) -> BindingResult<&mut NativeTerminal> {
        self.terminal
            .as_mut()
            .ok_or_else(|| BindingError::internal("native terminal is unavailable"))
    }

    fn assembler(&self) -> BindingResult<&TerminalEventAssembler> {
        self.assembler
            .as_ref()
            .ok_or_else(|| BindingError::internal("native event assembler is unavailable"))
    }

    fn frame_options(&self, columns: u16) -> BindingResult<FramePipelineOptions> {
        let capabilities = self.terminal()?.capabilities();
        let color_depth = match capabilities.color_depth {
            sytui_terminal::TerminalColorDepth::Monochrome => AnsiColorDepth::Monochrome,
            sytui_terminal::TerminalColorDepth::Ansi16 => AnsiColorDepth::Ansi16,
            sytui_terminal::TerminalColorDepth::Ansi256 => AnsiColorDepth::Ansi256,
            sytui_terminal::TerminalColorDepth::TrueColor => AnsiColorDepth::TrueColor,
        };
        let mut options = FramePipelineOptions::new(columns);
        options.ansi.capabilities = AnsiCapabilities {
            color_depth,
            synchronized_output: capabilities.synchronized_output,
            cursor: capabilities.cursor,
        };
        options.ansi.maximum_bytes = self.terminal()?.maximum_output()?;
        Ok(options)
    }
}

/// Opaque native session handle exposed to Node-API.
///
/// The state is intentionally private. JavaScript receives only the handle's
/// methods and cannot inspect or retain native implementation state.
#[napi]
pub struct NativeSession {
    pub(super) state: Arc<Mutex<SessionState>>,
    wake_count: Arc<AtomicU64>,
    pub(super) wake_handler: Arc<Mutex<Option<WakeHandler>>>,
    wake_dispatch: Arc<Mutex<()>>,
    wake_cleanup_complete: Arc<AtomicBool>,
    #[cfg(test)]
    wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
}

impl NativeSession {
    pub(super) fn new_handle() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }

    pub(super) fn with_event_limit(event_limit: usize) -> Self {
        Self {
            state: Arc::new(Mutex::new(SessionState::with_event_limit(event_limit))),
            wake_count: Arc::new(AtomicU64::new(0)),
            wake_handler: Arc::new(Mutex::new(None)),
            wake_dispatch: Arc::new(Mutex::new(())),
            wake_cleanup_complete: Arc::new(AtomicBool::new(false)),
            #[cfg(test)]
            wake_dispatch_hook: None,
        }
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_wake_hook(
        event_limit: usize,
        wake_dispatch_hook: Arc<WakeDispatchHook>,
    ) -> Self {
        let mut session = Self::with_event_limit(event_limit);
        session.wake_dispatch_hook = Some(wake_dispatch_hook);
        session
    }

    fn dispatch_wake_locked(&self) -> BindingResult<()> {
        #[cfg(test)]
        if let Some(wake_dispatch_hook) = self.wake_dispatch_hook.as_ref() {
            wake_dispatch_hook.wait_if_armed();
        }
        let wake_handler = {
            let handler = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler.as_ref().cloned()
        };
        if let Some(wake_handler) = wake_handler {
            match wake_handler.as_ref() {
                WakeHandlerInner::Native(wake_handler) => {
                    let _ = wake_handler.call(Ok(()), ThreadsafeFunctionCallMode::NonBlocking);
                }
                #[cfg(test)]
                WakeHandlerInner::Test(wake_count) => {
                    wake_count.fetch_add(1, Ordering::AcqRel);
                }
            }
        }
        Ok(())
    }

    pub(super) fn dispose_handle(&self) -> BindingResult<()> {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                if self.wake_cleanup_complete.load(Ordering::Acquire) {
                    return Err(BindingError::invalid_state("native session is already disposed"));
                }
            } else {
                state.dispose()?;
            }
        }
        let mut handler_slot = self
            .wake_handler
            .lock()
            .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
        if let Some(wake_handler) = handler_slot.take() {
            match abort_wake_handler(wake_handler) {
                Ok(()) => {}
                Err(WakeHandlerAbortError::StillReferenced { error, handler }) => {
                    *handler_slot = Some(handler);
                    return Err(error);
                }
                Err(WakeHandlerAbortError::Failed(error)) => return Err(error),
            }
        }
        self.wake_count.store(0, Ordering::Release);
        self.wake_cleanup_complete.store(true, Ordering::Release);
        Ok(())
    }

    pub(super) fn is_disposed_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.disposed && self.wake_cleanup_complete.load(Ordering::Acquire))
    }

    pub(super) fn commit_handle(&self, bytes: &[u8]) -> BindingResult<CommitAck> {
        let viewport = {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            ViewportSnapshot { columns: state.frame_columns, rows: state.frame_rows }
        };
        self.commit_with_context_handle(
            bytes,
            NativeCommitContext {
                session_generation: String::from("1"),
                scene_revision: String::from("0"),
                root_epoch: String::from("0"),
                columns: u32::from(viewport.columns),
                rows: u32::from(viewport.rows),
                target_bindings: None,
            },
        )
    }

    pub(super) fn commit_with_context_handle(
        &self,
        bytes: &[u8],
        context: NativeCommitContext,
    ) -> BindingResult<CommitAck> {
        let batch = MutationBatch::decode(bytes).map_err(|error| {
            BindingError::invalid_input(format!("invalid mutation batch: {error}"))
        })?;
        let context = CommitContext::from_napi(context)?;
        let transaction = batch
            .operations()
            .iter()
            .find_map(|operation| match operation {
                Mutation::Commit { transaction } => Some(transaction.get()),
                _ => None,
            })
            .ok_or_else(|| BindingError::invalid_input("mutation batch has no commit"))?;

        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let (queued, should_wake) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            if state.pending_work_len() >= state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let was_empty = !state.has_pending_work();
            let viewport = context.viewport();
            state.pending.push_back(PendingCommit { batch, context, viewport });
            (state.pending.len(), was_empty)
        };
        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }

        Ok(CommitAck {
            accepted: true,
            transaction: transaction.to_string(),
            queued: u32::try_from(queued).unwrap_or(u32::MAX),
            woke: should_wake,
        })
    }

    pub(super) fn drain_events_handle(&self, maximum: u32) -> BindingResult<Vec<NativeEvent>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("event drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let count = maximum.min(state.pending.len());
        if count == 0 {
            return Ok(Vec::new());
        }

        let selected = state.pending.iter().take(count).cloned().collect::<Vec<_>>();
        let mut candidate = state.engine.clone();
        let mut events = Vec::with_capacity(count);
        let mut frames = Vec::with_capacity(count);
        let mut output_bytes = 0usize;
        for pending in &selected {
            let applied = apply_pending_commit(&mut candidate, pending, &state);
            let (event, frame) = match applied {
                Ok(applied) => applied,
                Err(error) => {
                    if count == 1 {
                        state.pending.pop_front();
                    }
                    return Err(error);
                }
            };
            output_bytes = output_bytes.saturating_add(frame.ansi().bytes().len());
            events.push(event);
            frames.push(frame);
        }

        let terminal = state.terminal()?;
        if !terminal.can_accept_output(output_bytes)? {
            return Err(BindingError::invalid_state("native terminal output queue is full"));
        }
        let maximum_writes = output_bytes.max(1);
        let terminal = state.terminal_mut()?;
        for frame in &frames {
            terminal.write_frame(frame.ansi().bytes(), maximum_writes)?;
        }
        state.engine = candidate;
        state.pending.drain(..count);
        state.last_frame_revision = frames.last().map(sytui_engine::CommittedFrame::revision);
        if let Some(last) = selected.last() {
            let transaction = commit_transaction(&last.batch)?;
            let geometry = events
                .last()
                .and_then(|event| event.applied.as_ref())
                .map(|applied| applied.geometry.clone())
                .ok_or_else(|| BindingError::internal("applied native frame has no geometry"))?;
            state.last_applied_commit =
                Some(AppliedCommit { transaction, context: last.context.clone(), geometry });
        }
        Ok(events)
    }

    /// Admit bounded terminal bytes and turn complete records into protocol
    /// events. Parsing is performed against cloned parser/assembler state so a
    /// rejected queue admission does not consume an event sequence.
    pub(super) fn feed_input_handle(&self, bytes: &[u8]) -> BindingResult<u32> {
        self.feed_input_with_admission_handle(bytes).map(|acknowledgement| acknowledgement.count)
    }

    /// Admits terminal bytes and returns the native id assigned to the
    /// resulting event group in the same critical section as its count.
    pub(super) fn feed_input_with_admission_handle(
        &self,
        bytes: &[u8],
    ) -> BindingResult<InputFeedAck> {
        if bytes.is_empty() {
            return Ok(InputFeedAck { count: 0, admission_id: None });
        }
        if bytes.len() > MAX_INPUT_BUFFER_BYTES {
            return Err(BindingError::invalid_input(
                "terminal input exceeds the bounded record size",
            ));
        }
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let (event_count, should_wake, admission_id) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            let mut parser = state.input_parser.clone();
            let mut assembler = state.assembler()?.clone();
            let input = {
                let terminal = state.terminal_mut()?;
                terminal.feed_input(bytes)?;
                terminal.read_bytes(bytes.len())?
            };
            let events = assemble_input(&state.engine, &input, &mut parser, &mut assembler)?;
            let event_count = events.len();
            if state.pending_work_len().saturating_add(events.len()) > state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let admission_id = if events.is_empty() {
                None
            } else {
                let admission_id = state.next_input_admission;
                state.next_input_admission = admission_id.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input admission sequence exhausted")
                })?;
                Some(admission_id)
            };
            let was_empty = !state.has_pending_work();
            state.input_parser = parser;
            state.assembler = Some(assembler);
            let applied = state.last_applied_commit.clone().unwrap_or_else(|| AppliedCommit {
                transaction: 0,
                context: CommitContext::default(),
                geometry: NativeInteractionGeometry {
                    geometry_hash: String::from("0"),
                    witness: super::NativeGeometryWitness {
                        transaction: String::from("0"),
                        session_generation: String::from("1"),
                        scene_revision: String::from("0"),
                        root_epoch: String::from("0"),
                        columns: u32::from(DEFAULT_COLUMNS),
                        rows: u32::from(DEFAULT_ROWS),
                    },
                    placements: Vec::new(),
                    hit_regions: Vec::new(),
                },
            });
            if let Some(admission_id) = admission_id {
                state.pending_input.extend(events.into_iter().map(|event| PendingInput {
                    event,
                    admission_id,
                    transaction: applied.transaction,
                    context: applied.context.clone(),
                }));
            }
            (event_count, was_empty, admission_id)
        };
        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }
        let count = u32::try_from(event_count).map_err(|_| {
            BindingError::internal("native input queue length exceeds Node-API range")
        })?;
        Ok(InputFeedAck {
            count,
            admission_id: admission_id.map(|admission_id| admission_id.to_string()),
        })
    }

    pub(super) fn resize_handle(&self, columns: u32, rows: u32) -> BindingResult<NativeResizeAck> {
        let columns = u16::try_from(columns)
            .map_err(|_| BindingError::invalid_input("terminal columns are out of range"))?;
        let rows = u16::try_from(rows)
            .map_err(|_| BindingError::invalid_input("terminal rows are out of range"))?;
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("terminal dimensions must be non-zero"));
        }
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let should_wake = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            if state.pending_work_len() >= state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let mut assembler = state.assembler()?.clone();
            let event =
                assembler.resize_size(TerminalSize::new(columns, rows)).map_err(|error| {
                    BindingError::invalid_input(format!("terminal resize event failed: {error}"))
                })?;
            let sequence = match &event {
                ProtocolSemanticEvent::Resize { sequence, .. } => sequence.get(),
                _ => 0,
            };
            let was_empty = !state.has_pending_work();
            state.terminal_mut()?.resize(columns, rows)?;
            state.frame_columns = columns;
            state.frame_rows = rows;
            state.assembler = Some(assembler);
            let applied = state.last_applied_commit.clone().unwrap_or_else(|| AppliedCommit {
                transaction: 0,
                context: CommitContext::default(),
                geometry: NativeInteractionGeometry {
                    geometry_hash: String::from("0"),
                    witness: super::NativeGeometryWitness {
                        transaction: String::from("0"),
                        session_generation: String::from("1"),
                        scene_revision: String::from("0"),
                        root_epoch: String::from("0"),
                        columns: u32::from(DEFAULT_COLUMNS),
                        rows: u32::from(DEFAULT_ROWS),
                    },
                    placements: Vec::new(),
                    hit_regions: Vec::new(),
                },
            });
            let admission_id = state.next_input_admission;
            state.next_input_admission = admission_id.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input admission sequence exhausted")
            })?;
            state.pending_input.push_back(PendingInput {
                event,
                admission_id,
                transaction: applied.transaction,
                context: applied.context,
            });
            (was_empty, sequence)
        };
        if should_wake.0 {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }
        Ok(NativeResizeAck {
            columns: u32::from(columns),
            rows: u32::from(rows),
            sequence: should_wake.1.to_string(),
            woke: should_wake.0,
        })
    }

    pub(super) fn drain_input_events_handle(&self, maximum: u32) -> BindingResult<Vec<u8>> {
        Ok(self.drain_input_events_with_provenance_handle(maximum)?.bytes)
    }

    pub(super) fn drain_input_events_with_provenance_handle(
        &self,
        maximum: u32,
    ) -> BindingResult<InputDrain> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("input drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let count = maximum.min(state.pending_input.len());
        let selected = state.pending_input.iter().take(count).cloned().collect::<Vec<_>>();
        let batch = EventBatch::new(
            CURRENT_PROTOCOL_REVISION,
            selected.iter().map(|pending| pending.event.clone()).collect(),
        )
        .map_err(|error| {
            BindingError::internal(format!("native input event batch failed validation: {error}"))
        })?;
        let encoded = batch.encode().map_err(|error| {
            BindingError::internal(format!("native input event batch failed encoding: {error}"))
        })?;
        let admissions = selected
            .iter()
            .map(|pending| NativeInputAdmission {
                sequence: pending.event.sequence().get().to_string(),
                admission_id: Some(pending.admission_id.to_string()),
                transaction: pending.transaction.to_string(),
                scene_revision: pending.context.scene_revision.to_string(),
                root_epoch: pending.context.root_epoch.to_string(),
            })
            .collect();
        state.pending_input.drain(..count);
        Ok(InputDrain { bytes: encoded, admissions })
    }

    pub(super) fn pending_input_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending_input.len())
    }

    pub(super) fn drain_output_handle(&self, maximum: u32) -> BindingResult<Vec<u8>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("output drain count is out of range"))?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.terminal()?.take_output(maximum)
    }

    pub(super) fn pending_output_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.terminal()?.output_len()
    }

    pub(super) fn last_frame_revision_handle(&self) -> BindingResult<Option<u64>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_frame_revision)
    }

    pub(super) fn last_applied_commit_handle(&self) -> BindingResult<Option<NativeAppliedCommit>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state
            .last_applied_commit
            .as_ref()
            .map(|applied| applied.context.clone().applied(applied.transaction, &applied.geometry))
            .transpose()
    }

    pub(super) fn wake_count_handle(&self) -> u64 {
        self.wake_count.load(Ordering::Acquire)
    }

    pub(super) fn pending_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending.len())
    }

    pub(super) fn replace_wake_handler(
        &self,
        wake_handler: Option<WakeHandler>,
    ) -> BindingResult<()> {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let should_rearm = {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed && wake_handler.is_some() {
                return Err(BindingError::invalid_state(
                    "cannot install a wake handler on a disposed native session",
                ));
            }
            let mut handler = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            if let Some(previous) = handler.take() {
                match abort_wake_handler(previous) {
                    Ok(()) => {}
                    Err(WakeHandlerAbortError::StillReferenced { error, handler: previous }) => {
                        *handler = Some(previous);
                        return Err(error);
                    }
                    Err(WakeHandlerAbortError::Failed(error)) => return Err(error),
                }
            }
            *handler = wake_handler;
            state.has_pending_work() && handler.is_some()
        };
        if should_rearm {
            self.dispatch_wake_locked()?;
        }
        Ok(())
    }

    pub(super) fn set_wake_handler_handle(
        &self,
        function: Option<Function<'_, (), ()>>,
    ) -> napi::Result<()> {
        let wake_handler: Option<WakeHandler> = function
            .map(|function| {
                function
                    .build_threadsafe_function::<()>()
                    .callee_handled::<true>()
                    .build_callback(|_| Ok(()))
            })
            .transpose()?
            .map(|wake_handler| Arc::new(WakeHandlerInner::Native(wake_handler)));
        self.replace_wake_handler(wake_handler).map_err(Into::into)
    }

    #[cfg(test)]
    pub(super) fn replace_test_wake_handler(
        &self,
        wake_count: Arc<AtomicU64>,
    ) -> BindingResult<()> {
        self.replace_wake_handler(Some(Arc::new(WakeHandlerInner::Test(wake_count))))
    }
}

fn commit_transaction(batch: &MutationBatch) -> BindingResult<u64> {
    batch
        .operations()
        .iter()
        .find_map(|operation| match operation {
            Mutation::Commit { transaction } => Some(transaction.get()),
            _ => None,
        })
        .ok_or_else(|| BindingError::internal("admitted mutation batch has no commit"))
}

fn apply_pending_commit(
    candidate: &mut Engine,
    pending: &PendingCommit,
    state: &SessionState,
) -> BindingResult<(NativeEvent, sytui_engine::CommittedFrame)> {
    let transaction = commit_transaction(&pending.batch)?;
    candidate.apply_batch(&pending.batch).map_err(|error| {
        BindingError::invalid_input(format!("mutation batch rejected during execution: {error}"))
    })?;
    let layout = candidate.layout(pending.viewport.layout()).map_err(|error| {
        BindingError::invalid_input(format!("native layout assembly failed: {error}"))
    })?;
    let geometry = NativeInteractionGeometry::from_layout(
        &layout,
        transaction,
        pending.context.session_generation,
        pending.context.scene_revision,
        pending.context.root_epoch,
    )?
    .bind_targets(&pending.context.target_bindings)?;
    let hit_regions = native_hit_regions(&geometry)?;
    candidate.replace_hit_regions(&hit_regions).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
    })?;
    let frame = candidate
        .commit_frame_with_options(state.frame_options(pending.viewport.columns)?)
        .map_err(|error| {
            BindingError::invalid_input(format!("native frame assembly failed: {error}"))
        })?;
    let node_count = candidate.node_count();
    let mut event = NativeEvent::from(SemanticEvent { transaction, node_count });
    event.applied = Some(pending.context.clone().applied(transaction, &geometry)?);
    Ok((event, frame))
}

fn assemble_input(
    engine: &Engine,
    bytes: &[u8],
    parser: &mut InputParser,
    assembler: &mut TerminalEventAssembler,
) -> BindingResult<Vec<ProtocolSemanticEvent>> {
    if bytes.starts_with(b"\x1b[<") || bytes.starts_with(b"\x1b[M") {
        let mut event = assembler.mouse(bytes).map_err(|error| {
            BindingError::invalid_input(format!("terminal mouse input failed: {error}"))
        })?;
        if let ProtocolSemanticEvent::Pointer { target, pointer, column, row, .. } = &mut event {
            *target = engine
                .resolve_pointer_target(pointer.get(), i64::from(*column), i64::from(*row))
                .map_err(|error| {
                    BindingError::invalid_input(format!("pointer targeting failed: {error}"))
                })?;
        }
        return Ok(vec![event]);
    }
    if bytes.starts_with(b"\x1b[8;") {
        let event = assembler.resize(bytes).map_err(|error| {
            BindingError::invalid_input(format!("terminal resize input failed: {error}"))
        })?;
        return Ok(vec![event]);
    }
    let keys = parser.push(bytes).map_err(|error| {
        BindingError::invalid_input(format!("terminal key input failed: {error}"))
    })?;
    keys.into_iter()
        .map(|key| {
            assembler.key(key).map_err(|error| {
                BindingError::invalid_input(format!("terminal key event failed: {error}"))
            })
        })
        .collect()
}

fn native_hit_regions(geometry: &NativeInteractionGeometry) -> BindingResult<Vec<HitRegion>> {
    geometry.hit_regions.iter().map(native_hit_region).collect::<BindingResult<Vec<_>>>()
}

fn native_hit_region(region: &NativeGeometryHitRegion) -> BindingResult<HitRegion> {
    let target = native_geometry_handle(&region.target, "native hit target")?;
    let owner = native_geometry_handle(&region.owner, "native hit owner")?;
    let mut hit = HitRegion::new(target, owner, native_interaction_rect(&region.rect));
    hit.clip_rect = region.clip_rect.as_ref().map(native_interaction_rect);
    hit.owner_span = region.owner_span.as_ref().map(native_interaction_rect);
    hit.scroll_offset = Some(ScrollOffset::new(
        i64::from(region.scroll_offset.columns),
        i64::from(region.scroll_offset.rows),
    ));
    hit.layer = VisualLayer::Content;
    hit.paint_order = u64::from(region.paint_order);
    hit.visible = region.visible;
    hit.pointer_events = PointerEvents::Auto;
    Ok(hit)
}

fn native_geometry_handle(target: &NativeGeometryTarget, label: &str) -> BindingResult<HostHandle> {
    let node = target.native_node.parse::<u64>().map_err(|_| {
        BindingError::internal(format!("{label} native node is not an unsigned 64-bit integer"))
    })?;
    let generation = target.generation.parse::<u64>().map_err(|_| {
        BindingError::internal(format!("{label} generation is not an unsigned 64-bit integer"))
    })?;
    let session = SessionId::new(1)
        .map_err(|_| BindingError::internal("native hit session generation is invalid"))?;
    let node = NodeId::new(node)
        .map_err(|_| BindingError::internal(format!("{label} native node is invalid")))?;
    let generation = NodeGeneration::new(generation)
        .map_err(|_| BindingError::internal(format!("{label} generation is invalid")))?;
    Ok(HostHandle::new(session, node, generation))
}

fn native_interaction_rect(rect: &crate::NativeGeometryRect) -> InteractionRect {
    InteractionRect::new(i64::from(rect.column), i64::from(rect.row), rect.width, rect.height)
}

enum WakeHandlerAbortError {
    StillReferenced { error: BindingError, handler: WakeHandler },
    Failed(BindingError),
}

#[expect(
    deprecated,
    reason = "The pinned Node-API crate exposes abort through this deprecated compatibility method."
)]
fn abort_wake_handler(wake_handler: WakeHandler) -> Result<(), WakeHandlerAbortError> {
    let inner = Arc::try_unwrap(wake_handler).map_err(|handler| {
        WakeHandlerAbortError::StillReferenced {
            error: BindingError::internal("native session wake handler is still in use"),
            handler,
        }
    })?;
    match inner {
        WakeHandlerInner::Native(wake_handler) => wake_handler.abort().map_err(|error| {
            WakeHandlerAbortError::Failed(BindingError::internal(format!(
                "failed to abort native wake handler: {error}"
            )))
        }),
        #[cfg(test)]
        WakeHandlerInner::Test(_) => Ok(()),
    }
}

#[cfg(test)]
mod viewport_tests {
    use super::NativeSession;
    use crate::NativeCommitContext;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, SessionId, TransactionId,
    };

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("root batch")
        .encode()
        .expect("encoded root batch")
    }

    fn long_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str(
                        "abcdefghijklmnopqrstuvwxyz",
                        sytui_protocol::MAX_TEXT_BYTES,
                    )
                    .expect("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("child batch")
        .encode()
        .expect("encoded child batch")
    }

    fn context(transaction: u64) -> NativeCommitContext {
        NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: transaction.to_string(),
            root_epoch: String::from("1"),
            columns: 20,
            rows: 4,
            target_bindings: None,
        }
    }

    #[test]
    fn deferred_commit_uses_one_admitted_viewport_for_layout_and_output() {
        let delayed = NativeSession::with_event_limit(8);
        delayed
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("contextual root accepted");
        delayed.resize_handle(80, 24).expect("resize admitted before drain");
        let root_events = delayed.drain_events_handle(1).expect("root drained");
        let root_applied = root_events[0].applied.as_ref().expect("root witness");
        assert_eq!((root_applied.columns, root_applied.rows), (20, 4));
        assert_eq!(
            root_applied
                .geometry
                .placements
                .iter()
                .find(|placement| placement.node == "18446744073709551615")
                .expect("viewport placement")
                .rect
                .width,
            20
        );
        let delayed_root_output = delayed.drain_output_handle(u32::MAX).expect("root output");

        let control = NativeSession::with_event_limit(8);
        control.resize_handle(20, 4).expect("control resize admitted");
        control
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("control root accepted");
        control.drain_events_handle(1).expect("control root drained");
        let control_root_output = control.drain_output_handle(u32::MAX).expect("control output");
        assert_eq!(delayed_root_output, control_root_output);

        delayed
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("contextual child accepted");
        control
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("control child accepted");
        let delayed_child = delayed.drain_events_handle(1).expect("child drained");
        let control_child = control.drain_events_handle(1).expect("control child drained");
        assert_eq!(control_child.len(), 1);
        assert_eq!(delayed_child[0].applied.as_ref().expect("child witness").columns, 20);
        let delayed_child_output = delayed.drain_output_handle(u32::MAX).expect("child output");
        let control_child_output = control.drain_output_handle(u32::MAX).expect("control output");
        assert_eq!(delayed_child_output, control_child_output);
    }
}
