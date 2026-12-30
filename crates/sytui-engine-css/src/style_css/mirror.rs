//! Declarations of a right-to-left box in the words of a left-to-right one.
//!
//! The property table resolves `inline-start` to the left and `left` to the start. In a box whose
//! `direction` is `rtl` both are the other side, so a declaration is turned round before the table
//! reads it.
use super::tokens::Tok;

/// The property that names in a left-to-right box what `property` names in a right-to-left one.
/// The two values of an `*-inline` shorthand and the sides of a `justify-*` alignment swap in
/// `tokens`.
pub(super) fn mirrored(property: String, tokens: &mut [Tok]) -> String {
    let corner = match property.as_str() {
        "border-start-start-radius" => Some("border-start-end-radius"),
        "border-start-end-radius" => Some("border-start-start-radius"),
        "border-end-start-radius" => Some("border-end-end-radius"),
        "border-end-end-radius" => Some("border-end-start-radius"),
        _ => None,
    };
    if let Some(corner) = corner {
        return corner.to_owned();
    }
    if property.starts_with("justify-") || property.starts_with("place-") {
        for token in tokens {
            if let Tok::Ident(word) = token {
                match word.as_str() {
                    "left" => "right".clone_into(word),
                    "right" => "left".clone_into(word),
                    _ => {}
                }
            }
        }
        return property;
    }
    if property.contains("inline-start") {
        return property.replace("inline-start", "inline-end");
    }
    if property.contains("inline-end") {
        return property.replace("inline-end", "inline-start");
    }
    if property.split('-').any(|word| word == "inline")
        && let [start, end] = tokens
    {
        std::mem::swap(start, end);
    }
    property
}
