//! Expansion of authored utility sources into the leaf utilities the compiler reads.

use super::{
    AuthoringError, AuthoringResult, fields,
    node::Node,
    theme::{self, Theme},
};
use crate::RichStyleBudget;
use crate::{RichStyleScope, reserve_rich_vector};
use sytui_protocol::{StyleAuthoringRecord, StyleAuthoringValue};

pub(super) struct Leaf {
    pub(super) source: String,
    pub(super) group: u8,
    pub(super) order: usize,
}

pub(super) fn expand(
    node: &Node<'_>,
    theme: &Theme<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<Vec<Leaf>> {
    let checkpoint = budget.checkpoint();
    let result = expand_inner(node, theme, budget);
    let retained =
        result.as_ref().ok().map_or(Some(0), owned_bytes).ok_or_else(|| {
            crate::EngineError::invalid_input("utility source storage overflowed")
        })?;
    budget.settle_since(checkpoint, retained)?;
    result
}
pub(super) fn owned_bytes(values: &Vec<Leaf>) -> Option<usize> {
    values
        .iter()
        .try_fold(values.capacity().checked_mul(core::mem::size_of::<Leaf>())?, |bytes, value| {
            bytes.checked_add(value.source.capacity())
        })
}
fn expand_inner(
    node: &Node<'_>,
    theme: &Theme<'_>,
    budget: &mut RichStyleScope<'_, '_>,
) -> AuthoringResult<Vec<Leaf>> {
    let mut expander = Expander {
        aliases: theme.utilities.clone(),
        stack: [None; 32],
        depth: 0,
        leaves: Vec::new(),
        backing: 0,
    };
    if let Some(source) = node.class_utilities {
        expander.source(source, 0, budget)?;
    }
    if let Some(source) = &node.utilities {
        match source {
            StyleAuthoringValue::Text(source) => expander.source(source, 1, budget)?,
            StyleAuthoringValue::List(values) => {
                for value in values.clone() {
                    expander.source(fields::text(value?, "utility source")?, 1, budget)?;
                }
            }
            _ => return Err(AuthoringError::invalid("utility source")),
        }
    }
    Ok(expander.leaves)
}

struct Expander<'a> {
    aliases: Option<StyleAuthoringRecord<'a>>,
    stack: [Option<&'a str>; 32],
    depth: usize,
    leaves: Vec<Leaf>,
    backing: usize,
}
impl<'a> Expander<'a> {
    fn source(
        &mut self,
        source: &str,
        group: u8,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<()> {
        for token in source.split(theme::utility_separator).filter(|token| !token.is_empty()) {
            self.token(token, group, budget)?;
        }
        Ok(())
    }
    fn token(
        &mut self,
        token: &str,
        group: u8,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<()> {
        let (prefix, body) = split(token)?;
        let Some((key, expansion)) = self.alias(body)? else {
            if self.leaves.len() == 256 {
                return Err(AuthoringError::invalid("expanded utility count"));
            }
            reserve_rich_vector(&mut self.leaves, 1, &mut self.backing, budget)?;
            budget.reserve(token.len())?;
            self.leaves.push(Leaf { source: token.to_owned(), group, order: self.leaves.len() });
            return Ok(());
        };
        if self.depth == self.stack.len() || self.stack[..self.depth].contains(&Some(key)) {
            return Err(AuthoringError::invalid("utility alias cycle or depth"));
        }
        self.stack[self.depth] = Some(key);
        self.depth += 1;
        let result = self.alias_parts(prefix, expansion, group, budget);
        self.depth -= 1;
        self.stack[self.depth] = None;
        result
    }
    fn alias_parts(
        &mut self,
        prefix: &str,
        source: &str,
        group: u8,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<()> {
        for part in source.split(theme::utility_separator).filter(|token| !token.is_empty()) {
            if prefix.is_empty() {
                self.token(part, group, budget)?;
                continue;
            }
            if prefix.encode_utf16().count() + part.encode_utf16().count() > 128 {
                return Err(AuthoringError::invalid("expanded utility length"));
            }
            let size = prefix.len().checked_add(part.len()).ok_or_else(|| {
                crate::EngineError::invalid_input("utility alias storage overflowed")
            })?;
            budget.reserve(size)?;
            let mut expanded = String::with_capacity(size);
            expanded.push_str(prefix);
            expanded.push_str(part);
            let result = self.token(&expanded, group, budget);
            drop(expanded);
            budget.release_after_drop(size)?;
            result?;
        }
        Ok(())
    }
    fn alias(&self, name: &str) -> AuthoringResult<Option<(&'a str, &'a str)>> {
        let Some(aliases) = &self.aliases else {
            return Ok(None);
        };
        for entry in aliases.clone() {
            let entry = entry?;
            if entry.key == name {
                return Ok(Some((entry.key, fields::text(entry.value, "utility alias")?)));
            }
        }
        Ok(None)
    }
}

// Alias keys are opaque authoring names with UTF16 limits. Split their prefix
// chain before the stricter canonical utility lexer admits expanded leaves.
fn split(token: &str) -> AuthoringResult<(&str, &str)> {
    theme::utility_token(token)?;
    let mut stack = ['\0'; 128];
    let (mut depth, mut start, mut prefixes) = (0, 0, 0);
    let mut quote = None;
    let mut escaped = false;
    for (index, character) in token.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
            continue;
        }
        if let Some(expected) = quote {
            if character == expected {
                quote = None;
            }
            continue;
        }
        if matches!(character, '\'' | '"') {
            quote = Some(character);
            continue;
        }
        if matches!(character, '[' | '(' | '{') {
            stack[depth] = character;
            depth += 1;
            continue;
        }
        if matches!(character, ']' | ')' | '}') {
            let expected = match character {
                ']' => '[',
                ')' => '(',
                _ => '{',
            };
            if depth == 0 || stack[depth - 1] != expected {
                return Err(AuthoringError::invalid("utility delimiters"));
            }
            depth -= 1;
            continue;
        }
        if character == ':' && depth == 0 {
            if index == start {
                return Err(AuthoringError::invalid("empty utility prefix"));
            }
            prefixes += 1;
            if prefixes > 16 {
                return Err(AuthoringError::invalid("utility prefix count"));
            }
            start = index + 1;
        }
    }
    if escaped || quote.is_some() || depth != 0 || start == token.len() {
        return Err(AuthoringError::invalid("utility delimiters or body"));
    }
    Ok((&token[..start], &token[start..]))
}
