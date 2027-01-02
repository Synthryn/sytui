//! Commit context, output profile and the parsed evidence an admitted commit carries.

use super::super::{
    AnsiColorDepth, BTreeSet, BindingError, BindingResult, DEFAULT_COLUMNS, DEFAULT_ROWS,
    LayoutOverlay, LayoutResult, LayoutViewport, MAX_STYLE_DATA_STATE_ENTRIES, NativeAnsiSpan,
    NativeAppliedCommit, NativeCapabilitySnapshot, NativeCommitContext, NativeFrameSnapshot,
    NativeInteractionGeometry, NativeOutputProfile, NativeStyleStateEvidence, NativeTerminalModes,
    NativeTextSelection, ScreenPoint, ScreenSelection, StyleLocalStateKey,
    StyleLocalVariantContext, TargetBinding, UnicodeProfile, default_unicode_profile,
    unicode_profile,
};
use super::{
    MAX_CAPABILITY_EVIDENCE, MAX_CAPABILITY_FIELD_BYTES, MAX_PROFILE_NAME_BYTES,
    MAX_TARGET_BINDINGS,
};
use crate::NativeGeometryWitness;
use std::collections::BTreeMap;
use std::sync::Arc;
use sytui_engine::{ContrastPreference, LayoutOverlayRule, StyleStates};
use sytui_protocol::NodeId;
use sytui_terminal::CapabilityEvidence;

mod overlay_rules;
mod parsing;
use overlay_rules::parse_overlay_rules;
pub(crate) use parsing::*;

/// State of the pending input deadline for an incomplete sequence.
#[derive(Debug, Clone, Copy)]
pub struct InputDeadlineMetadata {
    /// Whether a deadline is pending.
    pub pending: bool,
    /// Generation of the deadline.
    pub generation: u64,
    /// Time the deadline started.
    pub origin: u64,
    /// Milliseconds until the deadline fires.
    pub timeout_ms: u32,
}

