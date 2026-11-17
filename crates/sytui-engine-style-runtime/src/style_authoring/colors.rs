use std::collections::BTreeMap;

use super::{AuthoringError, AuthoringResult, color, fields, theme::Theme};
use crate::{
    MAX_STYLE_THEME_REFERENCE_DEPTH, RichStyleBudget, STYLE_THEME_DEFAULT_NAMESPACE,
    StyleColorDepth, StyleSemanticColor, StyleTheme, StyleThemeChange, StyleThemeResolver,
    StyleToken, StyleTokenReference, StyleTokenValue, StyleValue,
};
use crate::{RichStyleMeasure, RichStyleScope};
use crate::{btree_entry_bytes, owned_value_bytes};
use sytui_protocol::{StyleAuthoringRecord, StylePaintColor as WireColor};

#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum Mode {
    Scalar,
    Rich,
}
#[derive(Clone, Copy, Eq, PartialEq)]
pub(super) enum UtilityColor {
    Foreground,
    Text,
    Background,
    Border,
    /// `from-`/`via-`/`to-` gradient stops, which need a drawable rich color.
    Gradient,
}

enum UtilitySelection<'a> {
    Literal(&'a str),
    Theme(&'a str),
    Intent(&'a str),
    /// A theme token that must resolve to a rich color literal.
    Rich(&'a str),
}

#[derive(Clone, Copy)]
enum DefinitionValue<'a> {
    Reference(&'a str),
    Text(&'a str),
    Color(WireColor),
}
#[derive(Clone, Copy)]
struct Definition<'a> {
    name: &'a str,
    value: DefinitionValue<'a>,
}

pub(super) struct Colors<'a> {
    source: &'a Theme<'a>,
    light: bool,
    depth: StyleColorDepth,
    scalar: BTreeMap<String, StyleValue>,
    rich: BTreeMap<String, StyleValue>,
}

impl<'a> Colors<'a> {
    pub(super) fn new(source: &'a Theme<'a>, light: bool, depth: StyleColorDepth) -> Self {
        let light = source.mode == "light" || (source.mode == "adaptive" && light);
        let depth = if depth == StyleColorDepth::Unknown { source.depth } else { depth };
        Self { source, light, depth, scalar: BTreeMap::new(), rich: BTreeMap::new() }
    }

    pub(super) fn resolve(
        &mut self,
        name: &str,
        mode: Mode,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<StyleValue> {
        if self.depth == StyleColorDepth::Monochrome || name == "default" {
            return Ok(StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault));
        }
        if mode == Mode::Rich || !self.has_source(name)? {
            if let Some(value) = color::terminal(name) {
                return self.lower(value);
            }
            if mode == Mode::Scalar {
                return semantic_name(name, budget);
            }
        }
        let cache = if mode == Mode::Rich { &self.rich } else { &self.scalar };
        if let Some(value) = cache.get(name) {
            budget
                .reserve(owned_value_bytes(value, RichStyleMeasure::Clone).ok_or_else(overflow)?)?;
            return Ok(value.clone());
        }
        let value = self.resolve_uncached(name, mode, budget)?;
        let clone_bytes =
            owned_value_bytes(&value, RichStyleMeasure::Clone).ok_or_else(overflow)?;
        let entry = btree_entry_bytes::<String, StyleValue>()
            .and_then(|bytes| bytes.checked_add(name.len()))
            .and_then(|bytes| bytes.checked_add(clone_bytes))
            .ok_or_else(overflow)?;
        budget.reserve(entry)?;
        let result = value.clone();
        let cache = if mode == Mode::Rich { &mut self.rich } else { &mut self.scalar };
        cache.insert(name.to_owned(), value);
        Ok(result)
    }

    pub(super) fn validate_utility(&self, name: &str, kind: UtilityColor) -> AuthoringResult<()> {
        self.select_utility(name, kind).map(|_| ())
    }

    pub(super) fn utility(
        &mut self,
        name: &str,
        kind: UtilityColor,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<StyleValue> {
        match self.select_utility(name, kind)? {
            UtilitySelection::Intent(name) => semantic_name(name, budget),
            UtilitySelection::Literal(name) => self.scalar_value(name, budget),
            UtilitySelection::Theme(name) => self.resolve(name, Mode::Scalar, budget),
            UtilitySelection::Rich(name) => self.resolve(name, Mode::Rich, budget),
        }
    }

    fn select_utility<'n>(
        &self,
        name: &'n str,
        kind: UtilityColor,
    ) -> AuthoringResult<UtilitySelection<'n>>
    where
        'a: 'n,
    {
        if kind == UtilityColor::Gradient {
            // Gradient stops are drawn from literals: a theme token resolves to its
            // rich color, then terminal slot names and the Tailwind palette, as TS.
            if self.has_source(name)? {
                return Ok(UtilitySelection::Rich(name));
            }
            if color::terminal(name).is_some() {
                return Ok(UtilitySelection::Literal(name));
            }
            return palette_literal(name)?
                .map(UtilitySelection::Literal)
                .ok_or(AuthoringError::invalid("unresolved utility color"));
        }
        if kind == UtilityColor::Background && name == "transparent" {
            return Ok(UtilitySelection::Intent(name));
        }
        // `bg-inherit` is CSS `background-color: inherit`, resolved against the parent at paint
        // time; the legacy `inherit` marker stays reachable only through the paint patch.
        if kind == UtilityColor::Background && name == "inherit" {
            return Ok(UtilitySelection::Intent(crate::CSS_INHERIT_BACKGROUND));
        }
        if kind == UtilityColor::Background {
            if let Some(literal) = palette_literal(name)? {
                return Ok(UtilitySelection::Literal(literal));
            }
        }
        if self.has_source(name)? {
            let literal = self.utility_alias_literal(name, kind == UtilityColor::Border)?;
            return Ok(match literal {
                Some(literal) => UtilitySelection::Literal(literal),
                None => UtilitySelection::Theme(name),
            });
        }
        if kind == UtilityColor::Text {
            if let Some(literal) = palette_literal(name)? {
                return Ok(UtilitySelection::Literal(literal));
            }
        }
        if color::terminal(name).is_some() {
            return Ok(UtilitySelection::Literal(name));
        }
        if kind == UtilityColor::Border {
            if let Some(literal) = palette_literal(name)? {
                return Ok(UtilitySelection::Literal(literal));
            }
        }
        Err(AuthoringError::invalid("unresolved utility color"))
    }

    fn utility_alias_literal<'n>(
        &self,
        name: &'n str,
        border: bool,
    ) -> AuthoringResult<Option<&'n str>>
    where
        'a: 'n,
    {
        let mut current = name;
        let mut visited = [None; MAX_STYLE_THEME_REFERENCE_DEPTH];
        for depth in 0..visited.len() {
            if visited[..depth].contains(&Some(current)) {
                return Err(AuthoringError::invalid("utility color alias cycle"));
            }
            visited[depth] = Some(current);
            if let Some(alias) = lookup(self.source.aliases.as_ref(), current)? {
                if !color::identifier(alias) {
                    return Err(AuthoringError::invalid("token alias target"));
                }
                if !border && color::terminal(alias).is_some() && !self.has_source(alias)? {
                    return Ok(None);
                }
                current = alias;
                continue;
            }
            if self.token(current)?.is_some() {
                return Ok(None);
            }
            if color::terminal(current).is_some() {
                return Ok(Some(current));
            }
            if border {
                if let Some(literal) = palette_literal(current)? {
                    return Ok(Some(literal));
                }
            }
            return Err(AuthoringError::invalid("unresolved utility color alias"));
        }
        Err(AuthoringError::invalid("utility color alias depth"))
    }

    fn resolve_uncached(
        &self,
        name: &str,
        mode: Mode,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<StyleValue> {
        let mut definitions = [None; MAX_STYLE_THEME_REFERENCE_DEPTH];
        let mut count = 0;
        let mut current = name;
        while count < definitions.len() {
            if definitions[..count]
                .iter()
                .flatten()
                .any(|definition: &Definition<'_>| definition.name == current)
            {
                break;
            }
            let Some(value) = self.definition(current, mode)? else {
                break;
            };
            definitions[count] = Some(Definition { name: current, value });
            count += 1;
            if let DefinitionValue::Reference(next) = value {
                current = next;
            } else {
                break;
            }
        }
        if count == 0 {
            return Err(AuthoringError::invalid("unresolved rich color"));
        }
        if count == 1 {
            match definitions[0].map(|definition| definition.value) {
                Some(DefinitionValue::Text(value)) => return self.scalar_value(value, budget),
                Some(DefinitionValue::Color(value)) => {
                    return Ok(style_value(crate::lower_color(value, self.depth)));
                }
                _ => {}
            }
        }
        let checkpoint = budget.checkpoint();
        budget.reserve(graph_bytes(&definitions[..count], name)?)?;
        let result = (|| {
            let mut theme = StyleTheme::new();
            for definition in definitions[..count].iter().flatten() {
                let value = match definition.value {
                    DefinitionValue::Reference(name) => StyleTokenValue::Reference(
                        StyleTokenReference::named(name.to_owned())
                            .ok()
                            .ok_or_else(|| AuthoringError::invalid("theme reference"))?,
                    ),
                    DefinitionValue::Text(value) => {
                        StyleTokenValue::Literal(StyleValue::Text(value.to_owned()))
                    }
                    DefinitionValue::Color(value) => StyleTokenValue::Literal(style_value(value)),
                };
                let token = StyleToken::named(definition.name.to_owned(), value)
                    .ok()
                    .ok_or_else(|| AuthoringError::invalid("theme token"))?;
                theme
                    .insert_token(token)
                    .ok()
                    .ok_or_else(|| AuthoringError::invalid("theme token"))?;
            }
            let reference = StyleTokenReference::named(name.to_owned())
                .ok()
                .ok_or_else(|| AuthoringError::invalid("theme reference"))?;
            let registry = crate::canonical_style_registry()
                .ok()
                .ok_or_else(|| AuthoringError::invalid("canonical registry"))?;
            let resolved = StyleThemeResolver::new(registry, &theme)
                .resolve_authoring_token_with_budget(&reference, mode == Mode::Rich, budget)?
                .ok_or(AuthoringError::invalid("theme color reference"))?;
            if mode == Mode::Scalar {
                let StyleValue::Text(value) = resolved else {
                    return Err(AuthoringError::invalid("scalar theme color"));
                };
                if let Some(color) = color::terminal(&value) {
                    self.lower(color)
                } else {
                    Ok(StyleValue::SemanticColor(StyleSemanticColor::Token(value)))
                }
            } else {
                self.lower(resolved)
            }
        })();
        let retained = result
            .as_ref()
            .ok()
            .map_or(Some(0), |value| owned_value_bytes(value, RichStyleMeasure::Resident))
            .ok_or_else(overflow)?;
        budget.settle_since(checkpoint, retained)?;
        result
    }

    fn scalar_value(
        &self,
        value: &str,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<StyleValue> {
        if let Some(value) = color::terminal(value) {
            self.lower(value)
        } else {
            semantic_name(value, budget)
        }
    }

    pub(super) fn literal_color(&self, value: crate::PaintColor) -> StyleValue {
        style_value(crate::lower_color(value.into(), self.depth))
    }

    fn lower(&self, value: StyleValue) -> AuthoringResult<StyleValue> {
        Ok(style_value(crate::lower_color(wire_color(value)?, self.depth)))
    }

    fn has_source(&self, name: &str) -> AuthoringResult<bool> {
        Ok(lookup(self.source.aliases.as_ref(), name)?.is_some() || self.token(name)?.is_some())
    }

    fn token(&self, name: &str) -> AuthoringResult<Option<&str>> {
        let branch = if self.light { &self.source.light_tokens } else { &self.source.dark_tokens };
        if let Some(value) = lookup(branch.as_ref(), name)? {
            return Ok(Some(value));
        }
        lookup(Some(&self.source.tokens), name)
    }

    fn definition<'b>(
        &'b self,
        name: &'b str,
        mode: Mode,
    ) -> AuthoringResult<Option<DefinitionValue<'b>>> {
        if let Some(target) = lookup(self.source.aliases.as_ref(), name)? {
            if !color::identifier(target) {
                return Err(AuthoringError::invalid("token alias target"));
            }
            if !self.has_source(target)? {
                if mode == Mode::Scalar {
                    return Ok(Some(DefinitionValue::Text(target)));
                }
                if let Some(value) = color::terminal(target) {
                    return Ok(Some(DefinitionValue::Color(wire_color(value)?)));
                }
            }
            return Ok(Some(DefinitionValue::Reference(target)));
        }
        if let Some(value) = self.token(name)? {
            if mode == Mode::Scalar {
                return Ok(Some(DefinitionValue::Text(value)));
            }
            if let Some(value) = color::terminal(value) {
                return Ok(Some(DefinitionValue::Color(wire_color(value)?)));
            }
            if value == name {
                if let Some(value) = builtin(name) {
                    return Ok(Some(DefinitionValue::Color(value)));
                }
            }
            return Ok(Some(DefinitionValue::Reference(value)));
        }
        if mode == Mode::Scalar {
            return Ok(Some(DefinitionValue::Text(name)));
        }
        if let Some(value) = color::terminal(name) {
            return Ok(Some(DefinitionValue::Color(wire_color(value)?)));
        }
        Ok(builtin(name).map(DefinitionValue::Color))
    }
}

fn lookup<'a>(
    values: Option<&StyleAuthoringRecord<'a>>,
    name: &str,
) -> AuthoringResult<Option<&'a str>> {
    let Some(values) = values else {
        return Ok(None);
    };
    for entry in values.clone() {
        let entry = entry?;
        if entry.key == name {
            return Ok(Some(fields::text(entry.value, "theme color")?));
        }
    }
    Ok(None)
}

