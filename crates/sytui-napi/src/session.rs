//! Lifecycle and wake coordination for one native session.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::mem::size_of;
use std::rc::Rc;
use std::sync::mpsc::sync_channel;
use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use napi::{
    Status,
    bindgen_prelude::Function,
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;
#[cfg(test)]
use sytui_engine::GraphicsFramePlan;
use sytui_engine::{
    AnsiCapabilities, AnsiColorDepth, CrossPlaneClipMask, CustomSurfaceRenderInput,
    CustomSurfaceRenderOutput, Engine, FramePipelineOptions, HitRegion, HitTestIndex,
    HitTestResult, InteractionRect, LayoutOverlay, LayoutResult, LayoutViewport,
    MAX_STYLE_DATA_STATE_ENTRIES, NodeKind, PaintRect, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, PointerEvents,
    ScreenPoint, ScreenSelection, ScrollOffset, StyleCacheContext, StyleCacheNodeIdentity,
    StyleCapabilityEvidence, StyleCapabilityTier, StyleColorDepth, StyleEnvironment,
    StyleEnvironmentGenerations, StyleLocalStateKey, StyleLocalVariantContext, StyleMotionEvidence,
    StyleMotionPreference, StyleRouteEvidence, StyleRouteKind, UnicodeProfile, VisualLayer,
    default_unicode_profile, render_custom_surface, unicode_profile,
};
use sytui_frontend::{
    CallbackBinding, CallbackHandle, DispatchOutcome, SemanticDispatcher, ViewId,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CommandOutcome, EventBatch,
    EventSequence, HostHandle, Limits, MAX_BATCH_BYTES, MAX_DIAGNOSTIC_BYTES, MAX_EVENT_BYTES,
    MAX_NESTING_DEPTH, MAX_PENDING_COMMITS, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, SemanticEvent as ProtocolSemanticEvent, SemanticRole, SessionId,
};
use sytui_terminal::{
    AssembledInput, CellDimensions, CompositionPhase, InputControlKind, InputErrorClass,
    InputErrorCode, InputEvent, InputParser, InputReplyKind, Key, KittyFrameEnvelope,
    KittyFrameGeometry, MonotonicClock, MotionHandle, MotionOwner, MouseAction, MouseButton,
    ProbeGeneration, TerminalEventAssembler, TerminalInputEvent, TerminalSignal,
};

use crate::custom_paint::NativeCustomPaintMutation;
use crate::motion::{
    motion_owner_error, motion_start_request, parse_motion_generation, parse_motion_identity,
    parse_motion_transaction, project_motion_commit, project_motion_frame, project_motion_start,
};
use crate::pixel_surface::{
    NativePixelSurfaceAdmission, NativePixelSurfaceCapability, NativePixelSurfaceReceipt,
    NativePixelSurfaceRequest, NativePixelSurfaceSwapAcknowledgement, PixelSurfaceLedger,
};
#[cfg(test)]
use crate::terminal::OutputDelayHook;
use crate::terminal::{
    CommittedFrameError, DEFAULT_COLUMNS, DEFAULT_OUTPUT_BYTES, DEFAULT_ROWS, NativeTerminal,
    NativeTerminalMode, NativeTerminalRestorationOwner,
};

use crate::{
    BindingError, BindingResult, CommitAck, NativeAnsiSpan, NativeAppliedCommit,
    NativeAuthoritySnapshot, NativeCapabilitySnapshot, NativeCommitContext, NativeEvent,
    NativeEventObservation, NativeFocusSnapshot, NativeFrameCell, NativeFrameSnapshot,
    NativeFrameSpan, NativeGeometryHitRegion, NativeGeometryPlacement, NativeGeometryTarget,
    NativeHitTestReceipt, NativeInputAdmission, NativeInputEvent, NativeInputObservation,
    NativeInputTarget, NativeInteractionGeometry, NativeMotionCommitAcknowledgement,
    NativeMotionFrame, NativeMotionStart, NativeMotionStartRequest, NativeOutputProfile,
    NativeResizeAck, NativeSceneNodeSnapshot, NativeSceneSnapshot, NativeSemanticNodeSnapshot,
    NativeSemanticSnapshot, NativeSemanticStateSnapshot, NativeSemanticTextProjection,
    NativeSemanticTextRange, NativeStyleSnapshot, NativeStyleStateEvidence, NativeTerminalModes,
    NativeTextSelection, TargetBinding,
};
const WORKER_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const WORKER_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(100);
const COMPLETION_WAIT_TIMEOUT: Duration = Duration::from_secs(5);

#[expect(
    clippy::disallowed_methods,
    reason = "The synchronous compatibility wait needs a real monotonic deadline for Condvar timeouts."
)]
fn completion_deadline() -> Instant {
    Instant::now() + COMPLETION_WAIT_TIMEOUT
}

#[expect(
    clippy::disallowed_methods,
    reason = "The synchronous compatibility wait needs a real monotonic deadline for Condvar timeouts."
)]
fn remaining_completion_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

#[expect(
    clippy::disallowed_methods,
    reason = "The worker shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
fn shutdown_deadline() -> Instant {
    Instant::now() + WORKER_SHUTDOWN_TIMEOUT
}

#[expect(
    clippy::disallowed_methods,
    reason = "The worker shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
fn remaining_shutdown_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

const DEFAULT_EVENT_LIMIT: usize = MAX_PENDING_COMMITS as usize;
/// Maximum resident payload retained by admitted, not-yet-settled work.
///
/// Completed commit payloads use the terminal output budget separately. Keep
/// pending work on the same bounded native-memory scale without changing the
/// protocol's count limits.
pub(super) const DEFAULT_PENDING_WORK_BYTES: usize = DEFAULT_OUTPUT_BYTES;
// A standard-library BTree node is allocated in partially filled chunks. A
// per-entry floor keeps sparse maps conservative instead of charging only the
// key/value pair and a few pointers.
const BTREE_NODE_ALLOCATION_FLOOR: usize = 1_024;
const MAX_TARGET_BINDINGS: usize = 65_536;
const NATIVE_ENGINE_MAX_RECORDS: u32 = 8_192;
const MAX_CAPABILITY_EVIDENCE: usize = 256;
const MAX_CAPABILITY_FIELD_BYTES: usize = 128;
const MAX_PROFILE_NAME_BYTES: usize = 128;
#[cfg(test)]
static PHYSICAL_TERMINAL_TEST_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DisposalPhase {
    Open,
    Closing { attempt: u64, owner: std::thread::ThreadId },
    Closed,
}

#[derive(Debug)]
struct DisposalState {
    phase: DisposalPhase,
    next_attempt: u64,
    last_outcome: Option<(u64, BindingResult<()>)>,
    waiters: usize,
}

#[derive(Debug)]
struct DisposalGate {
    state: Mutex<DisposalState>,
    changed: Condvar,
}

impl Default for DisposalGate {
    fn default() -> Self {
        Self {
            state: Mutex::new(DisposalState {
                phase: DisposalPhase::Open,
                next_attempt: 0,
                last_outcome: None,
                waiters: 0,
            }),
            changed: Condvar::new(),
        }
    }
}

impl DisposalGate {
    fn run<F>(&self, cleanup: F) -> BindingResult<()>
    where
        F: FnOnce() -> BindingResult<()>,
    {
        let owner = std::thread::current().id();
        let mut waiting_for = None;
        let attempt = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session disposal lock is poisoned"))?;
            loop {
                match state.phase {
                    DisposalPhase::Closed => return Ok(()),
                    DisposalPhase::Open => {
                        if state.waiters != 0 {
                            if let Some((completed, outcome)) = state.last_outcome.as_ref() {
                                if *completed == state.next_attempt {
                                    return outcome.clone();
                                }
                            }
                        }
                        let attempt = state.next_attempt.checked_add(1).ok_or_else(|| {
                            BindingError::internal("native session disposal attempt was exhausted")
                        })?;
                        state.next_attempt = attempt;
                        state.phase = DisposalPhase::Closing { attempt, owner };
                        break attempt;
                    }
                    DisposalPhase::Closing { attempt, owner: active_owner } => {
                        if active_owner == owner {
                            return Ok(());
                        }
                        if waiting_for.is_none() {
                            state.waiters = state.waiters.saturating_add(1);
                            waiting_for = Some(attempt);
                        }
                        state = self.changed.wait(state).map_err(|_| {
                            BindingError::internal("native session disposal lock is poisoned")
                        })?;
                        if let Some((completed, outcome)) = state.last_outcome.as_ref() {
                            if *completed == attempt {
                                let outcome = outcome.clone();
                                state.waiters = state.waiters.saturating_sub(1);
                                return outcome;
                            }
                        }
                    }
                }
            }
        };

        let outcome = cleanup();
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session disposal lock is poisoned"))?;
        state.last_outcome = Some((attempt, outcome.clone()));
        state.phase = if outcome.is_ok() { DisposalPhase::Closed } else { DisposalPhase::Open };
        self.changed.notify_all();
        outcome
    }
}

#[cfg(test)]
mod disposal_gate_tests {
    use std::sync::Arc;

    use super::DisposalGate;

    #[test]
    fn reentrant_disposal_is_a_noop_for_the_active_owner() {
        let gate = Arc::new(DisposalGate::default());
        let nested = Arc::clone(&gate);
        let result = gate.run(|| {
            assert_eq!(nested.run(|| Ok(())), Ok(()));
            Ok(())
        });

        assert_eq!(result, Ok(()));
    }
}

fn output_recovery_error() -> BindingError {
    BindingError::invalid_state(
        "native terminal output is desynchronized; submit a full-frame recovery commit",
    )
}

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

#[derive(Debug, Clone, Copy)]
pub(super) struct InputDeadlineMetadata {
    pub(super) pending: bool,
    pub(super) generation: u64,
}

#[derive(Debug, Clone)]
pub(super) struct CommitContext {
    pub(super) session_generation: u64,
    pub(super) scene_revision: u64,
    pub(super) root_epoch: u64,
    pub(super) columns: u16,
    pub(super) rows: u16,
    pub(super) frame: Option<String>,
    pub(super) target_bindings: Vec<TargetBinding>,
    pub(super) overlays: Vec<LayoutOverlay>,
    pub(super) overlay_backdrops: BTreeSet<u64>,
    pub(super) color_depth: Option<AnsiColorDepth>,
    pub(super) no_color: bool,
    profile: Option<ParsedOutputProfile>,
    pub(super) unicode_profile: UnicodeProfile,
    capability_snapshot: Option<ParsedCapabilitySnapshot>,
    pub(super) style_states: Vec<(StyleCacheNodeIdentity, StyleLocalVariantContext)>,
    reduced_motion: Option<bool>,
    modes: Option<ParsedTerminalModes>,
    pub(super) full_frame: bool,
    pub(super) recovery_of_transaction: Option<u64>,
    pub(super) selection: Option<ScreenSelection>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OutputProfileKind {
    Plain,
    Ansi,
    Terminfo,
}

#[derive(Debug, Clone)]
struct ParsedOutputProfile {
    kind: OutputProfileKind,
    name: Option<String>,
    color_depth: Option<AnsiColorDepth>,
    no_color: bool,
    osc8: bool,
}

#[derive(Debug, Clone)]
struct ParsedCapabilitySnapshot {
    features: std::collections::BTreeMap<String, bool>,
    route: Option<String>,
    route_generation: String,
}

#[derive(Debug, Clone, Copy)]
struct ParsedTerminalModes {
    cursor: bool,
    mouse: bool,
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
            frame: None,
            target_bindings: Vec::new(),
            overlays: Vec::new(),
            overlay_backdrops: BTreeSet::new(),
            color_depth: None,
            no_color: false,
            profile: None,
            unicode_profile: default_unicode_profile(),
            capability_snapshot: None,
            style_states: Vec::new(),
            reduced_motion: None,
            modes: None,
            full_frame: false,
            recovery_of_transaction: None,
            selection: None,
        }
    }
}

impl CommitContext {
    const fn viewport(&self) -> ViewportSnapshot {
        ViewportSnapshot { columns: self.columns, rows: self.rows }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Commit context validation keeps all bounded witness fields together."
    )]
    pub(super) fn from_napi(context: NativeCommitContext) -> BindingResult<Self> {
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
        let selection = context
            .selection
            .map(|value| parse_text_selection(value, columns, rows))
            .transpose()?;
        let frame = match context.frame {
            Some(value) if value.is_empty() => {
                return Err(BindingError::invalid_input(
                    "commit context frame must be non-empty when provided",
                ));
            }
            Some(value) => Some(value),
            None => None,
        };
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
        let overlays = context.overlays.unwrap_or_default();
        if overlays.len() > MAX_TARGET_BINDINGS {
            return Err(BindingError::invalid_input(
                "commit context overlays exceed the bounded overlay limit",
            ));
        }
        let mut overlay_ids = std::collections::BTreeSet::new();
        let mut overlay_backdrops = BTreeSet::new();
        let overlays = overlays
            .into_iter()
            .map(|overlay| {
                let id = parse_binding_id(&overlay.id, "overlay ID", false)?;
                let owner_id = parse_binding_id(&overlay.owner, "overlay owner", false)?;
                if !overlay_ids.insert(id) {
                    return Err(BindingError::invalid_input(
                        "commit context overlays contain duplicate IDs",
                    ));
                }
                if overlay.backdrop.unwrap_or(false) {
                    overlay_backdrops.insert(id);
                }
                let width = overlay.width;
                let height = overlay.height;
                if width > sytui_engine::MAX_LAYOUT_DIMENSION
                    || height > sytui_engine::MAX_LAYOUT_DIMENSION
                {
                    return Err(BindingError::invalid_input(
                        "commit context overlay dimensions exceed the native layout bound",
                    ));
                }
                if overlay.backdrop.unwrap_or(false) && overlay.z_index < 0 {
                    return Err(BindingError::invalid_input(
                        "commit context backdrop stacking z-index must be non-negative",
                    ));
                }
                Ok(LayoutOverlay {
                    id,
                    owner_id,
                    x: overlay.x,
                    y: overlay.y,
                    width,
                    height,
                    z_index: overlay.z_index,
                    clip_to_owner: overlay.clip_to_owner,
                })
            })
            .collect::<BindingResult<Vec<_>>>()?;
        let color_depth = context.color_depth.map(|value| parse_color_depth(&value)).transpose()?;
        let no_color = context.no_color.unwrap_or(false)
            || color_depth.is_some_and(|depth| depth == AnsiColorDepth::Monochrome);
        let profile = context.profile.as_ref().map(parse_output_profile).transpose()?;
        let unicode_profile = context
            .unicode_profile
            .as_deref()
            .map(parse_unicode_profile)
            .transpose()?
            .unwrap_or_else(default_unicode_profile);
        let capability_snapshot =
            context.capability_snapshot.map(parse_capability_snapshot).transpose()?;
        let style_states = parse_style_states(context.style_states)?;
        let reduced_motion = context.reduced_motion;
        let modes = context.modes.as_ref().map(parse_terminal_modes);
        let full_frame = context.full_frame.unwrap_or(false);
        let recovery_of_transaction = context
            .recovery_of_transaction
            .map(|value| parse(value, "commit recovery transaction"))
            .transpose()?;
        if recovery_of_transaction.is_some() && !full_frame {
            return Err(BindingError::invalid_input(
                "commit recovery transaction requires a full-frame commit",
            ));
        }
        Ok(Self {
            session_generation: parse(
                context.session_generation,
                "commit context session generation",
            )?,
            scene_revision: parse(context.scene_revision, "commit context scene revision")?,
            root_epoch: parse(context.root_epoch, "commit context root epoch")?,
            columns,
            rows,
            frame,
            target_bindings,
            overlays,
            overlay_backdrops,
            color_depth,
            no_color,
            profile,
            unicode_profile,
            capability_snapshot,
            style_states,
            reduced_motion,
            modes,
            full_frame,
            recovery_of_transaction,
            selection,
        })
    }

    fn applied(
        self,
        transaction: u64,
        geometry: &NativeInteractionGeometry,
        native_frame: &NativeFrameSnapshot,
        ansi_spans: &[sytui_engine::AnsiFrameSpan],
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
            frame: self.frame.unwrap_or_else(|| native_frame.frame_hash.clone()),
            geometry: geometry.bind_targets(&self.target_bindings)?,
            native_frame: native_frame.clone(),
            ansi_spans: ansi_spans
                .iter()
                .map(native_ansi_span)
                .collect::<BindingResult<Vec<_>>>()?,
        })
    }
}

fn parse_color_depth(value: &str) -> BindingResult<AnsiColorDepth> {
    match value {
        "monochrome" => Ok(AnsiColorDepth::Monochrome),
        "ansi16" => Ok(AnsiColorDepth::Ansi16),
        "ansi256" => Ok(AnsiColorDepth::Ansi256),
        "truecolor" => Ok(AnsiColorDepth::TrueColor),
        _ => Err(BindingError::invalid_input(
            "commit context color depth must be monochrome, ansi16, ansi256, or truecolor",
        )),
    }
}

fn parse_text_selection(
    value: NativeTextSelection,
    columns: u16,
    rows: u16,
) -> BindingResult<ScreenSelection> {
    let point = |point: crate::NativeTextSelectionPoint, label: &str| {
        if point.column >= u32::from(columns) || point.row >= u32::from(rows) {
            return Err(BindingError::invalid_input(format!(
                "{label} is outside the commit viewport"
            )));
        }
        let row = usize::try_from(point.row)
            .map_err(|_| BindingError::invalid_input(format!("{label} row is out of range")))?;
        let column = usize::try_from(point.column)
            .map_err(|_| BindingError::invalid_input(format!("{label} column is out of range")))?;
        Ok(ScreenPoint::new(row, column))
    };
    Ok(ScreenSelection::new(
        point(value.anchor, "text selection anchor")?,
        point(value.extent, "text selection extent")?,
    ))
}

fn parse_unicode_profile(value: &str) -> BindingResult<UnicodeProfile> {
    unicode_profile(value)
        .ok_or_else(|| BindingError::invalid_input("commit context Unicode profile is unsupported"))
}

fn parse_output_profile(profile: &NativeOutputProfile) -> BindingResult<ParsedOutputProfile> {
    let kind = match profile.kind.as_str() {
        "plain" => OutputProfileKind::Plain,
        "ansi" => OutputProfileKind::Ansi,
        "terminfo" => OutputProfileKind::Terminfo,
        _ => {
            return Err(BindingError::invalid_input(
                "commit context output profile kind must be plain, ansi, or terminfo",
            ));
        }
    };
    if let Some(name) = profile.name.as_ref() {
        if name.is_empty()
            || name.len() > MAX_PROFILE_NAME_BYTES
            || name.chars().any(char::is_control)
        {
            return Err(BindingError::invalid_input(
                "commit context output profile name must be a bounded non-control string",
            ));
        }
    }
    if kind == OutputProfileKind::Terminfo && profile.name.is_none() {
        return Err(BindingError::invalid_input(
            "terminfo output profiles must include a profile name",
        ));
    }
    if matches!(kind, OutputProfileKind::Plain | OutputProfileKind::Ansi) && profile.name.is_some()
    {
        return Err(BindingError::invalid_input(
            "plain and ansi output profiles must not include a profile name",
        ));
    }
    if kind == OutputProfileKind::Plain
        && (profile.color_depth.is_some() || profile.no_color.is_some() || profile.osc8.is_some())
    {
        return Err(BindingError::invalid_input(
            "plain output profiles must not include ANSI options",
        ));
    }
    let color_depth = profile.color_depth.as_deref().map(parse_color_depth).transpose()?;
    let no_color = profile.no_color.unwrap_or(false)
        || color_depth.is_some_and(|depth| depth == AnsiColorDepth::Monochrome);
    let osc8 = profile.osc8.unwrap_or(false);
    Ok(ParsedOutputProfile { kind, name: profile.name.clone(), color_depth, no_color, osc8 })
}

fn parse_capability_snapshot(
    snapshot: NativeCapabilitySnapshot,
) -> BindingResult<ParsedCapabilitySnapshot> {
    parse_binding_id(&snapshot.route_generation, "capability route generation", true)?;
    if snapshot.evidence.len() > MAX_CAPABILITY_EVIDENCE {
        return Err(BindingError::invalid_input(
            "commit context capability evidence exceeds the bounded evidence limit",
        ));
    }
    if let Some(route) = snapshot.route.as_ref() {
        if route.is_empty()
            || route.len() > MAX_CAPABILITY_FIELD_BYTES
            || route.chars().any(char::is_control)
        {
            return Err(BindingError::invalid_input(
                "capability snapshot route must be a bounded non-control string",
            ));
        }
    }
    let route = snapshot.route;
    let route_generation = snapshot.route_generation.clone();
    let mut features = std::collections::BTreeMap::new();
    for evidence in snapshot.evidence {
        if evidence.feature.is_empty()
            || evidence.feature.len() > MAX_CAPABILITY_FIELD_BYTES
            || evidence.feature.chars().any(char::is_control)
        {
            return Err(BindingError::invalid_input(
                "capability evidence feature must be a bounded non-control string",
            ));
        }
        if evidence.route_generation != snapshot.route_generation {
            return Err(BindingError::invalid_input(
                "capability evidence must use the snapshot route generation",
            ));
        }
        if evidence.route_generation.len() > MAX_CAPABILITY_FIELD_BYTES {
            return Err(BindingError::invalid_input(
                "capability evidence route generation is too long",
            ));
        }
        if evidence.state.len() > MAX_CAPABILITY_FIELD_BYTES
            || evidence.source.len() > MAX_CAPABILITY_FIELD_BYTES
            || evidence.recognition.len() > MAX_CAPABILITY_FIELD_BYTES
        {
            return Err(BindingError::invalid_input(
                "capability evidence fields must be bounded strings",
            ));
        }
        if !matches!(evidence.state.as_str(), "disabled" | "observed" | "unknown" | "unsupported") {
            return Err(BindingError::invalid_input("capability evidence state is not recognized"));
        }
        if !matches!(
            evidence.source.as_str(),
            "configuration" | "environment" | "probe" | "route-observation" | "user"
        ) {
            return Err(BindingError::invalid_input(
                "capability evidence source is not recognized",
            ));
        }
        if !matches!(evidence.recognition.as_str(), "confirmed" | "unknown") {
            return Err(BindingError::invalid_input(
                "capability evidence recognition is not recognized",
            ));
        }
        let supported = evidence.state == "observed"
            && evidence.recognition == "confirmed"
            && !evidence.conflict;
        if features.insert(evidence.feature, supported).is_some() {
            return Err(BindingError::invalid_input(
                "capability snapshot contains duplicate feature evidence",
            ));
        }
    }
    Ok(ParsedCapabilitySnapshot { features, route, route_generation })
}

fn parse_style_states(
    states: Option<Vec<NativeStyleStateEvidence>>,
) -> BindingResult<Vec<(StyleCacheNodeIdentity, StyleLocalVariantContext)>> {
    let states = states.unwrap_or_default();
    if states.len() > MAX_TARGET_BINDINGS {
        return Err(BindingError::invalid_input(
            "commit context style state evidence exceeds the bounded node limit",
        ));
    }
    let mut seen = BTreeSet::new();
    states
        .into_iter()
        .map(|state| {
            let node = parse_binding_id(&state.node, "style state node", false)?;
            let generation = parse_binding_id(&state.generation, "style state generation", false)?;
            if !seen.insert(node) {
                return Err(BindingError::invalid_input(
                    "commit context style state evidence contains duplicate nodes",
                ));
            }
            let mut context = StyleLocalVariantContext::new();
            for (key, value) in [
                (StyleLocalStateKey::Hover, state.hover),
                (StyleLocalStateKey::Focus, state.focus),
                (StyleLocalStateKey::FocusVisible, state.focus_visible),
                (StyleLocalStateKey::FocusWithin, state.focus_within),
                (StyleLocalStateKey::Active, state.active),
                (StyleLocalStateKey::Selected, state.selected),
                (StyleLocalStateKey::Disabled, state.disabled),
                (StyleLocalStateKey::Checked, state.checked),
                (StyleLocalStateKey::Expanded, state.expanded),
            ] {
                context.set_state(key, value);
            }
            let data_states = state.data_states.unwrap_or_default();
            if data_states.len() > MAX_STYLE_DATA_STATE_ENTRIES {
                return Err(BindingError::invalid_input(
                    "commit context style data-state evidence exceeds its entry limit",
                ));
            }
            let mut data_keys = BTreeSet::new();
            for data_state in data_states {
                if !data_keys.insert(data_state.key.clone()) {
                    return Err(BindingError::invalid_input(
                        "commit context style data-state evidence contains duplicate keys",
                    ));
                }
                context.set_data_state(data_state.key, data_state.value).map_err(|error| {
                    BindingError::invalid_input(format!(
                        "commit context style data-state evidence is invalid: {error}"
                    ))
                })?;
            }
            Ok((StyleCacheNodeIdentity::new(node, generation), context))
        })
        .collect()
}

fn parse_terminal_modes(modes: &NativeTerminalModes) -> ParsedTerminalModes {
    ParsedTerminalModes { cursor: modes.cursor, mouse: modes.mouse }
}

fn capability_value(snapshot: Option<&ParsedCapabilitySnapshot>, names: &[&str]) -> Option<bool> {
    names.iter().find_map(|name| snapshot.and_then(|value| value.features.get(*name)).copied())
}

fn native_ansi_span(span: &sytui_engine::AnsiFrameSpan) -> BindingResult<NativeAnsiSpan> {
    Ok(NativeAnsiSpan {
        row: u32::try_from(span.row())
            .map_err(|_| BindingError::internal("native ANSI span row exceeds Node-API range"))?,
        column: u32::try_from(span.column()).map_err(|_| {
            BindingError::internal("native ANSI span column exceeds Node-API range")
        })?,
        width: u32::try_from(span.width())
            .map_err(|_| BindingError::internal("native ANSI span width exceeds Node-API range"))?,
        start: u32::try_from(span.byte_start())
            .map_err(|_| BindingError::internal("native ANSI span start exceeds Node-API range"))?,
        end: u32::try_from(span.byte_end())
            .map_err(|_| BindingError::internal("native ANSI span end exceeds Node-API range"))?,
    })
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
    transaction: u64,
    recovery_for: Option<u64>,
    pixel_authority_epoch: u64,
    resident_bytes: usize,
}

#[derive(Debug, Clone)]
struct PendingInput {
    protocol_event: Option<ProtocolSemanticEvent>,
    record: TerminalInputEvent,
    sequence: u64,
    target: Option<InputTarget>,
    hit_test: Option<HitTestResult>,
    admission_id: u64,
    transaction: u64,
    context: CommitContext,
    pixel_authority_epoch: u64,
    resident_bytes: usize,
}

#[derive(Debug, Clone)]
struct AssembledInputRecord {
    protocol_event: Option<ProtocolSemanticEvent>,
    record: TerminalInputEvent,
    sequence: u64,
}

fn pending_inputs_from_records(
    records: Vec<AssembledInputRecord>,
    admission_id: u64,
    transaction: u64,
    context: &CommitContext,
) -> BindingResult<Vec<PendingInput>> {
    let mut pending = Vec::with_capacity(records.len());
    for record in records {
        let item = PendingInput {
            protocol_event: record.protocol_event,
            record: record.record,
            sequence: record.sequence,
            target: None,
            hit_test: None,
            admission_id,
            transaction,
            context: context.clone(),
            pixel_authority_epoch: 0,
            resident_bytes: 0,
        };
        let resident_bytes = pending_input_resident_bytes(&item)?;
        pending.push(PendingInput { resident_bytes, ..item });
    }
    Ok(pending)
}

fn pending_input_records_resident_bytes(
    records: &[AssembledInputRecord],
    context_allocated_bytes: usize,
) -> BindingResult<usize> {
    records.iter().try_fold(0usize, |total, record| {
        let resident_bytes = pending_input_resident_bytes_with_context_allocated_bytes(
            record.protocol_event.as_ref(),
            &record.record,
            context_allocated_bytes,
        )?;
        total.checked_add(resident_bytes).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })
    })
}

#[derive(Debug, Clone)]
struct InputTarget {
    session: u64,
    node: u64,
    generation: u64,
}

#[derive(Clone, Copy)]
struct NativeHitTestWitness {
    sequence: u64,
    admission_id: Option<u64>,
    transaction: u64,
    session_generation: u64,
    scene_revision: u64,
    root_epoch: u64,
    pointer_id: u64,
}

#[derive(Debug, Clone)]
struct AppliedCommit {
    transaction: u64,
    context: CommitContext,
    hit_test: HitTestIndex,
    applied: Arc<CompactNativeAppliedCommit>,
    applied_resident_bytes: usize,
    observables: NativeAuthoritySnapshot,
}

#[derive(Debug, Clone)]
struct OutputRecord {
    transaction: u64,
    frame: String,
    root_epoch: u64,
    bytes: Vec<u8>,
    offset: usize,
}

pub(super) struct NativeOutputChunkData {
    pub(super) bytes: Vec<u8>,
    pub(super) transaction: String,
    pub(super) frame: String,
    pub(super) root_epoch: String,
    pub(super) offset: u32,
    pub(super) total: u32,
}

fn output_chunk_metadata(record: &OutputRecord) -> BindingResult<NativeOutputChunkData> {
    Ok(NativeOutputChunkData {
        bytes: record.bytes[record.offset..].to_vec(),
        transaction: record.transaction.to_string(),
        frame: record.frame.clone(),
        root_epoch: record.root_epoch.to_string(),
        offset: u32::try_from(record.offset)
            .map_err(|_| BindingError::internal("native output offset exceeds Node-API range"))?,
        total: u32::try_from(record.bytes.len())
            .map_err(|_| BindingError::internal("native output size exceeds Node-API range"))?,
    })
}

fn add_resident_bytes(total: &mut usize, additional: usize) -> BindingResult<()> {
    *total = total.checked_add(additional).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    Ok(())
}

fn add_capacity<T>(total: &mut usize, capacity: usize) -> BindingResult<()> {
    let bytes = capacity.checked_mul(size_of::<T>()).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    add_resident_bytes(total, bytes)
}

fn add_string_capacity(total: &mut usize, value: &String) -> BindingResult<()> {
    add_resident_bytes(total, value.capacity())
}

fn add_optional_string_capacity(total: &mut usize, value: Option<&String>) -> BindingResult<()> {
    if let Some(value) = value {
        add_string_capacity(total, value)?;
    }
    Ok(())
}

fn add_btree_string_map_resident_bytes<T>(
    total: &mut usize,
    values: &BTreeMap<String, T>,
) -> BindingResult<()> {
    let node_overhead =
        BTREE_NODE_ALLOCATION_FLOOR.checked_add(size_of::<(String, T)>()).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
    add_resident_bytes(
        total,
        values.len().checked_mul(node_overhead).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?,
    )?;
    for key in values.keys() {
        add_string_capacity(total, key)?;
    }
    Ok(())
}

fn add_btree_string_string_map_resident_bytes(
    total: &mut usize,
    values: &BTreeMap<String, String>,
) -> BindingResult<()> {
    add_btree_string_map_resident_bytes(total, values)?;
    for value in values.values() {
        add_string_capacity(total, value)?;
    }
    Ok(())
}

fn add_btree_set_resident_bytes<T>(total: &mut usize, values: &BTreeSet<T>) -> BindingResult<()> {
    let node_overhead =
        BTREE_NODE_ALLOCATION_FLOOR.checked_add(size_of::<T>()).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
    add_resident_bytes(
        total,
        values.len().checked_mul(node_overhead).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?,
    )
}

fn commit_context_allocated_bytes(context: &CommitContext) -> BindingResult<usize> {
    let mut total = 0;
    add_optional_string_capacity(&mut total, context.frame.as_ref())?;
    add_capacity::<TargetBinding>(&mut total, context.target_bindings.capacity())?;
    add_capacity::<LayoutOverlay>(&mut total, context.overlays.capacity())?;
    add_btree_set_resident_bytes(&mut total, &context.overlay_backdrops)?;
    if let Some(profile) = context.profile.as_ref() {
        add_optional_string_capacity(&mut total, profile.name.as_ref())?;
    }
    if let Some(snapshot) = context.capability_snapshot.as_ref() {
        add_btree_string_map_resident_bytes(&mut total, &snapshot.features)?;
        add_optional_string_capacity(&mut total, snapshot.route.as_ref())?;
        add_string_capacity(&mut total, &snapshot.route_generation)?;
    }
    add_capacity::<(StyleCacheNodeIdentity, StyleLocalVariantContext)>(
        &mut total,
        context.style_states.capacity(),
    )?;
    for (_, style) in &context.style_states {
        add_btree_string_string_map_resident_bytes(&mut total, style.data_states())?;
    }
    Ok(total)
}

fn mutation_batch_allocated_bytes(batch: &MutationBatch) -> BindingResult<usize> {
    let mut total = 0;
    add_capacity::<Mutation>(&mut total, batch.operations().len())?;
    // Encoding includes every bounded text/byte payload, including nested
    // custom-paint and style-parameter values whose storage is private to the
    // protocol crate. It is a conservative payload accounting proxy.
    let encoded = batch.encode().map_err(|error| {
        BindingError::internal(format!(
            "native pending mutation batch resident-byte accounting failed: {error}"
        ))
    })?;
    add_resident_bytes(&mut total, encoded.len())?;
    Ok(total)
}

fn add_protocol_event_allocated_bytes(
    total: &mut usize,
    event: &ProtocolSemanticEvent,
) -> BindingResult<()> {
    match event {
        ProtocolSemanticEvent::Key { key, text, .. } => {
            add_resident_bytes(total, key.len())?;
            if let Some(text) = text {
                add_resident_bytes(total, text.len())?;
            }
        }
        ProtocolSemanticEvent::Command { command, .. } => {
            add_resident_bytes(total, command.len())?;
        }
        ProtocolSemanticEvent::Diagnostic { code, detail, .. } => {
            add_resident_bytes(total, code.len())?;
            add_resident_bytes(total, detail.len())?;
        }
        ProtocolSemanticEvent::Lifecycle { detail, .. } => {
            if let Some(detail) = detail {
                add_resident_bytes(total, detail.len())?;
            }
        }
        ProtocolSemanticEvent::Pointer { .. }
        | ProtocolSemanticEvent::Resize { .. }
        | ProtocolSemanticEvent::Focus { .. } => {}
    }
    Ok(())
}

fn add_terminal_event_allocated_bytes(total: &mut usize, event: &InputEvent) -> BindingResult<()> {
    match event {
        InputEvent::Text(text) | InputEvent::Paste(text) => {
            add_string_capacity(total, text)?;
        }
        InputEvent::Key(key) => {
            if let Key::Named(name) = &key.key {
                add_string_capacity(total, name)?;
            }
            add_optional_string_capacity(total, key.text.as_ref())?;
        }
        InputEvent::Reply { command, payload, .. } => {
            add_string_capacity(total, command)?;
            add_string_capacity(total, payload)?;
        }
        InputEvent::Control { command, .. } => {
            add_string_capacity(total, command)?;
        }
        InputEvent::Composition { preedit, .. } => {
            add_string_capacity(total, preedit)?;
        }
        InputEvent::Error(error) => {
            add_string_capacity(total, &error.expected)?;
            add_string_capacity(total, &error.received)?;
            add_string_capacity(total, &error.remedy)?;
        }
        InputEvent::Mouse(_)
        | InputEvent::Focus(_)
        | InputEvent::Resize(_)
        | InputEvent::Signal(_)
        | InputEvent::Eof => {}
    }
    Ok(())
}

fn terminal_input_event_allocated_bytes(record: &TerminalInputEvent) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &record.route_generation)?;
    add_terminal_event_allocated_bytes(&mut total, &record.event)?;
    Ok(total)
}

fn pending_input_resident_bytes_with_context_allocated_bytes(
    protocol_event: Option<&ProtocolSemanticEvent>,
    record: &TerminalInputEvent,
    context_allocated_bytes: usize,
) -> BindingResult<usize> {
    let mut total = size_of::<PendingInput>();
    if let Some(event) = protocol_event {
        add_protocol_event_allocated_bytes(&mut total, event)?;
    }
    add_resident_bytes(&mut total, terminal_input_event_allocated_bytes(record)?)?;
    add_resident_bytes(&mut total, context_allocated_bytes)?;
    Ok(total)
}

fn pending_input_resident_bytes_for(
    protocol_event: Option<&ProtocolSemanticEvent>,
    record: &TerminalInputEvent,
    context: &CommitContext,
) -> BindingResult<usize> {
    pending_input_resident_bytes_with_context_allocated_bytes(
        protocol_event,
        record,
        commit_context_allocated_bytes(context)?,
    )
}

fn pending_input_resident_bytes(pending: &PendingInput) -> BindingResult<usize> {
    pending_input_resident_bytes_for(
        pending.protocol_event.as_ref(),
        &pending.record,
        &pending.context,
    )
}

fn pending_commit_resident_bytes(
    batch: &MutationBatch,
    context: &CommitContext,
) -> BindingResult<usize> {
    let mut total = size_of::<PendingCommit>();
    add_resident_bytes(&mut total, mutation_batch_allocated_bytes(batch)?)?;
    add_resident_bytes(&mut total, commit_context_allocated_bytes(context)?)?;
    Ok(total)
}

