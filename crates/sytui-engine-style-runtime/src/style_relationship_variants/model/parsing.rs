use super::{
    ByteSpan, StyleLocalStateKey, StyleLocalVariantPredicate, StyleRelationshipError,
    StyleRelationshipKind, StyleRelationshipPredicate,
};

pub(super) fn parse_relationship_prefix(
    prefix: &crate::UtilityVariantPrefix,
) -> Result<Option<StyleRelationshipPredicate>, StyleRelationshipError> {
    let name = prefix.unescaped();
    let (kind, suffix) = if let Some(suffix) = name.strip_prefix("group-") {
        (StyleRelationshipKind::Group, suffix)
    } else if let Some(suffix) = name.strip_prefix("peer-") {
        (StyleRelationshipKind::Peer, suffix)
    } else if name == "group" || name == "peer" {
        return Err(StyleRelationshipError::UnsupportedVariant {
            span: prefix.span(),
            prefix: name,
        });
    } else {
        return Ok(None);
    };
    let local = parse_local_predicate(suffix, prefix.span())?;
    Ok(Some(match kind {
        StyleRelationshipKind::Group => StyleRelationshipPredicate::group(local),
        StyleRelationshipKind::Peer => StyleRelationshipPredicate::peer(local),
    }))
}

fn parse_local_predicate(
    name: &str,
    span: ByteSpan,
) -> Result<StyleLocalVariantPredicate, StyleRelationshipError> {
    if let Some(state) = StyleLocalStateKey::ALL.iter().copied().find(|key| key.as_str() == name) {
        return Ok(StyleLocalVariantPredicate::State(state));
    }
    let Some(inner) = name.strip_prefix("data-[").and_then(|value| value.strip_suffix(']')) else {
        return Err(StyleRelationshipError::UnsupportedVariant { span, prefix: name.to_owned() });
    };
    let Some((key, value)) = inner.split_once('=') else {
        return Err(StyleRelationshipError::UnsupportedVariant { span, prefix: name.to_owned() });
    };
    if key.is_empty()
        || value.is_empty()
        || value.contains('=')
        || key.len() > crate::MAX_STYLE_DATA_STATE_KEY_BYTES
        || value.len() > crate::MAX_STYLE_DATA_STATE_VALUE_BYTES
        || key.chars().any(char::is_control)
        || value.chars().any(char::is_control)
        || !key.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        || value.bytes().any(|byte| byte.is_ascii_whitespace())
    {
        return Err(StyleRelationshipError::UnsupportedVariant { span, prefix: name.to_owned() });
    }
    Ok(StyleLocalVariantPredicate::Data { key: key.to_owned(), value: value.to_owned() })
}
