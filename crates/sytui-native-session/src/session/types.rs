use super::input::{native_input_event, native_input_unavailable_event};
use super::*;

pub(crate) const WORKER_STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const WORKER_SHUTDOWN_TIMEOUT: Duration = Duration::from_millis(100);
pub(crate) const COMPLETION_WAIT_TIMEOUT: Duration = Duration::from_secs(5);

#[expect(
    clippy::disallowed_methods,
    reason = "The synchronous compatibility wait needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn completion_deadline() -> Instant {
    Instant::now() + COMPLETION_WAIT_TIMEOUT
}

#[expect(
    clippy::disallowed_methods,
    reason = "The synchronous compatibility wait needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn remaining_completion_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

#[expect(
    clippy::disallowed_methods,
    reason = "The worker shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn shutdown_deadline() -> Instant {
    Instant::now() + WORKER_SHUTDOWN_TIMEOUT
}

#[expect(
    clippy::disallowed_methods,
    reason = "The worker shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
pub(crate) fn remaining_shutdown_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

pub(crate) const DEFAULT_EVENT_LIMIT: usize = MAX_PENDING_COMMITS as usize;
/// Maximum resident payload retained by admitted, not-yet-settled work.
///
/// Completed commit payloads use the terminal output budget separately. Keep
/// pending work on the same bounded native-memory scale without changing the
/// protocol's count limits.
pub(crate) const DEFAULT_PENDING_WORK_BYTES: usize = DEFAULT_OUTPUT_BYTES;
// A standard-library BTree node is allocated in partially filled chunks. A
// per-entry floor keeps sparse maps conservative instead of charging only the
// key/value pair and a few pointers.
pub(crate) const BTREE_NODE_ALLOCATION_FLOOR: usize = 1_024;
pub(crate) const MAX_TARGET_BINDINGS: usize = 65_536;
pub(crate) const MAX_NATIVE_TEST_HIT_MASK_BYTES: usize = MAX_EVENT_BYTES as usize;
pub(crate) const NATIVE_ENGINE_MAX_RECORDS: u32 = 8_192;
pub(crate) const MAX_CAPABILITY_EVIDENCE: usize = 256;
pub(crate) const MAX_CAPABILITY_FIELD_BYTES: usize = 128;
pub(crate) const MAX_PROFILE_NAME_BYTES: usize = 128;
#[cfg(test)]
pub(crate) static PHYSICAL_TERMINAL_TEST_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum DisposalPhase {
    Open,
    Closing { attempt: u64, owner: std::thread::ThreadId },
    Closed,
}

#[derive(Debug)]
pub(crate) struct DisposalState {
    pub(crate) phase: DisposalPhase,
    pub(crate) next_attempt: u64,
    pub(crate) last_outcome: Option<(u64, BindingResult<()>)>,
    pub(crate) waiters: usize,
}