fn native_geometry_target_resident_bytes(target: &NativeGeometryTarget) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &target.node)?;
    add_string_capacity(&mut total, &target.generation)?;
    add_string_capacity(&mut total, &target.native_node)?;
    Ok(total)
}

fn native_geometry_placement_resident_bytes(
    placement: &NativeGeometryPlacement,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &placement.node)?;
    add_string_capacity(&mut total, &placement.generation)?;
    add_optional_string_capacity(&mut total, placement.owner.as_ref())?;
    add_string_capacity(&mut total, &placement.native_node)?;
    add_optional_string_capacity(&mut total, placement.native_owner.as_ref())?;
    if let Some(modal_scope) = placement.modal_scope.as_ref() {
        add_resident_bytes(&mut total, native_geometry_target_resident_bytes(modal_scope)?)?;
    }
    Ok(total)
}

fn native_geometry_hit_region_resident_bytes(
    region: &NativeGeometryHitRegion,
) -> BindingResult<usize> {
    let mut total = 0;
    add_resident_bytes(&mut total, native_geometry_target_resident_bytes(&region.target)?)?;
    add_resident_bytes(&mut total, native_geometry_target_resident_bytes(&region.owner)?)?;
    if let Some(modal_scope) = region.modal_scope.as_ref() {
        add_resident_bytes(&mut total, native_geometry_target_resident_bytes(modal_scope)?)?;
    }
    add_resident_bytes(&mut total, region.pointer_events.capacity())?;
    if let Some(mask) = region.rounded_mask.as_ref() {
        add_resident_bytes(&mut total, mask.data.capacity())?;
        add_string_capacity(&mut total, &mask.shape_generation)?;
    }
    Ok(total)
}

fn native_interaction_geometry_resident_bytes(
    geometry: &NativeInteractionGeometry,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &geometry.geometry_hash)?;
    add_string_capacity(&mut total, &geometry.witness.transaction)?;
    add_string_capacity(&mut total, &geometry.witness.session_generation)?;
    add_string_capacity(&mut total, &geometry.witness.scene_revision)?;
    add_string_capacity(&mut total, &geometry.witness.root_epoch)?;
    add_capacity::<String>(&mut total, geometry.active_conditions.capacity())?;
    for condition in &geometry.active_conditions {
        add_string_capacity(&mut total, condition)?;
    }
    add_capacity::<NativeGeometryPlacement>(&mut total, geometry.placements.capacity())?;
    for placement in &geometry.placements {
        add_resident_bytes(&mut total, native_geometry_placement_resident_bytes(placement)?)?;
    }
    add_capacity::<NativeGeometryHitRegion>(&mut total, geometry.hit_regions.capacity())?;
    for region in &geometry.hit_regions {
        add_resident_bytes(&mut total, native_geometry_hit_region_resident_bytes(region)?)?;
    }
    Ok(total)
}

#[derive(Debug, Clone, Copy)]
enum CompactFrameCellKind {
    Empty,
    Head,
    Continuation,
}

impl CompactFrameCellKind {
    fn parse(value: &str) -> BindingResult<Self> {
        match value {
            "empty" => Ok(Self::Empty),
            "head" => Ok(Self::Head),
            "continuation" => Ok(Self::Continuation),
            _ => Err(BindingError::internal("native frame cell kind was not recognized")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::Head => "head",
            Self::Continuation => "continuation",
        }
    }
}

#[derive(Debug, Clone)]
struct CompactFrameCell {
    kind: CompactFrameCellKind,
    span_id: Option<u32>,
    head_offset: Option<u32>,
    style_id: u32,
    selectable: bool,
    selected: bool,
    renderer_selected: bool,
}

#[derive(Debug, Clone)]
struct CompactFrameCells {
    cells: Vec<CompactFrameCell>,
    span_ids: Vec<String>,
    style_ids: Vec<String>,
}

impl CompactFrameCells {
    fn from_native(cells: Vec<NativeFrameCell>) -> BindingResult<Self> {
        let mut compact_cells = Vec::with_capacity(cells.len());
        let mut span_ids = Vec::new();
        let mut span_indexes = BTreeMap::new();
        let mut style_ids = Vec::new();
        let mut style_indexes = BTreeMap::new();
        for cell in cells {
            let NativeFrameCell {
                kind,
                span_id,
                head_offset,
                style_id,
                selectable,
                selected,
                renderer_selected,
            } = cell;
            let span_id = span_id
                .map(|value| compact_frame_string_index(value, &mut span_ids, &mut span_indexes))
                .transpose()?;
            let style_id =
                compact_frame_string_index(style_id, &mut style_ids, &mut style_indexes)?;
            compact_cells.push(CompactFrameCell {
                kind: CompactFrameCellKind::parse(&kind)?,
                span_id,
                head_offset,
                style_id,
                selectable,
                selected,
                renderer_selected,
            });
        }
        Ok(Self { cells: compact_cells, span_ids, style_ids })
    }

    fn to_native(&self) -> BindingResult<Vec<NativeFrameCell>> {
        self.cells
            .iter()
            .map(|cell| {
                let style_id = self
                    .style_ids
                    .get(usize::try_from(cell.style_id).map_err(|_| {
                        BindingError::internal("native compact frame style identifier overflowed")
                    })?)
                    .ok_or_else(|| {
                        BindingError::internal("native compact frame style identifier was missing")
                    })?
                    .clone();
                let span_id = cell
                    .span_id
                    .map(|span_id| {
                        self.span_ids
                            .get(usize::try_from(span_id).map_err(|_| {
                                BindingError::internal(
                                    "native compact frame span identifier overflowed",
                                )
                            })?)
                            .ok_or_else(|| {
                                BindingError::internal(
                                    "native compact frame span identifier was missing",
                                )
                            })
                            .cloned()
                    })
                    .transpose()?;
                Ok(NativeFrameCell {
                    kind: cell.kind.as_str().to_owned(),
                    span_id,
                    head_offset: cell.head_offset,
                    style_id,
                    selectable: cell.selectable,
                    selected: cell.selected,
                    renderer_selected: cell.renderer_selected,
                })
            })
            .collect()
    }
}

fn compact_frame_string_index(
    value: String,
    values: &mut Vec<String>,
    indexes: &mut BTreeMap<String, u32>,
) -> BindingResult<u32> {
    if let Some(index) = indexes.get(value.as_str()) {
        return Ok(*index);
    }
    let index = u32::try_from(values.len()).map_err(|_| {
        BindingError::internal("native compact frame string table exceeded Node-API range")
    })?;
    indexes.insert(value.clone(), index);
    values.push(value);
    Ok(index)
}

#[derive(Debug)]
struct CompactFrameSpan {
    id: u32,
    row: u32,
    column: u32,
    width: u32,
    text_start: u32,
    text_end: u32,
    style_id: u32,
    source_start: Option<u32>,
    source_end: Option<u32>,
    source_node: Option<u32>,
    selectable: bool,
    selected: bool,
    renderer_selected: bool,
}

fn compact_frame_string_value(values: &[String], index: u32, label: &str) -> BindingResult<String> {
    values
        .get(usize::try_from(index).map_err(|_| {
            BindingError::internal(format!("native compact frame {label} identifier overflowed"))
        })?)
        .cloned()
        .ok_or_else(|| BindingError::internal(format!("native compact frame {label} was missing")))
}

fn arc_allocation_size<T>() -> BindingResult<usize> {
    let counters = size_of::<usize>().checked_mul(2).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    counters.checked_add(size_of::<T>()).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })
}

fn compact_frame_cells_resident_bytes(cells: &Arc<CompactFrameCells>) -> BindingResult<usize> {
    let cells = cells.as_ref();
    let mut total = arc_allocation_size::<CompactFrameCells>()?;
    add_capacity::<CompactFrameCell>(&mut total, cells.cells.capacity())?;
    add_capacity::<String>(&mut total, cells.span_ids.capacity())?;
    add_capacity::<String>(&mut total, cells.style_ids.capacity())?;
    for value in cells.span_ids.iter().chain(cells.style_ids.iter()) {
        add_string_capacity(&mut total, value)?;
    }
    Ok(total)
}

#[derive(Debug)]
struct CompactNativeFrame {
    frame_hash: String,
    unicode_profile: String,
    columns: u32,
    rows: u32,
    spans: Vec<CompactFrameSpan>,
    span_texts: String,
    style_ids: Vec<String>,
    source_nodes: Vec<String>,
    cells: Arc<CompactFrameCells>,
    cursor: Option<crate::NativeFrameCursor>,
}

impl CompactNativeFrame {
    fn from_native(frame: NativeFrameSnapshot) -> BindingResult<Self> {
        let NativeFrameSnapshot {
            frame_hash,
            unicode_profile,
            columns,
            rows,
            spans,
            cells,
            cursor,
        } = frame;
        let mut compact_spans = Vec::with_capacity(spans.len());
        let mut span_texts = String::new();
        let mut style_ids = Vec::new();
        let mut style_indexes = BTreeMap::new();
        let mut source_nodes = Vec::new();
        let mut source_node_indexes = BTreeMap::new();
        for span in spans {
            let NativeFrameSpan {
                id,
                row,
                column,
                width,
                text,
                style_id,
                source_start,
                source_end,
                source_node,
                selectable,
                selected,
                renderer_selected,
            } = span;
            let id = id.parse::<u32>().map_err(|_| {
                BindingError::internal("native frame span identifier was not numeric")
            })?;
            let text_start = u32::try_from(span_texts.len()).map_err(|_| {
                BindingError::internal("native compact frame text exceeded Node-API range")
            })?;
            span_texts.push_str(&text);
            let text_end = u32::try_from(span_texts.len()).map_err(|_| {
                BindingError::internal("native compact frame text exceeded Node-API range")
            })?;
            let style_id =
                compact_frame_string_index(style_id, &mut style_ids, &mut style_indexes)?;
            let source_node = source_node
                .map(|value| {
                    compact_frame_string_index(value, &mut source_nodes, &mut source_node_indexes)
                })
                .transpose()?;
            compact_spans.push(CompactFrameSpan {
                id,
                row,
                column,
                width,
                text_start,
                text_end,
                style_id,
                source_start,
                source_end,
                source_node,
                selectable,
                selected,
                renderer_selected,
            });
        }
        Ok(Self {
            frame_hash,
            unicode_profile,
            columns,
            rows,
            spans: compact_spans,
            span_texts,
            style_ids,
            source_nodes,
            cells: Arc::new(CompactFrameCells::from_native(cells)?),
            cursor,
        })
    }

    fn to_native(&self) -> BindingResult<NativeFrameSnapshot> {
        Ok(NativeFrameSnapshot {
            frame_hash: self.frame_hash.clone(),
            unicode_profile: self.unicode_profile.clone(),
            columns: self.columns,
            rows: self.rows,
            spans: self
                .spans
                .iter()
                .map(|span| {
                    Ok(NativeFrameSpan {
                        id: span.id.to_string(),
                        row: span.row,
                        column: span.column,
                        width: span.width,
                        text: self
                            .span_texts
                            .get(
                                usize::try_from(span.text_start).map_err(|_| {
                                    BindingError::internal(
                                        "native compact frame text start overflowed",
                                    )
                                })?
                                    ..usize::try_from(span.text_end).map_err(|_| {
                                        BindingError::internal(
                                            "native compact frame text end overflowed",
                                        )
                                    })?,
                            )
                            .ok_or_else(|| {
                                BindingError::internal(
                                    "native compact frame text range was missing",
                                )
                            })?
                            .to_owned(),
                        style_id: compact_frame_string_value(
                            &self.style_ids,
                            span.style_id,
                            "style",
                        )?,
                        source_start: span.source_start,
                        source_end: span.source_end,
                        source_node: span
                            .source_node
                            .map(|index| {
                                compact_frame_string_value(&self.source_nodes, index, "source node")
                            })
                            .transpose()?,
                        selectable: span.selectable,
                        selected: span.selected,
                        renderer_selected: span.renderer_selected,
                    })
                })
                .collect::<BindingResult<Vec<_>>>()?,
            cells: self.cells.to_native()?,
            cursor: self.cursor.clone(),
        })
    }
}

fn compact_native_frame_resident_bytes(frame: &CompactNativeFrame) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &frame.frame_hash)?;
    add_string_capacity(&mut total, &frame.unicode_profile)?;
    add_capacity::<CompactFrameSpan>(&mut total, frame.spans.capacity())?;
    add_resident_bytes(&mut total, frame.span_texts.capacity())?;
    for values in [&frame.style_ids, &frame.source_nodes] {
        add_capacity::<String>(&mut total, values.capacity())?;
        for value in values.iter() {
            add_string_capacity(&mut total, value)?;
        }
    }
    if let Some(cursor) = frame.cursor.as_ref() {
        add_string_capacity(&mut total, &cursor.shape)?;
    }
    add_resident_bytes(&mut total, compact_frame_cells_resident_bytes(&frame.cells)?)?;
    Ok(total)
}

#[derive(Debug)]
struct CompactNativeAppliedCommit {
    transaction: String,
    session_generation: String,
    scene_revision: String,
    root_epoch: String,
    columns: u32,
    rows: u32,
    frame: String,
    geometry: NativeInteractionGeometry,
    native_frame: CompactNativeFrame,
    ansi_spans: Vec<NativeAnsiSpan>,
}

impl CompactNativeAppliedCommit {
    fn from_native(applied: NativeAppliedCommit) -> BindingResult<Self> {
        let NativeAppliedCommit {
            transaction,
            session_generation,
            scene_revision,
            root_epoch,
            columns,
            rows,
            frame,
            geometry,
            native_frame,
            ansi_spans,
        } = applied;
        Ok(Self {
            transaction,
            session_generation,
            scene_revision,
            root_epoch,
            columns,
            rows,
            frame,
            geometry,
            native_frame: CompactNativeFrame::from_native(native_frame)?,
            ansi_spans,
        })
    }

    fn to_native(&self) -> BindingResult<NativeAppliedCommit> {
        Ok(NativeAppliedCommit {
            transaction: self.transaction.clone(),
            session_generation: self.session_generation.clone(),
            scene_revision: self.scene_revision.clone(),
            root_epoch: self.root_epoch.clone(),
            columns: self.columns,
            rows: self.rows,
            frame: self.frame.clone(),
            geometry: self.geometry.clone(),
            native_frame: self.native_frame.to_native()?,
            ansi_spans: self.ansi_spans.clone(),
        })
    }
}

fn compact_native_applied_resident_bytes(
    applied: &CompactNativeAppliedCommit,
) -> BindingResult<usize> {
    let mut total = arc_allocation_size::<CompactNativeAppliedCommit>()?;
    for value in [
        &applied.transaction,
        &applied.session_generation,
        &applied.scene_revision,
        &applied.root_epoch,
        &applied.frame,
    ] {
        add_string_capacity(&mut total, value)?;
    }
    add_resident_bytes(&mut total, native_interaction_geometry_resident_bytes(&applied.geometry)?)?;
    add_capacity::<NativeAnsiSpan>(&mut total, applied.ansi_spans.capacity())?;
    add_resident_bytes(&mut total, compact_native_frame_resident_bytes(&applied.native_frame)?)?;
    Ok(total)
}

#[derive(Debug)]
struct CompactNativeEvent {
    kind: String,
    transaction: String,
    node_count: u32,
    applied: Option<Arc<CompactNativeAppliedCommit>>,
}

impl CompactNativeEvent {
    fn from_native(event: NativeEvent) -> BindingResult<Self> {
        let NativeEvent { kind, transaction, node_count, applied } = event;
        let applied =
            applied.map(CompactNativeAppliedCommit::from_native).transpose()?.map(Arc::new);
        Ok(Self { kind, transaction, node_count, applied })
    }

    fn into_native(self) -> BindingResult<NativeEvent> {
        Ok(NativeEvent {
            kind: self.kind,
            transaction: self.transaction,
            node_count: self.node_count,
            applied: self.applied.as_ref().map(|applied| applied.to_native()).transpose()?,
        })
    }
}

fn compact_native_event_resident_bytes(event: &CompactNativeEvent) -> BindingResult<usize> {
    let mut total = size_of::<CompactNativeEvent>();
    add_string_capacity(&mut total, &event.kind)?;
    add_string_capacity(&mut total, &event.transaction)?;
    if let Some(applied) = event.applied.as_ref() {
        add_resident_bytes(&mut total, compact_native_applied_resident_bytes(applied)?)?;
    }
    Ok(total)
}

#[cfg(test)]
mod resident_accounting_tests {
    use std::sync::Arc;

    use super::{
        CompactFrameCell, CompactFrameCells, CompactNativeFrame, NativeFrameCell,
        NativeFrameSnapshot, NativeFrameSpan, add_capacity, arc_allocation_size,
        compact_frame_cells_resident_bytes,
    };
    use crate::NativeFrameCursor;

    fn cell(kind: &str, span_id: Option<&str>, style_id: &str) -> NativeFrameCell {
        NativeFrameCell {
            kind: kind.to_owned(),
            span_id: span_id.map(str::to_owned),
            head_offset: None,
            style_id: style_id.to_owned(),
            selectable: true,
            selected: false,
            renderer_selected: false,
        }
    }

    #[test]
    fn compact_cells_round_trip_without_public_drift() {
        let expected = vec![
            cell("empty", None, "0"),
            cell("head", Some("0"), "1"),
            NativeFrameCell { head_offset: Some(1), ..cell("continuation", Some("0"), "1") },
        ];
        let compact = CompactFrameCells::from_native(expected.clone()).expect("compact cells");
        let rebuilt = compact.to_native().expect("native cells");

        assert_eq!(rebuilt.len(), expected.len());
        for (actual, expected) in rebuilt.iter().zip(expected) {
            assert_eq!(actual.kind, expected.kind);
            assert_eq!(actual.span_id, expected.span_id);
            assert_eq!(actual.head_offset, expected.head_offset);
            assert_eq!(actual.style_id, expected.style_id);
            assert_eq!(actual.selectable, expected.selectable);
            assert_eq!(actual.selected, expected.selected);
            assert_eq!(actual.renderer_selected, expected.renderer_selected);
        }
    }

    #[test]
    fn compact_frame_round_trips_every_public_field() {
        let expected = NativeFrameSnapshot {
            frame_hash: String::from("frame-hash"),
            unicode_profile: String::from("unicode-profile"),
            columns: 3,
            rows: 1,
            spans: vec![
                NativeFrameSpan {
                    id: String::from("7"),
                    row: 0,
                    column: 0,
                    width: 2,
                    text: String::from("🙂"),
                    style_id: String::from("style-a"),
                    source_start: Some(4),
                    source_end: Some(8),
                    source_node: Some(String::from("source-a")),
                    selectable: true,
                    selected: true,
                    renderer_selected: false,
                },
                NativeFrameSpan {
                    id: String::from("12"),
                    row: 0,
                    column: 2,
                    width: 1,
                    text: String::from("x"),
                    style_id: String::from("style-b"),
                    source_start: None,
                    source_end: None,
                    source_node: None,
                    selectable: false,
                    selected: false,
                    renderer_selected: true,
                },
            ],
            cells: vec![
                cell("head", Some("7"), "style-a"),
                NativeFrameCell {
                    head_offset: Some(1),
                    ..cell("continuation", Some("7"), "style-a")
                },
                NativeFrameCell {
                    selectable: false,
                    renderer_selected: true,
                    ..cell("head", Some("12"), "style-b")
                },
            ],
            cursor: Some(NativeFrameCursor {
                column: 2,
                row: 0,
                visible: true,
                shape: String::from("bar"),
            }),
        };
        let rebuilt = CompactNativeFrame::from_native(expected.clone())
            .expect("compact frame")
            .to_native()
            .expect("native frame");

        assert_eq!(rebuilt.frame_hash, expected.frame_hash);
        assert_eq!(rebuilt.unicode_profile, expected.unicode_profile);
        assert_eq!((rebuilt.columns, rebuilt.rows), (expected.columns, expected.rows));
        assert_eq!(rebuilt.spans.len(), expected.spans.len());
        for (actual, expected) in rebuilt.spans.iter().zip(&expected.spans) {
            assert_eq!(actual.id, expected.id);
            assert_eq!(
                (actual.row, actual.column, actual.width),
                (expected.row, expected.column, expected.width)
            );
            assert_eq!(actual.text, expected.text);
            assert_eq!(actual.style_id, expected.style_id);
            assert_eq!(
                (actual.source_start, actual.source_end),
                (expected.source_start, expected.source_end)
            );
            assert_eq!(actual.source_node, expected.source_node);
            assert_eq!(
                (actual.selectable, actual.selected, actual.renderer_selected),
                (expected.selectable, expected.selected, expected.renderer_selected)
            );
        }
        assert_eq!(rebuilt.cells.len(), expected.cells.len());
        for (actual, expected) in rebuilt.cells.iter().zip(&expected.cells) {
            assert_eq!(actual.kind, expected.kind);
            assert_eq!(actual.span_id, expected.span_id);
            assert_eq!(actual.head_offset, expected.head_offset);
            assert_eq!(actual.style_id, expected.style_id);
            assert_eq!(
                (actual.selectable, actual.selected, actual.renderer_selected),
                (expected.selectable, expected.selected, expected.renderer_selected)
            );
        }
        let actual_cursor = rebuilt.cursor.expect("rebuilt cursor");
        let expected_cursor = expected.cursor.expect("expected cursor");
        assert_eq!(
            (actual_cursor.column, actual_cursor.row),
            (expected_cursor.column, expected_cursor.row)
        );
        assert_eq!(actual_cursor.visible, expected_cursor.visible);
        assert_eq!(actual_cursor.shape, expected_cursor.shape);
    }

    #[test]
    fn compact_cells_keep_dense_resident_bytes_below_string_cells() {
        let cells = (0..(80 * 512)).map(|_| cell("empty", None, "0")).collect::<Vec<_>>();
        let uncompact_bytes =
            std::mem::size_of::<NativeFrameCell>().checked_mul(cells.len()).expect("cell bytes")
                + cells
                    .iter()
                    .map(|cell| cell.kind.capacity() + cell.style_id.capacity())
                    .sum::<usize>();
        let compact = Arc::new(CompactFrameCells::from_native(cells).expect("compact cells"));

        assert!(
            compact_frame_cells_resident_bytes(&compact).expect("resident bytes") < uncompact_bytes
        );
    }

    #[test]
    fn representative_dense_cell_patterns_fit_the_default_limit() {
        for pattern in
            [("head", Some("0"), "0"), ("continuation", Some("0"), "1"), ("empty", None, "2")]
        {
            let cells =
                (0..(80 * 512)).map(|_| cell(pattern.0, pattern.1, pattern.2)).collect::<Vec<_>>();
            let compact = Arc::new(CompactFrameCells::from_native(cells).expect("compact cells"));
            let resident_bytes =
                compact_frame_cells_resident_bytes(&compact).expect("resident bytes");

            assert!(
                resident_bytes <= super::DEFAULT_OUTPUT_BYTES,
                "{} cells exceeded the resident limit: {resident_bytes}",
                pattern.0
            );
        }
    }

    #[test]
    fn compact_cell_arc_is_counted_once() {
        let compact = Arc::new(CompactFrameCells {
            cells: vec![CompactFrameCell {
                kind: super::CompactFrameCellKind::Empty,
                span_id: None,
                head_offset: None,
                style_id: 0,
                selectable: false,
                selected: false,
                renderer_selected: false,
            }],
            span_ids: Vec::new(),
            style_ids: vec![String::from("0")],
        });
        let expected = arc_allocation_size::<CompactFrameCells>().expect("arc bytes")
            + std::mem::size_of::<CompactFrameCell>()
                .checked_mul(compact.cells.len())
                .expect("cell bytes")
            + std::mem::size_of::<String>()
                .checked_mul(compact.style_ids.capacity())
                .expect("style table bytes")
            + compact.style_ids[0].capacity();

        assert_eq!(compact_frame_cells_resident_bytes(&compact).expect("resident bytes"), expected);
    }

    #[test]
    fn resident_capacity_multiplication_is_overflow_safe() {
        let mut total = 0;
        assert!(add_capacity::<u128>(&mut total, usize::MAX).is_err());
    }
}

#[derive(Debug)]
enum PendingWork {
    Commit(PendingCommit),
    Input(PendingInput),
    Resize { pending: PendingInput, columns: u16, rows: u16 },
}

#[derive(Debug, Clone)]
struct CommitFailure {
    error: BindingError,
    transaction: Option<u64>,
    recovery_required: bool,
}

#[derive(Debug)]
enum CompletedCommit {
    Event { event: Box<CompactNativeEvent>, resident_bytes: usize, applied_resident_bytes: usize },
    Error(CommitFailure),
}

impl CompletedCommit {
    fn resident_bytes(&self) -> usize {
        match self {
            Self::Event { resident_bytes, .. } => *resident_bytes,
            Self::Error(_) => 0,
        }
    }

    fn applied(&self) -> Option<&Arc<CompactNativeAppliedCommit>> {
        match self {
            Self::Event { event, .. } => event.applied.as_ref(),
            Self::Error(_) => None,
        }
    }
}

#[derive(Debug)]
enum CompletedInput {
    Event(Box<PendingInput>),
    Error(BindingError),
    /// An admission that could not be routed after a terminal recovery
    /// failure. Keep its sequence and admission witness so the host can
    /// settle the originating input operation instead of losing it.
    Unavailable(Box<PendingInput>),
}

#[derive(Debug, Clone)]
enum InputDrainEntry {
    Event(PendingInput),
    Unavailable(PendingInput),
}

impl InputDrainEntry {
    fn pending(&self) -> &PendingInput {
        match self {
            Self::Event(pending) | Self::Unavailable(pending) => pending,
        }
    }

    fn protocol_event(&self) -> Option<ProtocolSemanticEvent> {
        match self {
            Self::Event(pending) => pending.protocol_event.clone(),
            Self::Unavailable(_) => None,
        }
    }

    fn native_event(&self) -> BindingResult<NativeInputEvent> {
        match self {
            Self::Event(pending) => native_input_event(pending),
            Self::Unavailable(pending) => native_input_unavailable_event(pending),
        }
    }
}

#[derive(Debug)]
pub(super) struct InputDrain {
    pub(super) bytes: Vec<u8>,
    pub(super) admissions: Vec<NativeInputAdmission>,
    pub(super) events: Vec<NativeInputEvent>,
}

#[derive(Debug)]
pub(super) struct InputFeedAck {
    pub(super) count: u32,
    pub(super) admission_id: Option<String>,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "Session admission and lifecycle gates are independent state bits."
)]
pub(super) struct SessionState {
    disposed: bool,
    worker_failure: Option<BindingError>,
    output_desynchronized: bool,
    full_frame_pending: bool,
    recovery_transaction: Option<u64>,
    work: VecDeque<PendingWork>,
    completed: VecDeque<CompletedCommit>,
    completed_input: VecDeque<CompletedInput>,
    in_flight: usize,
    in_flight_commits: usize,
    in_flight_input: usize,
    event_limit: usize,
    input_parser: InputParser,
    assembler: Option<TerminalEventAssembler>,
    frame_columns: u16,
    frame_rows: u16,
    next_input_timestamp: u64,
    input_deadline_generation: u64,
    next_input_admission: u64,
    last_frame_revision: Option<u64>,
    last_applied_commit: Option<AppliedCommit>,
    last_input_observation: Option<NativeInputObservation>,
    last_event_observations: Vec<NativeEventObservation>,
    #[cfg(test)]
    last_graphics: Option<GraphicsFramePlan>,
    last_failed_commit_transaction: Option<u64>,
    last_failed_commit_requires_recovery: bool,
    output: VecDeque<OutputRecord>,
    maximum_output: usize,
    completed_event_bytes: usize,
    maximum_pending_work_bytes: usize,
    pending_work_bytes: usize,
}

impl Default for SessionState {
    fn default() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }
}

impl SessionState {
    fn with_event_limit(event_limit: usize) -> Self {
        let assembler =
            SessionId::new(1).ok().and_then(|session| TerminalEventAssembler::new(session).ok());
        Self {
            disposed: false,
            worker_failure: None,
            output_desynchronized: false,
            full_frame_pending: false,
            recovery_transaction: None,
            work: VecDeque::new(),
            completed: VecDeque::new(),
            completed_input: VecDeque::new(),
            in_flight: 0,
            in_flight_commits: 0,
            in_flight_input: 0,
            event_limit: event_limit.max(1),
            input_parser: InputParser::new(),
            assembler,
            frame_columns: DEFAULT_COLUMNS,
            frame_rows: DEFAULT_ROWS,
            next_input_timestamp: 1,
            input_deadline_generation: 0,
            next_input_admission: 1,
            last_frame_revision: None,
            last_applied_commit: None,
            last_input_observation: None,
            last_event_observations: Vec::new(),
            #[cfg(test)]
            last_graphics: None,
            last_failed_commit_transaction: None,
            last_failed_commit_requires_recovery: false,
            output: VecDeque::new(),
            maximum_output: DEFAULT_OUTPUT_BYTES,
            completed_event_bytes: 0,
            maximum_pending_work_bytes: DEFAULT_PENDING_WORK_BYTES,
            pending_work_bytes: 0,
        }
    }
}

impl SessionState {
    fn dispose(&mut self) -> BindingResult<()> {
        if self.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }

        self.disposed = true;
        self.work.clear();
        self.last_applied_commit = None;
        self.clear_completed();
        self.completed_input.clear();
        self.pending_work_bytes = 0;
        self.in_flight = 0;
        self.in_flight_commits = 0;
        self.in_flight_input = 0;
        self.input_parser.clear();
        self.assembler = None;
        self.last_frame_revision = None;
        self.last_input_observation = None;
        self.last_event_observations.clear();
        #[cfg(test)]
        {
            self.last_graphics = None;
        }
        self.next_input_timestamp = 1;
        self.input_deadline_generation = 0;
        self.next_input_admission = 1;
        self.output.clear();
        self.full_frame_pending = false;
        self.recovery_transaction = None;
        self.last_failed_commit_transaction = None;
        self.last_failed_commit_requires_recovery = false;
        Ok(())
    }

    fn clear_completed(&mut self) {
        self.completed.clear();
        self.completed_event_bytes =
            self.last_applied_commit.as_ref().map_or(0, |applied| applied.applied_resident_bytes);
    }

    fn take_completed_front(&mut self) -> BindingResult<Option<CompletedCommit>> {
        let Some(completed) = self.completed.front() else { return Ok(None) };
        let resident_bytes = completed.resident_bytes();
        let retained_applied_bytes = match completed {
            CompletedCommit::Event { event, applied_resident_bytes, .. }
                if self.last_applied_commit.as_ref().is_some_and(|applied| {
                    event
                        .applied
                        .as_ref()
                        .is_some_and(|candidate| Arc::ptr_eq(&applied.applied, candidate))
                }) =>
            {
                *applied_resident_bytes
            }
            CompletedCommit::Event { .. } | CompletedCommit::Error(_) => 0,
        };
        let released_bytes =
            resident_bytes.checked_sub(retained_applied_bytes).ok_or_else(|| {
                BindingError::internal(
                    "native completed event resident-byte accounting underflowed",
                )
            })?;
        let remaining =
            self.completed_event_bytes.checked_sub(released_bytes).ok_or_else(|| {
                BindingError::internal(
                    "native completed event resident-byte accounting underflowed",
                )
            })?;
        let completed = self.completed.pop_front().ok_or_else(|| {
            BindingError::internal("native completion queue changed while draining")
        })?;
        self.completed_event_bytes = remaining;
        Ok(Some(completed))
    }

    fn reserve_completed_event(&mut self, resident_bytes: usize) -> BindingResult<()> {
        let next = self.completed_event_bytes.checked_add(resident_bytes).ok_or_else(|| {
            BindingError::internal("native completed event resident-byte accounting overflowed")
        })?;
        if next > self.maximum_output {
            return Err(BindingError::invalid_state(format!(
                "native completed frame payload exceeds resident byte limit ({} > {})",
                next, self.maximum_output
            )));
        }
        self.completed_event_bytes = next;
        Ok(())
    }

    fn release_completed_event(&mut self, resident_bytes: usize) -> BindingResult<()> {
        self.completed_event_bytes =
            self.completed_event_bytes.checked_sub(resident_bytes).ok_or_else(|| {
                BindingError::internal(
                    "native completed event resident-byte accounting underflowed",
                )
            })?;
        Ok(())
    }

    fn checked_pending_work_total(&self, additional: usize) -> BindingResult<usize> {
        let next = self.pending_work_bytes.checked_add(additional).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        if next > self.maximum_pending_work_bytes {
            return Err(BindingError::invalid_state(format!(
                "native pending work exceeds resident byte limit ({} > {})",
                next, self.maximum_pending_work_bytes
            )));
        }
        Ok(next)
    }

    fn release_pending_work(&mut self, resident_bytes: usize) -> BindingResult<()> {
        self.pending_work_bytes =
            self.pending_work_bytes.checked_sub(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting underflowed")
            })?;
        Ok(())
    }

    fn replace_pending_work_resident(
        &mut self,
        previous_bytes: usize,
        next_bytes: usize,
    ) -> BindingResult<()> {
        let without_previous =
            self.pending_work_bytes.checked_sub(previous_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting underflowed")
            })?;
        let next = without_previous.checked_add(next_bytes).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        if next > self.maximum_pending_work_bytes {
            return Err(BindingError::invalid_state(format!(
                "native pending work exceeds resident byte limit ({} > {})",
                next, self.maximum_pending_work_bytes
            )));
        }
        self.pending_work_bytes = next;
        Ok(())
    }

    fn replace_last_applied_commit(&mut self, next: AppliedCommit) -> BindingResult<()> {
        let previous_bytes = self.last_applied_commit.as_ref().and_then(|previous| {
            let retained_by_completion = self.completed.iter().any(|completion| {
                completion.applied().is_some_and(|applied| Arc::ptr_eq(&previous.applied, applied))
            });
            (!retained_by_completion).then_some(previous.applied_resident_bytes)
        });
        if let Some(previous_bytes) = previous_bytes {
            self.release_completed_event(previous_bytes)?;
        }
        self.last_applied_commit = Some(next);
        Ok(())
    }

    fn has_pending_work(&self) -> bool {
        self.pending_work_len() > 0
    }

    fn pending_work_len(&self) -> usize {
        self.work
            .len()
            .saturating_add(self.in_flight)
            .saturating_add(self.completed.len())
            .saturating_add(self.completed_input.len())
    }

    fn pending_commit_len(&self) -> usize {
        self.work
            .iter()
            .filter(|work| matches!(work, PendingWork::Commit(_)))
            .count()
            .saturating_add(self.in_flight_commits)
            .saturating_add(self.completed.len())
    }

    fn pending_input_len(&self) -> usize {
        self.work
            .iter()
            .filter(|work| matches!(work, PendingWork::Input(_) | PendingWork::Resize { .. }))
            .count()
            .saturating_add(self.in_flight_input)
            .saturating_add(self.completed_input.len())
    }

    fn pending_output_bytes(&self) -> usize {
        self.output.iter().fold(0usize, |total, record| {
            total.saturating_add(record.bytes.len().saturating_sub(record.offset))
        })
    }

    fn assembler(&self) -> BindingResult<&TerminalEventAssembler> {
        self.assembler
            .as_ref()
            .ok_or_else(|| BindingError::internal("native event assembler is unavailable"))
    }

    fn has_ready_work(&self) -> bool {
        !self.completed.is_empty() || !self.completed_input.is_empty()
    }

    fn ensure_worker_available(&self) -> BindingResult<()> {
        self.worker_failure.clone().map_or(Ok(()), Err)
    }

    fn ensure_output_synchronized(&self) -> BindingResult<()> {
        if self.output_desynchronized { Err(output_recovery_error()) } else { Ok(()) }
    }

    fn ensure_input_drain_available(&self) -> BindingResult<()> {
        if self.output_desynchronized
            && (self.worker_failure.is_none()
                || self
                    .completed_input
                    .iter()
                    .any(|result| matches!(result, CompletedInput::Event(_))))
        {
            return Err(output_recovery_error());
        }
        Ok(())
    }
}

#[cfg(test)]
mod pending_work_accounting_tests {
    use super::{
        CommitContext, DEFAULT_PENDING_WORK_BYTES, InputEvent, PendingInput, SessionState,
        TerminalInputEvent, pending_input_resident_bytes, replace_pending_input_context,
    };

    fn pending_input(context: CommitContext) -> PendingInput {
        let mut pending = PendingInput {
            protocol_event: None,
            record: TerminalInputEvent {
                session_generation: 1,
                route_generation: String::from("1"),
                event: InputEvent::Eof,
            },
            sequence: 1,
            target: None,
            hit_test: None,
            admission_id: 1,
            transaction: 0,
            context,
            pixel_authority_epoch: 1,
            resident_bytes: 0,
        };
        pending.resident_bytes = pending_input_resident_bytes(&pending).expect("resident bytes");
        pending
    }