/// Admitted metadata of one commit: generations, viewport and the evidence bound to it.
#[derive(Debug, Clone)]
pub struct CommitContext {
    pub(crate) session_generation: u64,
    pub(crate) scene_revision: u64,
    pub(crate) root_epoch: u64,
    pub(crate) columns: u16,
    pub(crate) rows: u16,
    pub(crate) frame: Option<String>,
    pub(crate) target_bindings: Arc<Vec<TargetBinding>>,
    pub(crate) overlays: Vec<LayoutOverlay>,
    pub(crate) overlay_backdrops: BTreeSet<u64>,
    pub(crate) color_depth: Option<AnsiColorDepth>,
    pub(crate) no_color: bool,
    pub(crate) profile: Option<ParsedOutputProfile>,
    pub(crate) unicode_profile: UnicodeProfile,
    pub(crate) capability_snapshot: Option<ParsedCapabilitySnapshot>,
    pub(crate) style_states: Arc<StyleStates>,
    pub(crate) reduced_motion: Option<bool>,
    pub(crate) contrast: ContrastPreference,
    pub(crate) modes: Option<ParsedTerminalModes>,
    pub(crate) full_frame: bool,
    pub(crate) recovery_of_transaction: Option<u64>,
    pub(crate) reveal_focus: bool,
    pub(crate) scroll: ParsedScroll,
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
    pub(crate) text_sizing: bool,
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

/// The gestures a commit carries and the feel to run them with.
#[derive(Debug, Clone, Default)]
pub(crate) struct ParsedScroll {
    pub(crate) feel: Option<sytui_engine::ScrollFeelConfig>,
    pub(crate) commands: Vec<sytui_engine::ScrollCommand>,
}

/// Dimensions captured at admission. Layout and encoding must use these even if a resize is
/// admitted before the deferred commit is drained.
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
            target_bindings: Arc::default(),
            overlays: Vec::new(),
            overlay_backdrops: BTreeSet::new(),
            color_depth: None,
            no_color: false,
            profile: None,
            unicode_profile: default_unicode_profile(),
            capability_snapshot: None,
            style_states: Arc::default(),
            reduced_motion: None,
            contrast: ContrastPreference::NoPreference,
            modes: None,
            full_frame: false,
            recovery_of_transaction: None,
            reveal_focus: false,
            scroll: ParsedScroll::default(),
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
        // Lists shared with the context base are charged as they are.
        if let Some(bindings) = Arc::get_mut(&mut self.target_bindings) {
            bindings.shrink_to_fit();
        }
        self.overlays.shrink_to_fit();
        self.scroll.commands.shrink_to_fit();
    }

    pub(crate) const fn viewport(&self) -> ViewportSnapshot {
        ViewportSnapshot { columns: self.columns, rows: self.rows }
    }

    pub(crate) fn from_context(
        context: NativeCommitContext,
        base: &ContextBase,
    ) -> BindingResult<(Self, ContextBase)> {
        let delta = context.delta;
        let parse = |value: String, label: &str| {
            value.parse::<u64>().map_err(|cause| {
                BindingError::invalid_input(format!("{label} must be an unsigned 64-bit integer"))
                    .with_source(&cause)
            })
        };
        let (columns, rows) = parse_context_dimensions(context.columns, context.rows)?;
        let selection = context.selection.map(|value| parse_text_selection(value, columns, rows));
        let frame = non_empty_context_frame(context.frame)?;
        let (target_bindings, style_states, serial) = resolve_context_evidence(
            delta.as_ref(),
            context.target_bindings,
            context.style_states,
            base,
        )?;
        let (overlays, overlay_backdrops) = parse_context_overlays(context.overlays)?;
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
        let contrast = match context.contrast.as_deref() {
            None => ContrastPreference::NoPreference,
            Some("more") => ContrastPreference::More,
            Some("less") => ContrastPreference::Less,
            Some(_) => {
                return Err(BindingError::invalid_input("commit contrast must be more or less"));
            }
        };
        let modes = context.modes.as_ref().map(parse_terminal_modes);
        let full_frame = context.full_frame.unwrap_or(false);
        let reveal_focus = context.reveal_focus.unwrap_or(false);
        let scroll = parse_scroll(context.scroll)?;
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
            target_bindings: Arc::clone(&target_bindings),
            style_states: Arc::clone(&style_states),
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
            contrast,
            modes,
            full_frame,
            recovery_of_transaction,
            reveal_focus,
            scroll,
            dark: context.dark,
            hover_capable: context.hover_capable,
            selection,
        };
        Ok((context, next_base))
    }

    /// Forget the overlays a solve left out, so that the rest line up with its placements.
    pub(crate) fn keep_presented_overlays(&mut self, layout: &LayoutResult) {
        if layout.placements.iter().rev().take_while(|placement| placement.is_overlay).count()
            == self.overlays.len()
        {
            return;
        }
        let presented = layout
            .placements
            .iter()
            .filter(|placement| placement.is_overlay)
            .map(|placement| placement.id)
            .collect::<BTreeSet<_>>();
        self.overlays.retain(|overlay| presented.contains(&overlay.id));
        self.overlay_backdrops.retain(|id| presented.contains(id));
    }

    pub(crate) fn geometry_witness(&self, transaction: u64, rows: u32) -> NativeGeometryWitness {
        NativeGeometryWitness {
            transaction: transaction.to_string(),
            session_generation: self.session_generation.to_string(),
            scene_revision: self.scene_revision.to_string(),
            root_epoch: self.root_epoch.to_string(),
            columns: u32::from(self.columns),
            rows,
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
        content_rows: u32,
    ) -> BindingResult<NativeAppliedCommit> {
        if !geometry.witness_matches(
            transaction,
            self.session_generation,
            self.scene_revision,
            self.root_epoch,
            self.columns,
            content_rows,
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
            content_rows,
            presented: false,
            frame: self.frame.clone().unwrap_or_else(|| native_frame.frame_hash.clone()),
            geometry,
            native_frame,
            ansi_spans: ansi_spans
                .iter()
                .map(native_ansi_span)
                .collect::<BindingResult<Vec<_>>>()?,
            motion_wake_delay_micros: None,
            settled_exits: Vec::new(),
            revealed: Vec::new(),
        })
    }
}

