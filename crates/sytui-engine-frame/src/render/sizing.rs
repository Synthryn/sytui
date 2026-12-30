//! Text in blocks of Kitty's text sizing: at twice the size, and as words hidden under pictures.

/// Cells one block of text sizing can be wide.
pub(crate) const WORD_CELLS: usize = 7;
/// Codepoints of a block that Kitty keeps; it drops the rest without a word.
pub(crate) const WORD_CODEPOINTS: usize = 24;
/// Greatest denominator of a font size.
const FINEST: usize = 15;

/// Writes `text` into exactly `cells` cells, in letters small enough to fit: a picture has the
/// letters where its own font puts them, and the terminal's do not fit in the same cells.
pub(super) fn push_hidden_word(output: &mut String, text: &str, cells: usize) {
    let profile = sytui_engine_text::default_unicode_profile();
    let natural: usize = sytui_engine_text::segment_utf8(text.as_bytes(), profile)
        .clusters()
        .iter()
        .map(|cluster| cluster.width)
        .sum();
    output.push_str("\x1b]66;w=");
    output.push_str(&cells.to_string());
    if natural > cells {
        let (size, of) =
            if natural <= FINEST { (cells, natural) } else { (cells * FINEST / natural, FINEST) };
        for part in [":n=", &size.max(1).to_string(), ":d=", &of.to_string()] {
            output.push_str(part);
        }
    }
    for part in [";", text, "\x1b\\"] {
        output.push_str(part);
    }
}

/// Kitty text sizing with the width of every cluster stated, so the terminal does not have to
/// agree with this library about how wide an emoji or a joined script is. `w=` is at most 7.
pub(super) fn push_sized_text(output: &mut String, text: &str) {
    let profile = sytui_engine_text::default_unicode_profile();
    for cluster in sytui_engine_text::segment_utf8(text.as_bytes(), profile).clusters() {
        let width = cluster.width.clamp(1, 7);
        for part in ["\x1b]66;s=2:w=", &width.to_string(), ";", &cluster.text, "\x1b\\"] {
            output.push_str(part);
        }
    }
}