    #[test]
    fn replacement_budget_rejects_before_context_installation() {
        let mut state = SessionState::with_event_limit(2);
        let mut pending = pending_input(CommitContext::default());
        let previous_bytes = pending.resident_bytes;
        let previous_context = pending.context.clone();
        state.pending_work_bytes = previous_bytes;
        let oversized = CommitContext {
            frame: Some("x".repeat(DEFAULT_PENDING_WORK_BYTES + 1)),
            ..CommitContext::default()
        };

        let error = replace_pending_input_context(&mut state, &mut pending, &oversized)
            .expect_err("replacement must fail before admission");

        assert!(error.message().contains("pending work"));
        assert_eq!(state.pending_work_bytes, previous_bytes);
        assert_eq!(pending.resident_bytes, previous_bytes);
        assert_eq!(pending.context.frame, previous_context.frame);
    }
}

fn release_reserved_completed_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    resident_bytes: usize,
) {
    if let Ok(mut guard) = state.lock() {
        if guard.disposed {
            signal.notify_all();
            return;
        }
        if let Err(error) = guard.release_completed_event(resident_bytes) {
            guard.worker_failure = Some(error);
        }
        signal.notify_all();
    }
}

#[derive(Clone)]
struct WakeNotifier {
    handler: Arc<Mutex<Option<WakeHandler>>>,
    dispatch: Arc<Mutex<()>>,
    #[cfg(test)]
    hook: Option<Arc<WakeDispatchHook>>,
}

impl WakeNotifier {
    fn dispatch_held(&self) -> BindingResult<()> {
        #[cfg(test)]
        if let Some(hook) = self.hook.as_ref() {
            hook.wait_if_armed();
        }
        let wake_handler = {
            let handler = self
                .handler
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
}

#[derive(Clone)]
struct NativeInputRoute {
    action_id: Option<String>,
    command: Option<BoundedText>,
    input_route: String,
}

struct RegisteredInputRoute {
    handle: CallbackHandle,
    route: NativeInputRoute,
}

struct EmittedCommand {
    action_id: String,
    command: BoundedText,
    input_route: String,
    target: Option<HostHandle>,
    token: CallbackToken,
}

struct NativeInputDispatch {
    command: Option<(EmittedCommand, Result<DispatchOutcome, sytui_frontend::DispatchError>)>,
    emitted: Option<EmittedCommand>,
    key: Result<DispatchOutcome, sytui_frontend::DispatchError>,
}

struct NativeInputDispatcher {
    dispatcher: SemanticDispatcher,
    emitted: Rc<RefCell<VecDeque<EmittedCommand>>>,
    routes: BTreeMap<CallbackToken, RegisteredInputRoute>,
}

impl NativeInputDispatcher {
    fn new() -> Self {
        Self {
            dispatcher: SemanticDispatcher::new(),
            emitted: Rc::new(RefCell::new(VecDeque::new())),
            routes: BTreeMap::new(),
        }
    }

    fn from_engine(engine: &Engine, target_bindings: &[TargetBinding]) -> BindingResult<Self> {
        let mut native = Self::new();
        let mut handles = Vec::new();
        for root in engine.roots() {
            collect_scene_handles(engine, root, &mut handles)?;
        }
        for handle in handles {
            let node = engine.node(handle).map_err(|error| {
                BindingError::internal(format!("native callback registration failed: {error}"))
            })?;
            let Some(token) = node.callback_token() else { continue };
            let target = if target_bindings.is_empty() {
                handle
            } else {
                bound_target_handle(handle, target_bindings)?
            };
            let expected_key = property_text(node.properties(), &["inputKey"]);
            let route = NativeInputRoute {
                action_id: property_text(node.properties(), &["actionId"]),
                command: property_bounded_text(node.properties(), "commandId"),
                input_route: property_text(node.properties(), &["inputRoute"])
                    .unwrap_or_else(|| String::from("keyboard")),
            };
            let callback_route = route.clone();
            let emitted = Rc::clone(&native.emitted);
            let callback = move |event: &ProtocolSemanticEvent| {
                let ProtocolSemanticEvent::Key { target, key, .. } = event else {
                    return;
                };
                let Some(expected_key) = expected_key.as_deref() else { return };
                let Some(command) = callback_route.command.clone() else { return };
                let Some(action_id) = callback_route.action_id.clone() else { return };
                if callback_route.input_route != "keyboard" || key.as_str() != expected_key {
                    return;
                }
                emitted.borrow_mut().push_back(EmittedCommand {
                    action_id,
                    command,
                    input_route: callback_route.input_route.clone(),
                    target: *target,
                    token,
                });
            };
            let registration = native
                .dispatcher
                .register_binding(
                    CallbackBinding::new(ViewId::from_handle(target), token),
                    callback,
                )
                .map_err(|error| {
                    BindingError::invalid_input(format!(
                        "native callback registration failed: {error}"
                    ))
                })?;
            native.routes.insert(token, RegisteredInputRoute { handle: registration, route });
        }
        Ok(native)
    }

    fn dispatch(&self, event: ProtocolSemanticEvent) -> NativeInputDispatch {
        self.emitted.borrow_mut().clear();
        let key = self.dispatcher.dispatch_event(event);
        let emitted = self.emitted.borrow_mut().pop_front();
        NativeInputDispatch { command: None, emitted, key }
    }

    fn dispatch_command(&self, dispatch: &mut NativeInputDispatch, sequence: EventSequence) {
        let Some(emitted) = dispatch.emitted.take() else { return };
        let event = ProtocolSemanticEvent::Command {
            sequence,
            target: emitted.target,
            token: emitted.token,
            command: emitted.command.clone(),
            outcome: CommandOutcome::Accepted,
        };
        let receipt = self.dispatcher.dispatch_event(event);
        dispatch.command = Some((emitted, receipt));
    }

    fn route(&self, receipt: DispatchOutcome) -> Option<&NativeInputRoute> {
        let token = receipt.token()?;
        let route = self.routes.get(&token)?;
        (receipt.registration() == Some(route.handle.registration())).then_some(&route.route)
    }
}

struct WorkerRuntime {
    engine: Engine,
    input_dispatcher: NativeInputDispatcher,
    terminal: NativeTerminal,
    pixel_surfaces: PixelSurfaceLedger,
    frame_columns: u16,
    frame_rows: u16,
    /// The last focus target admitted by the native interaction authority.
    /// Focus is explicit; an eligible node is never selected implicitly.
    focused_node: Option<HostHandle>,
    #[cfg(test)]
    render_delay_hook: Option<Arc<RenderDelayHook>>,
    #[cfg(test)]
    output_failure_hook: Option<Arc<OutputFailureHook>>,
}

impl WorkerRuntime {
    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The test boundary carries the ledger and independent terminal fault hooks."
        )
    )]
    fn new(
        terminal_mode: NativeTerminalMode,
        pixel_surfaces: PixelSurfaceLedger,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<&Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> BindingResult<Self> {
        #[cfg(test)]
        if let Some(error) = startup_error {
            return Err(error);
        }
        let terminal = match terminal_mode {
            NativeTerminalMode::Physical => {
                NativeTerminal::new(DEFAULT_COLUMNS, DEFAULT_ROWS, DEFAULT_OUTPUT_BYTES)?
            }
            NativeTerminalMode::Headless => {
                NativeTerminal::new_headless(DEFAULT_COLUMNS, DEFAULT_ROWS, DEFAULT_OUTPUT_BYTES)?
            }
        };
        #[cfg(test)]
        let terminal = if trusted_graphics {
            let mut terminal = terminal;
            terminal.enable_trusted_graphics_for_worker()?;
            terminal
        } else {
            terminal
        };
        #[cfg(test)]
        if let Some(hook) = restoration_hook {
            terminal.set_restoration_hook(hook);
        }
        #[cfg(test)]
        if let Some(hook) = output_delay_hook {
            terminal.set_output_delay_hook(Arc::clone(hook));
        }
        let engine_limits = Limits::new(
            MAX_BATCH_BYTES,
            NATIVE_ENGINE_MAX_RECORDS,
            MAX_NESTING_DEPTH,
            MAX_TEXT_BYTES,
            MAX_EVENT_BYTES,
            MAX_DIAGNOSTIC_BYTES,
            MAX_PENDING_COMMITS,
        )
        .map_err(|error| {
            BindingError::internal(format!("native engine limits are invalid: {error}"))
        })?;
        let mut runtime = Self {
            engine: Engine::with_limits(engine_limits),
            input_dispatcher: NativeInputDispatcher::new(),
            terminal,
            pixel_surfaces,
            frame_columns: DEFAULT_COLUMNS,
            frame_rows: DEFAULT_ROWS,
            focused_node: None,
            #[cfg(test)]
            render_delay_hook,
            #[cfg(test)]
            output_failure_hook,
        };
        let initial_epoch = runtime.pixel_surfaces.invalidate_authority(1)?;
        runtime.refresh_pixel_surface_authority(initial_epoch)?;
        Ok(runtime)
    }

    fn refresh_pixel_surface_authority(&mut self, epoch: u64) -> BindingResult<()> {
        let _ = self
            .pixel_surfaces
            .complete_authority_operation(epoch, self.terminal.trusted_pixel_surface_authority())?;
        Ok(())
    }

    #[cfg(test)]
    fn wait_for_render_release(&self) {
        if let Some(hook) = self.render_delay_hook.as_ref() {
            hook.wait_if_armed();
        }
    }

    #[cfg(test)]
    fn should_fail_output(&self) -> bool {
        self.output_failure_hook
            .as_ref()
            .is_some_and(|hook| hook.armed.swap(false, Ordering::AcqRel))
    }
}

struct WorkerHandle {
    state: Arc<Mutex<SessionState>>,
    signal: Arc<Condvar>,
    cancel: Arc<AtomicBool>,
    restoration_owner: Arc<NativeTerminalRestorationOwner>,
    finished: Arc<(Mutex<bool>, Condvar)>,
    join: Mutex<Option<JoinHandle<()>>>,
}

impl WorkerHandle {
    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The worker boundary carries terminal mode and test-only lifecycle hooks."
        )
    )]
    fn start(
        state: Arc<Mutex<SessionState>>,
        notifier: &WakeNotifier,
        terminal_mode: NativeTerminalMode,
        pixel_surfaces: PixelSurfaceLedger,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> Self {
        let signal = Arc::new(Condvar::new());
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_state = Arc::clone(&state);
        let worker_signal = Arc::clone(&signal);
        let worker_cancel = Arc::clone(&cancel);
        let worker_notifier = notifier.clone();
        let worker_finished = Arc::new((Mutex::new(false), Condvar::new()));
        let worker_finished_signal = Arc::clone(&worker_finished);
        let (startup_sender, startup_receiver) = sync_channel(1);
        let join = std::thread::spawn(move || {
            let runtime = WorkerRuntime::new(
                terminal_mode,
                pixel_surfaces,
                #[cfg(test)]
                render_delay_hook,
                #[cfg(test)]
                output_failure_hook,
                #[cfg(test)]
                output_delay_hook.as_ref(),
                #[cfg(test)]
                restoration_hook,
                #[cfg(test)]
                startup_error,
                #[cfg(test)]
                trusted_graphics,
            );
            match runtime {
                Ok(mut runtime) => {
                    if let Err(error) =
                        initialize_physical_input_parser(&worker_state, &runtime.terminal)
                    {
                        let _ = runtime.terminal.close();
                        publish_worker_outcome(
                            &worker_state,
                            &worker_signal,
                            &worker_notifier,
                            WorkerOutcome::Startup { error: error.clone() },
                        );
                        let _ = startup_sender.send(Err(error));
                        mark_worker_finished(&worker_finished_signal);
                        return;
                    }
                    let restoration_owner = runtime.terminal.restoration_owner();
                    let _ = startup_sender.send(Ok(Arc::clone(&restoration_owner)));
                    worker_loop(
                        &worker_state,
                        &worker_signal,
                        &worker_notifier,
                        runtime,
                        &worker_cancel,
                    );
                    mark_worker_finished(&worker_finished_signal);
                    restoration_owner.release_after_worker_quiesced();
                }
                Err(error) => {
                    publish_worker_outcome(
                        &worker_state,
                        &worker_signal,
                        &worker_notifier,
                        WorkerOutcome::Startup { error: error.clone() },
                    );
                    let _ = startup_sender.send(Err(error));
                    mark_worker_finished(&worker_finished_signal);
                }
            }
        });
        let restoration_owner = match startup_receiver.recv_timeout(WORKER_STARTUP_TIMEOUT) {
            Ok(Ok(restoration_owner)) => restoration_owner,
            Ok(Err(_)) => NativeTerminalRestorationOwner::noop(),
            Err(_) => {
                cancel.store(true, Ordering::Release);
                signal.notify_all();
                let error =
                    BindingError::internal("native session worker startup handshake failed");
                publish_worker_outcome(&state, &signal, notifier, WorkerOutcome::Startup { error });
                NativeTerminalRestorationOwner::noop()
            }
        };
        Self {
            state,
            signal,
            cancel,
            restoration_owner,
            finished: worker_finished,
            join: Mutex::new(Some(join)),
        }
    }

    fn notify(&self) {
        self.signal.notify_one();
    }

    fn request_restoration(&self) -> BindingResult<()> {
        if !self.restoration_owner.begin_restore()? {
            return Ok(());
        }
        let owner = Arc::clone(&self.restoration_owner);
        let result = std::thread::Builder::new()
            .name(String::from("sytui-native-terminal-restore"))
            .spawn(move || {
                let _ = owner.restore();
            });
        if result.is_err() {
            let error =
                BindingError::internal("native terminal restoration worker could not start");
            self.restoration_owner.cancel_restore(error.clone());
            return Err(error);
        }
        Ok(())
    }

    /// Request worker cancellation and wait for terminal IO to quiesce.
    fn stop_and_join(&self) -> BindingResult<()> {
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let deadline = shutdown_deadline();
        let mut finished = self.finished.0.lock().map_err(|_| {
            BindingError::internal("native session worker completion lock is poisoned")
        })?;
        while !*finished {
            let join_finished = self
                .join
                .lock()
                .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?
                .as_ref()
                .is_none_or(std::thread::JoinHandle::is_finished);
            if join_finished {
                *finished = true;
                break;
            }
            let remaining = remaining_shutdown_time(deadline);
            if remaining.is_zero() {
                return Err(BindingError::internal(
                    "native session worker did not quiesce before the shutdown deadline",
                ));
            }
            let (next_finished, wait_result) =
                self.finished.1.wait_timeout(finished, remaining).map_err(|_| {
                    BindingError::internal("native session worker completion lock is poisoned")
                })?;
            finished = next_finished;
            if wait_result.timed_out() && !*finished {
                return Err(BindingError::internal(
                    "native session worker did not quiesce before the shutdown deadline",
                ));
            }
        }
        drop(finished);
        let join = self
            .join
            .lock()
            .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?
            .take();
        let Some(join) = join else { return Ok(()) };
        if join.thread().id() == std::thread::current().id() {
            return Err(BindingError::internal("native session worker cannot join itself"));
        }
        join.join().map_err(|_| BindingError::internal("native session worker panicked"))
    }

    fn try_join_finished(&self) -> BindingResult<bool> {
        let mut join_slot = self
            .join
            .lock()
            .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?;
        let Some(join) = join_slot.as_ref() else { return Ok(true) };
        if !join.is_finished() {
            return Ok(false);
        }
        if join.thread().id() == std::thread::current().id() {
            return Err(BindingError::internal("native session worker cannot join itself"));
        }
        let join = join_slot
            .take()
            .ok_or_else(|| BindingError::internal("native session worker handle changed"))?;
        drop(join_slot);
        join.join().map_err(|_| BindingError::internal("native session worker panicked"))?;
        Ok(true)
    }
}

fn initialize_physical_input_parser(
    state: &Arc<Mutex<SessionState>>,
    terminal: &NativeTerminal,
) -> BindingResult<()> {
    let Some(generation) = terminal.physical_probe_generation() else {
        return Ok(());
    };
    let parser = InputParser::with_generation(generation.session(), generation.route()).map_err(
        |error| {
            BindingError::invalid_state(format!("native physical input generation failed: {error}"))
        },
    )?;
    let mut guard = state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
    guard.input_parser = parser;
    Ok(())
}

fn mark_worker_finished(finished: &Arc<(Mutex<bool>, Condvar)>) {
    if let Ok(mut done) = finished.0.lock() {
        *done = true;
        finished.1.notify_all();
    }
}

impl Drop for WorkerHandle {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.disposed = true;
            state.work.clear();
            state.completed_input.clear();
            state.pending_work_bytes = 0;
            state.last_applied_commit = None;
            state.clear_completed();
        }
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let worker_quiesced = self.try_join_finished().unwrap_or(false);
        if worker_quiesced {
            self.restoration_owner.release_after_worker_quiesced();
            let _ = self.request_restoration();
        }
    }
}

#[cfg(test)]
pub(super) struct RenderDelayHook {
    pub(super) armed: AtomicBool,
    pub(super) entered: Arc<std::sync::Barrier>,
    pub(super) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl RenderDelayHook {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: AtomicBool::new(true),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
        })
    }

    fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[cfg(test)]
pub(super) struct OutputFailureHook {
    pub(super) armed: AtomicBool,
}

