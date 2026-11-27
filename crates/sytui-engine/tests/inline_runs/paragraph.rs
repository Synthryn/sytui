//! A paragraph of words with code chips and links in it on the pixel route: the text after a chip
//! or a link continues on the same line while it fits, at every width.

use super::*;

/// One word of the paragraph: plain text, text inside a link box, or a chip with the text that
/// touches it.
enum Word {
    Plain(&'static str),
    Linked(&'static str),
    Chip(&'static str, &'static str),
}

/// "We’ll download Rust through `rustup`, a command line tool for managing Rust versions."
const CHIP: [Word; 12] = [
    Word::Plain("We’ll "),
    Word::Plain("download "),
    Word::Plain("Rust "),
    Word::Plain("through "),
    Word::Chip("rustup", ", "),
    Word::Plain("a "),
    Word::Plain("command "),
    Word::Plain("line "),
    Word::Plain("tool "),
    Word::Plain("for "),
    Word::Plain("managing "),
    Word::Plain("versions."),
];

/// "See the [page](…) for more options `x` and more words after it, which keep going."
const LINK: [Word; 13] = [
    Word::Plain("See "),
    Word::Plain("the "),
    Word::Linked("page "),
    Word::Plain("for "),
    Word::Plain("more "),
    Word::Plain("options "),
    Word::Chip("x", " "),
    Word::Plain("and "),
    Word::Plain("more "),
    Word::Plain("words "),
    Word::Plain("after "),
    Word::Plain("it, "),
    Word::Plain("which keep going."),
];

/// The paragraph as the markdown renderer lays it out: a plain word is a text child of the wrapped
/// row, a link is a box around its text, a word with a chip is a row of its parts. Returns the engine and the id of each word.
fn paragraph(words: &[Word], columns: u16) -> (Engine, Vec<u64>) {
    let mut ids = Vec::new();
    let engine = wide(columns, true, |row| {
        let mut next = 10;
        let mut mutations = Vec::new();
        for word in words {
            ids.push(next);
            match word {
                Word::Plain(label) => {
                    mutations.extend(sans(handle(next), row, label, "pre"));
                    next += 1;
                }
                Word::Linked(label) => {
                    let div = handle(next);
                    mutations.push(Mutation::CreateView { handle: div, parent: row });
                    mutations.push(style(div, "flex-direction", text("row")));
                    mutations.extend(sans(handle(next + 1), div, label, "pre"));
                    next += 2;
                }
                Word::Chip(chip, after) => {
                    let div = handle(next);
                    mutations.push(Mutation::CreateView { handle: div, parent: row });
                    mutations.push(style(div, "flex-direction", text("row")));
                    mutations.extend(sans(handle(next + 1), div, chip, "pre"));
                    mutations.push(style(handle(next + 1), "fontFamily", text("mono")));
                    for side in ["padding-left", "padding-right"] {
                        mutations.push(style(handle(next + 1), side, PropertyValue::Integer(1)));
                    }
                    mutations.extend(sans(handle(next + 2), div, after, "pre"));
                    next += 3;
                }
            }
        }
        mutations
    });
    (engine, ids)
}

/// The rows of the paragraph at `columns`: each word's box, in order.
fn boxes(words: &[Word], columns: u16) -> Vec<LayoutPlacement> {
    let (mut engine, ids) = paragraph(words, columns);
    let all = engine
        .layout(LayoutViewport { columns: u32::from(columns), rows: u32::from(TALL) })
        .expect("layout")
        .placements
        .to_vec();
    ids.iter()
        .map(|id| *all.iter().find(|placement| placement.id == *id).expect("word placement"))
        .collect()
}

#[test]
fn a_word_breaks_to_a_new_line_only_when_it_does_not_fit_the_rest_of_the_line() {
    for (name, words) in [("chip", &CHIP[..]), ("link", &LINK[..])] {
        for columns in [28_u16, 40, 60, 90, 150] {
            let placed = boxes(words, columns);
            for pair in placed.windows(2) {
                let (before, after) = (&pair[0], &pair[1]);
                if after.rect.y == before.rect.y {
                    continue;
                }
                let fits = right(before) + i64::from(after.rect.width) <= i64::from(columns);
                assert!(
                    !fits,
                    "{name} at {columns}: a word of {} cells broke to row {} though it fits after {}",
                    after.rect.width,
                    after.rect.y,
                    right(before),
                );
            }
        }
    }
}

#[test]
fn a_code_chip_is_its_characters_and_its_padding_with_the_punctuation_flush_against_it() {
    // The chip is a text node of its own: cell text, so no proportional slack sits inside it.
    let chip = [Run::Mono("greet.ts"), Run::Sans(": ")];
    let after = [Run::Sans("add")];
    let mut engine = rich(&[&chip, &after], 60, "pre");
    let all = placements(&mut engine);
    let at = |id: u64| *all.iter().find(|placement| placement.id == id).expect("node");
    // Word `n` is a box, then its parts: the chip word 10 with the chip 11 and the colon 12.
    let (code, colon) = (at(11), at(12));
    assert_eq!(code.rect.width, 8 + 2, "its characters and a cell of padding each side");
    assert_eq!(code.content_rect.width, 8, "the padding is outside the characters");
    assert_eq!(code.content_rect.x, code.rect.x + 1, "one cell in from the left edge");
    assert_eq!(colon.rect.x, i32::try_from(right(&code)).expect("cell"), "flush against the chip");
}
