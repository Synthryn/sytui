//! Authored theme: tokens, glyphs, recipes and the predicates that gate them.

use sytui_protocol::{
    StyleAuthoring, StyleAuthoringKind, StyleAuthoringList, StyleAuthoringRecord,
    StyleAuthoringValue,
};

use super::{
    AuthoringError, AuthoringResult, color,
    fields::{self, Fields},
    patch::Patch,
};
use crate::{StyleColorDepth, StyleLocalStateKey};

pub(super) struct Theme<'a> {
    pub(super) mode: &'a str,
    pub(super) depth: StyleColorDepth,
    pub(super) tokens: StyleAuthoringRecord<'a>,
    pub(super) aliases: Option<StyleAuthoringRecord<'a>>,
    pub(super) utilities: Option<StyleAuthoringRecord<'a>>,
    pub(super) recipes: Option<StyleAuthoringRecord<'a>>,
    pub(super) dark_tokens: Option<StyleAuthoringRecord<'a>>,
    pub(super) light_tokens: Option<StyleAuthoringRecord<'a>>,
}

impl<'a> Theme<'a> {
    pub(super) fn read(source: &StyleAuthoring<'a>) -> AuthoringResult<Self> {
        if source.kind() != StyleAuthoringKind::Theme {
            return Err(AuthoringError::invalid("theme packet kind"));
        }
        let mut fields = Fields::read(
            source.root(),
            [
                "id",
                "mode",
                "colorDepth",
                "tokens",
                "tokenAliases",
                "utilityAliases",
                "glyphs",
                "branches",
                "recipes",
            ],
            "theme",
        )?;
        let id = fields::text(fields.require(0)?, "theme id")?;
        if !color::identifier(id) {
            return Err(AuthoringError::invalid("theme id"));
        }
        let mode =
            fields::keyword(fields.require(1)?, &["adaptive", "dark", "light"], "theme mode")?;
        let depth = color_depth(fields.require(2)?)?;
        let tokens = fields::record(fields.require(3)?, "theme tokens")?;
        validate_tokens(tokens.clone(), false)?;
        let aliases = fields
            .take(4)
            .map(|value| -> AuthoringResult<_> {
                let entries = fields::record(value, "token aliases")?;
                validate_tokens(entries.clone(), true)?;
                Ok(entries)
            })
            .transpose()?;
        let utilities = fields
            .take(5)
            .map(|value| -> AuthoringResult<_> {
                let entries = fields::record(value, "utility aliases")?;
                if entries.len() > 256 {
                    return Err(AuthoringError::invalid("utility alias count"));
                }
                for entry in entries.clone() {
                    let entry = entry?;
                    utility_token(entry.key)?;
                    if entry.key.contains(':') {
                        return Err(AuthoringError::invalid("utility alias name"));
                    }
                    let expansion = fields::text(entry.value, "utility alias expansion")?;
                    if expansion.encode_utf16().count() > 32_768 {
                        return Err(AuthoringError::invalid("utility alias length"));
                    }
                    let mut count = 0;
                    for token in
                        expansion.split(utility_separator).filter(|token| !token.is_empty())
                    {
                        utility_token(token)?;
                        count += 1;
                        if count > 256 {
                            return Err(AuthoringError::invalid("utility alias token count"));
                        }
                    }
                    if count == 0 {
                        return Err(AuthoringError::invalid("utility alias expansion"));
                    }
                }
                Ok(entries)
            })
            .transpose()?;
        validate_glyphs(fields::record(fields.require(6)?, "theme glyphs")?)?;
        let (mut dark_tokens, mut light_tokens) = (None, None);
        if let Some(branches) = fields.take(7) {
            let mut branches = Fields::read(
                fields::record(branches, "theme branches")?,
                ["dark", "light"],
                "theme branches",
            )?;
            dark_tokens = branches.take(0).map(branch).transpose()?.flatten();
            light_tokens = branches.take(1).map(branch).transpose()?.flatten();
        }
        let recipes = fields
            .take(8)
            .map(|value| -> AuthoringResult<_> {
                let recipes = fields::record(value, "theme recipes")?;
                for entry in recipes.clone() {
                    validate_recipe(fields::record(entry?.value, "recipe")?)?;
                }
                Ok(recipes)
            })
            .transpose()?;
        Ok(Self { mode, depth, tokens, aliases, utilities, recipes, dark_tokens, light_tokens })
    }
}

pub(super) fn color_depth(value: StyleAuthoringValue<'_>) -> AuthoringResult<StyleColorDepth> {
    match fields::text(value, "color depth")? {
        "monochrome" => Ok(StyleColorDepth::Monochrome),
        "ansi16" => Ok(StyleColorDepth::Ansi16),
        "ansi256" => Ok(StyleColorDepth::Ansi256),
        "truecolor" => Ok(StyleColorDepth::TrueColor),
        _ => Err(AuthoringError::invalid("color depth")),
    }
}

fn validate_tokens(entries: StyleAuthoringRecord<'_>, aliases: bool) -> AuthoringResult<()> {
    if entries.len() > 256 {
        return Err(AuthoringError::invalid("theme token count"));
    }
    for entry in entries {
        let entry = entry?;
        if !color::identifier(entry.key) || entry.key.contains(':') {
            return Err(AuthoringError::invalid("theme token name"));
        }
        let value = fields::text(entry.value, "theme color")?;
        color::validate(value)?;
        if aliases && color::terminal(value).is_none() && value.contains(':') {
            return Err(AuthoringError::invalid("token alias target"));
        }
    }
    Ok(())
}