#[expect(
    clippy::too_many_lines,
    reason = "Worker scheduling keeps authority, queue selection, and execution ordering together."
)]
fn worker_loop(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    mut runtime: WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) {
    loop {
        let work = {
            let Ok(mut guard) = state.lock() else { return };
            loop {
                if guard.disposed
                    || guard.worker_failure.is_some()
                    || cancel.load(Ordering::Acquire)
                {
                    return;
                }
                let work = if guard.output_desynchronized {
                    guard
                        .work
                        .iter()
                        .position(|work| {
                            matches!(
                                work,
                                PendingWork::Commit(pending)
                                    if pending.recovery_for.is_some()
                            )
                        })
                        .and_then(|index| guard.work.remove(index))
                } else {
                    guard.work.pop_front()
                };
                if let Some(work) = work {
                    guard.in_flight = guard.in_flight.saturating_add(1);
                    match work {
                        PendingWork::Commit(_) => {
                            guard.in_flight_commits = guard.in_flight_commits.saturating_add(1);
                        }
                        PendingWork::Input(_) | PendingWork::Resize { .. } => {
                            guard.in_flight_input = guard.in_flight_input.saturating_add(1);
                        }
                    }
                    break work;
                }
                if let Some(deadline) = runtime.terminal.next_runtime_kitty_reply_deadline() {
                    let Ok((next_guard, wait_result)) = signal.wait_timeout(guard, deadline) else {
                        return;
                    };
                    guard = next_guard;
                    if wait_result.timed_out() {
                        drop(guard);
                        let timeout_epoch = match runtime.pixel_surfaces.invalidate_authority(1) {
                            Ok(epoch) => epoch,
                            Err(error) => {
                                publish_worker_outcome(
                                    state,
                                    signal,
                                    notifier,
                                    WorkerOutcome::Startup { error },
                                );
                                return;
                            }
                        };
                        if let Err(error) = runtime.terminal.poll_runtime_kitty_replies_now() {
                            publish_worker_outcome(
                                state,
                                signal,
                                notifier,
                                WorkerOutcome::Startup { error },
                            );
                            return;
                        }
                        if let Err(error) = runtime.refresh_pixel_surface_authority(timeout_epoch) {
                            publish_worker_outcome(
                                state,
                                signal,
                                notifier,
                                WorkerOutcome::Startup { error },
                            );
                            return;
                        }
                        guard = match state.lock() {
                            Ok(guard) => guard,
                            Err(_) => return,
                        };
                    }
                } else {
                    guard = match signal.wait(guard) {
                        Ok(guard) => guard,
                        Err(_) => return,
                    };
                }
            }
        };

        let pixel_authority_epoch = match &work {
            PendingWork::Commit(pending) => pending.pixel_authority_epoch,
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                pending.pixel_authority_epoch
            }
        };
        if let Err(error) = runtime.pixel_surfaces.clear_authority() {
            match work {
                PendingWork::Commit(pending) => publish_worker_outcome(
                    state,
                    signal,
                    notifier,
                    WorkerOutcome::StartupCommit {
                        error,
                        transaction: pending.transaction,
                        full_frame: pending.context.full_frame,
                        resident_bytes: pending.resident_bytes,
                    },
                ),
                PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                    publish_input_worker_failure(
                        state,
                        signal,
                        notifier,
                        error,
                        pending.resident_bytes,
                    );
                }
            }
            return;
        }

        match work {
            PendingWork::Commit(pending) => {
                execute_commit(state, signal, notifier, &mut runtime, pending, cancel);
            }
            PendingWork::Input(pending) => {
                execute_input(state, signal, notifier, &mut runtime, pending);
            }
            PendingWork::Resize { pending, columns, rows } => {
                execute_resize(state, signal, notifier, &mut runtime, pending, columns, rows);
            }
        }
        if let Err(error) = runtime.refresh_pixel_surface_authority(pixel_authority_epoch) {
            publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
            return;
        }
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "Commit execution keeps candidate rendering and bounded output publication atomic."
)]
fn execute_commit(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingCommit,
    cancel: &Arc<AtomicBool>,
) {
    let full_frame = pending.context.full_frame;
    let recovery_for = pending.recovery_for;
    let transaction = pending.transaction;
    let pending_resident_bytes = pending.resident_bytes;
    if commit_is_stale(state, transaction, &pending.context) {
        publish_worker_outcome(
            state,
            signal,
            notifier,
            WorkerOutcome::StaleCommit {
                transaction,
                recovery: recovery_for.is_some(),
                resident_bytes: pending_resident_bytes,
            },
        );
        return;
    }

    #[cfg(test)]
    runtime.wait_for_render_release();

    let mut candidate = runtime.engine.clone();
    if full_frame {
        candidate.reset_frame_baseline();
    }
    let applied =
        apply_pending_commit(&mut candidate, &pending, &runtime.terminal, runtime.focused_node);
    let (event, frame, observables, input_dispatcher, hit_test, focused_node) = match applied {
        Ok(applied) => applied,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let event = match CompactNativeEvent::from_native(event) {
        Ok(event) => event,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let applied_witness = event.applied.clone();
    let applied_resident_bytes = event
        .applied
        .as_ref()
        .map(|applied| compact_native_applied_resident_bytes(applied))
        .transpose()
        .map(|bytes| bytes.unwrap_or(0));
    let applied_resident_bytes = match applied_resident_bytes {
        Ok(bytes) => bytes,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let completed_event_bytes = match compact_native_event_resident_bytes(&event) {
        Ok(bytes) => bytes,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    loop {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, true, pending_resident_bytes, false);
            signal.notify_all();
            return;
        }
        if completed_event_bytes > guard.maximum_output {
            let error = BindingError::invalid_state(format!(
                "native completed frame payload exceeds resident byte limit ({} > {})",
                completed_event_bytes, guard.maximum_output
            ));
            drop(guard);
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
        if completed_event_bytes <= guard.maximum_output.saturating_sub(guard.completed_event_bytes)
        {
            if let Err(error) = guard.reserve_completed_event(completed_event_bytes) {
                drop(guard);
                publish_worker_outcome(
                    state,
                    signal,
                    notifier,
                    WorkerOutcome::Commit {
                        error,
                        transaction,
                        full_frame,
                        resident_bytes: pending_resident_bytes,
                    },
                );
                return;
            }
            break;
        }
        if guard.completed.is_empty() {
            let error = guard
                .completed_event_bytes
                .checked_add(completed_event_bytes)
                .map_or_else(
                    || {
                        BindingError::internal(
                            "native completed event resident-byte accounting overflowed",
                        )
                    },
                    |required| {
                        BindingError::invalid_state(format!(
                            "native completed frame payload plus retained applied frame exceeds resident byte limit ({} > {})",
                            required, guard.maximum_output
                        ))
                    },
                );
            drop(guard);
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
        let Ok(guard) = signal.wait(guard) else {
            return;
        };
        drop(guard);
    }
    let output = match write_commit_output(
        state,
        signal,
        notifier,
        runtime,
        &frame,
        cancel,
        CommitOutputContext { full_frame, transaction, resident_bytes: pending_resident_bytes },
    ) {
        Ok(output) => output,
        Err(()) => {
            release_reserved_completed_event(state, signal, completed_event_bytes);
            return;
        }
    };
    let revision = frame.revision();
    let recovery_context = recovery_for.map(|_| pending.context.clone());
    let applied_context = pending.context.clone();
    let pixel_mouse_geometry = runtime.terminal.trusted_graphics_geometry();

    let output_len = output.len();
    let output_frame = pending.context.frame.clone().map_or_else(
        || {
            applied_witness.as_ref().map_or_else(
                || format!("native-{transaction}"),
                |applied| applied.native_frame.frame_hash.clone(),
            )
        },
        |frame| frame,
    );
    let output_root_epoch = pending.context.root_epoch;
    let mut output = Some(output);
    loop {
        let output_available = {
            let Ok(mut guard) = state.lock() else {
                release_reserved_completed_event(state, signal, completed_event_bytes);
                return;
            };
            if guard.disposed {
                finish_in_flight(&mut guard, true, pending_resident_bytes, false);
                signal.notify_all();
                return;
            }
            if output_len > guard.maximum_output.saturating_sub(guard.pending_output_bytes()) {
                let Ok(guard) = signal.wait(guard) else {
                    release_reserved_completed_event(state, signal, completed_event_bytes);
                    return;
                };
                drop(guard);
                false
            } else {
                true
            }
        };
        if !output_available {
            continue;
        }

        // Serialize publication of the ready edge with handler replacement.
        // The capacity check above may release the state lock while waiting;
        // reacquiring both locks in this order prevents a replacement from
        // rearming the same completion just before its worker wake.
        let Ok(_dispatch) = notifier.dispatch.lock() else {
            release_reserved_completed_event(state, signal, completed_event_bytes);
            return;
        };
        let Ok(mut guard) = state.lock() else {
            release_reserved_completed_event(state, signal, completed_event_bytes);
            return;
        };
        if guard.disposed {
            finish_in_flight(&mut guard, true, pending_resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        if let Some(output) = output.take() {
            if !output.is_empty() {
                guard.output.push_back(OutputRecord {
                    transaction,
                    frame: output_frame,
                    root_epoch: output_root_epoch,
                    bytes: output,
                    offset: 0,
                });
            }
        }
        guard.completed.push_back(CompletedCommit::Event {
            event: Box::new(event),
            resident_bytes: completed_event_bytes,
            applied_resident_bytes,
        });
        guard.last_frame_revision = Some(revision);
        if let Some(applied) = applied_witness {
            let next = AppliedCommit {
                transaction,
                context: pending.context,
                hit_test,
                applied,
                applied_resident_bytes,
                observables,
            };
            if let Err(error) = guard.replace_last_applied_commit(next) {
                guard.worker_failure = Some(error);
                finish_in_flight(&mut guard, true, pending_resident_bytes, false);
                signal.notify_all();
                return;
            }
            guard.last_input_observation = None;
            guard.last_event_observations.clear();
            #[cfg(test)]
            {
                guard.last_graphics = Some(frame.graphics().clone());
            }
        }
        if let Some(assembler) = guard.assembler.as_mut() {
            if let Some(geometry) = pixel_mouse_geometry.as_ref() {
                if let Ok(generation) = ProbeGeneration::new(
                    geometry.session_generation,
                    geometry.route_generation.clone(),
                ) {
                    assembler.set_mouse_geometry(
                        generation,
                        CellDimensions::new(geometry.cell_width, geometry.cell_height),
                    );
                } else {
                    assembler.clear_mouse_geometry();
                }
            } else {
                assembler.clear_mouse_geometry();
            }
        }
        if recovery_for.is_some() {
            guard.output_desynchronized = false;
            guard.full_frame_pending = false;
            guard.recovery_transaction = None;
            if let Some(context) = recovery_context.as_ref() {
                // Recovery retags input admitted while the output edge was uncertain,
                // including completions that were already published to native state.
                if let Err(error) = refresh_pending_input_witness(
                    &mut guard,
                    &candidate,
                    transaction,
                    context,
                    focused_node,
                ) {
                    guard.completed_input.push_back(CompletedInput::Error(error));
                }
                if let Err(error) = refresh_completed_input_witness(
                    &mut guard,
                    &candidate,
                    transaction,
                    context,
                    focused_node,
                ) {
                    guard.completed_input.push_back(CompletedInput::Error(error));
                }
            }
        } else if let Err(error) = refresh_pending_input_witness(
            &mut guard,
            &candidate,
            transaction,
            &applied_context,
            focused_node,
        ) {
            guard.completed_input.push_back(CompletedInput::Error(error));
        }
        runtime.engine = candidate;
        runtime.input_dispatcher = input_dispatcher;
        runtime.focused_node = focused_node;
        finish_in_flight(&mut guard, true, pending_resident_bytes, false);
        drop(guard);
        signal.notify_all();
        if ready_edge {
            let _ = notifier.dispatch_held();
        }
        return;
    }
}

#[derive(Clone, Copy)]
struct CommitOutputContext {
    full_frame: bool,
    transaction: u64,
    resident_bytes: usize,
}

fn write_commit_output(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    frame: &sytui_engine::CommittedFrame,
    cancel: &Arc<AtomicBool>,
    context: CommitOutputContext,
) -> Result<Vec<u8>, ()> {
    #[cfg(test)]
    let force_failure = runtime.should_fail_output();
    #[cfg(not(test))]
    let force_failure = false;
    let (write_result, expected_bytes) = if force_failure {
        (
            Err(CommittedFrameError::Output(BindingError::invalid_state(
                "native terminal output made partial progress",
            ))),
            None,
        )
    } else if frame.graphics().is_empty() && !runtime.terminal.has_graphics_state() {
        let envelope = KittyFrameEnvelope::new(frame.ansi().bytes().to_vec());
        let maximum_writes = envelope.len().max(1);
        (
            runtime
                .terminal
                .write_frame_envelope(&envelope, None, maximum_writes, cancel)
                .map_err(CommittedFrameError::Output),
            Some(envelope.len()),
        )
    } else {
        (
            runtime.terminal.write_committed_graphics_frame(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                DEFAULT_OUTPUT_BYTES,
                cancel,
            ),
            None,
        )
    };
    let receipt = match write_result {
        Ok(receipt) => receipt,
        Err(CommittedFrameError::Preparation(error)) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction: context.transaction,
                    full_frame: context.full_frame,
                    resident_bytes: context.resident_bytes,
                },
            );
            return Err(());
        }
        Err(CommittedFrameError::Output(error)) => {
            let _ = runtime.terminal.take_output(usize::MAX);
            publish_output_failure(
                state,
                signal,
                notifier,
                error,
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            return Err(());
        }
    };
    if expected_bytes.is_some_and(|expected| receipt.bytes != expected) {
        let _ = runtime.terminal.take_output(usize::MAX);
        publish_output_failure(
            state,
            signal,
            notifier,
            BindingError::invalid_state("native terminal output made partial progress"),
            context.full_frame,
            context.transaction,
            context.resident_bytes,
        );
        return Err(());
    }
    match runtime.terminal.take_output(usize::MAX) {
        Ok(output) => {
            if expected_bytes.is_some() {
                runtime.terminal.commit_cell_bytes(frame.ansi().bytes());
            }
            Ok(output)
        }
        Err(error) => {
            publish_output_failure(
                state,
                signal,
                notifier,
                error,
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            Err(())
        }
    }
}

fn execute_input(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    mut pending: PendingInput,
) {
    if runtime.terminal.observe_probe_record(&pending.record, pending.sequence).is_err() {
        runtime.terminal.disable_graphics_probes();
    }
    let native_focus_target = pending.protocol_event.as_ref().and_then(|event| match event {
        ProtocolSemanticEvent::Focus { target, .. } => *target,
        _ => None,
    });
    if let Some(event) = pending.protocol_event.as_mut() {
        match resolve_input_target(
            &runtime.engine,
            event,
            &pending.context.target_bindings,
            runtime.focused_node,
        ) {
            Ok(target) => pending.target = target,
            Err(error) => {
                publish_input_error(state, signal, notifier, error, pending.resident_bytes);
                return;
            }
        }
    }
    pending.hit_test = match pending.protocol_event.as_ref() {
        Some(event) => match resolve_hit_test(&runtime.engine, event) {
            Ok(hit_test) => hit_test,
            Err(error) => {
                publish_input_error(state, signal, notifier, error, pending.resident_bytes);
                return;
            }
        },
        None => None,
    };
    if let Some(ProtocolSemanticEvent::Focus { focused, .. }) = pending.protocol_event.as_ref() {
        if *focused {
            if let Some(target) = native_focus_target {
                runtime.focused_node = Some(target);
            }
        } else {
            runtime.focused_node = None;
        }
        if let Ok(mut guard) = state.lock() {
            if let Some(applied) = guard.last_applied_commit.as_mut() {
                set_focus_observables(&mut applied.observables, runtime.focused_node);
            }
        }
    }
    let dispatch = match native_input_dispatch(state, &runtime.input_dispatcher, &pending) {
        Ok(dispatch) => dispatch,
        Err(error) => {
            publish_input_error(state, signal, notifier, error, pending.resident_bytes);
            return;
        }
    };
    if let Some(dispatch) = dispatch {
        if let Some((input, events)) =
            native_input_observation(&runtime.input_dispatcher, &pending, &dispatch)
        {
            if let Ok(mut guard) = state.lock() {
                guard.last_input_observation = Some(input);
                guard.last_event_observations = events;
            }
        }
    }
    publish_input_event(state, signal, notifier, pending);
}

fn execute_resize(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingInput,
    columns: u16,
    rows: u16,
) {
    if let Err(error) = runtime.terminal.resize(columns, rows) {
        publish_input_error(state, signal, notifier, error, pending.resident_bytes);
        return;
    }
    runtime.frame_columns = columns;
    runtime.frame_rows = rows;
    publish_input_event(state, signal, notifier, pending);
}

fn finish_in_flight(
    state: &mut SessionState,
    commit: bool,
    resident_bytes: usize,
    retain_pending: bool,
) {
    state.in_flight = state.in_flight.saturating_sub(1);
    if commit {
        state.in_flight_commits = state.in_flight_commits.saturating_sub(1);
    } else {
        state.in_flight_input = state.in_flight_input.saturating_sub(1);
    }
    if !retain_pending && !state.disposed {
        if let Err(error) = state.release_pending_work(resident_bytes) {
            state.worker_failure = Some(error);
        }
    }
}

fn take_terminal_failure_outcomes(
    state: &mut SessionState,
    error: &BindingError,
) -> BindingResult<(Vec<CompletedCommit>, Vec<CompletedInput>)> {
    let mut canceled_commits = Vec::new();
    let mut canceled_input = Vec::new();
    for completed in std::mem::take(&mut state.completed_input) {
        match completed {
            CompletedInput::Event(pending) => {
                canceled_input.push(CompletedInput::Unavailable(pending));
            }
            other => canceled_input.push(other),
        }
    }
    let work = std::mem::take(&mut state.work);
    let canceled_commit_bytes = work
        .iter()
        .filter_map(|work| match work {
            PendingWork::Commit(pending) => Some(pending.resident_bytes),
            PendingWork::Input(_) | PendingWork::Resize { .. } => None,
        })
        .try_fold(0usize, |total, resident_bytes| {
            total.checked_add(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting overflowed")
            })
        })?;
    state.release_pending_work(canceled_commit_bytes)?;
    for work in work {
        match work {
            PendingWork::Commit(pending) => {
                canceled_commits.push(CompletedCommit::Error(CommitFailure {
                    error: error.clone(),
                    transaction: Some(pending.transaction),
                    recovery_required: false,
                }));
            }
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                canceled_input.push(CompletedInput::Unavailable(Box::new(pending)));
            }
        }
    }
    Ok((canceled_commits, canceled_input))
}

fn refresh_pending_input_witness(
    state: &mut SessionState,
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    let work = std::mem::take(&mut state.work);
    let mut retained = VecDeque::with_capacity(work.len());
    let mut first_error = None;
    for work in work {
        match work {
            PendingWork::Commit(commit) => retained.push_back(PendingWork::Commit(commit)),
            PendingWork::Input(mut pending) => {
                if let Err(error) = replace_pending_input_context(state, &mut pending, context) {
                    state.release_pending_work(pending.resident_bytes)?;
                    first_error.get_or_insert(error);
                    continue;
                }
                pending.transaction = transaction;
                match pending.protocol_event.as_mut() {
                    Some(event) => {
                        match refresh_input_target(
                            engine,
                            event,
                            &pending.context.target_bindings,
                            focused_node,
                        ) {
                            Ok(target) => {
                                pending.target = target;
                                match resolve_hit_test(engine, event) {
                                    Ok(hit_test) => {
                                        pending.hit_test = hit_test;
                                        retained.push_back(PendingWork::Input(pending));
                                    }
                                    Err(error) => {
                                        state.release_pending_work(pending.resident_bytes)?;
                                        first_error.get_or_insert(error);
                                    }
                                }
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    None => retained.push_back(PendingWork::Input(pending)),
                }
            }
            PendingWork::Resize { mut pending, columns, rows } => {
                if let Err(error) = replace_pending_input_context(state, &mut pending, context) {
                    state.release_pending_work(pending.resident_bytes)?;
                    first_error.get_or_insert(error);
                    continue;
                }
                pending.transaction = transaction;
                match pending.protocol_event.as_mut() {
                    Some(event) => {
                        match refresh_input_target(
                            engine,
                            event,
                            &pending.context.target_bindings,
                            focused_node,
                        ) {
                            Ok(target) => {
                                pending.target = target;
                                retained.push_back(PendingWork::Resize { pending, columns, rows });
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    None => retained.push_back(PendingWork::Resize { pending, columns, rows }),
                }
            }
        }
    }
    state.work = retained;
    first_error.map_or(Ok(()), Err)
}

fn replace_pending_input_context(
    state: &mut SessionState,
    pending: &mut PendingInput,
    context: &CommitContext,
) -> BindingResult<()> {
    let next_bytes = pending_input_resident_bytes_for(
        pending.protocol_event.as_ref(),
        &pending.record,
        context,
    )?;
    state.replace_pending_work_resident(pending.resident_bytes, next_bytes)?;
    pending.context = context.clone();
    pending.resident_bytes = next_bytes;
    Ok(())
}

fn commit_order(transaction: u64, context: &CommitContext) -> (u64, u64, u64, u64) {
    (context.session_generation, context.root_epoch, context.scene_revision, transaction)
}

fn refresh_completed_input_witness(
    state: &mut SessionState,
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    let completed = std::mem::take(&mut state.completed_input);
    let mut retained = VecDeque::with_capacity(completed.len());
    let mut first_error = None;
    for completed in completed {
        let CompletedInput::Event(mut pending) = completed else {
            retained.push_back(completed);
            continue;
        };
        if let Err(error) = replace_pending_input_context(state, &mut pending, context) {
            state.release_pending_work(pending.resident_bytes)?;
            first_error.get_or_insert(error);
            continue;
        }
        pending.transaction = transaction;
        match pending.protocol_event.as_mut() {
            Some(event) => {
                match refresh_input_target(
                    engine,
                    event,
                    &pending.context.target_bindings,
                    focused_node,
                ) {
                    Ok(target) => {
                        pending.target = target;
                        match resolve_hit_test(engine, event) {
                            Ok(hit_test) => {
                                pending.hit_test = hit_test;
                                retained.push_back(CompletedInput::Event(pending));
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    Err(error) => {
                        state.release_pending_work(pending.resident_bytes)?;
                        first_error.get_or_insert(error);
                    }
                }
            }
            None => retained.push_back(CompletedInput::Event(pending)),
        }
    }
    state.completed_input = retained;
    first_error.map_or(Ok(()), Err)
}

enum WorkerOutcome {
    Startup { error: BindingError },
    StartupCommit { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    Commit { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    Output { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    StaleCommit { transaction: u64, recovery: bool, resident_bytes: usize },
}

fn stale_commit_error() -> BindingError {
    BindingError::invalid_state(
        "native commit is stale after a newer commit was applied; submit a new commit",
    )
}

fn commit_is_stale(
    state: &Arc<Mutex<SessionState>>,
    transaction: u64,
    context: &CommitContext,
) -> bool {
    state.lock().ok().is_some_and(|guard| {
        guard.last_applied_commit.as_ref().is_some_and(|applied| {
            commit_is_stale_order(transaction, context, applied.transaction, &applied.context)
        })
    })
}

fn commit_is_stale_order(
    transaction: u64,
    context: &CommitContext,
    applied_transaction: u64,
    applied_context: &CommitContext,
) -> bool {
    if context.session_generation != applied_context.session_generation {
        return context.session_generation < applied_context.session_generation;
    }
    // Legacy `commit` admissions carry zero scene and root witnesses. Keep
    // those ordered by their transaction while retaining full witness order
    // for contextual admissions.
    if context.scene_revision == 0 && context.root_epoch == 0
        || applied_context.scene_revision == 0 && applied_context.root_epoch == 0
    {
        return transaction < applied_transaction;
    }
    commit_order(transaction, context) < commit_order(applied_transaction, applied_context)
}

fn publish_output_failure(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    full_frame: bool,
    transaction: u64,
    resident_bytes: usize,
) {
    publish_worker_outcome(
        state,
        signal,
        notifier,
        WorkerOutcome::Output { error, transaction, full_frame, resident_bytes },
    );
}

#[expect(
    clippy::too_many_lines,
    reason = "Worker failure settlement keeps queue cancellation and wake publication atomic."
)]
fn publish_worker_outcome(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    outcome: WorkerOutcome,
) {
    let (
        error,
        output_desynchronized,
        work_kind,
        fail_closed,
        preserve_work,
        transaction,
        full_frame,
        clear_output,
        resident_bytes,
    ) = match outcome {
        WorkerOutcome::Startup { error } => {
            (error, false, None, true, false, None, false, true, None)
        }
        WorkerOutcome::StartupCommit { error, transaction, full_frame, resident_bytes } => (
            error,
            false,
            Some(true),
            true,
            false,
            Some(transaction),
            full_frame,
            true,
            Some(resident_bytes),
        ),
        WorkerOutcome::Commit { error, transaction, full_frame, resident_bytes } => {
            // A preparation/lowering failure never reached the terminal. Keep
            // earlier accepted output records available to the headless host.
            (
                error,
                false,
                Some(true),
                full_frame,
                !full_frame,
                Some(transaction),
                full_frame,
                false,
                Some(resident_bytes),
            )
        }
        WorkerOutcome::Output { error, transaction, full_frame, resident_bytes } => (
            error,
            true,
            Some(true),
            full_frame,
            !full_frame,
            Some(transaction),
            full_frame,
            true,
            Some(resident_bytes),
        ),
        WorkerOutcome::StaleCommit { transaction, recovery, resident_bytes } => (
            stale_commit_error(),
            false,
            Some(true),
            false,
            true,
            Some(transaction),
            recovery,
            false,
            Some(resident_bytes),
        ),
    };
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if let Some(commit) = work_kind {
            if let Some(resident_bytes) = resident_bytes {
                finish_in_flight(&mut guard, commit, resident_bytes, false);
            }
        }
        if guard.disposed {
            signal.notify_all();
            return;
        }
        if guard.worker_failure.is_some() {
            signal.notify_all();
            return;
        }
        if fail_closed {
            guard.worker_failure = Some(error.clone());
        }
        guard.output_desynchronized |= output_desynchronized;
        if output_desynchronized {
            if let Some(transaction) = transaction {
                guard.recovery_transaction.get_or_insert(transaction);
            }
        }
        if full_frame {
            guard.full_frame_pending = false;
        }
        if clear_output {
            guard.output.clear();
        }
        let ready_edge = !guard.has_ready_work();
        let (canceled_commits, canceled_input) = if preserve_work {
            (Vec::new(), Vec::new())
        } else {
            match take_terminal_failure_outcomes(&mut guard, &error) {
                Ok(outcomes) => outcomes,
                Err(accounting_error) => {
                    guard.worker_failure = Some(accounting_error);
                    (Vec::new(), Vec::new())
                }
            }
        };
        guard.completed.push_back(CompletedCommit::Error(CommitFailure {
            error,
            transaction,
            recovery_required: output_desynchronized && !full_frame,
        }));
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

fn publish_input_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    pending: PendingInput,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, pending.resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Event(Box::new(pending)));
        finish_in_flight(&mut guard, false, 0, true);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

fn publish_input_error(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    resident_bytes: usize,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Error(error));
        finish_in_flight(&mut guard, false, resident_bytes, false);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

fn publish_input_worker_failure(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    resident_bytes: usize,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, resident_bytes, false);
            signal.notify_all();
            return;
        }
        finish_in_flight(&mut guard, false, resident_bytes, false);
        if guard.worker_failure.is_some() {
            signal.notify_all();
            return;
        }
        guard.worker_failure = Some(error.clone());
        let ready_edge = !guard.has_ready_work();
        let (canceled_commits, canceled_input) =
            match take_terminal_failure_outcomes(&mut guard, &error) {
                Ok(outcomes) => outcomes,
                Err(accounting_error) => {
                    guard.worker_failure = Some(accounting_error);
                    (Vec::new(), Vec::new())
                }
            };
        guard.completed_input.push_back(CompletedInput::Error(error));
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

fn resolve_input_target(
    engine: &Engine,
    event: &mut ProtocolSemanticEvent,
    target_bindings: &[TargetBinding],
    focused_node: Option<HostHandle>,
) -> BindingResult<Option<InputTarget>> {
    if let ProtocolSemanticEvent::Key { target, token, .. } = event {
        let Some(focused) = focused_node.filter(|handle| focusable_node(engine, *handle)) else {
            *target = None;
            *token = None;
            return Ok(None);
        };
        let public_target = if target_bindings.is_empty() {
            focused
        } else {
            bound_target_handle(focused, target_bindings)?
        };
        *target = Some(public_target);
        *token = engine.node(focused).ok().and_then(|node| node.callback_token());
        return Ok(Some(InputTarget {
            session: public_target.session().get(),
            node: public_target.node().get(),
            generation: public_target.generation().get(),
        }));
    }
    if let ProtocolSemanticEvent::Focus { target, focused, .. } = event {
        let Some(native_target) = *target else { return Ok(None) };
        if engine.node(native_target).is_err() {
            return Err(BindingError::invalid_input("focus target is stale"));
        }
        if *focused && !semantic_focusable_node(engine, native_target) {
            return Err(BindingError::invalid_input("focus target is ineligible"));
        }
        let public_target = if target_bindings.is_empty() {
            native_target
        } else {
            bound_target_handle(native_target, target_bindings)?
        };
        *target = Some(public_target);
        return Ok(Some(InputTarget {
            session: public_target.session().get(),
            node: public_target.node().get(),
            generation: public_target.generation().get(),
        }));
    }
    if let ProtocolSemanticEvent::Pointer { target, pointer, column, row, .. } = event {
        let resolved = engine
            .resolve_pointer_target(pointer.get(), i64::from(*column), i64::from(*row))
            .map_err(|error| {
                BindingError::invalid_input(format!("pointer targeting failed: {error}"))
            })?;
        let public_target =
            resolved.map(|target| bound_target_handle(target, target_bindings)).transpose()?;
        *target = public_target;
        return Ok(public_target.map(|target| InputTarget {
            session: target.session().get(),
            node: target.node().get(),
            generation: target.generation().get(),
        }));
    }
    Ok(None)
}

fn resolve_hit_test(
    engine: &Engine,
    event: &ProtocolSemanticEvent,
) -> BindingResult<Option<HitTestResult>> {
    match event {
        ProtocolSemanticEvent::Pointer { pointer, column, row, .. } => engine
            .resolve_pointer_hit(pointer.get(), i64::from(*column), i64::from(*row))
            .map_err(|error| {
                BindingError::invalid_input(format!("pointer receipt query failed: {error}"))
            }),
        _ => Ok(None),
    }
}

fn bound_target_handle(
    target: HostHandle,
    target_bindings: &[TargetBinding],
) -> BindingResult<HostHandle> {
    let native_node = target.node().get();
    let Some(binding) = target_bindings.iter().find(|binding| binding.native_node == native_node)
    else {
        return Err(BindingError::invalid_input(format!(
            "pointer target native node {native_node} has no public target binding"
        )));
    };
    if binding.generation != target.generation().get() {
        return Err(BindingError::invalid_input(format!(
            "pointer target generation mismatch for native node {native_node}"
        )));
    }
    let node = NodeId::new(binding.public_node)
        .map_err(|_| BindingError::invalid_input("public pointer target node is invalid"))?;
    let generation = NodeGeneration::new(binding.generation)
        .map_err(|_| BindingError::invalid_input("public pointer target generation is invalid"))?;
    Ok(HostHandle::new(target.session(), node, generation))
}

fn refresh_input_target(
    engine: &Engine,
    event: &mut ProtocolSemanticEvent,
    target_bindings: &[TargetBinding],
    focused_node: Option<HostHandle>,
) -> BindingResult<Option<InputTarget>> {
    match event {
        ProtocolSemanticEvent::Pointer { target, .. }
        | ProtocolSemanticEvent::Key { target, .. } => {
            *target = None;
        }
        _ => {}
    }
    resolve_input_target(engine, event, target_bindings, focused_node)
}

#[cfg(test)]
mod input_target_tests {
    use std::collections::BTreeSet;

    use super::{
        CommitContext, NativeInputDispatcher, PendingInput, TargetBinding, authority_snapshot,
        bound_target_handle, committed_focus, native_input_observation, resolve_input_target,
    };
    use sytui_engine::{Engine, StyleCacheNodeIdentity, StyleLocalVariantContext};
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, EventSequence, HostHandle, KeyPhase,
        Modifiers, Mutation, MutationBatch, NodeGeneration, NodeId, PropertyValue, SemanticEvent,
        SessionId, TransactionId,
    };
    use sytui_terminal::{
        InputEvent, Key as TerminalKey, KeyEvent, KeyboardProtocol, TerminalEventAssembler,
        TerminalInputEvent,
    };

    #[test]
    fn maps_native_pointer_handles_to_public_target_witnesses() {
        let target = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(45).expect("native node"),
            NodeGeneration::new(7).expect("generation"),
        );
        let binding = TargetBinding { public_node: 9001, native_node: 45, generation: 7 };

        let witness = bound_target_handle(target, &[binding]).expect("mapped target");

        assert_eq!(witness.session().get(), 1);
        assert_eq!(witness.node().get(), 9001);
        assert_eq!(witness.generation().get(), 7);
    }

    #[test]
    fn rejects_an_unbound_native_pointer_handle() {
        let target = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(45).expect("native node"),
            NodeGeneration::new(7).expect("generation"),
        );

        let error = bound_target_handle(target, &[]).expect_err("missing binding must reject");

        assert_eq!(error.message(), "pointer target native node 45 has no public target binding");
    }

    #[test]
    fn rejects_a_stale_native_pointer_generation() {
        let target = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(45).expect("native node"),
            NodeGeneration::new(7).expect("generation"),
        );
        let binding = TargetBinding { public_node: 9001, native_node: 45, generation: 8 };

        let error = bound_target_handle(target, &[binding]).expect_err("stale binding must reject");

        assert_eq!(error.message(), "pointer target generation mismatch for native node 45");
    }

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
    }

    fn key(sequence: u64) -> SemanticEvent {
        SemanticEvent::Key {
            sequence: EventSequence::new(sequence).expect("sequence"),
            target: None,
            token: None,
            key: text("Enter"),
            text: None,
            modifiers: Modifiers::empty(),
            phase: KeyPhase::Press,
        }
    }

    fn focus(sequence: u64, target: Option<HostHandle>, focused: bool) -> SemanticEvent {
        SemanticEvent::Focus {
            sequence: EventSequence::new(sequence).expect("sequence"),
            target,
            focused,
        }
    }

    fn routed_engine(with_callback: bool) -> Engine {
        let root = handle(1);
        let child = handle(2);
        let mut mutations = vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: child, parent: root, text: text("ready") },
            Mutation::SetStyle {
                handle: child,
                name: text("focusable"),
                value: PropertyValue::Bool(true),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("semanticRole"),
                value: PropertyValue::Text(text("button")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("commandId"),
                value: PropertyValue::Text(text("shell.activate")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("actionId"),
                value: PropertyValue::Text(text("1")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("inputKey"),
                value: PropertyValue::Text(text("Enter")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("inputRoute"),
                value: PropertyValue::Text(text("keyboard")),
            },
        ];
        if with_callback {
            mutations.push(Mutation::CallbackToken {
                handle: child,
                token: CallbackToken::new(7).expect("callback token"),
            });
        }
        mutations.extend([
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
        ]);
        let mut engine = Engine::new();
        engine
            .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("scene"))
            .expect("scene applies");
        engine
    }

    fn pending_key(engine: &Engine, sequence: u64) -> PendingInput {
        pending_event(engine, key(sequence))
    }

    fn pending_event(engine: &Engine, mut event: SemanticEvent) -> PendingInput {
        let sequence = event.sequence().get();
        let target = resolve_input_target(engine, &mut event, &[], Some(handle(2))).expect("route");
        PendingInput {
            protocol_event: Some(event),
            record: TerminalInputEvent {
                session_generation: 1,
                route_generation: String::from("1"),
                event: InputEvent::Key(KeyEvent {
                    key: TerminalKey::Enter,
                    modifiers: Modifiers::empty(),
                    protocol: KeyboardProtocol::Classic,
                    phase: KeyPhase::Press,
                    shifted_key: None,
                    base_layout_key: None,
                    text: None,
                }),
            },
            sequence,
            target,
            hit_test: None,
            admission_id: sequence,
            transaction: 1,
            context: CommitContext::default(),
            pixel_authority_epoch: 1,
            resident_bytes: 0,
        }
    }

    fn observe(
        dispatcher: &NativeInputDispatcher,
        pending: &PendingInput,
        command_sequence: u64,
    ) -> (super::NativeInputObservation, Vec<super::NativeEventObservation>) {
        let event = pending.protocol_event.clone().expect("protocol event");
        let mut dispatch = dispatcher.dispatch(event);
        if dispatch.emitted.is_some() {
            dispatcher.dispatch_command(
                &mut dispatch,
                EventSequence::new(command_sequence).expect("command sequence"),
            );
        }
        native_input_observation(dispatcher, pending, &dispatch).expect("key observation")
    }

    #[test]
    fn registered_dispatch_receipts_publish_real_route_witnesses() {
        let engine = routed_engine(true);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let pending = pending_key(&engine, 1);

        let (input, events) = observe(&dispatcher, &pending, 2);

        assert_eq!(input.outcome, "completed");
        assert_eq!(input.callback_token.as_deref(), Some("7"));
        assert_eq!(input.target_id.as_deref(), Some("2"));
        assert_eq!(input.target_generation.as_deref(), Some("1"));
        assert!(input.registration.is_some());
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].outcome.as_deref(), Some("dispatched"));
        assert_eq!(events[1].sequence, "2");
        assert_eq!(events[1].registration, input.registration);
    }

    #[test]
    fn explicit_focus_is_shared_by_native_and_semantic_snapshots() {
        let engine = routed_engine(false);
        let focused = authority_snapshot(&engine, 1, &CommitContext::default(), Some(handle(2)))
            .expect("focused snapshot");
        assert_eq!(focused.focus.focused_node_id.as_deref(), Some("2"));
        assert_eq!(focused.semantic_snapshot.focused_node_id.as_deref(), Some("2"));

        let blurred = authority_snapshot(&engine, 2, &CommitContext::default(), None)
            .expect("blurred snapshot");
        assert_eq!(blurred.focus.focused_node_id, None);
        assert_eq!(blurred.semantic_snapshot.focused_node_id, None);
    }

    #[test]
    fn stale_focus_event_is_rejected_without_retargeting_input() {
        let engine = routed_engine(false);
        let mut event = focus(1, Some(handle(3)), true);
        let error = resolve_input_target(&engine, &mut event, &[], Some(handle(2)))
            .expect_err("removed focus target must be rejected");
        assert_eq!(error.message(), "focus target is stale");
    }

    #[test]
    fn focus_style_evidence_requires_a_live_focusable_node() {
        let engine = routed_engine(false);
        let focused = vec![(
            StyleCacheNodeIdentity::new(2, 1),
            StyleLocalVariantContext::new().with_focus(true),
        )];
        assert_eq!(
            committed_focus(&engine, &focused, None)
                .expect("focus evidence")
                .map(|handle| handle.node().get()),
            Some(2)
        );

        let stale = vec![(
            StyleCacheNodeIdentity::new(3, 1),
            StyleLocalVariantContext::new().with_focus(true),
        )];
        assert_eq!(
            committed_focus(&engine, &stale, None)
                .expect_err("stale focus evidence must be rejected")
                .message(),
            "commit focus evidence names a stale node"
        );
    }

    #[test]
    fn consecutive_keys_and_commands_use_one_collision_free_sequence_domain() {
        let engine = routed_engine(true);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let mut assembler =
            TerminalEventAssembler::new(SessionId::new(1).expect("session")).expect("assembler");
        let first =
            pending_event(&engine, assembler.key(TerminalKey::Enter).expect("first key sequence"));
        let second =
            pending_event(&engine, assembler.key(TerminalKey::Enter).expect("second key sequence"));
        let first_command =
            assembler.reserve_owner_sequence().expect("first command sequence").get();
        let second_command =
            assembler.reserve_owner_sequence().expect("second command sequence").get();

        let (_, first_events) = observe(&dispatcher, &first, first_command);
        let (_, second_events) = observe(&dispatcher, &second, second_command);
        let sequences = first_events
            .iter()
            .chain(&second_events)
            .map(|event| event.sequence.parse::<u64>().expect("numeric event sequence"))
            .collect::<BTreeSet<_>>();

        assert_eq!(
            first_events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["1", "3"]
        );
        assert_eq!(
            second_events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["2", "4"]
        );
        assert_eq!(sequences.len(), 4);
    }

    #[test]
    fn retained_route_properties_cannot_fabricate_dispatch_success() {
        let engine = routed_engine(false);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let pending = pending_key(&engine, 1);

        let (input, events) = observe(&dispatcher, &pending, 2);

        assert_eq!(input.outcome, "rejected");
        assert!(input.registration.is_none());
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].outcome.as_deref(), Some("ignored"));
    }

    #[test]
    fn removed_dispatch_registration_is_reported_stale() {
        let engine = routed_engine(true);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let registration = dispatcher.routes.values().next().expect("registration");
        assert!(registration.handle.remove());
        let pending = pending_key(&engine, 1);

        let (input, events) = observe(&dispatcher, &pending, 2);

        assert_eq!(input.outcome, "stale");
        assert!(input.registration.is_none());
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].outcome.as_deref(), Some("stale"));
    }

    #[test]
    fn deleted_focus_target_is_not_reused_by_a_later_key_route() {
        let root = handle(1);
        let child = handle(2);
        let mut engine = Engine::new();
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        Mutation::CreateRoot { handle: root },
                        Mutation::CreateText { handle: child, parent: root, text: text("ready") },
                        Mutation::SetStyle {
                            handle: child,
                            name: text("focusable"),
                            value: PropertyValue::Bool(true),
                        },
                        Mutation::Append { parent: root, child },
                        Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
                    ],
                )
                .expect("mount"),
            )
            .expect("mount applies");

        let mut first = key(1);
        let routed = resolve_input_target(&engine, &mut first, &[], Some(child))
            .expect("route")
            .expect("current focus target");
        assert_eq!(routed.node, 2);

        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        Mutation::Delete { handle: child },
                        Mutation::Commit { transaction: TransactionId::new(2).expect("tx") },
                    ],
                )
                .expect("delete"),
            )
            .expect("delete applies");
        let mut second = key(2);
        assert!(
            resolve_input_target(&engine, &mut second, &[], Some(child))
                .expect("route deleted target")
                .is_none()
        );
        assert!(matches!(second, SemanticEvent::Key { target: None, .. }));

        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let pending = pending_key(&engine, 2);
        let (input, events) = observe(&dispatcher, &pending, 3);
        assert_eq!(input.outcome, "rejected");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].outcome.as_deref(), Some("ignored"));
    }

    #[test]
    fn sensitive_semantics_redact_value_text_range_and_projection() {
        let root = handle(1);
        let child = handle(2);
        let mut engine = Engine::new();
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        Mutation::CreateRoot { handle: root },
                        Mutation::CreateText { handle: child, parent: root, text: text("secret") },
                        Mutation::SetProperty {
                            handle: child,
                            name: text("semanticRole"),
                            value: PropertyValue::Text(text("textbox")),
                        },
                        Mutation::SetProperty {
                            handle: child,
                            name: text("semanticValue"),
                            value: PropertyValue::Text(text("secret")),
                        },
                        Mutation::SetProperty {
                            handle: child,
                            name: text("semanticSensitive"),
                            value: PropertyValue::Bool(true),
                        },
                        Mutation::Append { parent: root, child },
                        Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
                    ],
                )
                .expect("sensitive scene"),
            )
            .expect("sensitive scene applies");

        let snapshot =
            authority_snapshot(&engine, 1, &CommitContext::default(), None).expect("snapshot");
        let node = snapshot.semantic_snapshot.nodes.first().expect("semantic node");
        assert!(node.redacted);
        assert_eq!(node.name, "textbox");
        assert!(node.value.is_none());
        assert!(node.text_range.is_none());
        assert_eq!(snapshot.semantic_snapshot.textual_projection[0].text, "");
        assert!(snapshot.semantic_snapshot.live_updates.is_empty());
        assert!(!format!("{:?}", snapshot.semantic_snapshot).contains("secret"));
    }
}

fn native_input_event(pending: &PendingInput) -> BindingResult<NativeInputEvent> {
    let mut native = empty_native_input_event(pending)?;
    populate_native_input_event(&mut native, &pending.record.event)?;
    Ok(native)
}

fn native_hit_test_witness(pending: &PendingInput) -> NativeHitTestWitness {
    NativeHitTestWitness {
        sequence: pending.sequence,
        admission_id: Some(pending.admission_id),
        transaction: pending.transaction,
        session_generation: pending.context.session_generation,
        scene_revision: pending.context.scene_revision,
        root_epoch: pending.context.root_epoch,
        pointer_id: match pending.protocol_event.as_ref() {
            Some(ProtocolSemanticEvent::Pointer { pointer, .. }) => pointer.get(),
            _ => 0,
        },
    }
}

fn native_hit_test_receipt(
    result: &HitTestResult,
    target_bindings: &[TargetBinding],
    witness: NativeHitTestWitness,
) -> BindingResult<NativeHitTestReceipt> {
    let target = public_hit_test_handle(result.target_handle(), target_bindings, "hit target")?;
    let owner = public_hit_test_handle(result.owner_handle(), target_bindings, "hit owner")?;
    let visible_rect = result.visible_rect();
    Ok(NativeHitTestReceipt {
        sequence: witness.sequence.to_string(),
        admission_id: witness.admission_id.map(|value| value.to_string()),
        transaction: witness.transaction.to_string(),
        session_generation: witness.session_generation.to_string(),
        scene_revision: witness.scene_revision.to_string(),
        root_epoch: witness.root_epoch.to_string(),
        pointer_id: witness.pointer_id.to_string(),
        target: native_input_target(target),
        owner: native_input_target(owner),
        column: u32::try_from(result.column())
            .map_err(|_| BindingError::internal("native hit-test column exceeds Node-API range"))?,
        row: u32::try_from(result.row())
            .map_err(|_| BindingError::internal("native hit-test row exceeds Node-API range"))?,
        visible_rect: crate::NativeGeometryRect {
            column: i32::try_from(visible_rect.column).map_err(|_| {
                BindingError::internal("native hit-test visible column exceeds Node-API range")
            })?,
            row: i32::try_from(visible_rect.row).map_err(|_| {
                BindingError::internal("native hit-test visible row exceeds Node-API range")
            })?,
            width: visible_rect.width,
            height: visible_rect.height,
        },
        layer: native_visual_layer(result.layer()),
        paint_order: u32::try_from(result.paint_order()).map_err(|_| {
            BindingError::internal("native hit-test paint order exceeds Node-API range")
        })?,
        captured: result.captured(),
    })
}

fn public_hit_test_handle(
    handle: HostHandle,
    target_bindings: &[TargetBinding],
    label: &str,
) -> BindingResult<HostHandle> {
    if target_bindings.is_empty() {
        return Ok(handle);
    }
    bound_target_handle(handle, target_bindings).map_err(|error| {
        BindingError::invalid_input(format!("native {label} binding failed: {}", error.message()))
    })
}

fn native_input_target(target: HostHandle) -> NativeInputTarget {
    NativeInputTarget {
        session: target.session().get().to_string(),
        node: target.node().get().to_string(),
        generation: target.generation().get().to_string(),
    }
}

fn native_visual_layer(layer: VisualLayer) -> String {
    match layer {
        VisualLayer::Content => String::from("content"),
        VisualLayer::Chrome => String::from("chrome"),
        VisualLayer::Popover => String::from("popover"),
        VisualLayer::Modal => String::from("modal"),
        VisualLayer::System => String::from("system"),
    }
}

fn native_input_unavailable_event(pending: &PendingInput) -> BindingResult<NativeInputEvent> {
    let mut native = empty_native_input_event(pending)?;
    native.target = None;
    native.hit_test_present = false;
    native.kind = String::from("error");
    native.error_code = Some(error_code_name(InputErrorCode::Truncated));
    native.error_class = Some(error_class_name(InputErrorClass::InvalidInput));
    native.terminal_outcome = Some(String::from("unavailable"));
    native.retryability = Some(String::from("never"));
    native.expected = Some(vec![String::from("native input admission to complete")]);
    native.received = Some(vec![String::from("native output recovery failed")]);
    native.remedy = Some(String::from("restart the native session before retrying input"));
    Ok(native)
}

fn empty_native_input_event(pending: &PendingInput) -> BindingResult<NativeInputEvent> {
    let hit_test = pending
        .hit_test
        .as_ref()
        .map(|result| {
            native_hit_test_receipt(
                result,
                &pending.context.target_bindings,
                native_hit_test_witness(pending),
            )
        })
        .transpose()?;
    Ok(NativeInputEvent {
        sequence: pending.sequence.to_string(),
        route_generation: pending.record.route_generation.clone(),
        kind: String::new(),
        target: pending.target.as_ref().map(|target| NativeInputTarget {
            session: target.session.to_string(),
            node: target.node.to_string(),
            generation: target.generation.to_string(),
        }),
        hit_test_present: matches!(
            pending.protocol_event.as_ref(),
            Some(ProtocolSemanticEvent::Pointer { .. })
        ),
        hit_test,
        pointer_id: match pending.protocol_event.as_ref() {
            Some(ProtocolSemanticEvent::Pointer { pointer, .. }) => Some(pointer.get().to_string()),
            _ => None,
        },
        key: None,
        modifiers: None,
        event_type: None,
        shifted_key: None,
        base_layout_key: None,
        text: None,
        action: None,
        button: None,
        column: None,
        row: None,
        delta: None,
        delta_column: None,
        focused: None,
        reply_kind: None,
        command: None,
        payload: None,
        control_kind: None,
        recognized: None,
        columns: None,
        rows: None,
        signal: None,
        composition: None,
        preedit: None,
        composition_cursor: None,
        error_code: None,
        error_class: None,
        terminal_outcome: None,
        retryability: None,
        expected: None,
        received: None,
        remedy: None,
    })
}

fn populate_native_input_event(
    native: &mut NativeInputEvent,
    event: &InputEvent,
) -> BindingResult<()> {
    match event {
        InputEvent::Text(text) => {
            native.kind = String::from("text");
            native.text = Some(text.clone());
        }
        InputEvent::Key(key) => {
            native.kind = String::from("key");
            let modifier_bits = match &key.key {
                Key::Control(_) => key.modifiers.bits() | sytui_protocol::Modifiers::CONTROL,
                _ => key.modifiers.bits(),
            };
            native.key = Some(match &key.key {
                Key::Control(value) => value.to_string(),
                key => key_name(key),
            });
            native.modifiers = Some(modifier_names(modifier_bits));
            native.event_type = Some(key_phase_name(key.phase));
            native.shifted_key = key.shifted_key.map(|value| value.to_string());
            native.base_layout_key = key.base_layout_key.map(|value| value.to_string());
            native.text.clone_from(&key.text);
        }
        InputEvent::Paste(text) => {
            native.kind = String::from("paste");
            native.text = Some(text.clone());
        }
        InputEvent::Mouse(mouse) => {
            native.kind = String::from("mouse");
            native.action = Some(match mouse.action {
                MouseAction::Press => String::from("press"),
                MouseAction::Release => String::from("release"),
                MouseAction::Motion => String::from("move"),
                MouseAction::Wheel { .. } => String::from("wheel"),
            });
            native.button = Some(match mouse.button {
                MouseButton::None => String::from("none"),
                MouseButton::Primary => String::from("primary"),
                MouseButton::Middle => String::from("middle"),
                MouseButton::Secondary => String::from("secondary"),
            });
            native.column = Some(u32::from(mouse.column));
            native.row = Some(u32::from(mouse.row));
            native.delta = Some(match mouse.action {
                MouseAction::Wheel { delta } => i32::from(delta),
                MouseAction::Press | MouseAction::Release | MouseAction::Motion => 0,
            });
            native.delta_column = Some(0);
            native.modifiers = Some(modifier_names(mouse.modifiers.bits()));
        }
        InputEvent::Focus(focused) => {
            native.kind = String::from("focus");
            native.focused = Some(*focused);
        }
        InputEvent::Reply { kind, command, payload } => {
            native.kind = String::from("reply");
            native.reply_kind = Some(reply_kind_name(*kind));
            native.command = Some(command.clone());
            native.payload = Some(payload.clone());
        }
        InputEvent::Control { kind, command, recognized } => {
            native.kind = String::from("control");
            native.control_kind = Some(control_kind_name(*kind));
            native.command = Some(command.clone());
            native.recognized = Some(*recognized);
        }
        InputEvent::Resize(size) => {
            native.kind = String::from("resize");
            native.columns = Some(u32::from(size.columns));
            native.rows = Some(u32::from(size.rows));
        }
        InputEvent::Signal(signal) => {
            native.kind = String::from("signal");
            native.signal = Some(signal_name(*signal));
        }
        InputEvent::Composition { phase, preedit, cursor } => {
            native.kind = String::from("composition");
            native.composition = Some(composition_phase_name(*phase));
            native.preedit = Some(preedit.clone());
            native.composition_cursor = Some(u32::try_from(*cursor).map_err(|_| {
                BindingError::internal("native composition cursor exceeds Node-API range")
            })?);
        }
        InputEvent::Eof => native.kind = String::from("eof"),
        InputEvent::Error(error) => {
            native.kind = String::from("error");
            native.error_code = Some(error_code_name(error.code));
            native.error_class = Some(error_class_name(error.class));
            native.terminal_outcome = Some(String::from("rejected"));
            native.retryability = Some(String::from("after-correction"));
            native.expected = Some(vec![error.expected.clone()]);
            native.received = Some(vec![error.received.clone()]);
            native.remedy = Some(error.remedy.clone());
        }
    }
    Ok(())
}

fn key_name(key: &Key) -> String {
    match key {
        Key::Character(value) => value.to_string(),
        Key::Enter => String::from("Enter"),
        Key::Escape => String::from("Escape"),
        Key::Backspace => String::from("Backspace"),
        Key::Tab => String::from("Tab"),
        Key::Up => String::from("ArrowUp"),
        Key::Down => String::from("ArrowDown"),
        Key::Left => String::from("ArrowLeft"),
        Key::Right => String::from("ArrowRight"),
        Key::Home => String::from("Home"),
        Key::End => String::from("End"),
        Key::Insert => String::from("Insert"),
        Key::Delete => String::from("Delete"),
        Key::PageUp => String::from("PageUp"),
        Key::PageDown => String::from("PageDown"),
        Key::Previous => String::from("Previous"),
        Key::Function(number) => format!("F{number}"),
        Key::Control(value) => format!("Control-{value}"),
        Key::Named(value) => value.clone(),
    }
}

fn modifier_names(bits: u16) -> Vec<String> {
    let mut modifiers = Vec::new();
    if bits & sytui_protocol::Modifiers::SHIFT != 0 {
        modifiers.push(String::from("shift"));
    }
    if bits & sytui_protocol::Modifiers::ALT != 0 {
        modifiers.push(String::from("alt"));
    }
    if bits & sytui_protocol::Modifiers::CONTROL != 0 {
        modifiers.push(String::from("ctrl"));
    }
    if bits & sytui_protocol::Modifiers::META != 0 {
        modifiers.push(String::from("meta"));
    }
    if bits & sytui_protocol::Modifiers::SUPER != 0 {
        modifiers.push(String::from("super"));
    }
    if bits & sytui_protocol::Modifiers::HYPER != 0 {
        modifiers.push(String::from("hyper"));
    }
    modifiers
}

fn key_phase_name(phase: sytui_protocol::KeyPhase) -> String {
    match phase {
        sytui_protocol::KeyPhase::Press => String::from("press"),
        sytui_protocol::KeyPhase::Repeat => String::from("repeat"),
        sytui_protocol::KeyPhase::Release => String::from("release"),
    }
}

fn reply_kind_name(kind: InputReplyKind) -> String {
    match kind {
        InputReplyKind::Csi => String::from("csi"),
        InputReplyKind::Ss3 => String::from("ss3"),
        InputReplyKind::Osc => String::from("osc"),
        InputReplyKind::Dcs => String::from("dcs"),
        InputReplyKind::Apc => String::from("apc"),
    }
}

fn control_kind_name(kind: InputControlKind) -> String {
    match kind {
        InputControlKind::C0 => String::from("c0"),
        InputControlKind::Csi => String::from("csi"),
        InputControlKind::Ss3 => String::from("ss3"),
        InputControlKind::Osc => String::from("osc"),
        InputControlKind::Dcs => String::from("dcs"),
        InputControlKind::Apc => String::from("apc"),
    }
}

fn composition_phase_name(phase: CompositionPhase) -> String {
    match phase {
        CompositionPhase::Start => String::from("start"),
        CompositionPhase::Update => String::from("update"),
        CompositionPhase::End => String::from("end"),
        CompositionPhase::Cancel => String::from("cancel"),
    }
}

fn signal_name(signal: TerminalSignal) -> String {
    match signal {
        TerminalSignal::Interrupt => String::from("interrupt"),
        TerminalSignal::Terminate => String::from("terminate"),
        TerminalSignal::Quit => String::from("quit"),
        TerminalSignal::Hangup => String::from("hangup"),
        TerminalSignal::Suspend => String::from("suspend"),
        TerminalSignal::Continue => String::from("continue"),
        TerminalSignal::WindowChange => String::from("window-change"),
    }
}