fn semantic_name(name: &str, budget: &mut dyn RichStyleBudget) -> AuthoringResult<StyleValue> {
    budget.reserve(name.len())?;
    Ok(StyleValue::SemanticColor(StyleSemanticColor::Token(name.to_owned())))
}
fn overflow() -> crate::EngineError {
    crate::EngineError::invalid_input("authoring color storage overflowed")
}

fn graph_bytes(values: &[Option<Definition<'_>>], root: &str) -> AuthoringResult<usize> {
    let namespace = STYLE_THEME_DEFAULT_NAMESPACE.len();
    let mut bytes = namespace.checked_add(root.len()).ok_or_else(overflow)?;
    for definition in values.iter().flatten() {
        let key = namespace
            .checked_add(definition.name.len())
            .and_then(|bytes| bytes.checked_mul(2))
            .ok_or_else(overflow)?;
        let value = match definition.value {
            DefinitionValue::Reference(name) => {
                namespace.checked_add(name.len()).ok_or_else(overflow)?
            }
            DefinitionValue::Text(value) => value.len(),
            DefinitionValue::Color(_) => 0,
        };
        bytes = bytes
            .checked_add(key)
            .and_then(|bytes| bytes.checked_add(value))
            .and_then(|bytes| {
                bytes.checked_add(btree_entry_bytes::<StyleTokenReference, StyleTokenValue>()?)
            })
            .and_then(|bytes| bytes.checked_add(btree_entry_bytes::<StyleTokenReference, ()>()?))
            .ok_or_else(overflow)?;
    }
    let (mut capacity, mut previous) = (0_usize, 0);
    while capacity < values.len() {
        previous = capacity;
        capacity = capacity.checked_mul(2).ok_or_else(overflow)?.max(4);
    }
    bytes
        .checked_add(
            capacity
                .checked_add(previous)
                .and_then(|count| count.checked_mul(core::mem::size_of::<StyleThemeChange>()))
                .ok_or_else(overflow)?,
        )
        .ok_or_else(overflow)
        .map_err(AuthoringError::from)
}

pub(super) fn wire_color(value: StyleValue) -> AuthoringResult<WireColor> {
    match value {
        StyleValue::Color(value) => Ok(value.into()),
        StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault) => {
            Ok(WireColor::TerminalDefault)
        }
        StyleValue::SemanticColor(StyleSemanticColor::Ansi16(index)) => {
            Ok(WireColor::Ansi16(index))
        }
        StyleValue::SemanticColor(StyleSemanticColor::Ansi256(index)) => {
            Ok(WireColor::Ansi256(index))
        }
        _ => Err(AuthoringError::invalid("resolved rich color")),
    }
}
pub(super) fn style_value(value: WireColor) -> StyleValue {
    match value {
        WireColor::TerminalDefault => {
            StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault)
        }
        WireColor::Ansi16(index) => StyleValue::SemanticColor(StyleSemanticColor::Ansi16(index)),
        WireColor::Ansi256(index) => StyleValue::SemanticColor(StyleSemanticColor::Ansi256(index)),
        WireColor::Rgba { red, green, blue, alpha } => {
            StyleValue::Color(crate::PaintColor::rgba(red, green, blue, alpha))
        }
    }
}
fn builtin(name: &str) -> Option<WireColor> {
    Some(match name {
        "canvas" => WireColor::TerminalDefault,
        "surface" | "light-text" | "light-heading" => WireColor::Ansi16(0),
        "raised" | "selection" | "border" | "light-muted" | "light-accent" | "light-focus"
        | "light-border" => WireColor::Ansi16(4),
        "text" | "heading" | "dark-text" | "light-canvas" | "light-surface" => WireColor::Ansi16(7),
        "muted" | "accent" | "dark-muted" | "dark-accent" | "light-raised" | "light-selection" => {
            WireColor::Ansi16(6)
        }
        "focus" | "warning" | "light-warning" => WireColor::Ansi16(3),
        "success" | "light-success" => WireColor::Ansi16(2),
        "danger" | "light-danger" => WireColor::Ansi16(1),
        _ => return None,
    })
}

