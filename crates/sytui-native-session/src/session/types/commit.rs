use super::super::*;
use super::*;
use crate::NativeGeometryWitness;
use sytui_terminal::CapabilityEvidence;

#[derive(Debug, Clone, Copy)]
pub struct InputDeadlineMetadata {
    pub pending: bool,
    pub generation: u64,
    pub origin: u64,
    pub timeout_ms: u32,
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
    pub(crate) reveal_focus: bool,
    pub(crate) dark: Option<bool>,
    pub(crate) hover_capable: Option<bool>,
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
    pub(crate) features: std::collections::BTreeMap<String, CapabilityEvidence>,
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
            reveal_focus: false,
            dark: None,
            hover_capable: None,
            selection: None,
        }
    }
}

impl CommitContext {
    /// Drop builder slack so the capacity-based resident charge matches a fresh clone.
    pub(crate) fn shrink_to_fit(&mut self) {
        if let Some(frame) = self.frame.as_mut() {
            frame.shrink_to_fit();
        }
        self.target_bindings.shrink_to_fit();
        self.overlays.shrink_to_fit();
        self.style_states.shrink_to_fit();
    }

    pub(crate) const fn viewport(&self) -> ViewportSnapshot {
        ViewportSnapshot { columns: self.columns, rows: self.rows }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Commit context validation keeps all bounded witness fields together."
    )]
    pub(crate) fn from_context(
        context: NativeCommitContext,
        base: &ContextBase,
    ) -> BindingResult<(Self, ContextBase)> {
        let delta = context.delta;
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
        let delta_base = delta
            .as_ref()
            .and_then(|delta| delta.base_serial.as_deref())
            .map(|value| parse_binding_id(value, "commit context delta base serial", false))
            .transpose()?;
        let serial = delta
            .as_ref()
            .map(|delta| parse_binding_id(&delta.serial, "commit context delta serial", false))
            .transpose()?;
        let removed = |names: Option<&Vec<String>>, label: &str, allow_zero: bool| {
            names
                .map(|names| {
                    names.iter().map(|id| parse_binding_id(id, label, allow_zero)).collect()
                })
                .unwrap_or_else(|| Ok(Vec::new()))
        };
        let removed_targets: Vec<u64> = removed(
            delta.as_ref().and_then(|delta| delta.removed_target_bindings.as_ref()),
            "removed public target node",
            true,
        )?;
        let removed_styles: Vec<u64> = removed(
            delta.as_ref().and_then(|delta| delta.removed_style_states.as_ref()),
            "removed style state node",
            false,
        )?;
        if delta_base.is_none() && (!removed_targets.is_empty() || !removed_styles.is_empty()) {
            return Err(BindingError::invalid_input(
                "commit context removals require a delta base serial",
            ));
        }
        if delta_base.is_some_and(|expected| base.serial != Some(expected)) {
            return Err(BindingError::invalid_state(
                "commit context delta does not apply to the last admitted context",
            ));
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
        let (target_bindings, style_states) = if delta_base.is_some() {
            let style_states = parse_style_states(context.style_states)?;
            let targets = merge_keyed(
                &base.target_bindings,
                |binding| binding.public_node,
                target_bindings,
                &removed_targets,
                "target binding",
            )?;
            let mut native_nodes = std::collections::HashSet::with_capacity(targets.len());
            if !targets.iter().all(|binding| native_nodes.insert(binding.native_node)) {
                return Err(BindingError::invalid_input(
                    "commit context target bindings contain duplicate native nodes",
                ));
            }
            let styles = merge_keyed(
                &base.style_states,
                |(identity, _)| identity.id,
                style_states,
                &removed_styles,
                "style state",
            )?;
            (targets, styles)
        } else {
            (target_bindings, parse_style_states(context.style_states)?)
        };
        if target_bindings.len() > MAX_TARGET_BINDINGS {
            return Err(BindingError::invalid_input(
                "commit context target bindings exceed the bounded target limit",
            ));
        }
        if style_states.len() > MAX_TARGET_BINDINGS {
            return Err(BindingError::invalid_input(
                "commit context style state evidence exceeds the bounded node limit",
            ));
        }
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
            .map(|input| {
                let backdrop = input.backdrop.unwrap_or(false);
                let overlay = parse_layout_overlay(&input)?;
                if !overlay_ids.insert(overlay.id) {
                    return Err(BindingError::invalid_input(
                        "commit context overlays contain duplicate IDs",
                    ));
                }
                if backdrop {
                    if overlay.z_index < 0 {
                        return Err(BindingError::invalid_input(
                            "commit context backdrop stacking z-index must be non-negative",
                        ));
                    }
                    overlay_backdrops.insert(overlay.id);
                }
                Ok(overlay)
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
        let reduced_motion = context.reduced_motion;
        let modes = context.modes.as_ref().map(parse_terminal_modes);
        let full_frame = context.full_frame.unwrap_or(false);
        let reveal_focus = context.reveal_focus.unwrap_or(false);
        let recovery_of_transaction = context
            .recovery_of_transaction
            .map(|value| parse(value, "commit recovery transaction"))
            .transpose()?;
        if recovery_of_transaction.is_some() && !full_frame {
            return Err(BindingError::invalid_input(
                "commit recovery transaction requires a full-frame commit",
            ));
        }
        let next_base = ContextBase {
            serial,
            target_bindings: target_bindings.clone(),
            style_states: style_states.clone(),
        };
        let context = Self {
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
            reveal_focus,
            dark: context.dark,
            hover_capable: context.hover_capable,
            selection,
        };
        Ok((context, next_base))
    }

    pub(crate) fn geometry_witness(&self, transaction: u64) -> NativeGeometryWitness {
        NativeGeometryWitness {
            transaction: transaction.to_string(),
            session_generation: self.session_generation.to_string(),
            scene_revision: self.scene_revision.to_string(),
            root_epoch: self.root_epoch.to_string(),
            columns: u32::from(self.columns),
            rows: u32::from(self.rows),
        }
    }

    /// `geometry` is already bound to `target_bindings`; the witness check below
    /// is the contract that it belongs to this commit.
    pub(crate) fn applied(
        &self,
        transaction: u64,
        geometry: NativeInteractionGeometry,
        native_frame: NativeFrameSnapshot,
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
            frame: self.frame.clone().unwrap_or_else(|| native_frame.frame_hash.clone()),
            geometry,
            native_frame,
            ansi_spans: ansi_spans
                .iter()
                .map(native_ansi_span)
                .collect::<BindingResult<Vec<_>>>()?,
            motion_wake_delay_micros: None,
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
    let point = |point: crate::NativeTextSelectionPoint| {
        let row = point.row.min(u32::from(rows).saturating_sub(1)) as usize;
        let column = point.column.min(u32::from(columns).saturating_sub(1)) as usize;
        ScreenPoint::new(row, column)
    };
    Ok(ScreenSelection::new(point(value.anchor), point(value.extent)))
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
        let observation =
            match (evidence.state.as_str(), evidence.recognition.as_str(), evidence.conflict) {
                ("observed", "confirmed", false) => CapabilityEvidence::Supported,
                ("disabled" | "unsupported", "confirmed", false) => CapabilityEvidence::Unsupported,
                _ => CapabilityEvidence::Unknown,
            };
        if features.insert(evidence.feature, observation).is_some() {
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
            for aria in state.aria.unwrap_or_default() {
                context.set_aria(aria.key, aria.value).map_err(|error| {
                    BindingError::invalid_input(format!(
                        "commit context style aria evidence is invalid: {error}"
                    ))
                })?;
            }
            for (names, is_group) in [(state.groups, true), (state.peers, false)] {
                for name in names.unwrap_or_default() {
                    let result =
                        if is_group { context.add_group(name) } else { context.add_peer(name) };
                    result.map_err(|error| {
                        BindingError::invalid_input(format!(
                            "commit context style marker evidence is invalid: {error}"
                        ))
                    })?;
                }
            }
            context.set_container(state.container.map(|container| container.name)).map_err(
                |error| {
                    BindingError::invalid_input(format!(
                        "commit context style container evidence is invalid: {error}"
                    ))
                },
            )?;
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
    capability_evidence(snapshot, names).map(CapabilityEvidence::is_supported)
}

pub(crate) fn capability_observed_value(
    snapshot: Option<&ParsedCapabilitySnapshot>,
    names: &[&str],
    fallback: Option<bool>,
) -> Option<bool> {
    match capability_evidence(snapshot, names) {
        None => fallback,
        Some(CapabilityEvidence::Supported) => Some(true),
        Some(CapabilityEvidence::Unsupported) => Some(false),
        Some(CapabilityEvidence::Unknown) => None,
    }
}

fn capability_evidence(
    snapshot: Option<&ParsedCapabilitySnapshot>,
    names: &[&str],
) -> Option<CapabilityEvidence> {
    // A supplied unknown observation masks lower-priority aliases and fallback.
    // Output authorization still maps it to false through capability_value.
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

/// Target-binding and style-state sets of the last admitted commit context; a
/// delta context changes these instead of repeating them.
#[derive(Debug, Default)]
pub(crate) struct ContextBase {
    serial: Option<u64>,
    target_bindings: Vec<TargetBinding>,
    style_states: Vec<(StyleCacheNodeIdentity, StyleLocalVariantContext)>,
}

/// Applies `upserts` and `removed` to `base`, keeping the position of every surviving entry.
/// New entries follow in input order.
fn merge_keyed<T: Clone>(
    base: &[T],
    key: impl Fn(&T) -> u64,
    upserts: Vec<T>,
    removed: &[u64],
    label: &str,
) -> BindingResult<Vec<T>> {
    if upserts.is_empty() && removed.is_empty() {
        return Ok(base.to_vec());
    }
    let removed_set = removed.iter().copied().collect::<std::collections::HashSet<_>>();
    if removed_set.len() != removed.len() {
        return Err(BindingError::invalid_input(format!(
            "commit context removes a {label} more than once"
        )));
    }
    let mut slots = upserts.into_iter().map(Some).collect::<Vec<_>>();
    let mut slot_of = std::collections::HashMap::with_capacity(slots.len());
    for (slot, item) in slots.iter().enumerate() {
        if let Some(item) = item {
            slot_of.insert(key(item), slot);
        }
    }
    if removed_set.iter().any(|node| slot_of.contains_key(node)) {
        return Err(BindingError::invalid_input(format!(
            "commit context both removes and changes a {label}"
        )));
    }
    let mut merged = Vec::with_capacity(base.len() + slots.len());
    let mut removed_found = 0_usize;
    for item in base {
        let node = key(item);
        if removed_set.contains(&node) {
            removed_found += 1;
        } else if let Some(slot) = slot_of.get(&node) {
            merged.extend(slots[*slot].take());
        } else {
            merged.push(item.clone());
        }
    }
    if removed_found != removed_set.len() {
        return Err(BindingError::invalid_input(format!(
            "commit context removes a {label} that is not in the base"
        )));
    }
    merged.extend(slots.into_iter().flatten());
    Ok(merged)
}

fn parse_layout_overlay(value: &crate::NativeOverlay) -> BindingResult<LayoutOverlay> {
    let id = parse_binding_id(&value.id, "overlay ID", false)?;
    let owner = parse_binding_id(&value.owner, "overlay owner", false)?;
    match (
        value.kind.as_str(),
        value.retained_root.as_deref(),
        value.width,
        value.height,
        value.clip_to_owner,
    ) {
        ("rectangle", None, Some(width), Some(height), Some(clip)) => {
            if width > sytui_engine::MAX_LAYOUT_DIMENSION
                || height > sytui_engine::MAX_LAYOUT_DIMENSION
            {
                return Err(BindingError::invalid_input(
                    "commit context overlay dimensions exceed the native layout bound",
                ));
            }
            Ok(LayoutOverlay::rectangle(
                id,
                owner,
                sytui_engine::LayoutRect { x: value.x, y: value.y, width, height },
                value.z_index,
                clip,
            ))
        }
        ("retained", Some(root), None, None, None) => {
            let root = parse_binding_id(root, "retained overlay root", false)?;
            Ok(LayoutOverlay::retained(id, owner, root, value.x, value.y, value.z_index))
        }
        _ => Err(BindingError::invalid_input(
            "overlay commands require either rectangle dimensions and clipping or a retained root origin",
        )),
    }
}

#[cfg(test)]
mod delta_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::NativeTextSelectionPoint;

    fn retained_overlay() -> crate::NativeOverlay {
        crate::NativeOverlay {
            kind: String::from("retained"),
            id: String::from("90"),
            owner: String::from("4"),
            x: 3,
            y: 1,
            width: None,
            height: None,
            z_index: 2,
            clip_to_owner: None,
            retained_root: Some(String::from("2")),
            backdrop: None,
        }
    }

    #[test]
    fn retained_overlay_commands_reject_rectangles_and_unknown_tags() {
        assert_eq!(
            parse_layout_overlay(&retained_overlay()).expect("retained command"),
            LayoutOverlay::retained(90, 4, 2, 3, 1, 2)
        );
        let mut width = retained_overlay();
        width.width = Some(0);
        let mut height = retained_overlay();
        height.height = Some(1);
        let mut clip = retained_overlay();
        clip.clip_to_owner = Some(false);
        let mut unknown = retained_overlay();
        unknown.kind = String::from("unknown");
        let mut missing_root = retained_overlay();
        missing_root.retained_root = None;
        for invalid in [width, height, clip, unknown, missing_root] {
            assert!(parse_layout_overlay(&invalid).is_err());
        }
    }

    #[test]
    fn rectangle_overlay_commands_keep_dimension_and_mode_bounds() {
        let mut rectangle = retained_overlay();
        rectangle.kind = String::from("rectangle");
        rectangle.retained_root = None;
        rectangle.width = Some(sytui_engine::MAX_LAYOUT_DIMENSION);
        rectangle.height = Some(1);
        rectangle.clip_to_owner = Some(true);
        assert_eq!(
            parse_layout_overlay(&rectangle).expect("rectangle command"),
            LayoutOverlay::rectangle(
                90,
                4,
                sytui_engine::LayoutRect {
                    x: 3,
                    y: 1,
                    width: sytui_engine::MAX_LAYOUT_DIMENSION,
                    height: 1,
                },
                2,
                true
            )
        );
        rectangle.clip_to_owner = None;
        assert!(parse_layout_overlay(&rectangle).is_err());
        rectangle.clip_to_owner = Some(true);
        rectangle.retained_root = Some(String::from("2"));
        assert!(parse_layout_overlay(&rectangle).is_err());
        rectangle.retained_root = None;
        rectangle.width = Some(sytui_engine::MAX_LAYOUT_DIMENSION + 1);
        assert!(parse_layout_overlay(&rectangle).is_err());
    }

    #[test]
    fn stale_selection_is_clamped_and_ordered_in_shrunken_commit_viewport() {
        let selection = parse_text_selection(
            NativeTextSelection {
                anchor: NativeTextSelectionPoint { column: 5, row: 50 },
                extent: NativeTextSelectionPoint { column: 3, row: 60 },
            },
            20,
            40,
        )
        .expect("selection");

        assert_eq!(selection.start(), ScreenPoint::new(39, 3));
        assert_eq!(selection.end(), ScreenPoint::new(39, 5));
    }
}