fn error_code_name(code: InputErrorCode) -> String {
    match code {
        InputErrorCode::InvalidTimestamp => String::from("SYTUI_INPUT_INVALID_TIMESTAMP"),
        InputErrorCode::MalformedUtf8 => String::from("SYTUI_INPUT_MALFORMED_UTF8"),
        InputErrorCode::MalformedControl => String::from("SYTUI_INPUT_MALFORMED_CONTROL"),
        InputErrorCode::SequenceTimeout => String::from("SYTUI_INPUT_SEQUENCE_TIMEOUT"),
        InputErrorCode::LimitExceeded => String::from("SYTUI_INPUT_LIMIT_EXCEEDED"),
        InputErrorCode::RouteTailQuarantined => String::from("SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"),
        InputErrorCode::Truncated => String::from("SYTUI_INPUT_TRUNCATED"),
    }
}

fn error_class_name(class: InputErrorClass) -> String {
    match class {
        InputErrorClass::InvalidInput => String::from("invalid-input"),
        InputErrorClass::ResourceLimit => String::from("resource-limit"),
        InputErrorClass::StaleGeneration => String::from("stale-generation"),
    }
}

#[derive(Clone, Debug)]
struct NativeMotionClock {
    origin: Instant,
}

impl NativeMotionClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "The native motion owner needs one process-local monotonic origin."
    )]
    fn new() -> Self {
        Self { origin: Instant::now() }
    }
}

impl MonotonicClock for NativeMotionClock {
    fn now_micros(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_micros()).unwrap_or(u64::MAX)
    }
}

/// Opaque native session handle exposed to Node-API.
///
/// The state is intentionally private. JavaScript receives only the handle's
/// methods and cannot inspect or retain native implementation state.
#[napi]
pub struct NativeSession {
    pub(super) state: Arc<Mutex<SessionState>>,
    dispose_gate: DisposalGate,
    pub(super) pixel_surfaces: PixelSurfaceLedger,
    motion_owner: Mutex<Option<MotionOwner<NativeMotionClock>>>,
    worker: WorkerHandle,
    wake_count: Arc<AtomicU64>,
    pub(super) wake_handler: Arc<Mutex<Option<WakeHandler>>>,
    wake_dispatch: Arc<Mutex<()>>,
    wake_cleanup_complete: Arc<AtomicBool>,
    #[cfg(test)]
    wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
}

impl NativeSession {
    pub(super) fn new_handle() -> Self {
        Self::with_event_limit_and_mode(DEFAULT_EVENT_LIMIT, NativeTerminalMode::Physical)
    }

    pub(super) fn new_headless_handle() -> Self {
        Self::with_event_limit_and_mode(DEFAULT_EVENT_LIMIT, NativeTerminalMode::Headless)
    }

    #[cfg(test)]
    pub(super) fn with_event_limit(event_limit: usize) -> Self {
        Self::with_event_limit_and_mode(event_limit, NativeTerminalMode::Headless)
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_physical_terminal(event_limit: usize) -> Self {
        Self::with_event_limit_and_mode(event_limit, NativeTerminalMode::Physical)
    }

    #[cfg(test)]
    pub(super) fn lock_physical_terminal_test() -> std::sync::MutexGuard<'static, ()> {
        PHYSICAL_TERMINAL_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics(event_limit: usize) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            None,
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics_and_output_failure_hook(
        event_limit: usize,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            Some(output_failure_hook),
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics_and_render_hook(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            None,
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics_and_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            true,
        )
    }

    fn with_event_limit_and_mode(event_limit: usize, terminal_mode: NativeTerminalMode) -> Self {
        Self::with_event_limit_and_hook(
            terminal_mode,
            event_limit,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            false,
        )
    }

    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The test seam carries terminal mode and independent worker fault hooks."
        )
    )]
    fn with_event_limit_and_hook(
        terminal_mode: NativeTerminalMode,
        event_limit: usize,
        #[cfg(test)] wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> Self {
        let initial_state = SessionState::with_event_limit(event_limit);
        let state = Arc::new(Mutex::new(initial_state));
        let wake_handler = Arc::new(Mutex::new(None));
        let wake_dispatch = Arc::new(Mutex::new(()));
        let notifier = WakeNotifier {
            handler: Arc::clone(&wake_handler),
            dispatch: Arc::clone(&wake_dispatch),
            #[cfg(test)]
            hook: wake_dispatch_hook.clone(),
        };
        let pixel_surfaces = PixelSurfaceLedger::new(PixelSurfaceLedger::next_session_id());
        Self {
            worker: WorkerHandle::start(
                Arc::clone(&state),
                &notifier,
                terminal_mode,
                pixel_surfaces.clone(),
                #[cfg(test)]
                render_delay_hook,
                #[cfg(test)]
                output_failure_hook,
                #[cfg(test)]
                output_delay_hook,
                #[cfg(test)]
                restoration_hook,
                #[cfg(test)]
                startup_error,
                #[cfg(test)]
                trusted_graphics,
            ),
            state,
            dispose_gate: DisposalGate::default(),
            pixel_surfaces,
            motion_owner: Mutex::new(None),
            wake_count: Arc::new(AtomicU64::new(0)),
            wake_handler,
            wake_dispatch,
            wake_cleanup_complete: Arc::new(AtomicBool::new(false)),
            #[cfg(test)]
            wake_dispatch_hook,
        }
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_wake_hook(
        event_limit: usize,
        wake_dispatch_hook: Arc<WakeDispatchHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            Some(wake_dispatch_hook),
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_render_hook(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            None,
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_output_failure_hook(
        event_limit: usize,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_headless_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_startup_error(
        event_limit: usize,
        startup_error: BindingError,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            None,
            None,
            None,
            Some(startup_error),
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_stalled_output(
        event_limit: usize,
        output_delay_hook: Arc<OutputDelayHook>,
        restoration_hook: Arc<crate::terminal::RestorationHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Physical,
            event_limit,
            None,
            None,
            None,
            Some(output_delay_hook),
            Some(restoration_hook),
            None,
            false,
        )
    }

    fn dispatch_wake_locked(&self) -> BindingResult<()> {
        WakeNotifier {
            handler: Arc::clone(&self.wake_handler),
            dispatch: Arc::clone(&self.wake_dispatch),
            #[cfg(test)]
            hook: self.wake_dispatch_hook.clone(),
        }
        .dispatch_held()
    }

    fn ensure_input_admission_available(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()
    }

    pub(super) fn dispose_handle(&self) -> BindingResult<()> {
        self.dispose_gate.run(|| self.dispose_once())
    }

    fn dispose_once(&self) -> BindingResult<()> {
        {
            let _dispatch = self.wake_dispatch.lock().map_err(|_| {
                BindingError::internal("native session wake dispatch lock is poisoned")
            })?;
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if !state.disposed {
                state.dispose()?;
            }
            self.worker.notify();
        }
        {
            let mut owner = self
                .motion_owner
                .lock()
                .map_err(|_| BindingError::internal("native motion owner lock is poisoned"))?;
            if let Some(owner) = owner.as_mut() {
                owner.close();
            }
        }

        // A cancellation flag cannot preempt an in-flight physical write. Join
        // the worker before restoring modes so no stale bytes can follow it.
        self.worker.stop_and_join()?;
        self.worker.restoration_owner.release_after_worker_quiesced();
        self.worker.request_restoration()?;
        self.worker.restoration_owner.wait_for_restore(WORKER_SHUTDOWN_TIMEOUT)?;

        let wake_handler = {
            let mut handler_slot = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler_slot.take()
        };
        if let Some(wake_handler) = wake_handler {
            match abort_wake_handler(wake_handler) {
                Ok(()) => {}
                Err(WakeHandlerAbortError::StillReferenced { error, handler }) => {
                    let mut handler_slot = self.wake_handler.lock().map_err(|_| {
                        BindingError::internal("native session wake lock is poisoned")
                    })?;
                    *handler_slot = Some(handler);
                    return Err(error);
                }
                Err(WakeHandlerAbortError::Failed(error)) => return Err(error),
            }
        }
        self.wake_count.store(0, Ordering::Release);
        self.pixel_surfaces.clear()?;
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

    pub(super) fn ensure_custom_paint_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()
    }

    pub(super) fn pixel_surface_capability_handle(
        &self,
    ) -> BindingResult<NativePixelSurfaceCapability> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.capability()
    }

    pub(super) fn pixel_surface_max_resident_bytes_handle(&self) -> BindingResult<u32> {
        self.ensure_pixel_surface_available_handle()?;
        Ok(self.pixel_surfaces.max_resident_bytes())
    }

    pub(super) fn admit_pixel_surface_handle(
        &self,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.admit(request)
    }

    pub(super) fn prepare_replace_pixel_surface_handle(
        &self,
        current: &NativePixelSurfaceReceipt,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.prepare_replace(current, request)
    }

    pub(super) fn commit_pixel_surface_replacement_handle(
        &self,
        current: &NativePixelSurfaceReceipt,
        replacement: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceSwapAcknowledgement> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.commit_replace(current, replacement)
    }

    pub(super) fn cleanup_pixel_surface_handle(
        &self,
        receipt: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceReceipt> {
        self.ensure_pixel_surface_available_handle()?;
        self.pixel_surfaces.cleanup(receipt)
    }

    pub(super) fn abort_pixel_surface_handle(
        &self,
        receipt: &NativePixelSurfaceReceipt,
    ) -> BindingResult<()> {
        self.ensure_pixel_surface_available_handle()?;
        self.pixel_surfaces.abort(receipt)
    }

    fn ensure_pixel_surface_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()
    }

    fn ensure_motion_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()
    }

    fn motion_owner_handle(
        &self,
    ) -> BindingResult<std::sync::MutexGuard<'_, Option<MotionOwner<NativeMotionClock>>>> {
        let mut owner = self
            .motion_owner
            .lock()
            .map_err(|_| BindingError::internal("native motion owner lock is poisoned"))?;
        if owner.is_none() {
            *owner = Some(
                MotionOwner::new(
                    NativeMotionClock::new(),
                    sytui_terminal::DEFAULT_MOTION_DEADLINE_ENTRIES,
                    1,
                )
                .map_err(motion_owner_error)?,
            );
        }
        Ok(owner)
    }

    pub(super) fn start_motion_handle(
        &self,
        request: NativeMotionStartRequest,
    ) -> BindingResult<Option<NativeMotionStart>> {
        self.ensure_motion_available_handle()?;
        let request = motion_start_request(&request)?;
        let mut owner = self.motion_owner_handle()?;
        owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .start(request)
            .map_err(motion_owner_error)
            .map(|start| start.as_ref().map(project_motion_start))
    }

    pub(super) fn poll_motion_handle(&self, maximum: u32) -> BindingResult<Vec<NativeMotionFrame>> {
        self.ensure_motion_available_handle()?;
        let maximum = usize::try_from(maximum).map_err(|_| {
            BindingError::invalid_input("native motion drain count is out of range")
        })?;
        if maximum == 0 {
            return Ok(Vec::new());
        }
        let mut owner = self.motion_owner_handle()?;
        let frames = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .poll_with_limit(maximum)
            .map_err(motion_owner_error)?;
        Ok(frames.into_iter().map(|frame| project_motion_frame(&frame)).collect())
    }

    pub(super) fn next_motion_wake_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .next_wake_micros()
            .map(|value| value.to_string()))
    }

    pub(super) fn motion_wake_delay_micros_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        Ok(owner
            .next_wake_micros()
            .map(|deadline| deadline.saturating_sub(owner.now_micros()).to_string()))
    }

    pub(super) fn pending_motion_handle(&self) -> BindingResult<usize> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .len())
    }

    pub(super) fn commit_motion_frame_handle(
        &self,
        identity: &str,
        generation: &str,
        sequence: &str,
        transaction: &str,
        accepted: bool,
    ) -> BindingResult<NativeMotionCommitAcknowledgement> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let sequence = parse_motion_transaction(sequence)?;
        let transaction = parse_motion_transaction(transaction)?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner
            .commit_frame(handle, sequence, transaction, accepted)
            .map(|result| project_motion_commit(result, transaction))
            .map_err(motion_owner_error)
    }

    pub(super) fn cancel_motion_handle(
        &self,
        identity: &str,
        generation: &str,
    ) -> BindingResult<bool> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner.cancel(handle).map_err(motion_owner_error)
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
            state.ensure_worker_available()?;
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
                frame: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                unicode_profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: None,
                recovery_of_transaction: None,
                selection: None,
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
        self.commit_batch_with_context_handle(batch, context)
    }

    pub(super) fn commit_custom_paint_handle(
        &self,
        mutation: NativeCustomPaintMutation,
        context: CommitContext,
    ) -> BindingResult<CommitAck> {
        let NativeCustomPaintMutation { handle, transaction, value } = mutation;
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::SetCustomPaint { handle, value }, Mutation::Commit { transaction }],
        )
        .map_err(|error| {
            BindingError::invalid_input(format!("invalid custom paint mutation: {error}"))
        })?;
        self.commit_batch_with_context_handle(batch, context)
    }

    fn commit_batch_with_context_handle(
        &self,
        batch: MutationBatch,
        context: CommitContext,
    ) -> BindingResult<CommitAck> {
        let transaction = batch
            .operations()
            .iter()
            .find_map(|operation| match operation {
                Mutation::Commit { transaction } => Some(transaction.get()),
                _ => None,
            })
            .ok_or_else(|| BindingError::invalid_input("mutation batch has no commit"))?;
        let resident_bytes = pending_commit_resident_bytes(&batch, &context)?;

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
            state.ensure_worker_available()?;
            let recovery_transaction = state.recovery_transaction;
            let recovery = if state.output_desynchronized {
                if !context.full_frame
                    || context.recovery_of_transaction != recovery_transaction
                    || recovery_transaction.is_none()
                {
                    return Err(output_recovery_error());
                }
                if context.recovery_of_transaction == Some(transaction) {
                    return Err(BindingError::invalid_input(
                        "native recovery commit must use a new transaction",
                    ));
                }
                true
            } else {
                if context.recovery_of_transaction.is_some() {
                    return Err(BindingError::invalid_state(
                        "native recovery commit has no desynchronized output to recover",
                    ));
                }
                false
            };
            if recovery && state.full_frame_pending {
                return Err(output_recovery_error());
            }
            // Keep one bounded slot available for the recovery witness. Work
            // admitted before the failure may already fill the ordinary
            // queue, but recovery must still be able to cross the barrier.
            let queue_limit =
                if recovery { state.event_limit.saturating_add(1) } else { state.event_limit };
            if state.pending_work_len() >= queue_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let next_pending_work_bytes = state.checked_pending_work_total(resident_bytes)?;
            let was_empty = !state.has_pending_work();
            let viewport = context.viewport();
            let pixel_authority_epoch = self.pixel_surfaces.invalidate_authority(1)?;
            if recovery {
                state.full_frame_pending = true;
            }
            state.work.push_back(PendingWork::Commit(PendingCommit {
                batch,
                context,
                viewport,
                transaction,
                recovery_for: recovery_transaction.filter(|_| recovery),
                pixel_authority_epoch,
                resident_bytes,
            }));
            state.pending_work_bytes = next_pending_work_bytes;
            // A recovery commit is the only work that can run while output is
            // desynchronized. It must publish a fresh wake edge even though
            // the failed completion or queued work keeps the session non-empty.
            (state.pending_commit_len(), was_empty || recovery)
        };
        self.worker.notify();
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

    pub(super) fn render_custom_surface_handle(
        &self,
        input: CustomSurfaceRenderInput,
    ) -> BindingResult<CustomSurfaceRenderOutput> {
        {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
        }
        render_custom_surface(input)
            .map_err(|error| BindingError::cell_surface(error.kind(), error.message()))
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
        state.last_failed_commit_transaction = None;
        state.last_failed_commit_requires_recovery = false;
        let count = maximum.min(state.completed.len());
        if count == 0 {
            return Ok(Vec::new());
        }
        if let Some(CompletedCommit::Error(failure)) = state.completed.front() {
            let failure = failure.clone();
            state.take_completed_front()?;
            state.last_failed_commit_transaction = failure.transaction;
            state.last_failed_commit_requires_recovery = failure.recovery_required;
            drop(state);
            self.worker.notify();
            return Err(failure.error);
        }
        let mut events = Vec::with_capacity(count);
        while events.len() < count {
            match state.take_completed_front()? {
                Some(CompletedCommit::Event { event, .. }) => events.push(event.into_native()?),
                Some(CompletedCommit::Error(failure)) => {
                    state.completed.push_front(CompletedCommit::Error(failure));
                    break;
                }
                None => {
                    return Err(BindingError::internal("native commit completion queue changed"));
                }
            }
        }
        drop(state);
        self.worker.notify();
        Ok(events)
    }

    /// Returns the transaction associated with the most recently drained
    /// commit failure, if the failure came from an admitted mutation batch.
    /// The value is consumed so a later drain error cannot be mistaken for the
    /// same failed admission.
    pub(super) fn failed_commit_transaction_handle(&self) -> BindingResult<Option<String>> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let transaction = state.last_failed_commit_transaction.take();
        state.last_failed_commit_requires_recovery = false;
        Ok(transaction.map(|transaction| transaction.to_string()))
    }

    /// Returns whether the most recently drained commit failure needs a full
    /// frame before native output can resume. The witness is consumed by
    /// `failed_commit_transaction_handle` after the host reads this flag.
    pub(super) fn failed_commit_requires_recovery_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_failed_commit_requires_recovery)
    }

    /// Returns the transaction whose output requires a full-frame recovery,
    /// without consuming the failure witness. Hosts use this live barrier
    /// witness to queue work admitted between native failure and its wake.
    pub(super) fn output_recovery_transaction_handle(&self) -> BindingResult<Option<String>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.recovery_transaction.map(|transaction| transaction.to_string()))
    }

    /// Admit bounded terminal bytes and turn complete records into protocol
    /// events. Parsing is performed against cloned parser/assembler state so a
    /// rejected queue admission does not consume an event sequence.
    pub(super) fn feed_input_handle(&self, bytes: &[u8]) -> BindingResult<u32> {
        self.feed_input_with_admission_handle(bytes).map(|acknowledgement| acknowledgement.count)
    }

    /// Admits terminal bytes and returns the native id assigned to the
    /// resulting event group in the same critical section as its count.
    #[expect(
        clippy::too_many_lines,
        reason = "Input admission keeps parser cloning, byte accounting, and authority invalidation atomic."
    )]
    pub(super) fn feed_input_with_admission_handle(
        &self,
        bytes: &[u8],
    ) -> BindingResult<InputFeedAck> {
        if bytes.is_empty() {
            self.ensure_input_admission_available()?;
            return Ok(InputFeedAck { count: 0, admission_id: None });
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
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            let input_limit = state.input_parser.limits().max_input_bytes;
            if bytes.len() > input_limit {
                return Err(BindingError::invalid_input(
                    "terminal input exceeds the bounded parser feed size",
                ));
            }
            let mut parser = state.input_parser.clone();
            let mut assembler = state.assembler()?.clone();
            let timestamp = state.next_input_timestamp;
            let next_timestamp = timestamp.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input timestamp sequence exhausted")
            })?;
            let parsed = parser.feed(bytes, timestamp);
            if !parsed.remainder.is_empty() || parsed.accepted_bytes != bytes.len() {
                return Err(BindingError::invalid_input(
                    "terminal input exceeds the bounded parser event budget",
                ));
            }
            let events = assemble_input(parsed.events, &mut assembler)?;
            let next_deadline_generation =
                state.input_deadline_generation.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input deadline generation exhausted")
                })?;
            let event_count = events.len();
            if state.pending_work_len().saturating_add(events.len()) > state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let default_context = CommitContext::default();
            let (applied_transaction, applied_context) = state
                .last_applied_commit
                .as_ref()
                .map_or((0, &default_context), |applied| (applied.transaction, &applied.context));
            let context_allocated_bytes = commit_context_allocated_bytes(applied_context)?;
            let pending_bytes =
                pending_input_records_resident_bytes(&events, context_allocated_bytes)?;
            let next_pending_work_bytes = state.checked_pending_work_total(pending_bytes)?;
            let (admission_id, next_admission) = if events.is_empty() {
                (None, None)
            } else {
                let admission_id = state.next_input_admission;
                let next_admission = admission_id.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input admission sequence exhausted")
                })?;
                (Some(admission_id), Some(next_admission))
            };
            let mut pending_inputs = pending_inputs_from_records(
                events,
                admission_id.unwrap_or(0),
                applied_transaction,
                applied_context,
            )?;
            let first_pixel_authority_epoch = if event_count == 0 {
                None
            } else {
                Some(self.pixel_surfaces.invalidate_authority(event_count)?)
            };
            let was_empty = !state.has_pending_work();
            state.input_parser = parser;
            state.assembler = Some(assembler);
            state.next_input_timestamp = next_timestamp;
            state.input_deadline_generation = next_deadline_generation;
            if let Some(admission_id) = admission_id {
                let first_epoch = first_pixel_authority_epoch.ok_or_else(|| {
                    BindingError::internal("native input authority epoch was missing")
                })?;
                for (pending, epoch) in pending_inputs.iter_mut().zip(first_epoch..) {
                    pending.admission_id = admission_id;
                    pending.pixel_authority_epoch = epoch;
                }
                state.work.extend(pending_inputs.into_iter().map(PendingWork::Input));
                state.pending_work_bytes = next_pending_work_bytes;
                state.next_input_admission = next_admission.ok_or_else(|| {
                    BindingError::internal("native input admission sequence was missing")
                })?;
            }
            (event_count, was_empty && event_count > 0, admission_id)
        };
        self.worker.notify();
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

    pub(super) fn pending_input_deadline_handle(&self) -> BindingResult<InputDeadlineMetadata> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()?;
        Ok(InputDeadlineMetadata {
            pending: state.input_parser.pending_deadline_at_ms().is_some(),
            generation: state.input_deadline_generation,
        })
    }

    pub(super) fn advance_input_handle(&self, generation: &str) -> BindingResult<InputFeedAck> {
        let expected = parse_binding_id(generation, "input deadline generation", true)?;
        self.admit_parser_operation_for_generation(Some(expected), |parser, timestamp| {
            let deadline = parser.pending_deadline_at_ms().unwrap_or(timestamp);
            parser.advance(deadline)
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Resize admission keeps parser cloning, byte accounting, and viewport publication atomic."
    )]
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
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            if state.pending_work_len() >= state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let timestamp = state.next_input_timestamp;
            let next_timestamp = timestamp.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input timestamp sequence exhausted")
            })?;
            let mut parser = state.input_parser.clone();
            let mut assembler = state.assembler()?.clone();
            let mut events =
                assemble_input(parser.resize(columns, rows, timestamp), &mut assembler)?;
            let next_deadline_generation =
                state.input_deadline_generation.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input deadline generation exhausted")
                })?;
            let Some(event) = events.pop() else {
                return Err(BindingError::internal(
                    "native resize parser did not produce one protocol event",
                ));
            };
            if !events.is_empty() {
                return Err(BindingError::internal(
                    "native resize parser produced multiple protocol events",
                ));
            }
            let sequence = match event.protocol_event.as_ref() {
                Some(ProtocolSemanticEvent::Resize { sequence, .. }) => sequence.get(),
                _ => {
                    return Err(BindingError::internal(
                        "native resize parser produced a non-resize event",
                    ));
                }
            };
            let default_context = CommitContext::default();
            let (applied_transaction, applied_context) = state
                .last_applied_commit
                .as_ref()
                .map_or((0, &default_context), |applied| (applied.transaction, &applied.context));
            let admission_id = state.next_input_admission;
            let next_admission = admission_id.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input admission sequence exhausted")
            })?;
            let context_allocated_bytes = commit_context_allocated_bytes(applied_context)?;
            let resident_bytes = pending_input_resident_bytes_with_context_allocated_bytes(
                event.protocol_event.as_ref(),
                &event.record,
                context_allocated_bytes,
            )?;
            let next_pending_work_bytes = state.checked_pending_work_total(resident_bytes)?;
            let mut pending = PendingInput {
                protocol_event: event.protocol_event,
                record: event.record,
                sequence: event.sequence,
                target: None,
                hit_test: None,
                admission_id,
                transaction: applied_transaction,
                context: applied_context.clone(),
                pixel_authority_epoch: 0,
                resident_bytes,
            };
            let was_empty = !state.has_pending_work();
            let pixel_authority_epoch = self.pixel_surfaces.invalidate_authority(1)?;
            state.frame_columns = columns;
            state.frame_rows = rows;
            state.input_parser = parser;
            state.assembler = Some(assembler);
            state.next_input_timestamp = next_timestamp;
            state.input_deadline_generation = next_deadline_generation;
            state.next_input_admission = next_admission;
            pending.pixel_authority_epoch = pixel_authority_epoch;
            state.work.push_back(PendingWork::Resize { columns, rows, pending });
            state.pending_work_bytes = next_pending_work_bytes;
            (was_empty, sequence)
        };
        self.worker.notify();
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

    pub(super) fn eof_handle(&self) -> BindingResult<InputFeedAck> {
        self.admit_parser_operation(InputParser::eof)
    }

    pub(super) fn signal_handle(&self, signal: &str) -> BindingResult<InputFeedAck> {
        self.ensure_input_admission_available()?;
        let signal = match signal {
            "interrupt" => TerminalSignal::Interrupt,
            "terminate" => TerminalSignal::Terminate,
            "quit" => TerminalSignal::Quit,
            "hangup" => TerminalSignal::Hangup,
            "suspend" => TerminalSignal::Suspend,
            "window-change" => TerminalSignal::WindowChange,
            _ => {
                return Err(BindingError::invalid_input(
                    "native input signal is not a supported normalized signal",
                ));
            }
        };
        self.admit_parser_operation(move |parser, timestamp| parser.signal(signal, timestamp))
    }

    pub(super) fn composition_handle(
        &self,
        phase: &str,
        preedit: String,
        cursor: u32,
    ) -> BindingResult<InputFeedAck> {
        self.ensure_input_admission_available()?;
        let phase = match phase {
            "start" => CompositionPhase::Start,
            "update" => CompositionPhase::Update,
            "end" => CompositionPhase::End,
            "cancel" => CompositionPhase::Cancel,
            _ => {
                return Err(BindingError::invalid_input(
                    "native composition phase is not supported",
                ));
            }
        };
        let cursor = usize::try_from(cursor).map_err(|_| {
            BindingError::invalid_input("native composition cursor is out of range")
        })?;
        self.admit_parser_operation(move |parser, timestamp| {
            parser.composition(phase, &preedit, cursor, timestamp)
        })
    }

    fn admit_parser_operation<Operation>(&self, operation: Operation) -> BindingResult<InputFeedAck>
    where
        Operation: FnOnce(&mut InputParser, u64) -> Vec<TerminalInputEvent>,
    {
        self.admit_parser_operation_for_generation(None, operation)
    }

    fn admit_parser_operation_for_generation<Operation>(
        &self,
        expected_generation: Option<u64>,
        operation: Operation,
    ) -> BindingResult<InputFeedAck>
    where
        Operation: FnOnce(&mut InputParser, u64) -> Vec<TerminalInputEvent>,
    {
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
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            if expected_generation
                .is_some_and(|expected| expected != state.input_deadline_generation)
            {
                return Ok(InputFeedAck { count: 0, admission_id: None });
            }
            let timestamp = state.next_input_timestamp;
            let mut parser = state.input_parser.clone();
            let mut assembler = state.assembler()?.clone();
            let records = operation(&mut parser, timestamp);
            let next_timestamp = parser.last_timestamp().checked_add(1).ok_or_else(|| {
                BindingError::internal("native input timestamp sequence exhausted")
            })?;
            let next_deadline_generation =
                state.input_deadline_generation.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input deadline generation exhausted")
                })?;
            let events = assemble_input(records, &mut assembler)?;
            let event_count = events.len();
            if state.pending_work_len().saturating_add(event_count) > state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let default_context = CommitContext::default();
            let (applied_transaction, applied_context) = state
                .last_applied_commit
                .as_ref()
                .map_or((0, &default_context), |applied| (applied.transaction, &applied.context));
            let context_allocated_bytes = commit_context_allocated_bytes(applied_context)?;
            let pending_bytes =
                pending_input_records_resident_bytes(&events, context_allocated_bytes)?;
            let next_pending_work_bytes = state.checked_pending_work_total(pending_bytes)?;
            let (admission_id, next_admission) = if events.is_empty() {
                (None, None)
            } else {
                let admission_id = state.next_input_admission;
                let next_admission = admission_id.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input admission sequence exhausted")
                })?;
                (Some(admission_id), Some(next_admission))
            };
            let mut pending_inputs = pending_inputs_from_records(
                events,
                admission_id.unwrap_or(0),
                applied_transaction,
                applied_context,
            )?;
            let first_pixel_authority_epoch = if event_count == 0 {
                None
            } else {
                Some(self.pixel_surfaces.invalidate_authority(event_count)?)
            };
            let was_empty = !state.has_pending_work();
            state.input_parser = parser;
            state.assembler = Some(assembler);
            state.next_input_timestamp = next_timestamp;
            state.input_deadline_generation = next_deadline_generation;
            if let Some(admission_id) = admission_id {
                let first_epoch = first_pixel_authority_epoch.ok_or_else(|| {
                    BindingError::internal("native input authority epoch was missing")
                })?;
                for (pending, epoch) in pending_inputs.iter_mut().zip(first_epoch..) {
                    pending.admission_id = admission_id;
                    pending.pixel_authority_epoch = epoch;
                }
                state.work.extend(pending_inputs.into_iter().map(PendingWork::Input));
                state.pending_work_bytes = next_pending_work_bytes;
                state.next_input_admission = next_admission.ok_or_else(|| {
                    BindingError::internal("native input admission sequence was missing")
                })?;
            }
            (event_count, was_empty && event_count > 0, admission_id)
        };
        self.worker.notify();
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

    pub(super) fn drain_input_events_handle(&self, maximum: u32) -> BindingResult<Vec<u8>> {
        let requested = maximum;
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("input drain count is out of range"))?;
        {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_input_drain_available()?;
            let count = maximum.min(state.completed_input.len());
            if state.completed_input.iter().take(count).any(|result| {
                matches!(
                    result,
                    CompletedInput::Event(pending) if pending.protocol_event.is_none()
                ) || matches!(result, CompletedInput::Unavailable(_))
            }) {
                return Err(BindingError::invalid_state(
                    "rich native input requires the provenance drain",
                ));
            }
        }
        Ok(self.drain_input_events_with_provenance_handle(requested)?.bytes)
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
        state.ensure_input_drain_available()?;
        let count = maximum.min(state.completed_input.len());
        if count > 0 {
            if let Some(CompletedInput::Error(error)) = state.completed_input.front() {
                let error = error.clone();
                let _ = state.completed_input.pop_front();
                return Err(error);
            }
        }
        let selected = state
            .completed_input
            .iter()
            .take(count)
            .map_while(|result| match result {
                CompletedInput::Event(pending) => Some(InputDrainEntry::Event((**pending).clone())),
                CompletedInput::Unavailable(pending) => {
                    Some(InputDrainEntry::Unavailable((**pending).clone()))
                }
                CompletedInput::Error(_) => None,
            })
            .collect::<Vec<_>>();
        let batch = EventBatch::new(
            CURRENT_PROTOCOL_REVISION,
            selected.iter().filter_map(InputDrainEntry::protocol_event).collect(),
        )
        .map_err(|error| {
            BindingError::internal(format!("native input event batch failed validation: {error}"))
        })?;
        let encoded = batch.encode().map_err(|error| {
            BindingError::internal(format!("native input event batch failed encoding: {error}"))
        })?;
        let admissions = selected
            .iter()
            .map(|entry| {
                let pending = entry.pending();
                NativeInputAdmission {
                    sequence: pending.sequence.to_string(),
                    admission_id: Some(pending.admission_id.to_string()),
                    transaction: pending.transaction.to_string(),
                    scene_revision: pending.context.scene_revision.to_string(),
                    root_epoch: pending.context.root_epoch.to_string(),
                }
            })
            .collect();
        let events = selected
            .iter()
            .map(InputDrainEntry::native_event)
            .collect::<BindingResult<Vec<_>>>()?;
        for _ in 0..selected.len() {
            let completed = state.completed_input.pop_front().ok_or_else(|| {
                BindingError::internal("native input completion queue changed while draining")
            })?;
            let resident_bytes = match completed {
                CompletedInput::Event(pending) | CompletedInput::Unavailable(pending) => {
                    pending.resident_bytes
                }
                CompletedInput::Error(_) => {
                    return Err(BindingError::internal(
                        "native input completion queue changed while draining",
                    ));
                }
            };
            state.release_pending_work(resident_bytes)?;
        }
        Ok(InputDrain { bytes: encoded, admissions, events })
    }

    pub(super) fn pending_input_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending_input_len())
    }

    pub(super) fn drain_output_handle(&self, maximum: u32) -> BindingResult<Vec<u8>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("output drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        let output = if maximum == 0 {
            Vec::new()
        } else if let Some(record) = state.output.front_mut() {
            let available = record.bytes.len().saturating_sub(record.offset);
            let count = maximum.min(available);
            let output = record.bytes[record.offset..record.offset + count].to_vec();
            record.offset += count;
            if record.offset == record.bytes.len() {
                let _ = state.output.pop_front();
            }
            output
        } else {
            Vec::new()
        };
        drop(state);
        self.worker.notify();
        Ok(output)
    }

    pub(super) fn peek_output_with_provenance_handle(
        &self,
    ) -> BindingResult<Option<NativeOutputChunkData>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        state.output.front().map(output_chunk_metadata).transpose()
    }

    pub(super) fn drain_output_with_provenance_handle(
        &self,
        maximum: u32,
    ) -> BindingResult<Option<NativeOutputChunkData>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("output drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        if maximum == 0 {
            return Ok(None);
        }
        let Some(record) = state.output.front_mut() else { return Ok(None) };
        let available = record.bytes.len().saturating_sub(record.offset);
        let count = maximum.min(available);
        if count == 0 {
            let _ = state.output.pop_front();
            return Ok(None);
        }
        let chunk = NativeOutputChunkData {
            bytes: record.bytes[record.offset..record.offset + count].to_vec(),
            transaction: record.transaction.to_string(),
            frame: record.frame.clone(),
            root_epoch: record.root_epoch.to_string(),
            offset: u32::try_from(record.offset).map_err(|_| {
                BindingError::internal("native output offset exceeds Node-API range")
            })?,
            total: u32::try_from(record.bytes.len())
                .map_err(|_| BindingError::internal("native output size exceeds Node-API range"))?,
        };
        record.offset += count;
        if record.offset == record.bytes.len() {
            let _ = state.output.pop_front();
        }
        drop(state);
        self.worker.notify();
        Ok(Some(chunk))
    }

    pub(super) fn pending_output_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending_output_bytes())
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
        state.last_applied_commit.as_ref().map(|applied| applied.applied.to_native()).transpose()
    }

    /// Resolves one cell through the Rust-owned retained hit-test index.
    pub(super) fn hit_test_handle(
        &self,
        column: u32,
        row: u32,
        pointer_id: Option<&str>,
    ) -> BindingResult<Option<NativeHitTestReceipt>> {
        let pointer_id = pointer_id
            .map(|value| parse_binding_id(value, "hit-test pointer identifier", true))
            .transpose()?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let Some(applied) = state.last_applied_commit.as_ref() else {
            return Ok(None);
        };
        let witness = NativeHitTestWitness {
            sequence: 0,
            admission_id: None,
            transaction: applied.transaction,
            session_generation: applied.context.session_generation,
            scene_revision: applied.context.scene_revision,
            root_epoch: applied.context.root_epoch,
            pointer_id: pointer_id.unwrap_or(0),
        };
        applied
            .hit_test
            .resolve_pointer_hit(pointer_id.unwrap_or(0), i64::from(column), i64::from(row))
            .map_err(|error| {
                BindingError::invalid_input(format!("native hit-test query failed: {error}"))
            })?
            .map(|result| {
                native_hit_test_receipt(&result, &applied.context.target_bindings, witness)
            })
            .transpose()
    }

    /// Returns the latest Rust-owned retained-tree and interaction snapshot.
    pub(super) fn authority_snapshot_handle(
        &self,
    ) -> BindingResult<Option<NativeAuthoritySnapshot>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_applied_commit.as_ref().map(|applied| {
            let mut snapshot = applied.observables.clone();
            snapshot.input.clone_from(&state.last_input_observation);
            snapshot.events.clone_from(&state.last_event_observations);
            snapshot
        }))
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
        Ok(state.pending_commit_len())
    }

    pub(super) fn pending_ready_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.completed.len())
    }

    /// Wait for one exact commit completion without spinning on the state
    /// mutex. This is used only by the synchronous component-test compatibility
    /// boundary; production hosts use the wake-driven asynchronous scheduler.
    pub(super) fn wait_for_commit_handle(&self, transaction: &str) -> BindingResult<bool> {
        let transaction = parse_binding_id(transaction, "commit transaction", false)?;
        let transaction = transaction.to_string();
        let deadline = completion_deadline();
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        loop {
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            if state.completed.iter().any(|completion| match completion {
                CompletedCommit::Event { event, .. } => event.transaction == transaction,
                // An error is always the next drainable completion. Let the
                // caller drain it so the original failure remains observable.
                CompletedCommit::Error(_) => true,
            }) {
                return Ok(true);
            }
            let remaining = remaining_completion_time(deadline);
            if remaining.is_zero() {
                return Ok(false);
            }
            let (next_state, wait_result) = self
                .worker
                .signal
                .wait_timeout(state, remaining)
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            state = next_state;
            if wait_result.timed_out() {
                return Ok(false);
            }
        }
    }

    pub(super) fn pending_ready_input_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized && state.worker_failure.is_none() {
            return Ok(0);
        }
        Ok(state.completed_input.len())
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
            if state.worker_failure.is_some() && wake_handler.is_some() {
                return Err(BindingError::invalid_state(
                    "cannot install a wake handler on a failed native session",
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
            state.has_ready_work() && handler.is_some()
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

    #[cfg(test)]
    pub(super) fn enqueue_input_error_for_test(&self, error: BindingError) {
        if let Ok(mut state) = self.state.lock() {
            state.completed_input.push_back(CompletedInput::Error(error));
        }
    }

    #[cfg(test)]
    pub(super) fn output_desynchronized_for_test(&self) -> bool {
        self.state.lock().map_or(true, |state| state.output_desynchronized)
    }

    #[cfg(test)]
    pub(super) fn last_graphics_plan_for_test(&self) -> BindingResult<Option<GraphicsFramePlan>> {
        self.state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))
            .map(|state| state.last_graphics.clone())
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

fn frame_options(
    terminal: &NativeTerminal,
    columns: u16,
    context: &CommitContext,
) -> BindingResult<FramePipelineOptions> {
    let terminal_capabilities = terminal.capabilities();
    let terminal_color_depth = match terminal_capabilities.color_depth {
        sytui_terminal::TerminalColorDepth::Monochrome => AnsiColorDepth::Monochrome,
        sytui_terminal::TerminalColorDepth::Ansi16 => AnsiColorDepth::Ansi16,
        sytui_terminal::TerminalColorDepth::Ansi256 => AnsiColorDepth::Ansi256,
        sytui_terminal::TerminalColorDepth::TrueColor => AnsiColorDepth::TrueColor,
    };
    let profile = context.profile.as_ref();
    let requested_color_depth =
        match (context.color_depth, profile.and_then(|value| value.color_depth)) {
            (Some(context_depth), Some(profile_depth)) => {
                lower_color_depth(context_depth, profile_depth)
            }
            (Some(depth), None) | (None, Some(depth)) => depth,
            (None, None) => profile.map_or(terminal_color_depth, profile_default_color_depth),
        };
    let headless = terminal.is_headless();
    let color_depth = if context.no_color || profile.is_some_and(|value| value.no_color) {
        AnsiColorDepth::Monochrome
    } else {
        let available_color_depth =
            if headless { requested_color_depth } else { terminal_color_depth };
        lower_color_depth(requested_color_depth, available_color_depth)
    };
    // A headless session has no terminal probe. Keep its implicit fallback
    // control-free; an explicit profile or color request is the host's proof
    // that ANSI bytes are wanted on the owned output route.
    let plain_output = profile.is_some_and(|value| value.kind == OutputProfileKind::Plain)
        || (headless && profile.is_none() && context.color_depth.is_none() && !context.no_color);
    let snapshot_sync = capability_value(
        context.capability_snapshot.as_ref(),
        &["synchronized-output", "sync-output", "synchronized_output"],
    );
    let synchronized_output = if headless {
        snapshot_sync.unwrap_or(false)
    } else {
        terminal_capabilities.synchronized_output && snapshot_sync.unwrap_or(true)
    };
    let snapshot_cursor = capability_value(context.capability_snapshot.as_ref(), &["cursor"]);
    let mode_cursor = context.modes.as_ref().map(|modes| modes.cursor);
    let cursor = if headless {
        mode_cursor.unwrap_or(false) && snapshot_cursor.unwrap_or(true)
    } else {
        terminal_capabilities.cursor
            && mode_cursor.unwrap_or(true)
            && snapshot_cursor.unwrap_or(true)
    };
    let snapshot_osc8 = capability_value(context.capability_snapshot.as_ref(), &["osc-8", "osc8"]);
    let osc8 = profile.is_some_and(|value| value.osc8) && snapshot_osc8.unwrap_or(false);
    let mut options = FramePipelineOptions::new(columns);
    options.profile = context.unicode_profile;
    options.selection = context.selection;
    options.ansi.full_frame = context.full_frame;
    options.ansi.capabilities = AnsiCapabilities { color_depth, synchronized_output, cursor, osc8 };
    options.ansi.plain_output = plain_output;
    options.ansi.maximum_bytes = terminal.maximum_output()?;
    Ok(options)
}

fn profile_default_color_depth(profile: &ParsedOutputProfile) -> AnsiColorDepth {
    match profile.kind {
        OutputProfileKind::Plain => AnsiColorDepth::Monochrome,
        OutputProfileKind::Ansi => AnsiColorDepth::Ansi16,
        OutputProfileKind::Terminfo => {
            let name = profile.name.as_deref().unwrap_or_default().to_ascii_lowercase();
            if name.contains("truecolor") || name.contains("24bit") {
                AnsiColorDepth::TrueColor
            } else if name.contains("256color") {
                AnsiColorDepth::Ansi256
            } else {
                AnsiColorDepth::Ansi16
            }
        }
    }
}

fn lower_color_depth(requested: AnsiColorDepth, available: AnsiColorDepth) -> AnsiColorDepth {
    if color_depth_rank(requested) <= color_depth_rank(available) { requested } else { available }
}

const fn color_depth_rank(depth: AnsiColorDepth) -> u8 {
    match depth {
        AnsiColorDepth::Monochrome => 0,
        AnsiColorDepth::Ansi16 => 1,
        AnsiColorDepth::Ansi256 => 2,
        AnsiColorDepth::TrueColor => 3,
    }
}

fn pixel_geometry_from_trusted(
    layout: &LayoutResult,
    trusted: &KittyFrameGeometry,
) -> BindingResult<Option<PixelGeometry>> {
    if layout.viewport.columns != u32::from(trusted.columns)
        || layout.viewport.rows != u32::from(trusted.rows)
    {
        return Ok(None);
    }
    let generation = PixelGeometryGeneration::new(
        trusted.session_generation,
        trusted.route_generation.clone(),
        trusted.resize_generation,
    )
    .map_err(|error| {
        BindingError::invalid_input(format!("native graphics generation failed: {error}"))
    })?;
    let cell =
        PixelDimensions::try_new(trusted.cell_width, trusted.cell_height).map_err(|error| {
            BindingError::invalid_input(format!("native graphics cell geometry failed: {error}"))
        })?;
    let window =
        PixelDimensions::try_new(trusted.window_width, trusted.window_height).map_err(|error| {
            BindingError::invalid_input(format!("native graphics window geometry failed: {error}"))
        })?;
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .map_err(|error| {
        BindingError::invalid_input(format!("native graphics geometry failed: {error}"))
    })?;
    PixelGeometry::from_observed(layout, Some(&witness), &generation).map_err(|error| {
        BindingError::invalid_input(format!("native graphics projection failed: {error}"))
    })
}

fn style_cache_context(terminal: &NativeTerminal, pending: &PendingCommit) -> StyleCacheContext {
    let context = &pending.context;
    let terminal_capabilities = terminal.capabilities();
    let snapshot = context.capability_snapshot.as_ref();
    let route_generation = snapshot
        .and_then(|snapshot| snapshot.route_generation.parse::<u64>().ok())
        .unwrap_or(context.session_generation);
    let color_depth = context
        .color_depth
        .or_else(|| context.profile.as_ref().and_then(|profile| profile.color_depth))
        .or_else(|| {
            (!terminal.is_headless()).then_some(match terminal_capabilities.color_depth {
                sytui_terminal::TerminalColorDepth::Monochrome => AnsiColorDepth::Monochrome,
                sytui_terminal::TerminalColorDepth::Ansi16 => AnsiColorDepth::Ansi16,
                sytui_terminal::TerminalColorDepth::Ansi256 => AnsiColorDepth::Ansi256,
                sytui_terminal::TerminalColorDepth::TrueColor => AnsiColorDepth::TrueColor,
            })
        });
    let color_depth = color_depth.map_or(StyleColorDepth::Unknown, style_color_depth);
    let mouse = capability_value(snapshot, &["mouse", "mouse.cell"])
        .or_else(|| context.modes.map(|modes| modes.mouse))
        .or_else(|| (!terminal.is_headless()).then_some(terminal_capabilities.mouse));
    let synchronized_output =
        capability_value(snapshot, &["synchronized-output", "sync-output", "synchronized_output"])
            .or_else(|| {
                (!terminal.is_headless()).then_some(terminal_capabilities.synchronized_output)
            });
    let pixel_geometry = capability_value(snapshot, &["pixel-geometry", "mouse.pixel"])
        .or_else(|| terminal.trusted_graphics_geometry().map(|_| true));
    let media = capability_value(snapshot, &["media", "graphics", "kitty"]);
    let tier = if media == Some(true) || pixel_geometry == Some(true) {
        StyleCapabilityTier::Media
    } else if color_depth != StyleColorDepth::Unknown
        || mouse.is_some()
        || synchronized_output.is_some()
    {
        StyleCapabilityTier::EnhancedCell
    } else if !terminal.is_headless() {
        StyleCapabilityTier::Cell
    } else {
        StyleCapabilityTier::Unknown
    };
    let mut capabilities =
        StyleCapabilityEvidence::new(tier, route_generation).with_color_depth(color_depth);
    if let Some(mouse) = mouse {
        capabilities = capabilities.with_mouse(mouse);
    }
    if let Some(pixel_geometry) = pixel_geometry {
        capabilities = capabilities.with_pixel_geometry(pixel_geometry);
    }
    if let Some(synchronized_output) = synchronized_output {
        capabilities = capabilities.with_synchronized_output(synchronized_output);
    }
    let route = snapshot
        .and_then(|snapshot| snapshot.route.as_deref())
        .and_then(style_route_kind)
        .or_else(|| (!terminal.is_headless()).then_some(StyleRouteKind::Local))
        .unwrap_or(StyleRouteKind::Unknown);
    let motion = if context.reduced_motion == Some(true)
        || capability_value(snapshot, &["reduced-motion", "motion-reduce"]) == Some(true)
    {
        StyleMotionPreference::Reduced
    } else if context.reduced_motion == Some(false)
        || capability_value(snapshot, &["motion-safe", "motion-standard"]) == Some(true)
    {
        StyleMotionPreference::Standard
    } else {
        StyleMotionPreference::Unknown
    };
    let environment = StyleEnvironment::with_generations(
        StyleEnvironmentGenerations::new(
            route_generation,
            route_generation,
            context.session_generation,
        ),
        capabilities,
        StyleRouteEvidence::new(route, route_generation),
        StyleMotionEvidence::new(motion, context.session_generation),
    );
    let style_context = StyleCacheContext::new()
        .with_environment(environment)
        .with_viewport(pending.viewport.layout(), context.scene_revision.max(1));
    mouse.map_or(style_context, |value| style_context.with_local_mouse(value))
}

fn style_color_depth(depth: AnsiColorDepth) -> StyleColorDepth {
    match depth {
        AnsiColorDepth::Monochrome => StyleColorDepth::Monochrome,
        AnsiColorDepth::Ansi16 => StyleColorDepth::Ansi16,
        AnsiColorDepth::Ansi256 => StyleColorDepth::Ansi256,
        AnsiColorDepth::TrueColor => StyleColorDepth::TrueColor,
    }
}

fn style_route_kind(route: &str) -> Option<StyleRouteKind> {
    match route {
        "local" => Some(StyleRouteKind::Local),
        "remote" => Some(StyleRouteKind::Remote),
        "ssh" => Some(StyleRouteKind::Ssh),
        "tmux" => Some(StyleRouteKind::Tmux),
        "zellij" => Some(StyleRouteKind::Zellij),
        "mosh" => Some(StyleRouteKind::Mosh),
        "conpty" => Some(StyleRouteKind::Conpty),
        "nested" => Some(StyleRouteKind::Nested),
        "bandwidth-constrained" => Some(StyleRouteKind::BandwidthConstrained),
        _ => None,
    }
}

fn apply_pending_commit(
    candidate: &mut Engine,
    pending: &PendingCommit,
    terminal: &NativeTerminal,
    previous_focused_node: Option<HostHandle>,
) -> BindingResult<(
    NativeEvent,
    sytui_engine::CommittedFrame,
    NativeAuthoritySnapshot,
    NativeInputDispatcher,
    HitTestIndex,
    Option<HostHandle>,
)> {
    let transaction = commit_transaction(&pending.batch)?;
    candidate.set_style_cache_context(style_cache_context(terminal, pending));
    candidate.set_style_state_evidence(&pending.context.style_states).map_err(|error| {
        BindingError::invalid_input(format!("native style state evidence was rejected: {error}"))
    })?;
    candidate.apply_batch(&pending.batch).map_err(|error| {
        BindingError::invalid_input(format!("mutation batch rejected during execution: {error}"))
    })?;
    let layout = if pending.context.overlays.is_empty() {
        candidate.layout(pending.viewport.layout())
    } else {
        candidate.layout_with_overlays(pending.viewport.layout(), pending.context.overlays.clone())
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native layout assembly failed: {error}"))
    })?;
    let geometry = NativeInteractionGeometry::from_layout(
        &layout,
        transaction,
        pending.context.session_generation,
        pending.context.scene_revision,
        pending.context.root_epoch,
        &pending.context.overlay_backdrops,
    )?;
    let modal_scope = topmost_modal_scope(candidate, &geometry)?;
    candidate.set_modal_scope(modal_scope).map_err(|error| {
        BindingError::invalid_input(format!("native modal scope assembly failed: {error}"))
    })?;
    let geometry = geometry.bind_targets(&pending.context.target_bindings)?;
    let hit_regions = native_hit_regions(&candidate, &geometry, modal_scope.is_some())?;
    candidate.replace_hit_regions(&hit_regions).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
    })?;
    let options = frame_options(terminal, pending.viewport.columns, &pending.context)?;
    let pixel_geometry = terminal
        .trusted_graphics_geometry()
        .and_then(|trusted| pixel_geometry_from_trusted(&layout, &trusted).ok().flatten());
    let frame = match pixel_geometry {
        Some(geometry) => candidate.commit_frame_with_pixel_geometry(options, geometry),
        None => candidate.commit_frame_with_options(options),
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native frame assembly failed: {error}"))
    })?;
    let native_frame =
        NativeFrameSnapshot::from_committed(&frame, pending.context.unicode_profile)?;
    let ansi_spans = frame.ansi().spans().to_vec();
    let node_count = candidate.node_count();
    let mut event = NativeEvent::from(SemanticEvent { transaction, node_count });
    event.applied = Some(pending.context.clone().applied(
        transaction,
        &geometry,
        &native_frame,
        &ansi_spans,
    )?);
    let focused_node =
        committed_focus(candidate, &pending.context.style_states, previous_focused_node)?;
    let observables = authority_snapshot(candidate, transaction, &pending.context, focused_node)?;
    let input_dispatcher =
        NativeInputDispatcher::from_engine(candidate, &pending.context.target_bindings)?;
    Ok((event, frame, observables, input_dispatcher, candidate.hit_test_snapshot(), focused_node))
}