pub(super) fn palette_literal(name: &str) -> AuthoringResult<Option<&'static str>> {
    let (base, alpha) =
        name.split_once('/').map_or((name, None), |(base, alpha)| (base, Some(alpha)));
    if base.eq_ignore_ascii_case("transparent") {
        return Err(AuthoringError::Unsupported("non-opaque utility color"));
    }
    let palette = crate::PALETTE;
    let index = palette.binary_search_by(|(key, _)| {
        key.bytes().cmp(base.bytes().map(|byte| byte.to_ascii_lowercase()))
    });
    let Ok(index) = index else { return Ok(None) };
    if let Some(alpha) = alpha {
        // Slash alpha is a percentage; only an opaque value has a cell carrier.
        if !opaque_percentage(alpha) {
            return Err(AuthoringError::Unsupported("non-opaque utility color"));
        }
    }
    Ok(Some(palette[index].1))
}

fn opaque_percentage(value: &str) -> bool {
    if let Some(value) = value.strip_suffix('%') {
        return value.parse::<f64>().is_ok_and(|value| value == 100.0);
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(digits) = value.strip_prefix(prefix) {
            return !digits.is_empty()
                && digits.chars().all(|digit| digit.is_digit(radix))
                && u32::from_str_radix(digits, radix) == Ok(100);
        }
    }
    value.parse::<f64>().is_ok_and(|value| value == 100.0)
}
