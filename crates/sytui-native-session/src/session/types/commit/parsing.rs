//! Parsing of commit context fields from their Node-API form.

use super::{
    AnsiColorDepth, BTreeSet, BindingError, BindingResult, CapabilityEvidence,
    MAX_CAPABILITY_EVIDENCE, MAX_CAPABILITY_FIELD_BYTES, MAX_PROFILE_NAME_BYTES,
    MAX_STYLE_DATA_STATE_ENTRIES, MAX_TARGET_BINDINGS, NativeAnsiSpan, NativeCapabilitySnapshot,
    NativeOutputProfile, NativeStyleStateEvidence, NativeTerminalModes, NativeTextSelection,
    OutputProfileKind, ParsedCapabilitySnapshot, ParsedOutputProfile, ParsedScroll,
    ParsedTerminalModes, ScreenPoint, ScreenSelection, StyleLocalStateKey,
    StyleLocalVariantContext, UnicodeProfile, unicode_profile,
};
use sytui_protocol::NodeId;

use crate::{NativeScrollCommand, NativeScrollInput};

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
) -> ScreenSelection {
    let point = |point: crate::NativeTextSelectionPoint| {
        let row = point.row.min(u32::from(rows).saturating_sub(1)) as usize;
        let column = point.column.min(u32::from(columns).saturating_sub(1)) as usize;
        ScreenPoint::new(row, column)
    };
    ScreenSelection::new(point(value.anchor), point(value.extent)).with_columns(
        value.left.map_or(0, |column| column as usize),
        value.right.map_or(usize::MAX, |column| column as usize),
    )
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
    if let Some(name) = profile.name.as_ref()
        && (name.is_empty()
            || name.len() > MAX_PROFILE_NAME_BYTES
            || name.chars().any(char::is_control))
    {
        return Err(BindingError::invalid_input(
            "commit context output profile name must be a bounded non-control string",
        ));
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
        && (profile.color_depth.is_some()
            || profile.no_color.is_some()
            || profile.osc8.is_some()
            || profile.text_sizing.is_some())
    {
        return Err(BindingError::invalid_input(
            "plain output profiles must not include ANSI options",
        ));
    }
    let color_depth = profile.color_depth.as_deref().map(parse_color_depth).transpose()?;
    let no_color = profile.no_color.unwrap_or(false)
        || color_depth.is_some_and(|depth| depth == AnsiColorDepth::Monochrome);
    let osc8 = profile.osc8.unwrap_or(false);
    let text_sizing = profile.text_sizing.unwrap_or(false);
    Ok(ParsedOutputProfile {
        kind,
        name: profile.name.clone(),
        color_depth,
        no_color,
        osc8,
        text_sizing,
    })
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
    if let Some(route) = snapshot.route.as_ref()
        && (route.is_empty()
            || route.len() > MAX_CAPABILITY_FIELD_BYTES
            || route.chars().any(char::is_control))
    {
        return Err(BindingError::invalid_input(
            "capability snapshot route must be a bounded non-control string",
        ));
    }
    let route = snapshot.route;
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
    Ok(ParsedCapabilitySnapshot { features, route, route_generation: snapshot.route_generation })
}

pub(crate) fn parse_style_states(
    states: Option<Vec<NativeStyleStateEvidence>>,
) -> BindingResult<Vec<(NodeId, u64, StyleLocalVariantContext)>> {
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
            let node = NodeId::new(parse_binding_id(&state.node, "style state node", false)?)
                .map_err(|cause| {
                    BindingError::invalid_input("style state node is invalid").with_source(&cause)
                })?;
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
            context.set_rtl(match state.dir.as_deref() {
                None => None,
                Some("ltr") => Some(false),
                Some("rtl") => Some(true),
                Some(_) => {
                    return Err(BindingError::invalid_input(
                        "commit context style dir evidence must be ltr or rtl",
                    ));
                }
            });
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
            Ok((node, generation, context))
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

/// Whether the host opted into text sizing and the terminal is known to draw it.
pub(crate) fn text_sizing_enabled(context: &super::CommitContext) -> bool {
    context.profile.as_ref().is_some_and(|value| value.text_sizing)
        && capability_value(context.capability_snapshot.as_ref(), &["text-sizing", "text_sizing"])
            .unwrap_or(false)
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
    let parsed = value.parse::<u64>().map_err(|cause| {
        BindingError::invalid_input(format!("{label} is out of range")).with_source(&cause)
    })?;
    if !allow_zero && parsed == 0 {
        return Err(BindingError::invalid_input(format!("{label} must be non-zero")));
    }
    Ok(parsed)
}

pub(crate) fn parse_scroll(input: Option<NativeScrollInput>) -> BindingResult<ParsedScroll> {
    let Some(input) = input else { return Ok(ParsedScroll::default()) };
    if input.commands.len() > sytui_engine::MAX_SCROLL_COMMANDS {
        return Err(BindingError::invalid_input(
            "commit context scroll commands exceed the bounded command limit",
        ));
    }
    let feel = input
        .feel
        .map(|feel| {
            let defaults = sytui_engine::ScrollFeelConfig::default();
            if feel.notch_rows == Some(0) {
                return Err(BindingError::invalid_input(
                    "commit context scroll notch rows must be at least one",
                ));
            }
            Ok(sytui_engine::ScrollFeelConfig {
                notch_rows: feel.notch_rows.unwrap_or(defaults.notch_rows),
                animate: feel.animate.unwrap_or(defaults.animate),
            })
        })
        .transpose()?;
    let commands =
        input.commands.iter().map(parse_scroll_command).collect::<BindingResult<Vec<_>>>()?;
    Ok(ParsedScroll { feel, commands })
}

fn parse_scroll_command(
    command: &NativeScrollCommand,
) -> BindingResult<sytui_engine::ScrollCommand> {
    use sytui_engine::{ScrollAxis, ScrollIntent};
    let axis = match command.axis.as_deref() {
        None => ScrollAxis::Rows,
        Some("x") => ScrollAxis::Columns,
        Some(_) => {
            return Err(BindingError::invalid_input("commit context scroll axis must be x"));
        }
    };
    let amount = command.amount.unwrap_or(0);
    let intent = match command.kind.as_str() {
        "wheel" => ScrollIntent::Wheel(amount),
        "line" => ScrollIntent::Line(amount),
        "page" => ScrollIntent::Page(amount),
        "home" => ScrollIntent::Edge { end: false },
        "end" => ScrollIntent::Edge { end: true },
        "to" => ScrollIntent::To {
            offset: amount.max(0).unsigned_abs(),
            smooth: command.smooth.unwrap_or(false),
        },
        _ => {
            return Err(BindingError::invalid_input(
                "commit context scroll command kind must be wheel, line, page, home, end, or to",
            ));
        }
    };
    let at_micros = std::time::Duration::try_from_secs_f64(command.at_millis / 1_000.0)
        .ok()
        .and_then(|elapsed| u64::try_from(elapsed.as_micros()).ok())
        .ok_or_else(|| {
            BindingError::invalid_input(
                "commit context scroll time must be a finite, positive time",
            )
        })?;
    Ok(sytui_engine::ScrollCommand {
        node: parse_binding_id(&command.node, "scroll command node", false)?,
        axis,
        intent,
        at_micros,
        scope: command
            .scope
            .as_deref()
            .map(|scope| parse_binding_id(scope, "scroll command scope", false))
            .transpose()?,
    })
}