fn committed_focus(
    engine: &Engine,
    style_states: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    previous: Option<HostHandle>,
) -> BindingResult<Option<HostHandle>> {
    let mut explicit = None;
    let mut blurred = BTreeSet::new();
    for (identity, state) in style_states {
        match state.state(StyleLocalStateKey::Focus) {
            Some(true) => {
                if explicit.replace(*identity).is_some() {
                    return Err(BindingError::invalid_input(
                        "commit focus evidence names multiple nodes",
                    ));
                }
            }
            Some(false) => {
                blurred.insert((identity.id, identity.generation));
            }
            None => {}
        }
    }

    if let Some(identity) = explicit {
        let handle = scene_handle(engine, identity).ok_or_else(|| {
            BindingError::invalid_input("commit focus evidence names a stale node")
        })?;
        if !semantic_focusable_node(engine, handle) {
            // `focus` is also a style predicate. Ignore evidence on nodes that
            // cannot receive interaction focus instead of turning a visual
            // state update into an input admission failure.
            return Ok(previous.filter(|focused| semantic_focusable_node(engine, *focused)));
        }
        return Ok(Some(handle));
    }

    let Some(previous) = previous else { return Ok(None) };
    if blurred.contains(&(previous.node().get(), previous.generation().get())) {
        return Ok(None);
    }
    Ok(semantic_focusable_node(engine, previous).then_some(previous))
}

fn scene_handle(engine: &Engine, identity: StyleCacheNodeIdentity) -> Option<HostHandle> {
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles).ok()?;
    }
    handles.into_iter().find(|handle| {
        handle.node().get() == identity.id && handle.generation().get() == identity.generation
    })
}

fn focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    engine.node(handle).ok().is_some_and(|node| {
        property_bool(node.styles(), "focusable") && !property_bool(node.styles(), "disabled")
    })
}

fn semantic_focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    focusable_node(engine, handle)
        && engine.node(handle).ok().is_some_and(|node| semantic_role_property(&node).is_some())
}

fn set_focus_observables(snapshot: &mut NativeAuthoritySnapshot, focused_node: Option<HostHandle>) {
    let focused_node_id = focused_node.map(|handle| handle.node().get().to_string());
    snapshot.focus.focused_node_id.clone_from(&focused_node_id);
    snapshot.semantic_snapshot.focused_node_id = focused_node_id;
}

fn authority_snapshot(
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<NativeAuthoritySnapshot> {
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles)?;
    }
    let root_id = engine.roots().first().map(|root| root.node().get().to_string());
    let mut nodes = Vec::with_capacity(handles.len());
    let mut classes = Vec::new();
    let mut focus_order = Vec::new();
    let mut semantic_handles = BTreeSet::new();
    for handle in &handles {
        let node = engine.node(*handle).map_err(|error| {
            BindingError::internal(format!("native scene snapshot failed: {error}"))
        })?;
        let kind = match node.kind() {
            NodeKind::Root | NodeKind::View => "view",
            NodeKind::Text => "text",
        };
        if !node.class_source().is_empty() {
            classes.extend(node.class_source().split_whitespace().map(String::from));
        }
        if property_bool(node.styles(), "focusable") && !property_bool(node.styles(), "disabled") {
            focus_order.push(handle.node().get().to_string());
        }
        if semantic_role_property(&node).is_some() {
            semantic_handles.insert(handle.node().get());
        }
        nodes.push(NativeSceneNodeSnapshot {
            id: handle.node().get().to_string(),
            kind: String::from(kind),
            children: node.children().iter().map(|child| child.node().get().to_string()).collect(),
            text: node.text().map(String::from),
        });
    }
    let mut semantic_nodes = Vec::new();
    for handle in &handles {
        let node = engine.node(*handle).map_err(|error| {
            BindingError::internal(format!("native semantic node failed: {error}"))
        })?;
        if let Some(snapshot) = semantic_node_snapshot(engine, &node, &semantic_handles)? {
            semantic_nodes.push(snapshot);
        }
    }
    let textual_projection = semantic_nodes
        .iter()
        .enumerate()
        .map(|(order, node)| NativeSemanticTextProjection {
            node_id: node.id.clone(),
            order: u32::try_from(order).unwrap_or(u32::MAX),
            text: if node.redacted {
                String::new()
            } else {
                node.value.clone().or_else(|| Some(node.name.clone())).unwrap_or_default()
            },
        })
        .collect();
    if let Some(focused_node) = focused_node {
        if !semantic_nodes.iter().any(|node| node.id == focused_node.node().get().to_string()) {
            return Err(BindingError::invalid_input(
                "focused node is missing from the semantic snapshot",
            ));
        }
    }
    Ok(NativeAuthoritySnapshot {
        scene: NativeSceneSnapshot { root_id, nodes },
        style: NativeStyleSnapshot { classes },
        focus: NativeFocusSnapshot {
            focused_node_id: focused_node.map(|handle| handle.node().get().to_string()),
            order: focus_order,
            scope: String::from("root"),
        },
        semantic_snapshot: NativeSemanticSnapshot {
            spec_contract_id: String::from("accessibility"),
            spec_revision: String::from("0.4"),
            session_generation: context.session_generation.to_string(),
            revision: transaction.to_string(),
            focused_node_id: focused_node.map(|handle| handle.node().get().to_string()),
            nodes: semantic_nodes,
            textual_projection,
            live_updates: Vec::new(),
            full_resync: true,
        },
        input: None,
        events: Vec::new(),
    })
}

fn collect_scene_handles(
    engine: &Engine,
    handle: HostHandle,
    output: &mut Vec<HostHandle>,
) -> BindingResult<()> {
    output.push(handle);
    let node = engine.node(handle).map_err(|error| {
        BindingError::internal(format!("native scene traversal failed: {error}"))
    })?;
    for child in node.children() {
        collect_scene_handles(engine, *child, output)?;
    }
    Ok(())
}

fn property_text(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    names: &[&str],
) -> Option<String> {
    names.iter().find_map(|name| match properties.get(*name) {
        Some(sytui_protocol::PropertyValue::Text(value)) => Some(value.as_str().to_owned()),
        _ => None,
    })
}

fn property_bounded_text(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    name: &str,
) -> Option<BoundedText> {
    match properties.get(name) {
        Some(sytui_protocol::PropertyValue::Text(value)) => Some(value.clone()),
        _ => None,
    }
}

fn property_bool(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    name: &str,
) -> bool {
    matches!(properties.get(name), Some(sytui_protocol::PropertyValue::Bool(true)))
}

fn semantic_role_property(node: &sytui_engine::NodeSnapshot) -> Option<SemanticRole> {
    property_text(node.properties(), &["semanticRole", "role"])
        .as_deref()
        .and_then(SemanticRole::parse)
}

fn semantic_node_snapshot(
    engine: &Engine,
    node: &sytui_engine::NodeSnapshot,
    semantic_handles: &BTreeSet<u64>,
) -> BindingResult<Option<NativeSemanticNodeSnapshot>> {
    let Some(role) = semantic_role_property(node) else { return Ok(None) };
    let id = node.handle().node().get();
    let mut parent = node.parent();
    let parent_id = loop {
        let Some(candidate) = parent else { break None };
        if semantic_handles.contains(&candidate.node().get()) {
            break Some(candidate.node().get().to_string());
        }
        parent = engine
            .node(candidate)
            .map_err(|error| {
                BindingError::internal(format!("native semantic parent failed: {error}"))
            })?
            .parent();
    };
    let text = node.text().unwrap_or_default();
    let redacted = property_bool(node.properties(), "semanticSensitive");
    let explicit_name = property_text(node.properties(), &["semanticName", "label"]);
    let name = if redacted {
        explicit_name.unwrap_or_else(|| role.as_str().to_owned())
    } else {
        explicit_name
            .or_else(|| (!text.is_empty()).then(|| text.to_owned()))
            .unwrap_or_else(|| role.as_str().to_owned())
    };
    let value =
        if redacted { None } else { property_text(node.properties(), &["semanticValue", "value"]) };
    let text_range = if redacted {
        None
    } else {
        Some(NativeSemanticTextRange {
            start: 0,
            end: u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX),
        })
    };
    Ok(Some(NativeSemanticNodeSnapshot {
        actions: Vec::new(),
        bounds: None,
        description: if redacted {
            None
        } else {
            property_text(node.properties(), &["semanticDescription", "description"])
        },
        id: id.to_string(),
        name,
        parent_id,
        redacted,
        relationships: Vec::new(),
        role: role.as_str().to_owned(),
        state: NativeSemanticStateSnapshot {
            checked: property_optional_bool(node.properties(), "semanticChecked"),
            disabled: property_bool(node.properties(), "semanticDisabled"),
            expanded: property_optional_bool(node.properties(), "semanticExpanded"),
            selected: property_bool(node.properties(), "semanticSelected"),
        },
        text_range,
        value,
    }))
}

fn property_optional_bool(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    name: &str,
) -> Option<bool> {
    match properties.get(name) {
        Some(sytui_protocol::PropertyValue::Bool(value)) => Some(*value),
        _ => None,
    }
}

fn native_input_dispatch(
    state: &Arc<Mutex<SessionState>>,
    dispatcher: &NativeInputDispatcher,
    pending: &PendingInput,
) -> BindingResult<Option<NativeInputDispatch>> {
    if !matches!(pending.record.event, sytui_terminal::InputEvent::Key(_)) {
        return Ok(None);
    }
    let Some(protocol_event) = pending.protocol_event.clone() else { return Ok(None) };
    let mut dispatch = dispatcher.dispatch(protocol_event);
    if dispatch.emitted.is_some() {
        let sequence = reserve_owner_event_sequence(state)?;
        dispatcher.dispatch_command(&mut dispatch, sequence);
    }
    Ok(Some(dispatch))
}

fn reserve_owner_event_sequence(state: &Arc<Mutex<SessionState>>) -> BindingResult<EventSequence> {
    let mut state = state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
    let mut assembler = state.assembler()?.clone();
    let sequence = assembler.reserve_owner_sequence().map_err(|error| {
        BindingError::invalid_state(format!("native owner event sequence failed: {error}"))
    })?;
    state.assembler = Some(assembler);
    Ok(sequence)
}

fn native_input_observation(
    dispatcher: &NativeInputDispatcher,
    pending: &PendingInput,
    dispatch: &NativeInputDispatch,
) -> Option<(NativeInputObservation, Vec<NativeEventObservation>)> {
    let sytui_terminal::InputEvent::Key(key) = &pending.record.event else { return None };
    let key_name = key_name(&key.key);
    let modifiers = modifier_names(key.modifiers.bits());
    let key_receipt = dispatch.key.as_ref().ok().copied();
    let command_receipt = dispatch
        .command
        .as_ref()
        .and_then(|(_, receipt)| receipt.as_ref().ok().copied())
        .filter(|receipt| receipt.is_dispatched());
    let route = dispatch
        .command
        .as_ref()
        .map(|(command, _)| command.input_route.clone())
        .or_else(|| {
            key_receipt
                .and_then(|receipt| dispatcher.route(receipt))
                .map(|route| route.input_route.clone())
        })
        .unwrap_or_else(|| String::from("keyboard"));
    let command_id = dispatch
        .command
        .as_ref()
        .map(|(command, _)| command.command.as_str().to_owned())
        .unwrap_or_default();
    let outcome = if command_receipt.is_some() {
        "completed"
    } else if dispatch_failure_is_stale(dispatch) {
        "stale"
    } else {
        "rejected"
    };
    let target = key_receipt.and_then(DispatchOutcome::target);
    let target_id = target.map(|target| target.node().get().to_string());
    let target_generation = target.map(|target| target.generation().get().to_string());
    let sequence =
        key_receipt.map_or(pending.sequence, |receipt| receipt.sequence().get()).to_string();
    let callback_token =
        key_receipt.and_then(DispatchOutcome::token).map(|token| token.get().to_string());
    let registration = key_receipt
        .and_then(DispatchOutcome::registration)
        .map(|registration| registration.to_string());
    let scene_revision = input_scene_revision(pending);
    let session_generation = pending.context.session_generation.to_string();
    let root_epoch = pending.context.root_epoch.to_string();
    let route_generation = pending.record.route_generation.clone();
    let input = NativeInputObservation {
        callback_token,
        command_id: command_id.clone(),
        key: key_name.clone(),
        modifiers: modifiers.clone(),
        outcome: String::from(outcome),
        registration,
        route: route.clone(),
        sequence,
        target_id,
        target_generation,
        session_generation,
        scene_revision,
        root_epoch,
        route_generation,
    };
    let mut events =
        vec![native_keyboard_observation(pending, &dispatch.key, key_receipt, key_name, modifiers)];
    if let (Some(receipt), Some((command, _))) = (command_receipt, dispatch.command.as_ref()) {
        events.push(native_action_observation(pending, receipt, command, command_id, route));
    }
    Some((input, events))
}

fn native_keyboard_observation(
    pending: &PendingInput,
    outcome: &Result<DispatchOutcome, sytui_frontend::DispatchError>,
    receipt: Option<DispatchOutcome>,
    key: String,
    modifiers: Vec<String>,
) -> NativeEventObservation {
    NativeEventObservation {
        callback_token: receipt
            .and_then(DispatchOutcome::token)
            .map(|token| token.get().to_string()),
        kind: String::from("keyboard"),
        key: Some(key),
        modifiers: Some(modifiers),
        sequence: receipt.map_or(pending.sequence, |receipt| receipt.sequence().get()).to_string(),
        target_id: receipt
            .and_then(DispatchOutcome::target)
            .map(|target| target.node().get().to_string()),
        action_id: None,
        command_id: None,
        input_route: None,
        outcome: Some(String::from(dispatch_outcome_name(outcome))),
        registration: receipt
            .and_then(DispatchOutcome::registration)
            .map(|value| value.to_string()),
        target_generation: receipt
            .and_then(DispatchOutcome::target)
            .map(|target| target.generation().get().to_string()),
        session_generation: pending.context.session_generation.to_string(),
        scene_revision: input_scene_revision(pending),
        root_epoch: pending.context.root_epoch.to_string(),
        route_generation: pending.record.route_generation.clone(),
    }
}

fn native_action_observation(
    pending: &PendingInput,
    receipt: DispatchOutcome,
    command: &EmittedCommand,
    command_id: String,
    route: String,
) -> NativeEventObservation {
    NativeEventObservation {
        callback_token: receipt.token().map(|token| token.get().to_string()),
        kind: String::from("action"),
        key: None,
        modifiers: None,
        sequence: receipt.sequence().get().to_string(),
        target_id: receipt.target().map(|target| target.node().get().to_string()),
        action_id: Some(command.action_id.clone()),
        command_id: Some(command_id),
        input_route: Some(route),
        outcome: Some(String::from("completed")),
        registration: receipt.registration().map(|value| value.to_string()),
        target_generation: receipt.target().map(|target| target.generation().get().to_string()),
        session_generation: pending.context.session_generation.to_string(),
        scene_revision: input_scene_revision(pending),
        root_epoch: pending.context.root_epoch.to_string(),
        route_generation: pending.record.route_generation.clone(),
    }
}

fn input_scene_revision(pending: &PendingInput) -> String {
    if pending.context.scene_revision == 0 {
        pending.transaction.to_string()
    } else {
        pending.context.scene_revision.to_string()
    }
}

fn dispatch_failure_is_stale(dispatch: &NativeInputDispatch) -> bool {
    matches!(
        dispatch.key,
        Err(sytui_frontend::DispatchError::StaleToken(_)
            | sytui_frontend::DispatchError::ForeignTarget { .. })
    ) || matches!(
        dispatch.command.as_ref().map(|(_, receipt)| receipt),
        Some(Err(sytui_frontend::DispatchError::StaleToken(_)
            | sytui_frontend::DispatchError::ForeignTarget { .. }))
    )
}

fn dispatch_outcome_name(
    outcome: &Result<DispatchOutcome, sytui_frontend::DispatchError>,
) -> &'static str {
    match outcome {
        Ok(DispatchOutcome::Ignored { .. }) => "ignored",
        Ok(DispatchOutcome::Queued { .. }) => "queued",
        Ok(DispatchOutcome::Dispatched { .. }) => "dispatched",
        Err(
            sytui_frontend::DispatchError::StaleToken(_)
            | sytui_frontend::DispatchError::ForeignTarget { .. },
        ) => "stale",
        Err(_) => "rejected",
    }
}

fn assemble_input(
    records: Vec<TerminalInputEvent>,
    assembler: &mut TerminalEventAssembler,
) -> BindingResult<Vec<AssembledInputRecord>> {
    let mut events = Vec::new();
    for record in records {
        let source = record.clone();
        match assembler.assemble(record).map_err(|error| {
            BindingError::invalid_input(format!("terminal input event assembly failed: {error}"))
        })? {
            AssembledInput::Protocol(protocol_events) => {
                for protocol_event in protocol_events {
                    events.push(AssembledInputRecord {
                        sequence: protocol_event.sequence().get(),
                        protocol_event: Some(protocol_event),
                        record: source.clone(),
                    });
                }
            }
            AssembledInput::Terminal { sequence, event: terminal } => {
                events.push(AssembledInputRecord {
                    sequence: sequence.get(),
                    protocol_event: None,
                    record: TerminalInputEvent {
                        session_generation: source.session_generation,
                        route_generation: source.route_generation,
                        event: terminal,
                    },
                });
            }
        }
    }
    Ok(events)
}

fn native_hit_regions(
    engine: &Engine,
    geometry: &NativeInteractionGeometry,
    bind_modal_scopes: bool,
) -> BindingResult<Vec<HitRegion>> {
    geometry
        .hit_regions
        .iter()
        .map(|region| native_hit_region(engine, region, bind_modal_scopes))
        .collect::<BindingResult<Vec<_>>>()
}

fn native_hit_region(
    engine: &Engine,
    region: &NativeGeometryHitRegion,
    bind_modal_scope: bool,
) -> BindingResult<HitRegion> {
    let target = native_geometry_handle(&region.target, "native hit target")?;
    let owner = native_geometry_handle(&region.owner, "native hit owner")?;
    let mut hit = HitRegion::new(target, owner, native_interaction_rect(&region.rect));
    hit.clip_rect = region.clip_rect.as_ref().map(native_interaction_rect);
    hit.owner_span = region.owner_span.as_ref().map(native_interaction_rect);
    hit.scroll_offset = Some(ScrollOffset::new(
        i64::from(region.scroll_offset.columns),
        i64::from(region.scroll_offset.rows),
    ));
    hit.layer = if region.backdrop || region.modal_scope.is_some() {
        VisualLayer::Modal
    } else {
        VisualLayer::Content
    };
    hit.paint_order = u64::from(region.paint_order);
    hit.visible = region.visible;
    let node = engine.node(target).map_err(|error| {
        BindingError::invalid_input(format!("native hit target style failed: {error}"))
    })?;
    hit.pointer_events =
        match property_text(node.styles(), &["pointerEvents", "pointer-events"]).as_deref() {
            None | Some("auto") => PointerEvents::Auto,
            Some("none") => PointerEvents::None,
            Some(_) => {
                return Err(BindingError::invalid_input(
                    "native hit target pointer-events style is unsupported",
                ));
            }
        };
    hit.disabled =
        property_bool(node.styles(), "disabled") || property_bool(node.properties(), "disabled");
    hit.modal_backdrop = region.backdrop;
    hit.modal_scope = bind_modal_scope
        .then_some(region.modal_scope.as_ref())
        .flatten()
        .map(|scope| native_geometry_handle(scope, "native modal scope"))
        .transpose()?;
    if let Some(mask) = region.rounded_mask.as_ref() {
        let shape_generation = mask.shape_generation.parse::<u64>().map_err(|_| {
            BindingError::invalid_input("native rounded hit mask shape generation is invalid")
        })?;
        if shape_generation == 0 {
            return Err(BindingError::invalid_input(
                "native rounded hit mask shape generation must be non-zero",
            ));
        }
        let bounds = PaintRect::new(
            mask.bounds.column,
            mask.bounds.row,
            mask.bounds.width,
            mask.bounds.height,
        );
        if region.clip_rect.as_ref().is_some_and(|clip| {
            native_interaction_rect(clip) != native_interaction_rect(&mask.bounds)
        }) {
            return Err(BindingError::invalid_input(
                "native rounded hit mask bounds do not match its clip bounds",
            ));
        }
        let depth = usize::try_from(mask.depth)
            .map_err(|_| BindingError::invalid_input("native rounded hit mask depth is invalid"))?;
        hit.rounded_mask = Some(
            CrossPlaneClipMask::from_binary_data(bounds, depth, shape_generation, &mask.data)
                .map_err(|error| {
                    BindingError::invalid_input(format!(
                        "native rounded hit mask was rejected: {error}"
                    ))
                })?,
        );
    }
    Ok(hit)
}