fn branch(value: StyleAuthoringValue<'_>) -> AuthoringResult<Option<StyleAuthoringRecord<'_>>> {
    let mut branch =
        Fields::read(fields::record(value, "theme branch")?, ["tokens", "glyphs"], "theme branch")?;
    let tokens = branch
        .take(0)
        .map(|value| -> AuthoringResult<_> {
            let tokens = fields::record(value, "branch tokens")?;
            validate_tokens(tokens.clone(), false)?;
            Ok(tokens)
        })
        .transpose()?;
    if let Some(glyphs) = branch.take(1) {
        validate_glyphs(fields::record(glyphs, "branch glyphs")?)?;
    }
    Ok(tokens)
}

fn validate_glyphs(glyphs: StyleAuthoringRecord<'_>) -> AuthoringResult<()> {
    if glyphs.len() > 256 {
        return Err(AuthoringError::invalid("glyph count"));
    }
    for entry in glyphs {
        let mut glyph =
            Fields::read(fields::record(entry?.value, "glyph")?, ["unicode", "ascii"], "glyph")?;
        for index in 0..2 {
            let value = fields::text(glyph.require(index)?, "glyph text")?;
            if value.is_empty()
                || value.encode_utf16().count() > 128
                || value
                    .chars()
                    .any(|value| value <= '\u{1f}' || ('\u{7f}'..='\u{9f}').contains(&value))
            {
                return Err(AuthoringError::invalid("glyph text"));
            }
        }
    }
    Ok(())
}

pub(super) fn validate_recipe(record: StyleAuthoringRecord<'_>) -> AuthoringResult<()> {
    let mut recipe = Fields::read(record, ["base", "variants", "compoundVariants"], "recipe")?;
    if let Some(base) = recipe.take(0) {
        Patch::read(fields::record(base, "recipe base")?)?;
    }
    for index in 1..=2 {
        if let Some(value) = recipe.take(index) {
            let StyleAuthoringValue::List(variants) = value else {
                return Err(AuthoringError::invalid("recipe variants"));
            };
            for variant in variants {
                let mut variant = Fields::read(
                    fields::record(variant?, "recipe variant")?,
                    ["name", "when", "style"],
                    "recipe variant",
                )?;
                if let Some(name) = variant.take(0) {
                    fields::text(name, "variant name")?;
                }
                validate_predicate(fields::record(variant.require(1)?, "variant predicate")?)?;
                Patch::read(fields::record(variant.require(2)?, "variant style")?)?;
            }
        }
    }
    Ok(())
}

pub(super) fn validate_predicate(record: StyleAuthoringRecord<'_>) -> AuthoringResult<()> {
    let mut predicate = Fields::read(record, ["state", "capabilities", "conditions"], "predicate")?;
    if let Some(state) = predicate.take(0) {
        for entry in fields::record(state, "state predicate")? {
            let entry = entry?;
            state_key(entry.key).ok_or(AuthoringError::Unsupported("state predicate"))?;
            fields::boolean(entry.value, "state predicate")?;
        }
    }
    if let Some(capabilities) = predicate.take(1) {
        let mut capabilities = Fields::read(
            fields::record(capabilities, "capability predicate")?,
            ["colorDepth", "mouse", "reducedMotion"],
            "capability predicate",
        )?;
        if let Some(depth) = capabilities.take(0) {
            color_depth(depth)?;
        }
        for index in 1..=2 {
            if let Some(value) = capabilities.take(index) {
                fields::boolean(value, "capability predicate")?;
            }
        }
    }
    if let Some(value) = predicate.take(2) {
        conditions(value)?;
    }
    Ok(())
}

pub(super) fn state_key(name: &str) -> Option<StyleLocalStateKey> {
    match name {
        "hover" => Some(StyleLocalStateKey::Hover),
        "focus" => Some(StyleLocalStateKey::Focus),
        "focusVisible" | "focus-visible" => Some(StyleLocalStateKey::FocusVisible),
        "focusWithin" | "focus-within" => Some(StyleLocalStateKey::FocusWithin),
        "active" => Some(StyleLocalStateKey::Active),
        "disabled" => Some(StyleLocalStateKey::Disabled),
        "selected" => Some(StyleLocalStateKey::Selected),
        "checked" => Some(StyleLocalStateKey::Checked),
        "expanded" => Some(StyleLocalStateKey::Expanded),
        _ => None,
    }
}

pub(super) fn conditions(
    value: StyleAuthoringValue<'_>,
) -> AuthoringResult<StyleAuthoringList<'_>> {
    let StyleAuthoringValue::List(values) = value else {
        return Err(AuthoringError::invalid("conditions"));
    };
    if values.len() > 256 {
        return Err(AuthoringError::invalid("condition count"));
    }
    for value in values.clone() {
        let value = fields::text(value?, "condition")?;
        if !color::identifier(value)
            || value.contains(['@', ':'])
            || !value.as_bytes()[0].is_ascii_alphanumeric()
        {
            return Err(AuthoringError::invalid("condition name"));
        }
    }
    Ok(values)
}

pub(super) fn utility_token(value: &str) -> AuthoringResult<()> {
    if value.is_empty()
        || value.encode_utf16().count() > 128
        || value.chars().any(|value| value <= ' ' || ('\u{7f}'..='\u{9f}').contains(&value))
    {
        return Err(AuthoringError::invalid("utility token"));
    }
    Ok(())
}
pub(super) fn utility_separator(value: char) -> bool {
    matches!(value, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}
