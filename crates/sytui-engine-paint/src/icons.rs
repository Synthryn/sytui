//! Bundled icons: stroked Lucide artwork for pixels and one plain character each for cells.
//!
//! Every icon is drawn on a 24x24 logical grid with a two-unit round stroke; its color is the
//! owning node's foreground (currentColor).
mod art;

use crate::paint::{Path, PathCap, PathJoin, PathStroke};
use crate::{PaintColor, PaintRect};

/// Fixed-point ticks per logical unit.
const UNIT: i32 = 256;
/// Stroke width in grid units.
const STROKE: i32 = 2;

/// Name, cell character and ASCII character. The cell characters are in WGL4 or older, which the
/// console fonts of every platform cover, except those of `search` and `copy`: WGL4 has no sign for
/// them, so some fonts leave these two to the terminal's fallback font. None is private use or an
/// emoji, and each stands for one icon.
const GLYPHS: &[(&str, &str, &str)] = &[
    ("check", "√", "y"),
    ("close", "×", "x"),
    ("plus", "+", "+"),
    ("minus", "−", "-"),
    ("chevron-up", "▲", "^"),
    ("chevron-down", "▼", "v"),
    ("chevron-left", "‹", "<"),
    ("chevron-right", "›", ">"),
    ("arrow-up", "↑", "^"),
    ("arrow-down", "↓", "v"),
    ("arrow-left", "←", "<"),
    ("arrow-right", "→", ">"),
    ("search", "⌕", "/"),
    ("menu", "≡", "="),
    ("info", "i", "i"),
    ("warning", "‼", "!"),
    ("error", "●", "#"),
    ("star", "*", "*"),
    ("heart", "♥", "h"),
    ("folder", "■", "d"),
    ("file", "□", "f"),
    ("copy", "❐", "c"),
    ("trash", "Ø", "t"),
    ("settings", "☼", "%"),
    ("play", "►", ">"),
    ("pause", "║", "|"),
    ("user", "☻", "u"),
];

/// Names of the bundled icons.
pub fn names() -> impl Iterator<Item = &'static str> {
    art::ART.iter().map(|(name, _)| *name)
}

/// Whether `name` is a bundled icon. Unknown names have no vector artwork.
#[must_use]
pub fn is_known(name: &str) -> bool {
    art::ART.iter().any(|(known, _)| *known == name)
}

/// The character cells draw for a bundled icon; `ascii` picks the ASCII one.
#[must_use]
pub fn glyph(name: &str, ascii: bool) -> Option<&'static str> {
    GLYPHS
        .iter()
        .find(|(known, ..)| *known == name)
        .map(|(_, unicode, plain)| if ascii { *plain } else { *unicode })
}

/// Build one stroked icon in 24-unit grid coordinates (24.8 fixed point).
#[must_use]
pub fn path(name: &str, bounds: PaintRect, color: PaintColor) -> Option<Path> {
    let (_, commands) = art::ART.iter().find(|(known, _)| *known == name)?;
    let mut path = Path::new(bounds, commands.to_vec());
    path.stroke = Some(PathStroke {
        color,
        width: STROKE * UNIT,
        cap: PathCap::Round,
        join: PathJoin::Round,
        miter_limit: 4 * UNIT,
    });
    Some(path)
}

#[cfg(test)]
mod tests {
    use super::{glyph, names};
    use std::collections::BTreeSet;

    #[test]
    fn every_bundled_icon_has_a_one_character_cell_form() {
        for name in names() {
            let unicode = glyph(name, false).unwrap_or_default();
            let ascii = glyph(name, true).unwrap_or_default();
            assert_eq!(unicode.chars().count(), 1, "{name}");
            assert!(!unicode.chars().any(|c| ('\u{e000}'..='\u{f8ff}').contains(&c)), "{name}");
            assert!(ascii.len() == 1 && ascii.is_ascii(), "{name}");
        }
    }

    #[test]
    fn no_two_icons_share_a_cell_sign() {
        let mut seen = BTreeSet::new();
        for name in names() {
            assert!(seen.insert(glyph(name, false)), "{name} looks like another icon");
        }
    }
}