fn topmost_modal_scope(
    engine: &Engine,
    geometry: &NativeInteractionGeometry,
) -> BindingResult<Option<HostHandle>> {
    let scope = geometry
        .placements
        .iter()
        .filter(|placement| placement.is_overlay && !placement.backdrop)
        .filter_map(|placement| {
            placement
                .modal_scope
                .as_ref()
                .map(|scope| (placement.z_index, placement.source_order, scope.clone()))
        })
        .max_by_key(|(z_index, source_order, _)| (*z_index, *source_order));
    let Some((_, _, scope)) = scope else { return Ok(None) };
    let session = engine
        .session()
        .ok_or_else(|| BindingError::invalid_state("native modal scope has no session"))?;
    let node = scope.native_node.parse::<u64>().map_err(|_| {
        BindingError::invalid_input("native modal scope node is not an unsigned 64-bit integer")
    })?;
    let node = NodeId::new(node)
        .map_err(|_| BindingError::invalid_input("native modal scope node is invalid"))?;
    let generation = scope.generation.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(
            "native modal scope generation is not an unsigned 64-bit integer",
        )
    })?;
    let generation = NodeGeneration::new(generation)
        .map_err(|_| BindingError::invalid_input("native modal scope generation is invalid"))?;
    Ok(Some(HostHandle::new(session, node, generation)))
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
    use std::sync::{
        Arc, Barrier,
        atomic::{AtomicBool, Ordering},
    };

    use super::{NativeSession, OutputFailureHook, PendingWork, RenderDelayHook};
    use crate::terminal::NativeTerminalMode;
    use crate::{
        BindingErrorKind, NativeCapabilityEvidence, NativeCapabilitySnapshot, NativeCommitContext,
        NativeMotionProperty, NativeMotionStartRequest, NativeMotionTiming,
        NativeMotionTransitionTrack, NativeMotionValue, NativeOutputProfile, NativeStyleDataState,
        NativeStyleStateEvidence, NativeTargetBinding, NativeTerminalModes,
    };
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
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

    fn dense_text_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateText {
                    handle: handle(2), parent: handle(1), text: text("🙂abc")
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("dense text batch")
        .encode()
        .expect("encoded dense text batch")
    }

    fn component_like_batch(transaction: u64, role: &str) -> Vec<u8> {
        let container = handle(2);
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: container, parent: handle(1) },
            Mutation::SetProperty {
                handle: container,
                name: text("role"),
                value: PropertyValue::Text(text(role)),
            },
            Mutation::Append { parent: handle(1), child: container },
        ];
        let mut next_node = 3;
        for index in 0..64 {
            if role == "grid" {
                let row = handle(next_node);
                next_node += 1;
                operations.extend([
                    Mutation::CreateView { handle: row, parent: container },
                    Mutation::SetProperty {
                        handle: row,
                        name: text("role"),
                        value: PropertyValue::Text(text("row")),
                    },
                    Mutation::SetStyle {
                        handle: row,
                        name: text("direction"),
                        value: PropertyValue::Text(text("row")),
                    },
                    Mutation::Append { parent: container, child: row },
                ]);
                for column in 0..3 {
                    let cell = handle(next_node);
                    next_node += 1;
                    operations.extend([
                        Mutation::CreateText {
                            handle: cell,
                            parent: row,
                            text: text(&format!("R{index:02}C{column}:value")),
                        },
                        Mutation::SetProperty {
                            handle: cell,
                            name: text("role"),
                            value: PropertyValue::Text(text("cell")),
                        },
                        Mutation::SetProperty {
                            handle: cell,
                            name: text("selectable"),
                            value: PropertyValue::Bool(true),
                        },
                        Mutation::Append { parent: row, child: cell },
                    ]);
                }
            } else {
                let item = handle(next_node);
                next_node += 1;
                let (item_role, label) = if role == "tree" {
                    ("treeitem", format!("  Tree item {index:02}"))
                } else {
                    ("listitem", format!("List item {index:02}"))
                };
                operations.extend([
                    Mutation::CreateText { handle: item, parent: container, text: text(&label) },
                    Mutation::SetProperty {
                        handle: item,
                        name: text("role"),
                        value: PropertyValue::Text(text(item_role)),
                    },
                    Mutation::SetProperty {
                        handle: item,
                        name: text("selectable"),
                        value: PropertyValue::Bool(true),
                    },
                    Mutation::Append { parent: container, child: item },
                ]);
            }
        }
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("component-like batch")
            .encode()
            .expect("encoded component-like batch")
    }

    fn incompressible_dense_batch(transaction: u64) -> Vec<u8> {
        let mut operations = Vec::new();
        let value = text(
            "abcdefghijklmnopqrstabcdefghijklmnopqrstabcdefghijklmnopqrstabcdefghijklmnopqrst",
        );
        let mut next_node = 2;
        for _ in 0..512 {
            let item = handle(next_node);
            next_node += 1;
            operations.extend([
                Mutation::CreateText { handle: item, parent: handle(1), text: value.clone() },
                Mutation::SetStyle {
                    handle: item,
                    name: text("foreground"),
                    value: PropertyValue::Text(text(&format!("truecolor:{next_node:06x}"))),
                },
                Mutation::Append { parent: handle(1), child: item },
            ]);
        }
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("incompressible dense batch")
            .encode()
            .expect("encoded incompressible dense batch")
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

    fn geometry_heavy_batch(transaction: u64, node_count: u64) -> Vec<u8> {
        let text =
            BoundedText::try_from_str("x", sytui_protocol::MAX_TEXT_BYTES).expect("geometry text");
        let mut operations = Vec::with_capacity(
            usize::try_from(node_count)
                .expect("geometry node count")
                .saturating_mul(2)
                .saturating_add(1),
        );
        for node in 2..=node_count.saturating_add(1) {
            operations.push(Mutation::CreateText {
                handle: handle(node),
                parent: handle(1),
                text: text.clone(),
            });
            operations.push(Mutation::Append { parent: handle(1), child: handle(node) });
        }
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("geometry-heavy batch")
            .encode()
            .expect("encoded geometry-heavy batch")
    }

    fn ambiguous_root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("·", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("ambiguous text"),
                },
                Mutation::SetStyle {
                    handle: handle(2),
                    name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text width style"),
                    value: PropertyValue::Text(
                        BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                            .expect("text width"),
                    ),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("ambiguous root batch")
        .encode()
        .expect("encoded ambiguous root batch")
    }

    fn styled_root_batch(transaction: u64) -> Vec<u8> {
        styled_root_batch_with_colors(transaction, "red", None)
    }

    fn styled_root_batch_with_colors(
        transaction: u64,
        foreground: &str,
        background: Option<&str>,
    ) -> Vec<u8> {
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("styled", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("text"),
            },
            Mutation::SetStyle {
                handle: handle(2),
                name: BoundedText::try_from_str("foreground", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("foreground style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str(foreground, sytui_protocol::MAX_TEXT_BYTES)
                        .expect("foreground value"),
                ),
            },
        ];
        if let Some(background) = background {
            operations.push(Mutation::SetStyle {
                handle: handle(2),
                name: BoundedText::try_from_str("background", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("background style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str(background, sytui_protocol::MAX_TEXT_BYTES)
                        .expect("background value"),
                ),
            });
        }
        operations.extend([
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ]);
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("styled root batch")
            .encode()
            .expect("encoded styled root batch")
    }

    fn class_root_batch(transaction: u64, source: &str) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("styled", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text"),
                },
                Mutation::SetStyleClasses {
                    handle: handle(2),
                    source: BoundedText::try_from_str(source, sytui_protocol::MAX_TEXT_BYTES)
                        .expect("class source"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("class root batch")
        .encode()
        .expect("encoded class root batch")
    }

    fn style_state(node: u64, generation: u64, focus: Option<bool>) -> NativeStyleStateEvidence {
        NativeStyleStateEvidence {
            node: node.to_string(),
            generation: generation.to_string(),
            hover: None,
            focus,
            focus_visible: None,
            focus_within: None,
            active: None,
            selected: None,
            disabled: None,
            checked: None,
            expanded: None,
            data_states: None,
        }
    }

    fn empty_commit_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit {
                transaction: TransactionId::new(transaction).expect("transaction"),
            }],
        )
        .expect("empty commit batch")
        .encode()
        .expect("encoded empty commit batch")
    }

    fn update_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText {
                    handle: handle(2),
                    text: BoundedText::try_from_str(
                        "updated-child",
                        sytui_protocol::MAX_TEXT_BYTES,
                    )
                    .expect("updated text"),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("update batch")
        .encode()
        .expect("encoded update batch")
    }

    fn context(transaction: u64) -> NativeCommitContext {
        NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: transaction.to_string(),
            root_epoch: String::from("1"),
            columns: 20,
            rows: 4,
            frame: None,
            style_states: None,
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
            selection: None,
        }
    }

    fn native_motion_request(policy: Option<&str>) -> NativeMotionStartRequest {
        let property = NativeMotionProperty {
            id: 140,
            name: String::from("opacity"),
            mode: String::from("interpolated"),
            value_kind: String::from("fixed-point"),
            invalidation: String::from("paint"),
        };
        let value = |raw: &str| NativeMotionValue {
            property: property.clone(),
            kind: String::from("fixed-point"),
            boolean: None,
            integer: None,
            raw: Some(raw.to_owned()),
            scale: Some(3),
            numerator: None,
            denominator: None,
            length: None,
            color: None,
            semantic_color: None,
            text: None,
            bytes: None,
            enumeration: None,
        };
        NativeMotionStartRequest {
            identity: String::from("2"),
            tracks: vec![NativeMotionTransitionTrack {
                property: property.clone(),
                from: value("0"),
                to: value("1000"),
            }],
            timing: NativeMotionTiming {
                duration_ms: 100,
                delay_ms: 0,
                easing: String::from("linear"),
                cubic_bezier: None,
                steps: None,
                repeat: Some(1),
                infinite: false,
                fill: String::from("none"),
                direction: String::from("normal"),
                play_state: String::from("running"),
            },
            policy: policy.map(str::to_owned),
        }
    }

    fn wait_for_ready_event(session: &NativeSession) {
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                return;
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit completion");
    }

    fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<crate::NativeEvent> {
        wait_for_ready_event(session);
        session.drain_events_handle(maximum).expect("ready event drain")
    }

    #[test]
    fn native_motion_commit_acceptance_controls_playback_and_rejection_cancels() {
        let session = NativeSession::with_event_limit(2);
        let start = session
            .start_motion_handle(native_motion_request(None))
            .expect("motion start")
            .expect("full motion is admitted");
        assert!(!start.active);
        assert_eq!(session.pending_motion_handle().expect("pending motion"), 1);
        let rejected = session
            .commit_motion_frame_handle(
                &start.identity,
                &start.generation,
                &start.frame.sequence,
                "1",
                false,
            )
            .expect("rejected frame settlement");
        assert!(!rejected.accepted);
        assert!(rejected.cancelled);
        assert_eq!(session.pending_motion_handle().expect("cancelled motion"), 0);

        let start = session
            .start_motion_handle(native_motion_request(None))
            .expect("motion restart")
            .expect("full motion is admitted");
        let accepted = session
            .commit_motion_frame_handle(
                &start.identity,
                &start.generation,
                &start.frame.sequence,
                "2",
                true,
            )
            .expect("accepted frame settlement");
        assert!(accepted.accepted);
        assert!(accepted.active);
        assert!(accepted.next_wake_micros.is_some());
        assert!(session.motion_wake_delay_micros_handle().expect("motion wake delay").is_some());
        assert_eq!(session.pending_motion_handle().expect("active motion"), 1);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn native_motion_reduced_policy_is_terminal_without_a_wake() {
        let session = NativeSession::with_event_limit(2);
        let start = session
            .start_motion_handle(native_motion_request(Some("reduced")))
            .expect("reduced motion start")
            .expect("reduced motion frame");
        assert!(start.frame.final_frame);
        assert_eq!(session.next_motion_wake_handle().expect("motion wake"), None);
        assert_eq!(session.motion_wake_delay_micros_handle().expect("motion wake delay"), None);
        let accepted = session
            .commit_motion_frame_handle(
                &start.identity,
                &start.generation,
                &start.frame.sequence,
                "1",
                true,
            )
            .expect("reduced frame settlement");
        assert!(accepted.accepted);
        assert!(!accepted.active);
        assert_eq!(session.pending_motion_handle().expect("reduced motion"), 0);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn oversized_completed_frame_fails_before_output_publication() {
        let session = NativeSession::with_event_limit(2);
        session.state.lock().expect("state lock").maximum_output = 1;

        session
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("oversized frame admission");
        wait_for_ready_event(&session);
        let error =
            session.drain_events_handle(1).expect_err("oversized completed frame must fail");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("completed frame payload"));
        assert_eq!(session.pending_output_handle().expect("output query"), 0);
        assert_eq!(session.state.lock().expect("state lock").completed_event_bytes, 0);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn incompressible_completed_frame_rejects_before_publication() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("initial frame admission");
        assert!(session.wait_for_commit_handle("1").expect("initial frame settlement"));
        session.drain_events_handle(1).expect("initial event drain");
        session.drain_output_handle(u32::MAX).expect("initial output drain");
        let retained_bytes = {
            let state = session.state.lock().expect("state lock");
            assert!(state.completed.is_empty());
            assert_eq!(
                state.last_applied_commit.as_ref().expect("initial applied witness").transaction,
                1
            );
            state.completed_event_bytes
        };
        assert!(retained_bytes > 0);

        let mut dense = context(2);
        dense.columns = 80;
        dense.rows = 512;
        session
            .commit_with_context_handle(&incompressible_dense_batch(2), dense)
            .expect("incompressible frame admission");
        assert!(session.wait_for_commit_handle("2").expect("incompressible frame settlement"));

        let error =
            session.drain_events_handle(1).expect_err("incompressible completed frame must fail");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("completed frame payload exceeds resident byte limit"));
        assert_eq!(session.pending_output_handle().expect("output query"), 0);
        assert_eq!(session.pending_ready_events_handle().expect("ready event query"), 0);
        let state = session.state.lock().expect("state lock");
        assert_eq!(state.completed_event_bytes, retained_bytes);
        assert!(state.completed.is_empty());
        assert_eq!(
            state.last_applied_commit.as_ref().expect("preserved applied witness").transaction,
            1
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn completed_frame_backpressure_releases_on_event_drain() {
        let control = NativeSession::with_event_limit(3);
        control
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("control first frame admission");
        drain_ready_events(&control, 1);
        control
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("control second frame admission");
        wait_for_ready_event(&control);
        let second_event_bytes = control
            .state
            .lock()
            .expect("control state lock")
            .completed
            .front()
            .expect("control second completion")
            .resident_bytes();
        control.dispose_handle().expect("control dispose");

        let session = NativeSession::with_event_limit(3);
        session
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("first frame admission");
        wait_for_ready_event(&session);
        let (first_event_bytes, first_applied_bytes) = {
            let state = session.state.lock().expect("state lock");
            (
                state.completed_event_bytes,
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("first applied witness")
                    .applied_resident_bytes,
            )
        };
        assert!(first_event_bytes > 0);
        assert!(first_event_bytes > first_applied_bytes);
        let overlap_limit =
            first_applied_bytes.checked_add(second_event_bytes).expect("overlap limit");
        assert!(
            first_event_bytes
                .checked_add(second_event_bytes)
                .is_some_and(|queued| queued > overlap_limit)
        );
        session.state.lock().expect("state lock").maximum_output = overlap_limit;

        session
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("second frame admission");
        let mut first_event_only = false;
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") == 1 {
                first_event_only = true;
                break;
            }
            std::thread::yield_now();
        }
        assert!(first_event_only, "second frame must wait for resident capacity");
        assert_eq!(session.pending_ready_events_handle().expect("ready event query"), 1);
        assert_eq!(
            session.state.lock().expect("state lock").completed_event_bytes,
            first_event_bytes
        );

        let first = session.drain_events_handle(1).expect("first event drain");
        assert_eq!(first[0].transaction, "1");
        wait_for_ready_event(&session);
        let second = session.drain_events_handle(1).expect("second event drain");
        assert_eq!(second[0].transaction, "2");
        let state = session.state.lock().expect("state lock");
        assert_eq!(
            state.completed_event_bytes,
            state
                .last_applied_commit
                .as_ref()
                .expect("retained applied witness")
                .applied_resident_bytes
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn completed_frame_accounting_releases_on_dispose() {
        let session = NativeSession::with_event_limit(2);
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("frame admission");
        wait_for_ready_event(&session);
        assert!(session.state.lock().expect("state lock").completed_event_bytes > 0);

        session.dispose_handle().expect("dispose");

        assert_eq!(session.state.lock().expect("state lock").completed_event_bytes, 0);
    }

    #[test]
    fn dense_completed_frame_respects_the_resident_limit() {
        let session = NativeSession::with_event_limit(2);
        let mut dense = context(1);
        dense.columns = 80;
        dense.rows = 512;
        session
            .commit_with_context_handle(&dense_text_batch(1), dense)
            .expect("dense frame admission");
        assert!(session.wait_for_commit_handle("1").expect("dense frame wait"));

        let resident_bytes = session.state.lock().expect("state lock").completed_event_bytes;
        assert!(resident_bytes <= super::DEFAULT_OUTPUT_BYTES);
        let event = session.drain_events_handle(1).expect("dense frame drain").remove(0);
        let frame = event.applied.expect("dense applied frame").native_frame;
        assert_eq!(frame.cells.len(), 80 * 512);
        assert!(frame.spans.iter().any(|span| span.text == "🙂"));
        assert!(
            frame
                .cells
                .iter()
                .any(|cell| cell.kind == "continuation" && cell.head_offset == Some(1))
        );
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn capped_component_like_frames_fit_and_preserve_the_public_event() {
        for (name, role) in [("List", "list"), ("Tree", "tree"), ("Table", "grid")] {
            let session = NativeSession::with_event_limit(2);
            let mut dense = context(1);
            dense.columns = 80;
            dense.rows = 512;
            session
                .commit_with_context_handle(&component_like_batch(1, role), dense)
                .unwrap_or_else(|error| {
                    panic!("{name} frame admission failed: {}", error.message())
                });
            assert!(session.wait_for_commit_handle("1").expect("component frame wait"));

            let resident_bytes = session.state.lock().expect("state lock").completed_event_bytes;
            assert!(
                resident_bytes <= super::DEFAULT_OUTPUT_BYTES,
                "{name} frame exceeded the resident limit: {resident_bytes}"
            );
            let retained = session
                .last_applied_commit_handle()
                .expect("retained applied query")
                .expect("retained applied frame");
            let event = session.drain_events_handle(1).expect("component frame drain").remove(0);
            let applied = event.applied.expect("component applied frame");
            assert_eq!(format!("{applied:?}"), format!("{retained:?}"));
            assert_eq!(applied.native_frame.cells.len(), 80 * 512);
            assert!(applied.native_frame.spans.iter().any(|span| span.selectable));
            assert!(applied.native_frame.spans.iter().any(|span| span.source_node.is_some()));
            drop(applied);
            drop(retained);

            let state = session.state.lock().expect("state lock");
            assert_eq!(
                state.completed_event_bytes,
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("retained applied witness")
                    .applied_resident_bytes
            );
            drop(state);
            session.dispose_handle().expect("dispose");
        }
    }

    #[test]
    fn delayed_dense_replacement_keeps_the_old_and_new_frames_within_the_limit() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(2, Arc::clone(&hook));
        let mut first_context = context(1);
        first_context.columns = 80;
        first_context.rows = 512;
        session
            .commit_with_context_handle(&dense_text_batch(1), first_context)
            .expect("first dense frame admission");
        hook.entered.wait();
        hook.release.wait();
        assert!(session.wait_for_commit_handle("1").expect("first dense frame wait"));
        let first = session.drain_events_handle(1).expect("first dense frame drain").remove(0);
        assert_eq!(first.transaction, "1");
        drop(first);
        let first_applied_bytes = {
            let state = session.state.lock().expect("state lock");
            let applied = state.last_applied_commit.as_ref().expect("first applied witness");
            assert_eq!(state.completed_event_bytes, applied.applied_resident_bytes);
            applied.applied_resident_bytes
        };

        hook.armed.store(true, Ordering::Release);
        let mut second_context = context(2);
        second_context.columns = 80;
        second_context.rows = 512;
        session
            .commit_with_context_handle(&update_child_batch(2), second_context)
            .expect("second dense frame admission");
        hook.entered.wait();
        {
            let state = session.state.lock().expect("state lock");
            assert_eq!(state.completed_event_bytes, first_applied_bytes);
            assert_eq!(
                state.last_applied_commit.as_ref().expect("delayed applied witness").transaction,
                1
            );
        }
        hook.release.wait();
        assert!(session.wait_for_commit_handle("2").expect("second dense frame wait"));
        {
            let state = session.state.lock().expect("state lock");
            let second_event_bytes =
                state.completed.front().expect("second completion").resident_bytes();
            assert!(
                first_applied_bytes
                    .checked_add(second_event_bytes)
                    .is_some_and(|overlap| overlap <= super::DEFAULT_OUTPUT_BYTES),
                "dense applied-frame replacement exceeded the resident limit"
            );
            assert_eq!(state.completed_event_bytes, second_event_bytes);
            assert_eq!(
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("replacement applied witness")
                    .transaction,
                2
            );
        }
        let second = session.drain_events_handle(1).expect("second dense frame drain").remove(0);
        assert_eq!(second.transaction, "2");
        let state = session.state.lock().expect("state lock");
        assert_eq!(
            state.completed_event_bytes,
            state
                .last_applied_commit
                .as_ref()
                .expect("final applied witness")
                .applied_resident_bytes
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn retained_applied_overlap_rejects_without_dropping_the_public_witness() {
        let session = NativeSession::with_event_limit(2);
        let mut first_context = context(1);
        first_context.columns = 80;
        first_context.rows = 512;
        session
            .commit_with_context_handle(&dense_text_batch(1), first_context)
            .expect("first dense frame admission");
        assert!(session.wait_for_commit_handle("1").expect("first dense frame wait"));
        let first_event_bytes = {
            let state = session.state.lock().expect("state lock");
            state.completed.front().expect("first completion").resident_bytes()
        };
        session.drain_events_handle(1).expect("first dense frame drain");
        let first_applied_bytes = {
            let mut state = session.state.lock().expect("state lock");
            let bytes = state
                .last_applied_commit
                .as_ref()
                .expect("first applied witness")
                .applied_resident_bytes;
            assert!(bytes < first_event_bytes);
            assert_eq!(state.completed_event_bytes, bytes);
            state.maximum_output = first_event_bytes;
            bytes
        };

        let mut second_context = context(2);
        second_context.columns = 80;
        second_context.rows = 512;
        session
            .commit_with_context_handle(&empty_commit_batch(2), second_context)
            .expect("second dense frame admission");
        assert!(session.wait_for_commit_handle("2").expect("second dense frame settlement"));
        let error =
            session.drain_events_handle(1).expect_err("retained applied overlap must reject");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("plus retained applied frame"));
        let state = session.state.lock().expect("state lock");
        assert_eq!(state.completed_event_bytes, first_applied_bytes);
        assert_eq!(
            state.last_applied_commit.as_ref().expect("preserved applied witness").transaction,
            1
        );
        drop(state);
        assert_eq!(
            session
                .last_applied_commit_handle()
                .expect("last applied query")
                .expect("last applied witness")
                .transaction,
            "1"
        );
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn geometry_heavy_completed_event_backpressure_releases_on_event_drain() {
        let heavy_batch = geometry_heavy_batch(2, 256);
        let control = NativeSession::with_event_limit(4);
        control
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("control root admission");
        drain_ready_events(&control, 1);
        control
            .commit_with_context_handle(&heavy_batch, context(2))
            .expect("control geometry admission");
        wait_for_ready_event(&control);
        let heavy_bytes = control.state.lock().expect("state lock").completed_event_bytes;
        assert!(heavy_bytes > 0);
        control.drain_events_handle(1).expect("control geometry drain");
        control.dispose_handle().expect("control dispose");

        let session = NativeSession::with_event_limit(4);
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("root admission");
        wait_for_ready_event(&session);
        let (first_bytes, first_applied_bytes) = {
            let state = session.state.lock().expect("state lock");
            (
                state.completed_event_bytes,
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("first applied witness")
                    .applied_resident_bytes,
            )
        };
        assert!(heavy_bytes > first_bytes);
        let overlap_limit = first_applied_bytes.checked_add(heavy_bytes).expect("overlap limit");
        assert!(first_bytes.checked_add(heavy_bytes).is_some_and(|queued| queued > overlap_limit));
        session.state.lock().expect("state lock").maximum_output = overlap_limit;
        session.commit_with_context_handle(&heavy_batch, context(2)).expect("geometry admission");

        let mut first_event_only = false;
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") == 1 {
                first_event_only = true;
                break;
            }
            std::thread::yield_now();
        }
        assert!(first_event_only, "geometry payload must wait for resident capacity");
        assert_eq!(session.pending_ready_events_handle().expect("ready event query"), 1);

        let first = session.drain_events_handle(1).expect("root event drain");
        assert_eq!(first[0].transaction, "1");
        wait_for_ready_event(&session);
        let heavy = session.drain_events_handle(1).expect("geometry event drain");
        assert_eq!(heavy[0].transaction, "2");
        let state = session.state.lock().expect("state lock");
        assert_eq!(
            state.completed_event_bytes,
            state
                .last_applied_commit
                .as_ref()
                .expect("retained applied witness")
                .applied_resident_bytes
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    fn styled_output(color_depth: Option<&str>, no_color: Option<bool>) -> Vec<u8> {
        let session = NativeSession::with_event_limit(2);
        let mut context = context(1);
        context.color_depth = color_depth.map(String::from);
        context.no_color = no_color;
        session
            .commit_with_context_handle(&styled_root_batch(1), context)
            .expect("styled commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("styled output")
    }

    fn arbitrary_rgb_output(color_depth: &str) -> String {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut context = context(1);
        context.color_depth = Some(String::from(color_depth));
        session
            .commit_with_context_handle(
                &styled_root_batch_with_colors(1, "truecolor:12abef", Some("truecolor:345678")),
                context,
            )
            .expect("arbitrary RGB commit accepted");
        drain_ready_events(&session, 1);
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("arbitrary RGB output"))
            .expect("arbitrary RGB output UTF-8")
    }

    fn headless_output(context: NativeCommitContext) -> Vec<u8> {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&styled_root_batch(1), context)
            .expect("headless styled commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("headless styled output")
    }

    fn class_output(source: &str, mut context: NativeCommitContext) -> String {
        context.columns = context.columns.max(20);
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&class_root_batch(1, source), context)
            .expect("headless class commit accepted");
        drain_ready_events(&session, 1);
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("class output"))
            .expect("class output UTF-8")
    }

    fn evidence(feature: &str) -> NativeCapabilityEvidence {
        NativeCapabilityEvidence {
            feature: feature.to_owned(),
            state: String::from("observed"),
            source: String::from("probe"),
            route_generation: String::from("1"),
            recognition: String::from("confirmed"),
            conflict: false,
        }
    }

    #[test]
    fn pixel_surface_capability_comes_from_the_live_terminal_route() {
        let headless = NativeSession::new_headless_handle();
        assert!(headless.pixel_surface_capability_handle().is_err());

        let supported = NativeSession::with_event_limit_and_trusted_graphics(2);
        let capability = supported.pixel_surface_capability_handle().expect("capability");
        assert_eq!(capability.session_generation, "7");
        assert_eq!(capability.route_generation, "kitty");
        assert_eq!((capability.columns, capability.rows), (80, 24));
        assert_eq!((capability.cell_width, capability.cell_height), (8, 16));
        assert_eq!((capability.window_width, capability.window_height), (640, 384));
    }

    #[test]
    fn contextual_color_profile_is_applied_by_the_native_encoder() {
        let ansi16 = String::from_utf8(styled_output(Some("ansi16"), Some(false)))
            .expect("native ANSI16 output");
        assert!(ansi16.contains("\x1b[0;31;49m"));

        let monochrome = String::from_utf8(styled_output(Some("ansi16"), Some(true)))
            .expect("native monochrome output");
        assert!(monochrome.contains("\x1b[0m"));
        assert!(!monochrome.contains(";31;"));
    }

    #[test]
    fn arbitrary_rgb_style_values_preserve_truecolor_and_lower_to_ansi256() {
        let truecolor = arbitrary_rgb_output("truecolor");
        assert!(truecolor.contains("38;2;18;171;239"));
        assert!(truecolor.contains("48;2;52;86;120"));

        let ansi256 = arbitrary_rgb_output("ansi256");
        assert!(ansi256.contains("38;5;"));
        assert!(ansi256.contains("48;5;"));
        assert!(!ansi256.contains("38;2;"));
        assert!(!ansi256.contains("48;2;"));
    }

    #[test]
    fn contextual_color_profile_rejects_unknown_depth_before_admission() {
        let session = NativeSession::with_event_limit(2);
        let mut context = context(1);
        context.color_depth = Some(String::from("indexed"));
        let error = session
            .commit_with_context_handle(&root_batch(1), context)
            .expect_err("unknown color depth must be rejected");
        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
    }

    #[test]
    fn committed_capability_evidence_activates_native_classes() {
        let mut context = context(1);
        context.columns = 800;
        context.color_depth = Some(String::from("truecolor"));
        context.capability_snapshot = Some(NativeCapabilitySnapshot {
            route: Some(String::from("local")),
            route_generation: String::from("1"),
            evidence: vec![evidence("media")],
        });
        let output = class_output("media:bg-red", context);
        assert!(
            output.contains("48;2;128;0;0"),
            "media variant did not publish background: {output:?}"
        );
    }

    #[test]
    fn native_responsive_classes_use_the_committed_viewport_and_fail_closed_without_state() {
        let output = class_output("sm:text-red", context(1));
        assert!(
            !output.contains("38;2;128;0;0"),
            "responsive class activated without viewport: {output:?}"
        );

        let mut wide = context(1);
        wide.columns = 800;
        wide.color_depth = Some(String::from("truecolor"));
        let output = class_output("sm:text-red", wide);
        assert!(
            output.contains("38;2;128;0;0"),
            "responsive class ignored committed viewport: {output:?}"
        );

        let output = class_output("hover:text-red", context(1));
        assert!(
            !output.contains("38;2;128;0;0"),
            "local hover activated without state evidence: {output:?}"
        );

        let mut global_feature = context(1);
        global_feature.color_depth = Some(String::from("truecolor"));
        global_feature.capability_snapshot = Some(NativeCapabilitySnapshot {
            route: Some(String::from("local")),
            route_generation: String::from("1"),
            evidence: vec![evidence("focus")],
        });
        let output = class_output("focus:text-red", global_feature);
        assert!(
            !output.contains("38;2;128;0;0"),
            "session-wide capability evidence activated node-local focus: {output:?}"
        );
    }

    #[test]
    fn node_local_style_state_re_evaluates_unchanged_classes_on_false_transition() {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut focused = context(1);
        focused.color_depth = Some(String::from("truecolor"));
        let mut focused_state = style_state(2, 1, Some(true));
        focused_state.data_states = Some(vec![NativeStyleDataState {
            key: String::from("state"),
            value: String::from("open"),
        }]);
        focused.style_states = Some(vec![focused_state]);
        session
            .commit_with_context_handle(
                &class_root_batch(1, r"focus:text-red data-\[state\=open\]:bg-red"),
                focused,
            )
            .expect("focused class commit accepted");
        drain_ready_events(&session, 1);
        let focused_output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("focused output"))
                .expect("focused output UTF-8");
        assert!(focused_output.contains("38;2;128;0;0"));
        assert!(focused_output.contains("48;2;128;0;0"));

        let mut unfocused = context(2);
        unfocused.color_depth = Some(String::from("truecolor"));
        let mut unfocused_state = style_state(2, 1, Some(false));
        unfocused_state.data_states = Some(vec![NativeStyleDataState {
            key: String::from("state"),
            value: String::from("closed"),
        }]);
        unfocused.style_states = Some(vec![unfocused_state]);
        session
            .commit_with_context_handle(&empty_commit_batch(2), unfocused)
            .expect("unfocused class commit accepted");
        drain_ready_events(&session, 1);
        let unfocused_output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("unfocused output"))
                .expect("unfocused output UTF-8");
        assert!(!unfocused_output.contains("38;2;128;0;0"));
        assert!(!unfocused_output.contains("48;2;128;0;0"));
    }

    #[test]
    fn node_local_data_state_admission_is_bounded_and_unique() {
        let oversized = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut oversized_context = context(1);
        let mut oversized_state = style_state(2, 1, None);
        oversized_state.data_states = Some(
            (0..=sytui_engine::MAX_STYLE_DATA_STATE_ENTRIES)
                .map(|index| NativeStyleDataState {
                    key: format!("k{index}"),
                    value: String::from("v"),
                })
                .collect(),
        );
        oversized_context.style_states = Some(vec![oversized_state]);
        let error = oversized
            .commit_with_context_handle(&class_root_batch(1, "bg-red"), oversized_context)
            .expect_err("33 data-state entries must be rejected");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);

        let duplicate = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut duplicate_context = context(1);
        let mut duplicate_state = style_state(2, 1, None);
        let mut data_states = (0..(sytui_engine::MAX_STYLE_DATA_STATE_ENTRIES - 1))
            .map(|index| NativeStyleDataState {
                key: format!("k{index}"),
                value: String::from("v"),
            })
            .collect::<Vec<_>>();
        data_states.push(NativeStyleDataState {
            key: String::from("k0"),
            value: String::from("replacement"),
        });
        duplicate_state.data_states = Some(data_states);
        duplicate_context.style_states = Some(vec![duplicate_state]);
        let error = duplicate
            .commit_with_context_handle(&class_root_batch(1, "bg-red"), duplicate_context)
            .expect_err("duplicate data-state keys must be rejected");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
    }

    #[test]
    fn node_local_relationship_state_is_evaluated_for_multiple_nodes() {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::CreateView { handle: handle(3), parent: handle(2) },
                Mutation::CreateText { handle: handle(4), parent: handle(2), text: text("target") },
                Mutation::SetStyleClasses {
                    handle: handle(4),
                    source: text(
                        r"group-hover:bg-red group-data-\[state\=open\]:bg-blue peer-focus:text-blue",
                    ),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Append { parent: handle(2), child: handle(3) },
                Mutation::Append { parent: handle(2), child: handle(4) },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("relationship batch")
        .encode()
        .expect("encoded relationship batch");
        let mut initial_context = context(1);
        initial_context.color_depth = Some(String::from("truecolor"));
        initial_context.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: true,
        });
        initial_context.style_states = Some(vec![
            NativeStyleStateEvidence {
                node: String::from("2"),
                generation: String::from("1"),
                hover: Some(true),
                focus: None,
                focus_visible: None,
                focus_within: None,
                active: None,
                selected: None,
                disabled: None,
                checked: None,
                expanded: None,
                data_states: Some(vec![NativeStyleDataState {
                    key: String::from("state"),
                    value: String::from("open"),
                }]),
            },
            style_state(3, 1, Some(true)),
        ]);
        session
            .commit_with_context_handle(&batch, initial_context)
            .expect("relationship commit accepted");
        drain_ready_events(&session, 1);
        let output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("relationship output"))
                .expect("relationship output UTF-8");
        assert!(output.contains("48;2;0;0;128"));
        assert!(output.contains("38;2;0;0;128"));

        let mut cleared = context(2);
        cleared.color_depth = Some(String::from("truecolor"));
        cleared.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: true,
        });
        cleared.style_states = Some(vec![
            NativeStyleStateEvidence {
                node: String::from("2"),
                generation: String::from("1"),
                hover: Some(false),
                focus: None,
                focus_visible: None,
                focus_within: None,
                active: None,
                selected: None,
                disabled: None,
                checked: None,
                expanded: None,
                data_states: Some(vec![NativeStyleDataState {
                    key: String::from("state"),
                    value: String::from("closed"),
                }]),
            },
            style_state(3, 1, Some(false)),
        ]);
        session
            .commit_with_context_handle(&empty_commit_batch(2), cleared)
            .expect("relationship false commit accepted");
        drain_ready_events(&session, 1);
        let cleared_output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("cleared output"))
                .expect("cleared output UTF-8");
        assert!(!cleared_output.contains("48;2;0;0;128"));
        assert!(!cleared_output.contains("38;2;0;0;128"));
    }

    #[test]
    fn contextual_unicode_profile_is_applied_by_the_native_frame_pipeline() {
        let decoded =
            MutationBatch::decode(&ambiguous_root_batch(1)).expect("decode ambiguous batch");
        let Mutation::CreateText { text, .. } = &decoded.operations()[1] else {
            panic!("expected ambiguous text mutation");
        };
        assert_eq!(text.as_str(), "·");
        let narrow = NativeSession::with_event_limit(2);
        narrow
            .commit_with_context_handle(&ambiguous_root_batch(1), context(1))
            .expect("narrow Unicode commit accepted");
        let narrow_event = drain_ready_events(&narrow, 1);
        let narrow_span = narrow_event[0]
            .applied
            .as_ref()
            .expect("narrow applied frame")
            .native_frame
            .spans
            .first()
            .expect("narrow text span");

        let wide = NativeSession::with_event_limit(2);
        let mut wide_context = context(1);
        wide_context.unicode_profile = Some(String::from("sytui-unicode-17-cjk-wide-v1"));
        wide.commit_with_context_handle(&ambiguous_root_batch(1), wide_context)
            .expect("wide Unicode commit accepted");
        let wide_event = drain_ready_events(&wide, 1);
        let wide_span = wide_event[0]
            .applied
            .as_ref()
            .expect("wide applied frame")
            .native_frame
            .spans
            .first()
            .expect("wide text span");

        assert_eq!(
            narrow_event[0]
                .applied
                .as_ref()
                .expect("narrow applied frame")
                .native_frame
                .unicode_profile,
            "sytui-unicode-17-narrow-v1"
        );
        assert_eq!(
            wide_event[0]
                .applied
                .as_ref()
                .expect("wide applied frame")
                .native_frame
                .unicode_profile,
            "sytui-unicode-17-cjk-wide-v1"
        );
        assert_eq!(narrow_span.width, 1);
        assert_eq!(wide_span.width, 2);
    }

    #[test]
    fn contextual_unicode_profile_rejects_unknown_profile_before_admission() {
        let session = NativeSession::with_event_limit(2);
        let mut context = context(1);
        context.unicode_profile = Some(String::from("sytui-unicode-18-narrow-v1"));
        let error = session
            .commit_with_context_handle(&root_batch(1), context)
            .expect_err("unknown Unicode profile must be rejected");

        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
        assert_eq!(session.pending_events_handle().expect("pending event query"), 0);
    }

    #[test]
    fn failed_frame_lowering_does_not_publish_engine_or_output_state() {
        let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
        let mut invalid = context(1);
        invalid.target_bindings = Some(vec![NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("999"),
            generation: String::from("1"),
        }]);
        session
            .commit_with_context_handle(&root_batch(1), invalid)
            .expect("lowering failure is discovered during execution");
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        let error = session
            .drain_events_handle(1)
            .expect_err("invalid target lowering must fail the frame");
        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
        assert!(!session.output_desynchronized_for_test());
        assert_eq!(session.pending_output_handle().expect("output query"), 0);
        assert!(!session.failed_commit_requires_recovery_handle().expect("failed recovery state"));
        assert_eq!(
            session.failed_commit_transaction_handle().expect("failed transaction witness"),
            Some(String::from("1"))
        );
        assert!(session.last_applied_commit_handle().expect("applied query").is_none());
        assert_eq!(session.last_frame_revision_handle().expect("revision query"), None);

        session
            .commit_with_context_handle(&styled_root_batch(2), context(2))
            .expect("next frame can recover without a terminal repaint");
        let events = drain_ready_events(&session, 1);
        assert_eq!(events[0].transaction, "2");
        assert!(!session.drain_output_handle(u32::MAX).expect("recovered output").is_empty());
    }

    #[test]
    fn preparation_failure_preserves_undrained_headless_output_records() {
        let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&styled_root_batch(1), context(1))
            .expect("initial frame accepted");
        drain_ready_events(&session, 1);
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("initial output peek")
                .expect("initial output record")
                .transaction,
            "1"
        );

        let mut invalid = context(2);
        invalid.target_bindings = Some(vec![NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("999"),
            generation: String::from("1"),
        }]);
        session
            .commit_with_context_handle(&update_child_batch(2), invalid)
            .expect("preparation failure is discovered during execution");
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        session
            .drain_events_handle(1)
            .expect_err("invalid lowering must fail without clearing output");
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("output peek after failure")
                .expect("prior output record")
                .transaction,
            "1"
        );

        session
            .commit_with_context_handle(&update_child_batch(3), context(3))
            .expect("incremental frame accepted after preparation failure");
        drain_ready_events(&session, 1);
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("output peek before drain")
                .expect("prior output record")
                .transaction,
            "1"
        );
        session.drain_output_handle(u32::MAX).expect("prior output drain");
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("next output peek")
                .expect("incremental output record")
                .transaction,
            "3"
        );
    }

    #[test]
    fn headless_plain_profile_emits_text_without_terminal_controls() {
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("plain"),
            name: None,
            color_depth: None,
            no_color: None,
            osc8: None,
        });
        commit.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: false,
        });
        let output = String::from_utf8(headless_output(commit)).expect("plain UTF-8 output");

        assert_eq!(output, "styled");
        assert!(!output.contains('\x1b'));
    }

    #[test]
    fn headless_without_output_context_defaults_to_plain_text() {
        let output = String::from_utf8(headless_output(context(1))).expect("plain UTF-8 output");

        assert_eq!(output, "styled");
        assert!(!output.contains('\x1b'));
    }

    #[test]
    fn headless_ansi_profile_defaults_to_a_conservative_color_depth() {
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("ansi"),
            name: None,
            color_depth: None,
            no_color: None,
            osc8: None,
        });
        commit.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: false,
        });
        let output = String::from_utf8(headless_output(commit)).expect("ANSI UTF-8 output");

        assert!(output.contains("\x1b[0;31;49m"));
        assert!(!output.contains("\x1b[2J"));
    }

    #[test]
    fn plain_profile_rejects_ansi_options_before_admission() {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("plain"),
            name: None,
            color_depth: Some(String::from("ansi16")),
            no_color: None,
            osc8: None,
        });
        let error = session
            .commit_with_context_handle(&root_batch(1), commit)
            .expect_err("plain profile with ANSI options must be rejected");

        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
    }

    #[test]
    fn headless_context_uses_capability_snapshot_for_synchronized_output() {
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("ansi"),
            name: None,
            color_depth: Some(String::from("ansi16")),
            no_color: Some(false),
            osc8: Some(false),
        });
        commit.capability_snapshot = Some(NativeCapabilitySnapshot {
            route: None,
            route_generation: String::from("1"),
            evidence: vec![NativeCapabilityEvidence {
                feature: String::from("sync-output"),
                state: String::from("observed"),
                source: String::from("probe"),
                route_generation: String::from("1"),
                recognition: String::from("confirmed"),
                conflict: false,
            }],
        });
        commit.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: false,
        });
        let output = String::from_utf8(headless_output(commit)).expect("ANSI UTF-8 output");

        assert!(output.contains("\x1b[?2026h"));
        assert!(output.ends_with("\x1b[?2026l"));
    }

    #[test]
    fn deferred_commit_uses_one_admitted_viewport_for_layout_and_output() {
        let delayed = NativeSession::with_event_limit(8);
        delayed
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("contextual root accepted");
        delayed.resize_handle(80, 24).expect("resize admitted before drain");
        let root_events = drain_ready_events(&delayed, 1);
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
        drain_ready_events(&control, 1);
        let control_root_output = control.drain_output_handle(u32::MAX).expect("control output");
        assert_eq!(delayed_root_output, control_root_output);

        delayed
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("contextual child accepted");
        control
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("control child accepted");
        let delayed_child = drain_ready_events(&delayed, 1);
        let control_child = drain_ready_events(&control, 1);
        assert_eq!(control_child.len(), 1);
        assert_eq!(delayed_child[0].applied.as_ref().expect("child witness").columns, 20);
        let delayed_child_output = delayed.drain_output_handle(u32::MAX).expect("child output");
        let control_child_output = control.drain_output_handle(u32::MAX).expect("control output");
        assert_eq!(delayed_child_output, control_child_output);
    }

    #[test]
    fn output_records_keep_commit_witnesses_when_commits_are_batched() {
        let session = NativeSession::with_event_limit(8);
        let mut first_context = context(1);
        first_context.frame = Some(String::from("public-frame-1"));
        let mut second_context = context(2);
        second_context.frame = Some(String::from("public-frame-2"));
        let mut third_context = context(3);
        third_context.frame = Some(String::from("public-frame-3"));
        let mut fourth_context = context(4);
        fourth_context.frame = Some(String::from("public-frame-4"));
        session
            .commit_with_context_handle(&root_batch(1), first_context)
            .expect("first commit accepted");
        session
            .commit_with_context_handle(&long_child_batch(2), second_context)
            .expect("second commit accepted");
        session
            .commit_with_context_handle(&update_child_batch(3), third_context)
            .expect("third commit accepted");
        session
            .commit_with_context_handle(&update_child_batch(4), fourth_context)
            .expect("no-op commit accepted");
        let root = drain_ready_events(&session, 1);
        let first = drain_ready_events(&session, 1);
        let second = drain_ready_events(&session, 1);
        let no_op = drain_ready_events(&session, 1);
        assert_eq!(root[0].applied.as_ref().expect("root witness").frame, "public-frame-1");
        assert_eq!(first[0].applied.as_ref().expect("first witness").frame, "public-frame-2");
        assert_eq!(second[0].applied.as_ref().expect("second witness").frame, "public-frame-3");
        assert_eq!(no_op[0].applied.as_ref().expect("no-op witness").frame, "public-frame-4");

        let first_record = session
            .peek_output_with_provenance_handle()
            .expect("first output peek")
            .expect("first output record");
        assert_eq!(first_record.transaction, "2");
        assert_eq!(first_record.frame, "public-frame-2");
        assert_eq!(first_record.root_epoch, "1");
        assert_eq!(first_record.offset, 0);
        assert!(first_record.total > 1);
        assert_eq!(first_record.bytes.len(), first_record.total as usize);

        let first_piece = session
            .drain_output_with_provenance_handle(1)
            .expect("first output piece")
            .expect("first output chunk");
        assert_eq!(first_piece.transaction, "2");
        assert_eq!(first_piece.frame, "public-frame-2");
        assert_eq!(first_piece.root_epoch, "1");
        assert_eq!(first_piece.offset, 0);
        assert_eq!(first_piece.bytes.len(), 1);

        while session
            .peek_output_with_provenance_handle()
            .expect("output peek")
            .is_some_and(|record| record.transaction == "2")
        {
            let record = session
                .peek_output_with_provenance_handle()
                .expect("output peek")
                .expect("output record");
            let chunk = session
                .drain_output_with_provenance_handle(record.total.max(1))
                .expect("output chunk")
                .expect("output bytes");
            assert_eq!(chunk.transaction, record.transaction);
            assert_eq!(chunk.frame, record.frame);
            assert_eq!(chunk.offset, record.offset);
        }
        let second_record = session
            .peek_output_with_provenance_handle()
            .expect("second output peek")
            .expect("second output record");
        assert_eq!(second_record.transaction, "3");
        assert_eq!(second_record.frame, "public-frame-3");
        while session.peek_output_with_provenance_handle().expect("output peek").is_some() {
            let record = session
                .peek_output_with_provenance_handle()
                .expect("output peek")
                .expect("output record");
            let _ = session
                .drain_output_with_provenance_handle(record.total.max(1))
                .expect("output chunk")
                .expect("output bytes");
        }
        assert!(session.peek_output_with_provenance_handle().expect("no-op output peek").is_none());
    }

    #[test]
    fn admission_and_drains_remain_responsive_while_worker_render_is_delayed() {
        let hook = Arc::new(RenderDelayHook {
            armed: AtomicBool::new(true),
            entered: Arc::new(Barrier::new(2)),
            release: Arc::new(Barrier::new(2)),
        });
        let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");

        hook.entered.wait();

        assert!(session.drain_events_handle(1).expect("delayed drain is nonblocking").is_empty());
        assert_eq!(session.feed_input_handle(b"x").expect("input admission"), 1);
        let resize = session.resize_handle(40, 10).expect("resize admission");
        assert_eq!((resize.columns, resize.rows), (40, 10));
        let _ = session.drain_input_events_handle(1).expect("delayed input drain");

        hook.release.wait();

        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready commit query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(session.drain_events_handle(1).expect("commit completion").len(), 1);
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("ready input query") >= 2 {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(
            session
                .drain_input_events_with_provenance_handle(2)
                .expect("input completions")
                .admissions
                .len(),
            2
        );
    }

    #[test]
    fn queued_commit_resize_and_input_epochs_only_allow_the_latest_publication() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_trusted_graphics_and_render_hook(
            8,
            Arc::clone(&hook),
        );
        assert!(session.pixel_surface_capability_handle().is_ok());
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();

        assert_eq!(session.pixel_surfaces.authority_epoch_for_test().expect("commit epoch"), 2);
        assert!(session.pixel_surface_capability_handle().is_err());
        session.resize_handle(40, 10).expect("first resize");
        assert_eq!(session.feed_input_handle(b"x").expect("first input"), 1);
        session.resize_handle(50, 12).expect("second resize");
        assert_eq!(session.feed_input_handle(b"y").expect("second input"), 1);

        let epochs = session
            .state
            .lock()
            .expect("session state")
            .work
            .iter()
            .map(|work| match work {
                PendingWork::Commit(pending) => pending.pixel_authority_epoch,
                PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                    pending.pixel_authority_epoch
                }
            })
            .collect::<Vec<_>>();
        assert_eq!(epochs, vec![3, 4, 5, 6]);
        assert_eq!(session.pixel_surfaces.authority_epoch_for_test().expect("latest epoch"), 6);

        hook.release.wait();
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("ready input query") >= 4 {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(
            session
                .drain_input_events_with_provenance_handle(4)
                .expect("input completions")
                .admissions
                .len(),
            4
        );
        let capability = session.pixel_surface_capability_handle().expect("latest capability");
        assert_eq!((capability.columns, capability.rows), (50, 12));
        assert_eq!(session.pixel_surfaces.authority_epoch_for_test().expect("final epoch"), 6);
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("outstanding operations"),
            0
        );
    }

    #[test]
    fn out_of_order_recovery_waits_for_older_resize_and_input_execution() {
        let hook = RenderDelayHook::new();
        let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
        let session =
            NativeSession::with_event_limit_and_trusted_graphics_and_render_and_output_failure_hooks(
                8,
                Arc::clone(&hook),
                failure,
            );
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();
        session.resize_handle(40, 10).expect("queued resize");
        assert_eq!(session.feed_input_handle(b"x").expect("queued input"), 1);
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("initial operations"),
            3
        );
        hook.release.wait();

        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("failure query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        let error = session.drain_events_handle(1).expect_err("output failure");
        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidState);
        assert_eq!(
            session.output_recovery_transaction_handle().expect("recovery transaction"),
            Some(String::from("1"))
        );

        hook.armed.store(true, Ordering::Release);
        let mut recovery = context(2);
        recovery.columns = 40;
        recovery.rows = 10;
        recovery.full_frame = Some(true);
        recovery.recovery_of_transaction = Some(String::from("1"));
        session.commit_with_context_handle(&root_batch(2), recovery).expect("recovery accepted");
        hook.entered.wait();

        let queued_epochs = session
            .state
            .lock()
            .expect("session state")
            .work
            .iter()
            .map(|work| match work {
                PendingWork::Commit(pending) => pending.pixel_authority_epoch,
                PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                    pending.pixel_authority_epoch
                }
            })
            .collect::<Vec<_>>();
        assert_eq!(queued_epochs, vec![3, 4]);
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("recovery operations"),
            3
        );
        assert!(session.pixel_surface_capability_handle().is_err());
        hook.release.wait();

        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("input query") >= 2
                && session.pending_ready_events_handle().expect("recovery query") > 0
            {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(session.drain_events_handle(1).expect("recovery completion").len(), 1);
        assert_eq!(
            session
                .drain_input_events_with_provenance_handle(2)
                .expect("input completions")
                .admissions
                .len(),
            2
        );
        let capability = session.pixel_surface_capability_handle().expect("final capability");
        assert_eq!((capability.columns, capability.rows), (40, 10));
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("completed operations"),
            0
        );
    }

    #[test]
    fn synchronous_completion_wait_observes_the_exact_worker_transaction() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        session
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("second commit accepted");

        hook.entered.wait();
        let release = Arc::clone(&hook.release);
        let releaser = std::thread::spawn(move || {
            release.wait();
        });

        assert!(session.wait_for_commit_handle("2").expect("completion wait should succeed"));
        releaser.join().expect("completion release should join");
        let events = session.drain_events_handle(2).expect("completion drain");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].transaction, "1");
        assert_eq!(events[1].transaction, "2");
    }
}

