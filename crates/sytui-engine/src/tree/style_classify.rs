//! Per-token classification of a class list, used by hosts that tolerate
//! unsupported tokens instead of failing the whole `SetStyleClasses` batch.

use super::style_rich::compile_values;
use super::validation::parse_local_data_prefix;
use crate::{
    EngineError, EngineResult, StyleCacheContext, StyleDynamicClassCompiler, StyleTheme,
    UtilityToken, UtilityVariantPrefix, canonical_style_catalog, tokenize_utility_list,
};

/// One token `SetStyleClasses` would reject, with the compiler's reason.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnsupportedStyleClass {
    /// Source spelling of the token.
    pub token: String,
    /// Compiler message explaining the rejection.
    pub reason: String,
}

/// Tokens of one class list split by native acceptance.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleClassClassification {
    /// Accepted tokens in source order, joined by single spaces.
    pub accepted: String,
    /// Rejected tokens; malformed tokens precede compiler-rejected ones.
    pub unsupported: Vec<UnsupportedStyleClass>,
}

/// Split `source` into the tokens `SetStyleClasses` accepts and those it rejects.
///
/// Each token goes through the compiler `SetStyleClasses` uses, in the default
/// theme and style context. Relationship (`group-*`/`peer-*`) and local data
/// prefixes only decide at runtime whether a token applies, so they are removed
/// before compiling, as `SetStyleClasses` does for an active token.
///
/// # Errors
///
/// Returns an error when the accepted tokens together are rejected (a
/// cross-token limit).
pub fn classify_style_classes(source: &str) -> EngineResult<StyleClassClassification> {
    let catalog = canonical_style_catalog()
        .map_err(|_| EngineError::invalid_state("canonical style catalog is unavailable"))?;
    let mut compiler = StyleDynamicClassCompiler::new(catalog);
    let theme = StyleTheme::tailwind_palette();
    let context = StyleCacheContext::new();
    let mut accepted = Vec::new();
    let mut unsupported = Vec::new();
    for token in tokens(source, &mut unsupported) {
        let prefixes = token
            .prefixes()
            .iter()
            .filter(|prefix| {
                let name = prefix.unescaped();
                !name.starts_with("group-")
                    && !name.starts_with("peer-")
                    && parse_local_data_prefix(prefix).is_none()
            })
            .map(UtilityVariantPrefix::raw)
            .collect::<Vec<_>>();
        let compiled = if prefixes.is_empty() {
            token.body().to_owned()
        } else {
            format!("{}:{}", prefixes.join(":"), token.body())
        };
        match compile_values(&mut compiler, &theme, &compiled, context, &mut None) {
            Ok(_) => accepted.push(token.raw().to_owned()),
            Err(error) => unsupported.push(UnsupportedStyleClass {
                token: token.raw().to_owned(),
                reason: error.to_string(),
            }),
        }
    }
    let accepted = accepted.join(" ");
    if !accepted.is_empty() {
        let mut probe = StyleDynamicClassCompiler::new(catalog);
        compile_values(&mut probe, &theme, &accepted, context, &mut None)?;
    }
    Ok(StyleClassClassification { accepted, unsupported })
}

/// Tokenize the whole list; when one token is malformed, tokenize each
/// whitespace-separated piece alone so only the malformed ones are rejected.
fn tokens(source: &str, unsupported: &mut Vec<UnsupportedStyleClass>) -> Vec<UtilityToken> {
    if let Ok(list) = tokenize_utility_list(source) {
        return list.tokens().to_vec();
    }
    let mut tokens = Vec::new();
    for piece in source.split_whitespace() {
        match tokenize_utility_list(piece) {
            Ok(list) => tokens.extend(list.tokens().iter().cloned()),
            Err(error) => unsupported.push(UnsupportedStyleClass {
                token: piece.to_owned(),
                reason: format!("style class compilation failed: {error}"),
            }),
        }
    }
    tokens
}