/// Target-binding and style-state sets of the last admitted commit context; a
/// delta context changes these instead of repeating them.
#[derive(Debug, Default)]
pub(crate) struct ContextBase {
    serial: Option<u64>,
    target_bindings: Arc<Vec<TargetBinding>>,
    style_states: Arc<StyleStates>,
}

/// Applies `upserts` and `removed` to `base`, keeping the position of every surviving entry.
/// New entries follow in input order; a delta that changes nothing shares `base`.
fn merge_keyed<T: Clone>(
    base: &Arc<Vec<T>>,
    key: impl Fn(&T) -> u64,
    upserts: Vec<T>,
    removed: &[u64],
    label: &str,
) -> BindingResult<Arc<Vec<T>>> {
    if upserts.is_empty() && removed.is_empty() {
        return Ok(Arc::clone(base));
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
    for item in base.iter() {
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
    Ok(Arc::new(merged))
}

/// `base` with `removed` dropped and `upserts` set; a delta that changes nothing shares it.
fn merge_style_states(
    base: &Arc<StyleStates>,
    upserts: Vec<(NodeId, u64, StyleLocalVariantContext)>,
    removed: &[u64],
) -> BindingResult<Arc<StyleStates>> {
    if upserts.is_empty() && removed.is_empty() {
        return Ok(Arc::clone(base));
    }
    let mut merged = StyleStates::clone(base);
    for node in removed {
        if !NodeId::new(*node).is_ok_and(|node| merged.remove(node)) {
            return Err(BindingError::invalid_input(
                "commit context removes a style state that is not in the base",
            ));
        }
    }
    let removed = removed.iter().copied().collect::<std::collections::HashSet<_>>();
    for (node, generation, state) in upserts {
        if removed.contains(&node.get()) {
            return Err(BindingError::invalid_input(
                "commit context both removes and changes a style state",
            ));
        }
        merged.insert(node, generation, state);
    }
    Ok(Arc::new(merged))
}

fn parse_context_dimensions(columns: u32, rows: u32) -> BindingResult<(u16, u16)> {
    let columns = u16::try_from(columns)
        .map_err(|_| BindingError::invalid_input("commit context columns are out of range"))?;
    let rows = u16::try_from(rows)
        .map_err(|_| BindingError::invalid_input("commit context rows are out of range"))?;
    if columns == 0 || rows == 0 {
        return Err(BindingError::invalid_input("commit context dimensions must be non-zero"));
    }
    Ok((columns, rows))
}

fn non_empty_context_frame(frame: Option<String>) -> BindingResult<Option<String>> {
    match frame {
        Some(value) if value.is_empty() => {
            Err(BindingError::invalid_input("commit context frame must be non-empty when provided"))
        }
        other => Ok(other),
    }
}

type ContextEvidence = (Arc<Vec<TargetBinding>>, Arc<StyleStates>, Option<u64>);

fn resolve_context_evidence(
    delta: Option<&crate::NativeCommitContextDelta>,
    target_bindings: Option<Vec<crate::NativeTargetBinding>>,
    style_states: Option<Vec<NativeStyleStateEvidence>>,
    base: &ContextBase,
) -> BindingResult<ContextEvidence> {
    let delta_base = delta
        .and_then(|delta| delta.base_serial.as_deref())
        .map(|value| parse_binding_id(value, "commit context delta base serial", false))
        .transpose()?;
    let serial = delta
        .map(|delta| parse_binding_id(&delta.serial, "commit context delta serial", false))
        .transpose()?;
    let removed = |names: Option<&Vec<String>>, label: &str, allow_zero: bool| {
        names.map_or_else(
            || Ok(Vec::new()),
            |names| names.iter().map(|id| parse_binding_id(id, label, allow_zero)).collect(),
        )
    };
    let removed_targets: Vec<u64> = removed(
        delta.and_then(|delta| delta.removed_target_bindings.as_ref()),
        "removed public target node",
        true,
    )?;
    let removed_styles: Vec<u64> = removed(
        delta.and_then(|delta| delta.removed_style_states.as_ref()),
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
    let target_bindings = parse_context_target_bindings(target_bindings)?;
    let (target_bindings, style_states) = if delta_base.is_some() {
        let style_states = parse_style_states(style_states)?;
        let targets = merge_keyed(
            &base.target_bindings,
            |binding| binding.public_node,
            target_bindings,
            &removed_targets,
            "target binding",
        )?;
        let mut native_nodes = std::collections::HashSet::with_capacity(targets.len());
        if !Arc::ptr_eq(&targets, &base.target_bindings)
            && !targets.iter().all(|binding| native_nodes.insert(binding.native_node))
        {
            return Err(BindingError::invalid_input(
                "commit context target bindings contain duplicate native nodes",
            ));
        }
        let styles = merge_style_states(&base.style_states, style_states, &removed_styles)?;
        (targets, styles)
    } else {
        let mut states = StyleStates::default();
        for (node, generation, state) in parse_style_states(style_states)? {
            states.insert(node, generation, state);
        }
        (Arc::new(target_bindings), Arc::new(states))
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
    Ok((target_bindings, style_states, serial))
}

fn parse_context_target_bindings(
    target_bindings: Option<Vec<crate::NativeTargetBinding>>,
) -> BindingResult<Vec<TargetBinding>> {
    let target_bindings = target_bindings.unwrap_or_default();
    if target_bindings.len() > MAX_TARGET_BINDINGS {
        return Err(BindingError::invalid_input(
            "commit context target bindings exceed the bounded target limit",
        ));
    }
    let mut public_nodes = std::collections::BTreeSet::new();
    let mut native_nodes = std::collections::BTreeSet::new();
    target_bindings
        .into_iter()
        .map(|binding| {
            let public_node = parse_binding_id(&binding.public_node, "public target node", true)?;
            let native_node = parse_binding_id(&binding.native_node, "native target node", false)?;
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
        .collect::<BindingResult<Vec<_>>>()
}

fn parse_context_overlays(
    overlays: Option<Vec<crate::NativeOverlay>>,
) -> BindingResult<(Vec<LayoutOverlay>, BTreeSet<u64>)> {
    let overlays = overlays.unwrap_or_default();
    if overlays.len() > MAX_TARGET_BINDINGS {
        return Err(BindingError::invalid_input(
            "commit context overlays exceed the bounded overlay limit",
        ));
    }
    let rules = parse_overlay_rules(&overlays)?;
    let mut overlay_ids = std::collections::BTreeSet::new();
    let mut overlay_backdrops = BTreeSet::new();
    let overlays = overlays
        .into_iter()
        .map(|input| {
            let backdrop = input.backdrop.unwrap_or(false);
            let overlay = parse_layout_overlay(&input, &rules)?;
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
    Ok((overlays, overlay_backdrops))
}

fn parse_layout_overlay(
    value: &crate::NativeOverlay,
    rules: &BTreeMap<u64, LayoutOverlayRule>,
) -> BindingResult<LayoutOverlay> {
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
            Ok(match rules.get(&root) {
                Some(rule) => LayoutOverlay::placed(id, owner, root, *rule, value.z_index),
                None => LayoutOverlay::retained(id, owner, root, value.x, value.y, value.z_index),
            })
        }
        _ => Err(BindingError::invalid_input(
            "overlay commands require either rectangle dimensions and clipping or a retained root origin",
        )),
    }
}

#[cfg(test)]
mod delta_tests;

#[cfg(test)]
mod tests;