#[cfg(test)]
mod retained_hybrid_scene_tests {
    use std::sync::atomic::AtomicBool;

    use super::{NativeSession, OutputFailureHook};
    use crate::{BindingError, NativeCommitContext, NativeOverlay, NativeTargetBinding};
    use sytui_engine::GraphicsFramePlan;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };
    use sytui_terminal::{
        KittyImageId, KittyTransferFrame, KittyTransferPayload, TransferLimits, TransferMedia,
    };

    const INITIAL_COLUMNS: u32 = 10;
    const INITIAL_ROWS: u32 = 5;
    const REFLOW_COLUMNS: u32 = 12;
    const REFLOW_ROWS: u32 = 6;

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
    }

    fn style(node: HostHandle, name: &str, value: PropertyValue) -> Mutation {
        Mutation::SetStyle { handle: node, name: text(name), value }
    }

    fn property(node: HostHandle, name: &str, value: PropertyValue) -> Mutation {
        Mutation::SetProperty { handle: node, name: text(name), value }
    }

    fn initial_scene(transaction: u64) -> Vec<u8> {
        let root = handle(1);
        let panel = handle(2);
        let content = handle(3);
        let label = handle(4);
        let modal = handle(5);
        let modal_content = handle(6);
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: panel, parent: root },
                Mutation::CreateView { handle: content, parent: panel },
                Mutation::CreateText { handle: label, parent: content, text: text("SCROLLABLE") },
                Mutation::CreateView { handle: modal, parent: root },
                Mutation::CreateView { handle: modal_content, parent: modal },
                property(modal_content, "text", PropertyValue::Text(text("MODAL"))),
                style(root, "direction", PropertyValue::Text(text("column"))),
                style(root, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
                style(root, "height", PropertyValue::Integer(i64::from(INITIAL_ROWS))),
                style(root, "overflow", PropertyValue::Text(text("clip"))),
                style(root, "background", PropertyValue::Text(text("black"))),
                style(panel, "direction", PropertyValue::Text(text("row"))),
                style(panel, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
                style(panel, "height", PropertyValue::Integer(3)),
                style(panel, "overflow", PropertyValue::Text(text("scroll"))),
                style(content, "direction", PropertyValue::Text(text("row"))),
                style(content, "width", PropertyValue::Integer(14)),
                style(content, "height", PropertyValue::Integer(3)),
                style(content, "background", PropertyValue::Text(text("blue"))),
                style(content, "radius", PropertyValue::Integer(2)),
                style(content, "opacity", PropertyValue::Integer(128)),
                style(content, "shadow", PropertyValue::Text(text("0,0,1,0,black"))),
                style(content, "textPolicy", PropertyValue::Text(text("preferred"))),
                style(label, "width", PropertyValue::Integer(14)),
                style(label, "foreground", PropertyValue::Text(text("white"))),
                property(panel, "offsetColumn", PropertyValue::Integer(0)),
                property(label, "inputFocused", PropertyValue::Bool(false)),
                property(label, "hovered", PropertyValue::Bool(false)),
                style(modal, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
                style(modal, "height", PropertyValue::Integer(2)),
                style(modal, "background", PropertyValue::Text(text("red"))),
                style(modal, "radius", PropertyValue::Integer(2)),
                style(modal, "opacity", PropertyValue::Integer(128)),
                style(modal, "shadow", PropertyValue::Text(text("0,0,1,0,black"))),
                style(modal_content, "width", PropertyValue::Integer(6)),
                style(modal_content, "height", PropertyValue::Integer(2)),
                style(modal_content, "background", PropertyValue::Text(text("red"))),
                style(modal_content, "radius", PropertyValue::Integer(2)),
                style(modal_content, "opacity", PropertyValue::Integer(128)),
                Mutation::Append { parent: content, child: label },
                Mutation::Append { parent: panel, child: content },
                Mutation::Append { parent: root, child: panel },
                Mutation::Append { parent: modal, child: modal_content },
                Mutation::Append { parent: root, child: modal },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("initial scene batch")
        .encode()
        .expect("initial scene encoding")
    }

    fn update_scene(transaction: u64, offset_column: u32, focused: bool) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                property(
                    handle(2),
                    "offsetColumn",
                    PropertyValue::Integer(i64::from(offset_column)),
                ),
                property(handle(4), "inputFocused", PropertyValue::Bool(focused)),
                property(handle(4), "hovered", PropertyValue::Bool(focused)),
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("scene update batch")
        .encode()
        .expect("scene update encoding")
    }

    fn forced_cell_scene(transaction: u64, focused: bool) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                property(handle(2), "offsetColumn", PropertyValue::Integer(0)),
                property(handle(4), "inputFocused", PropertyValue::Bool(focused)),
                property(handle(4), "hovered", PropertyValue::Bool(focused)),
                Mutation::RemoveStyle { handle: handle(3), name: text("background") },
                Mutation::RemoveStyle { handle: handle(3), name: text("radius") },
                Mutation::RemoveStyle { handle: handle(3), name: text("opacity") },
                Mutation::RemoveStyle { handle: handle(3), name: text("shadow") },
                Mutation::RemoveStyle { handle: handle(5), name: text("background") },
                Mutation::RemoveStyle { handle: handle(5), name: text("radius") },
                Mutation::RemoveStyle { handle: handle(5), name: text("opacity") },
                Mutation::RemoveStyle { handle: handle(5), name: text("shadow") },
                Mutation::RemoveStyle { handle: handle(6), name: text("background") },
                Mutation::RemoveStyle { handle: handle(6), name: text("radius") },
                Mutation::RemoveStyle { handle: handle(6), name: text("opacity") },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("forced cell batch")
        .encode()
        .expect("forced cell encoding")
    }

    fn target_bindings() -> Vec<NativeTargetBinding> {
        (1..=6)
            .map(|node| NativeTargetBinding {
                public_node: node.to_string(),
                native_node: node.to_string(),
                generation: String::from("1"),
            })
            .collect()
    }

    fn overlays(dismissed: bool, modal_x: i32) -> Option<Vec<NativeOverlay>> {
        (!dismissed).then(|| {
            vec![
                NativeOverlay {
                    id: String::from("90"),
                    owner: String::from("5"),
                    x: 0,
                    y: 0,
                    width: INITIAL_COLUMNS,
                    height: INITIAL_ROWS,
                    z_index: 2,
                    clip_to_owner: false,
                    backdrop: Some(true),
                },
                NativeOverlay {
                    id: String::from("91"),
                    owner: String::from("6"),
                    x: modal_x,
                    y: 3,
                    width: 6,
                    height: 2,
                    z_index: 2,
                    clip_to_owner: true,
                    backdrop: Some(false),
                },
            ]
        })
    }

    fn context(
        transaction: u64,
        session_generation: u64,
        viewport: (u32, u32),
        modal: (bool, i32),
        full_frame: bool,
        recovery_of_transaction: Option<u64>,
    ) -> NativeCommitContext {
        let (columns, rows) = viewport;
        let (dismissed, modal_x) = modal;
        NativeCommitContext {
            session_generation: session_generation.to_string(),
            scene_revision: transaction.to_string(),
            root_epoch: String::from("1"),
            columns,
            rows,
            frame: Some(format!("hybrid-{transaction}")),
            style_states: None,
            target_bindings: Some(target_bindings()),
            overlays: overlays(dismissed, modal_x),
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: Some(full_frame),
            recovery_of_transaction: recovery_of_transaction.map(|value| value.to_string()),
            selection: None,
        }
    }

    fn wait_for_ready_commit(session: &NativeSession) -> Vec<crate::NativeEvent> {
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                return session.drain_events_handle(1).expect("ready event drain");
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit completion");
    }

    fn wait_for_commit_failure(session: &NativeSession) -> BindingError {
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                return session
                    .drain_events_handle(1)
                    .expect_err("failed commit must publish an error");
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit failure");
    }

    fn wait_for_ready_input(session: &NativeSession) {
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("ready input query") > 0 {
                let _ = session
                    .drain_input_events_with_provenance_handle(u32::MAX)
                    .expect("resize input drain");
                return;
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish resize completion");
    }

    fn pointer_target(session: &NativeSession, column: u32, row: u32) -> String {
        let input = format!("\x1b[<0;{};{}M", column.saturating_add(1), row.saturating_add(1));
        assert_eq!(session.feed_input_handle(input.as_bytes()).expect("pointer admission"), 1);
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("pointer ready query") > 0 {
                let drain =
                    session.drain_input_events_with_provenance_handle(1).expect("pointer drain");
                let event = drain.events.first().expect("pointer event");
                return event.target.as_ref().map_or_else(
                    || panic!("pointer target missing: {event:?}"),
                    |target| target.node.clone(),
                );
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish pointer completion");
    }

    fn apc_frames(bytes: &[u8]) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        let mut start = 0;
        while start < bytes.len() {
            if bytes[start..].starts_with(b"\x1b7") || bytes[start..].starts_with(b"\x1b8") {
                start += 2;
                continue;
            }
            let offset = bytes[start..]
                .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
                .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
                .expect("APC terminator");
            let end = start + offset + sytui_terminal::KITTY_APC_TERMINATOR.len();
            frames.push(bytes[start..end].to_vec());
            start = end;
        }
        frames
    }

    fn split_output(output: &[u8]) -> (Vec<Vec<u8>>, &[u8]) {
        let split = output
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .rposition(|window| window == b"\x1b\\")
            .map_or(output.len(), |offset| offset + 2);
        let (graphics, cells) = output.split_at(split);
        let cells = cells.strip_prefix(b"\x1b8").unwrap_or(cells);
        (apc_frames(graphics), cells)
    }

    fn expected_transfer_chunks(plan: &GraphicsFramePlan, image_ids: &[u32]) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        for (index, resource) in plan.resources().iter().enumerate() {
            let payload =
                KittyTransferPayload::rgba(resource.width(), resource.height(), resource.rgba())
                    .expect("transfer payload");
            let transfer = KittyTransferFrame::new(
                &payload,
                TransferLimits::default_for(TransferMedia::Chunked),
            )
            .expect("transfer frame")
            .with_image_id(
                KittyImageId::new(*image_ids.get(index).expect("image id")).expect("image id"),
            )
            .expect("image transfer");
            frames.extend(transfer.chunks().map(ToOwned::to_owned));
        }
        frames
    }

    fn expected_initial_graphics(plan: &GraphicsFramePlan) -> Vec<Vec<u8>> {
        let mut frames = expected_transfer_chunks(plan, &[1, 2]);
        frames.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;3H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=32,h=32,c=4,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        frames
    }

    fn expected_replacement_graphics(plan: &GraphicsFramePlan) -> Vec<Vec<u8>> {
        let mut frames = vec![
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=2,p=2,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=2,d=I\x1b\\".to_vec(),
        ];
        frames.extend(expected_transfer_chunks(plan, &[3, 4]));
        frames.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=3,p=3,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;4H\x1b_Ga=p,i=4,p=4,x=0,y=0,w=24,h=32,c=3,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        frames
    }

    fn graphics_resource_ids(session: &NativeSession) -> Vec<u64> {
        session
            .last_graphics_plan_for_test()
            .expect("graphics plan")
            .expect("applied graphics plan")
            .resources()
            .iter()
            .map(|resource| resource.resource().get())
            .collect()
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "One production scene trace intentionally exercises every retained output phase."
    )]
    fn production_native_session_derives_one_hybrid_scene_end_to_end() {
        let session = NativeSession::with_event_limit_and_trusted_graphics(32);
        session.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("initial resize");
        wait_for_ready_input(&session);

        let initial_batch = initial_scene(1);
        session
            .commit_with_context_handle(
                &initial_batch,
                context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
            )
            .expect("initial commit admission");
        let initial_event = wait_for_ready_commit(&session);
        let initial_applied = initial_event[0].applied.as_ref().expect("initial applied commit");
        assert_eq!(initial_applied.transaction, "1");
        assert_eq!(
            (initial_applied.columns, initial_applied.rows),
            (INITIAL_COLUMNS, INITIAL_ROWS)
        );
        assert!(initial_applied.native_frame.spans.iter().any(|span| span.text == "S"));
        assert_eq!(initial_applied.geometry.hit_regions.len(), 8);
        let initial_modal = initial_applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.native_node == "91")
            .expect("modal placement");
        assert_eq!(initial_modal.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("1"));
        let initial_backdrop = initial_applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.backdrop)
            .expect("modal backdrop hit region");
        assert_eq!(
            initial_backdrop.modal_scope.as_ref().map(|scope| scope.node.as_str()),
            Some("1")
        );
        assert_eq!(
            (
                initial_backdrop.rect.column,
                initial_backdrop.rect.row,
                initial_backdrop.rect.width,
                initial_backdrop.rect.height,
            ),
            (0, 0, INITIAL_COLUMNS, INITIAL_ROWS)
        );
        let background_hit = initial_applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.target.native_node == "2")
            .expect("background hit region");
        assert!(background_hit.modal_scope.is_none());
        assert!(!background_hit.backdrop);

        let initial_output = session.drain_output_handle(u32::MAX).expect("initial output");
        assert!(initial_output.windows(3).any(|window| window == b"\x1b_G"));
        let (initial_graphics, initial_cells) = split_output(&initial_output);
        let initial_plan = session
            .last_graphics_plan_for_test()
            .expect("graphics plan")
            .expect("applied graphics plan");
        assert_eq!(initial_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let expected_initial = expected_initial_graphics(&initial_plan);
        assert_eq!(initial_graphics.len(), expected_initial.len());
        for (index, (actual, expected)) in
            initial_graphics.iter().zip(expected_initial.iter()).enumerate()
        {
            assert_eq!(
                actual,
                expected,
                "initial graphics frame {index}: actual len {}, expected len {}, actual prefix {:?}, expected prefix {:?}",
                actual.len(),
                expected.len(),
                &actual[..actual.len().min(96)],
                &expected[..expected.len().min(96)]
            );
        }
        assert_eq!(initial_graphics[0].get(0..3), Some(b"\x1b_G".as_slice()));
        assert!(initial_graphics.iter().all(|frame| frame.ends_with(b"\x1b\\")));
        assert_eq!(initial_cells, b"SCROLLABLE\n          \n          \nMOMODA    \n          ");
        let initial_resource_ids = graphics_resource_ids(&session);
        assert_eq!(initial_resource_ids.len(), 2);
        assert_eq!(pointer_target(&session, 3, 4), "6");
        assert_eq!(pointer_target(&session, 1, 4), "5");

        session
            .commit_with_context_handle(
                &update_scene(2, 2, true),
                context(2, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 3), false, None),
            )
            .expect("movement commit admission");
        let movement_event = wait_for_ready_commit(&session);
        let movement_applied = movement_event[0].applied.as_ref().expect("movement applied commit");
        let movement_label = movement_applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.native_node == "4")
            .expect("movement label geometry");
        assert_eq!(movement_label.scroll_offset.columns, 0);
        assert_eq!(movement_label.rect.column, -2);
        let movement_output = session.drain_output_handle(u32::MAX).expect("movement output");
        let (movement_graphics, movement_cells) = split_output(&movement_output);
        let movement_plan = session
            .last_graphics_plan_for_test()
            .expect("movement graphics plan")
            .expect("movement plan");
        assert_eq!(movement_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let expected_movement = expected_replacement_graphics(&movement_plan);
        assert_eq!(movement_graphics.len(), expected_movement.len());
        for (index, (actual, expected)) in
            movement_graphics.iter().zip(expected_movement.iter()).enumerate()
        {
            assert_eq!(
                actual,
                expected,
                "movement graphics frame {index}: actual len {}, expected len {}, actual prefix {:?}, expected prefix {:?}",
                actual.len(),
                expected.len(),
                &actual[..actual.len().min(96)],
                &expected[..expected.len().min(96)]
            );
        }
        assert!(movement_graphics.iter().all(|frame| frame.ends_with(b"\x1b\\")));
        assert!(!movement_cells.is_empty());
        assert_eq!(graphics_resource_ids(&session), initial_resource_ids);

        session
            .commit_with_context_handle(
                &update_scene(3, 2, true),
                context(3, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 3), false, None),
            )
            .expect("cached idle admission");
        let idle_event = wait_for_ready_commit(&session);
        assert!(idle_event[0].applied.is_some());
        assert!(session.drain_output_handle(u32::MAX).expect("idle output").is_empty());
        assert_eq!(graphics_resource_ids(&session), initial_resource_ids);

        session
            .commit_with_context_handle(
                &update_scene(4, 2, true),
                context(4, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (true, 3), false, None),
            )
            .expect("modal dismissal admission");
        let dismissed_event = wait_for_ready_commit(&session);
        let dismissed_applied =
            dismissed_event[0].applied.as_ref().expect("dismissed applied commit");
        assert!(
            dismissed_applied
                .geometry
                .placements
                .iter()
                .all(|placement| placement.modal_scope.is_none())
        );
        assert!(
            dismissed_applied
                .geometry
                .hit_regions
                .iter()
                .all(|region| region.modal_scope.is_none())
        );
        let dismissed_output = session.drain_output_handle(u32::MAX).expect("dismissed output");
        let dismissed_graphics = split_output(&dismissed_output).0;
        let dismissed_plan = session
            .last_graphics_plan_for_test()
            .expect("dismissed graphics plan")
            .expect("dismissed plan");
        assert_eq!(dismissed_plan.resources().len(), 2);
        assert_eq!(dismissed_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let mut expected_dismissed = vec![
            b"\x1b_Ga=d,i=3,p=3,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=4,p=4,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=3,d=I\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=4,d=I\x1b\\".to_vec(),
        ];
        expected_dismissed.extend(expected_transfer_chunks(&dismissed_plan, &[5, 6]));
        expected_dismissed.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=5,p=5,x=0,y=0,w=80,h=48,c=10,r=3,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;1H\x1b_Ga=p,i=6,p=6,x=0,y=0,w=80,h=32,c=10,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        assert_eq!(dismissed_graphics, expected_dismissed);
        assert_eq!(pointer_target(&session, 1, 1), "4");

        session.resize_handle(REFLOW_COLUMNS, REFLOW_ROWS).expect("reflow resize");
        wait_for_ready_input(&session);
        session
            .commit_with_context_handle(
                &update_scene(5, 0, false),
                context(5, 9, (REFLOW_COLUMNS, REFLOW_ROWS), (false, 2), false, None),
            )
            .expect("reflow commit admission");
        let reflow_event = wait_for_ready_commit(&session);
        let reflow_applied = reflow_event[0].applied.as_ref().expect("reflow applied commit");
        assert_eq!((reflow_applied.columns, reflow_applied.rows), (REFLOW_COLUMNS, REFLOW_ROWS));
        let reflow_output = session.drain_output_handle(u32::MAX).expect("reflow output");
        let (reflow_graphics, reflow_cells) = split_output(&reflow_output);
        assert!(!reflow_cells.is_empty());
        let reflow_plan = session
            .last_graphics_plan_for_test()
            .expect("reflow graphics plan")
            .expect("reflow plan");
        assert_eq!(reflow_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let mut expected_reflow = vec![
            b"\x1b_Ga=d,i=5,p=5,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=6,p=6,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=5,d=I\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=6,d=I\x1b\\".to_vec(),
        ];
        expected_reflow.extend(expected_transfer_chunks(&reflow_plan, &[1, 2]));
        expected_reflow.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;3H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=32,h=32,c=4,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        assert_eq!(reflow_graphics, expected_reflow);

        session
            .commit_with_context_handle(
                &forced_cell_scene(6, false),
                context(6, 9, (REFLOW_COLUMNS, REFLOW_ROWS), (true, 2), false, None),
            )
            .expect("forced cell commit admission");
        let forced_event = wait_for_ready_commit(&session);
        assert!(forced_event[0].applied.is_some());
        let forced_output = session.drain_output_handle(u32::MAX).expect("forced cell output");
        let (forced_graphics, forced_cells) = split_output(&forced_output);
        let forced_plan = session
            .last_graphics_plan_for_test()
            .expect("forced graphics plan")
            .expect("forced plan");
        assert_eq!(
            forced_graphics,
            vec![
                b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(),
                b"\x1b_Ga=d,i=2,p=2,d=i\x1b\\".to_vec(),
                b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec(),
                b"\x1b_Ga=d,i=2,d=I\x1b\\".to_vec(),
            ]
        );
        assert_eq!(forced_cells, b"SCROLLABLE\n          \n          \nMODAL     \n          ");
        assert!(forced_plan.resources().is_empty());
        assert!(forced_plan.placements().is_empty());
        assert_eq!(forced_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);

        let failure_hook = std::sync::Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
        let failed = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
            32,
            std::sync::Arc::clone(&failure_hook),
        );
        failed.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("failure resize");
        wait_for_ready_input(&failed);
        failed
            .commit_with_context_handle(
                &initial_scene(1),
                context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
            )
            .expect("failure setup admission");
        let failure = wait_for_commit_failure(&failed);
        assert_eq!(failure.kind(), crate::BindingErrorKind::InvalidState);
        assert!(failed.output_desynchronized_for_test());
        assert_eq!(
            failed.output_recovery_transaction_handle().expect("recovery witness"),
            Some(String::from("1"))
        );
        assert!(failed.last_applied_commit_handle().expect("failed applied witness").is_none());
        assert!(failed.last_graphics_plan_for_test().expect("failed graphics witness").is_none());
        assert_eq!(failed.last_frame_revision_handle().expect("failed frame revision"), None);
        assert!(failed.drain_output_handle(u32::MAX).is_err());

        failed
            .commit_with_context_handle(
                &initial_scene(2),
                context(2, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), true, Some(1)),
            )
            .expect("recovery admission");
        let recovery_event = wait_for_ready_commit(&failed);
        assert!(recovery_event[0].applied.is_some());
        assert!(!failed.output_desynchronized_for_test());
        let recovery_output = failed.drain_output_handle(u32::MAX).expect("recovery output");
        let (recovery_graphics, recovery_cells) = split_output(&recovery_output);
        let recovery_plan = failed
            .last_graphics_plan_for_test()
            .expect("recovery graphics plan")
            .expect("recovery plan");
        assert_eq!(recovery_graphics, expected_initial_graphics(&recovery_plan));
        assert_eq!(recovery_cells, b"SCROLLABLE\n          \n          \nMOMODA    \n          ");
    }
}