#[derive(Debug)]
pub(crate) struct DisposalGate {
    pub(crate) state: Mutex<DisposalState>,
    pub(crate) changed: Condvar,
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
    pub(crate) fn run<F>(&self, cleanup: F) -> BindingResult<()>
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

pub(crate) fn output_recovery_error() -> BindingError {
    BindingError::invalid_state(
        "native terminal output is desynchronized; submit a full-frame recovery commit",
    )
}

pub(crate) enum WakeHandlerInner {
    #[cfg(feature = "napi")]
    Native(ThreadsafeFunction<(), (), (), Status>),
    #[cfg(not(feature = "napi"))]
    #[expect(dead_code, reason = "The standalone boundary never installs a host wake handler.")]
    Standalone,
    #[cfg(test)]
    Test(Arc<AtomicU64>),
}

pub(crate) type WakeHandler = Arc<WakeHandlerInner>;

#[cfg(test)]
pub(crate) struct WakeDispatchHook {
    pub(crate) armed: AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl WakeDispatchHook {
    pub(crate) fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SemanticEvent {
    pub(crate) transaction: u64,
    pub(crate) node_count: usize,
}

#[derive(Debug, Clone, Copy)]
pub struct InputDeadlineMetadata {
    pub pending: bool,
    pub generation: u64,
}

#[derive(Debug, Clone)]
pub struct CommitContext {
    pub(crate) session_generation: u64,
    pub(crate) scene_revision: u64,
    pub(crate) root_epoch: u64,
    pub(crate) columns: u16,
    pub(crate) rows: u16,
    pub(crate) frame: Option<String>,
    pub(crate) target_bindings: Vec<TargetBinding>,
    pub(crate) overlays: Vec<LayoutOverlay>,
    pub(crate) overlay_backdrops: BTreeSet<u64>,
    pub(crate) color_depth: Option<AnsiColorDepth>,
    pub(crate) no_color: bool,
    pub(crate) profile: Option<ParsedOutputProfile>,
    pub(crate) unicode_profile: UnicodeProfile,
    pub(crate) capability_snapshot: Option<ParsedCapabilitySnapshot>,
    pub(crate) style_states: Vec<(StyleCacheNodeIdentity, StyleLocalVariantContext)>,
    pub(crate) reduced_motion: Option<bool>,
    pub(crate) modes: Option<ParsedTerminalModes>,
    pub(crate) full_frame: bool,
    pub(crate) recovery_of_transaction: Option<u64>,
    pub(crate) selection: Option<ScreenSelection>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum OutputProfileKind {
    Plain,
    Ansi,
    Terminfo,
}

#[derive(Debug, Clone)]
pub(crate) struct ParsedOutputProfile {
    pub(crate) kind: OutputProfileKind,
    pub(crate) name: Option<String>,
    pub(crate) color_depth: Option<AnsiColorDepth>,
    pub(crate) no_color: bool,
    pub(crate) osc8: bool,
}

#[derive(Debug, Clone)]
pub(crate) struct ParsedCapabilitySnapshot {
    pub(crate) features: std::collections::BTreeMap<String, bool>,
    pub(crate) route: Option<String>,
    pub(crate) route_generation: String,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct ParsedTerminalModes {
    pub(crate) cursor: bool,
    pub(crate) mouse: bool,
}

/// Dimensions captured when a commit is admitted. The native layout and
/// frame encoder must consume this same immutable snapshot even if a resize
/// is admitted before the deferred commit is drained.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ViewportSnapshot {
    pub(crate) columns: u16,
    pub(crate) rows: u16,
}

impl ViewportSnapshot {
    pub(crate) fn layout(self) -> LayoutViewport {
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
    pub(crate) const fn viewport(&self) -> ViewportSnapshot {
        ViewportSnapshot { columns: self.columns, rows: self.rows }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Commit context validation keeps all bounded witness fields together."
    )]
    pub fn from_context(context: NativeCommitContext) -> BindingResult<Self> {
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

    #[cfg(feature = "napi")]
    pub fn from_napi(context: NativeCommitContext) -> BindingResult<Self> {
        Self::from_context(context)
    }

    pub(crate) fn applied(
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

pub(crate) fn parse_color_depth(value: &str) -> BindingResult<AnsiColorDepth> {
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

pub(crate) fn parse_text_selection(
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

pub(crate) fn parse_unicode_profile(value: &str) -> BindingResult<UnicodeProfile> {
    unicode_profile(value)
        .ok_or_else(|| BindingError::invalid_input("commit context Unicode profile is unsupported"))
}

pub(crate) fn parse_output_profile(
    profile: &NativeOutputProfile,
) -> BindingResult<ParsedOutputProfile> {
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

pub(crate) fn parse_capability_snapshot(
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

pub(crate) fn parse_style_states(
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

pub(crate) fn parse_terminal_modes(modes: &NativeTerminalModes) -> ParsedTerminalModes {
    ParsedTerminalModes { cursor: modes.cursor, mouse: modes.mouse }
}

pub(crate) fn capability_value(
    snapshot: Option<&ParsedCapabilitySnapshot>,
    names: &[&str],
) -> Option<bool> {
    names.iter().find_map(|name| snapshot.and_then(|value| value.features.get(*name)).copied())
}

pub(crate) fn native_ansi_span(
    span: &sytui_engine::AnsiFrameSpan,
) -> BindingResult<NativeAnsiSpan> {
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

pub(crate) fn parse_binding_id(value: &str, label: &str, allow_zero: bool) -> BindingResult<u64> {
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
pub(crate) struct PendingCommit {
    pub(crate) batch: MutationBatch,
    pub(crate) context: CommitContext,
    pub(crate) viewport: ViewportSnapshot,
    pub(crate) transaction: u64,
    pub(crate) recovery_for: Option<u64>,
    pub(crate) pixel_authority_epoch: u64,
    pub(crate) resident_bytes: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct PendingInput {
    pub(crate) protocol_event: Option<ProtocolSemanticEvent>,
    pub(crate) record: TerminalInputEvent,
    pub(crate) sequence: u64,
    pub(crate) target: Option<InputTarget>,
    pub(crate) hit_test: Option<HitTestResult>,
    pub(crate) admission_id: u64,
    pub(crate) transaction: u64,
    pub(crate) context: CommitContext,
    pub(crate) pixel_authority_epoch: u64,
    pub(crate) resident_bytes: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct AssembledInputRecord {
    pub(crate) protocol_event: Option<ProtocolSemanticEvent>,
    pub(crate) record: TerminalInputEvent,
    pub(crate) sequence: u64,
}

pub(crate) fn pending_inputs_from_records(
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

pub(crate) fn pending_input_records_resident_bytes(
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
pub(crate) struct InputTarget {
    pub(crate) session: u64,
    pub(crate) node: u64,
    pub(crate) generation: u64,
}

#[derive(Clone, Copy)]
pub(crate) struct NativeHitTestWitness {
    pub(crate) sequence: u64,
    pub(crate) admission_id: Option<u64>,
    pub(crate) transaction: u64,
    pub(crate) session_generation: u64,
    pub(crate) scene_revision: u64,
    pub(crate) root_epoch: u64,
    pub(crate) pointer_id: u64,
}

#[derive(Debug, Clone)]
pub(crate) struct AppliedCommit {
    pub(crate) transaction: u64,
    pub(crate) context: CommitContext,
    pub(crate) hit_test: HitTestIndex,
    pub(crate) applied: Arc<CompactNativeAppliedCommit>,
    pub(crate) applied_resident_bytes: usize,
    pub(crate) observables: NativeAuthoritySnapshot,
}

#[derive(Debug, Clone)]
pub(crate) struct OutputRecord {
    pub(crate) transaction: u64,
    pub(crate) frame: String,
    pub(crate) root_epoch: u64,
    pub(crate) bytes: Vec<u8>,
    pub(crate) offset: usize,
}

pub struct NativeOutputChunkData {
    pub bytes: Vec<u8>,
    pub transaction: String,
    pub frame: String,
    pub root_epoch: String,
    pub offset: u32,
    pub total: u32,
}

pub(crate) fn output_chunk_metadata(record: &OutputRecord) -> BindingResult<NativeOutputChunkData> {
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

pub(crate) fn add_resident_bytes(total: &mut usize, additional: usize) -> BindingResult<()> {
    *total = total.checked_add(additional).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    Ok(())
}

pub(crate) fn add_capacity<T>(total: &mut usize, capacity: usize) -> BindingResult<()> {
    let bytes = capacity.checked_mul(size_of::<T>()).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    add_resident_bytes(total, bytes)
}

pub(crate) fn add_string_capacity(total: &mut usize, value: &String) -> BindingResult<()> {
    add_resident_bytes(total, value.capacity())
}

pub(crate) fn add_optional_string_capacity(
    total: &mut usize,
    value: Option<&String>,
) -> BindingResult<()> {
    if let Some(value) = value {
        add_string_capacity(total, value)?;
    }
    Ok(())
}

pub(crate) fn add_btree_string_map_resident_bytes<T>(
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

pub(crate) fn add_btree_string_string_map_resident_bytes(
    total: &mut usize,
    values: &BTreeMap<String, String>,
) -> BindingResult<()> {
    add_btree_string_map_resident_bytes(total, values)?;
    for value in values.values() {
        add_string_capacity(total, value)?;
    }
    Ok(())
}

pub(crate) fn add_btree_set_resident_bytes<T>(
    total: &mut usize,
    values: &BTreeSet<T>,
) -> BindingResult<()> {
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

pub(crate) fn commit_context_allocated_bytes(context: &CommitContext) -> BindingResult<usize> {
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

pub(crate) fn mutation_batch_allocated_bytes(batch: &MutationBatch) -> BindingResult<usize> {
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

pub(crate) fn add_protocol_event_allocated_bytes(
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

pub(crate) fn add_terminal_event_allocated_bytes(
    total: &mut usize,
    event: &InputEvent,
) -> BindingResult<()> {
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

pub(crate) fn terminal_input_event_allocated_bytes(
    record: &TerminalInputEvent,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &record.route_generation)?;
    add_terminal_event_allocated_bytes(&mut total, &record.event)?;
    Ok(total)
}

pub(crate) fn pending_input_resident_bytes_with_context_allocated_bytes(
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

pub(crate) fn pending_input_resident_bytes_for(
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

pub(crate) fn pending_input_resident_bytes(pending: &PendingInput) -> BindingResult<usize> {
    pending_input_resident_bytes_for(
        pending.protocol_event.as_ref(),
        &pending.record,
        &pending.context,
    )
}

pub(crate) fn pending_commit_resident_bytes(
    batch: &MutationBatch,
    context: &CommitContext,
) -> BindingResult<usize> {
    let mut total = size_of::<PendingCommit>();
    add_resident_bytes(&mut total, mutation_batch_allocated_bytes(batch)?)?;
    add_resident_bytes(&mut total, commit_context_allocated_bytes(context)?)?;
    Ok(total)
}

pub(crate) fn native_geometry_target_resident_bytes(
    target: &NativeGeometryTarget,
) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &target.node)?;
    add_string_capacity(&mut total, &target.generation)?;
    add_string_capacity(&mut total, &target.native_node)?;
    Ok(total)
}

pub(crate) fn native_geometry_placement_resident_bytes(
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

pub(crate) fn native_geometry_hit_region_resident_bytes(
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

pub(crate) fn native_interaction_geometry_resident_bytes(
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

#[derive(Debug)]
pub(crate) enum PendingWork {
    Commit(PendingCommit),
    Input(PendingInput),
    Resize { pending: PendingInput, columns: u16, rows: u16 },
}

#[derive(Debug, Clone)]
pub(crate) struct CommitFailure {
    pub(crate) error: BindingError,
    pub(crate) transaction: Option<u64>,
    pub(crate) recovery_required: bool,
}

#[cfg(feature = "standalone")]
#[derive(Clone, Copy, Debug)]
pub(crate) struct WorkerCompletionReceiptState {
    pub(crate) receipt: NativeWorkerCompletionReceipt,
    pub(crate) ready_signaled: bool,
    pub(crate) ready_publication_micros: Option<u64>,
}

#[derive(Debug)]
pub(crate) enum CompletedCommit {
    Event { event: Box<CompactNativeEvent>, resident_bytes: usize, applied_resident_bytes: usize },
    Error(CommitFailure),
}

impl CompletedCommit {
    pub(crate) fn resident_bytes(&self) -> usize {
        match self {
            Self::Event { resident_bytes, .. } => *resident_bytes,
            Self::Error(_) => 0,
        }
    }

    pub(crate) fn applied(&self) -> Option<&Arc<CompactNativeAppliedCommit>> {
        match self {
            Self::Event { event, .. } => event.applied.as_ref(),
            Self::Error(_) => None,
        }
    }
}

#[derive(Debug)]
pub(crate) enum CompletedInput {
    Event(Box<PendingInput>),
    Error(BindingError),
    /// An admission that could not be routed after a terminal recovery
    /// failure. Keep its sequence and admission witness so the host can
    /// settle the originating input operation instead of losing it.
    Unavailable(Box<PendingInput>),
}

#[derive(Debug, Clone)]
pub(crate) enum InputDrainEntry {
    Event(PendingInput),
    Unavailable(PendingInput),
}

impl InputDrainEntry {
    pub(crate) fn pending(&self) -> &PendingInput {
        match self {
            Self::Event(pending) | Self::Unavailable(pending) => pending,
        }
    }

    pub(crate) fn protocol_event(&self) -> Option<ProtocolSemanticEvent> {
        match self {
            Self::Event(pending) => pending.protocol_event.clone(),
            Self::Unavailable(_) => None,
        }
    }

    pub(crate) fn native_event(&self) -> BindingResult<NativeInputEvent> {
        match self {
            Self::Event(pending) => native_input_event(pending),
            Self::Unavailable(pending) => native_input_unavailable_event(pending),
        }
    }
}

#[derive(Debug)]
pub struct InputDrain {
    pub bytes: Vec<u8>,
    pub admissions: Vec<NativeInputAdmission>,
    pub events: Vec<NativeInputEvent>,
}

pub(crate) fn input_drain_snapshot(
    state: &SessionState,
    maximum: usize,
) -> BindingResult<InputDrain> {
    state.ensure_input_drain_available()?;
    let count = maximum.min(state.completed_input.len());
    if let Some(CompletedInput::Error(error)) = state.completed_input.front().filter(|_| count > 0)
    {
        return Err(error.clone());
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
    let bytes = batch.encode().map_err(|error| {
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
    let events =
        selected.iter().map(InputDrainEntry::native_event).collect::<BindingResult<Vec<_>>>()?;
    Ok(InputDrain { bytes, admissions, events })
}

#[derive(Debug)]
pub struct InputFeedAck {
    pub count: u32,
    pub admission_id: Option<String>,
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "Session admission and lifecycle gates are independent state bits."
)]
pub(crate) struct SessionState {
    pub(crate) disposed: bool,
    pub(crate) worker_failure: Option<BindingError>,
    pub(crate) output_desynchronized: bool,
    pub(crate) full_frame_pending: bool,
    pub(crate) recovery_transaction: Option<u64>,
    pub(crate) work: VecDeque<PendingWork>,
    pub(crate) completed: VecDeque<CompletedCommit>,
    #[cfg(feature = "standalone")]
    pub(crate) worker_completion_receipts: BTreeMap<u64, WorkerCompletionReceiptState>,
    #[cfg(feature = "standalone")]
    pub(crate) worker_completion_probe_enabled: bool,
    pub(crate) completed_input: VecDeque<CompletedInput>,
    pub(crate) in_flight: usize,
    pub(crate) in_flight_commits: usize,
    pub(crate) in_flight_input: usize,
    pub(crate) event_limit: usize,
    pub(crate) input_parser: InputParser,
    pub(crate) assembler: Option<TerminalEventAssembler>,
    pub(crate) frame_columns: u16,
    pub(crate) frame_rows: u16,
    pub(crate) next_input_timestamp: u64,
    pub(crate) input_deadline_generation: u64,
    pub(crate) next_input_admission: u64,
    pub(crate) last_frame_revision: Option<u64>,
    pub(crate) last_applied_commit: Option<AppliedCommit>,
    pub(crate) last_input_observation: Option<NativeInputObservation>,
    pub(crate) last_event_observations: Vec<NativeEventObservation>,
    pub(crate) terminal_observation: Option<NativeTerminalObservation>,
    #[cfg(test)]
    pub(crate) last_graphics: Option<GraphicsFramePlan>,
    pub(crate) last_failed_commit_transaction: Option<u64>,
    pub(crate) last_failed_commit_requires_recovery: bool,
    pub(crate) output: VecDeque<OutputRecord>,
    pub(crate) maximum_output: usize,
    pub(crate) completed_event_bytes: usize,
    pub(crate) maximum_pending_work_bytes: usize,
    pub(crate) pending_work_bytes: usize,
}

impl Default for SessionState {
    fn default() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }
}

impl SessionState {
    pub(crate) fn with_event_limit(event_limit: usize) -> Self {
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
            #[cfg(feature = "standalone")]
            worker_completion_receipts: BTreeMap::new(),
            #[cfg(feature = "standalone")]
            worker_completion_probe_enabled: false,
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
            terminal_observation: None,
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
    pub(crate) fn dispose(&mut self) -> BindingResult<()> {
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
        self.terminal_observation = None;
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

    pub(crate) fn clear_completed(&mut self) {
        self.completed.clear();
        #[cfg(feature = "standalone")]
        self.worker_completion_receipts.clear();
        #[cfg(feature = "standalone")]
        {
            self.worker_completion_probe_enabled = false;
        }
        self.completed_event_bytes =
            self.last_applied_commit.as_ref().map_or(0, |applied| applied.applied_resident_bytes);
    }

    pub(crate) fn take_completed_front(&mut self) -> BindingResult<Option<CompletedCommit>> {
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
        #[cfg(feature = "standalone")]
        if let CompletedCommit::Event { event, .. } = &completed {
            if let Ok(transaction) = event.transaction.parse::<u64>() {
                self.worker_completion_receipts.remove(&transaction);
            }
        }
        self.completed_event_bytes = remaining;
        Ok(Some(completed))
    }

    pub(crate) fn reserve_completed_event(&mut self, resident_bytes: usize) -> BindingResult<()> {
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

    pub(crate) fn release_completed_event(&mut self, resident_bytes: usize) -> BindingResult<()> {
        self.completed_event_bytes =
            self.completed_event_bytes.checked_sub(resident_bytes).ok_or_else(|| {
                BindingError::internal(
                    "native completed event resident-byte accounting underflowed",
                )
            })?;
        Ok(())
    }

    pub(crate) fn checked_pending_work_total(&self, additional: usize) -> BindingResult<usize> {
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

    pub(crate) fn release_pending_work(&mut self, resident_bytes: usize) -> BindingResult<()> {
        self.pending_work_bytes =
            self.pending_work_bytes.checked_sub(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting underflowed")
            })?;
        Ok(())
    }

    pub(crate) fn replace_pending_work_resident(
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

    pub(crate) fn replace_last_applied_commit(&mut self, next: AppliedCommit) -> BindingResult<()> {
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

    pub(crate) fn has_pending_work(&self) -> bool {
        self.pending_work_len() > 0
    }

    pub(crate) fn pending_work_len(&self) -> usize {
        self.work
            .len()
            .saturating_add(self.in_flight)
            .saturating_add(self.completed.len())
            .saturating_add(self.completed_input.len())
    }

    pub(crate) fn pending_commit_len(&self) -> usize {
        self.work
            .iter()
            .filter(|work| matches!(work, PendingWork::Commit(_)))
            .count()
            .saturating_add(self.in_flight_commits)
            .saturating_add(self.completed.len())
    }

    #[cfg(feature = "standalone")]
    pub(crate) fn completed_event_visible(&self, completion: &CompletedCommit) -> bool {
        match completion {
            CompletedCommit::Error(_) => true,
            CompletedCommit::Event { event, .. } => {
                if !self.worker_completion_probe_enabled {
                    return true;
                }
                event.transaction.parse::<u64>().ok().is_some_and(|transaction| {
                    self.worker_completion_receipts
                        .get(&transaction)
                        .is_some_and(|state| state.ready_signaled)
                })
            }
        }
    }

    #[cfg(not(feature = "standalone"))]
    pub(crate) fn completed_event_visible(_: &Self, _: &CompletedCommit) -> bool {
        true
    }

    pub(crate) fn completed_event_visible_len(&self) -> usize {
        self.completed
            .iter()
            .take_while(|completion| Self::completed_event_visible(self, completion))
            .count()
    }

    pub(crate) fn pending_input_len(&self) -> usize {
        self.work
            .iter()
            .filter(|work| matches!(work, PendingWork::Input(_) | PendingWork::Resize { .. }))
            .count()
            .saturating_add(self.in_flight_input)
            .saturating_add(self.completed_input.len())
    }

    pub(crate) fn pending_output_bytes(&self) -> usize {
        self.output.iter().fold(0usize, |total, record| {
            total.saturating_add(record.bytes.len().saturating_sub(record.offset))
        })
    }

    pub(crate) fn assembler(&self) -> BindingResult<&TerminalEventAssembler> {
        self.assembler
            .as_ref()
            .ok_or_else(|| BindingError::internal("native event assembler is unavailable"))
    }

    pub(crate) fn has_ready_work(&self) -> bool {
        !self.completed.is_empty() || !self.completed_input.is_empty()
    }

    pub(crate) fn ensure_worker_available(&self) -> BindingResult<()> {
        self.worker_failure.clone().map_or(Ok(()), Err)
    }

    pub(crate) fn ensure_output_synchronized(&self) -> BindingResult<()> {
        if self.output_desynchronized { Err(output_recovery_error()) } else { Ok(()) }
    }

    pub(crate) fn ensure_input_drain_available(&self) -> BindingResult<()> {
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
    use super::super::worker::replace_pending_input_context;
    use super::{
        CommitContext, DEFAULT_PENDING_WORK_BYTES, InputEvent, PendingInput, SessionState,
        TerminalInputEvent, pending_input_resident_bytes,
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
