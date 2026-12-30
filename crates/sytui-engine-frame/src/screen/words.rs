//! The words of pictures of text, put into the cells under them for the terminal's own tools.

use std::sync::Arc;

use super::{CellRole, ScreenBuffer, ScreenCell, ScreenGlyph};
use crate::render::{
    CellBackground, WORD_CELLS, WORD_CODEPOINTS, cell_background, hidden_word, is_concealed,
};
use crate::{CompositeFrame, TextStyle};

/// Cells of one row that a word covers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct WordCells {
    /// The row of the word.
    pub row: usize,
    /// Its first column.
    pub column: usize,
    /// Its columns.
    pub width: usize,
    /// The colour behind it, where the cells have one of their own.
    pub background: Option<[u8; 3]>,
}

/// A word, or as much of it as one block of the terminal can hold.
struct Word {
    cells: WordCells,
    style: TextStyle,
    text: String,
}

impl CompositeFrame {
    /// Whether the cells sent for both frames are known to be the same without comparing them.
    pub(crate) fn sends_the_cells_of(&self, other: &Self) -> bool {
        self.screen().shares_storage_with(other.screen())
            && self.words.is_none()
            && other.words.is_none()
    }

    /// Puts each word that a picture draws into the cells under it, in the colour `ink` gives for
    /// them. Where it gives none the cells stay blank.
    pub fn hide_words(&mut self, ink: impl FnMut(WordCells) -> Option<[u8; 3]>) {
        self.words = self.screen.with_words(ink);
    }

    /// Keep the cursor where it is but do not show it: a picture draws the caret.
    pub fn hide_cursor(&mut self) {
        if let Some(cursor) = self.cursor.take() {
            self.screen.unmark_cursor(cursor.row());
            self.cursor = Some(cursor.hidden());
        }
    }

    pub(crate) fn with_words(&self) -> Option<Self> {
        let screen = self.words.clone()?;
        let mut shown = self.clone();
        shown.screen = screen;
        Some(shown)
    }
}

/// Whether a terminal may draw `text` as an emoji, which the colour of the text does not hide.
fn brings_its_own_colours(text: &str) -> bool {
    text.chars().any(|character| {
        matches!(
            character,
            '\u{20e3}' | '\u{2300}'..='\u{23ff}' | '\u{2600}'..='\u{27bf}'
                | '\u{2b00}'..='\u{2bff}' | '\u{fe0f}' | '\u{1f000}'..='\u{1faff}'
        )
    })
}

impl ScreenBuffer {
    /// Take the cursor marker off the cells of `row`.
    fn unmark_cursor(&mut self, row: usize) {
        let start = row.saturating_mul(self.columns);
        for cell in self.storage.cells.iter_mut().skip(start).take(self.columns) {
            cell.cursor = false;
        }
    }

    /// The screen with each word as one glyph: a terminal blanks all of a block when one of its
    /// cells is overwritten, as it does with a wide character, so a change rewrites whole words.
    fn with_words(&self, mut ink: impl FnMut(WordCells) -> Option<[u8; 3]>) -> Option<Self> {
        let mut shown = None;
        for row in 0..self.rows {
            for word in self.concealed_words(row) {
                if let Some(ink) = ink(word.cells) {
                    shown.get_or_insert_with(|| self.clone()).put_word(&word, ink);
                }
            }
        }
        shown
    }

    /// The words of `row` that a picture draws. A blank between two of them stays a blank.
    fn concealed_words(&self, row: usize) -> Vec<Word> {
        let mut words: Vec<Word> = Vec::new();
        let mut open = false;
        let mut column = 0;
        while column < self.columns {
            let start = column;
            column += 1;
            let Some((cell, glyph)) = self.concealed_glyph(row, start) else {
                open = false;
                continue;
            };
            column = start + glyph.width.max(1);
            let letters = glyph.text.chars().count();
            if glyph.width > WORD_CELLS || letters > WORD_CODEPOINTS {
                open = false;
                continue;
            }
            if let Some(word) = words.last_mut().filter(|word| {
                open && word.style == cell.style
                    && word.cells.width + glyph.width <= WORD_CELLS
                    && word.text.chars().count() + letters <= WORD_CODEPOINTS
            }) {
                word.cells.width += glyph.width;
                word.text.push_str(&glyph.text);
            } else {
                let background = match cell_background(cell.style) {
                    CellBackground::Rgb(red, green, blue) => Some([red, green, blue]),
                    CellBackground::Default | CellBackground::Indexed(_) => None,
                };
                words.push(Word {
                    cells: WordCells { row, column: start, width: glyph.width, background },
                    style: cell.style,
                    text: glyph.text.to_string(),
                });
            }
            open = !glyph.text.ends_with(char::is_whitespace);
        }
        words
    }

    fn concealed_glyph(&self, row: usize, column: usize) -> Option<(ScreenCell, &ScreenGlyph)> {
        let cell = self.cell(row, column)?;
        let glyph = self.glyph(cell.glyph?)?;
        (cell.role == CellRole::Head
            && is_concealed(cell.style)
            && !cell.selected
            && !cell.cursor
            && !glyph.text.trim().is_empty()
            && !brings_its_own_colours(&glyph.text))
        .then_some((cell, glyph))
    }

    /// Keeps `glyph` for cells of a screen that is only written out.
    pub(super) fn hold(&mut self, glyph: ScreenGlyph) {
        if self.storage.glyph_indexes.contains_key(&glyph.id) {
            return;
        }
        self.glyph_bytes = self.glyph_bytes.saturating_add(glyph.text.len());
        let index = self.storage.glyphs.len();
        self.storage.glyph_indexes.insert(glyph.id, index);
        self.storage.glyphs.push(Some(glyph));
    }

    fn put_word(&mut self, word: &Word, ink: [u8; 3]) {
        let WordCells { row, column, width, .. } = word.cells;
        let first = row * self.columns + column;
        let head = self.storage.cells[first];
        let Some(glyph) = head.glyph.and_then(|id| self.glyph(id)) else { return };
        let style = hidden_word(word.style, ink);
        // Two words that begin with the same letters are not the same glyph.
        let id = glyph.id.restyled(style).showing(&format!("{width}{}", word.text));
        let glyph = ScreenGlyph { id, text: Arc::from(&*word.text), width, style, ..glyph.clone() };
        self.hold(glyph);
        for (offset, cell) in self.storage.cells[first..first + width].iter_mut().enumerate() {
            let role = if offset == 0 {
                CellRole::Head
            } else {
                CellRole::Continuation { head_column: column }
            };
            *cell = ScreenCell { glyph: Some(id), style, role, ..*cell };
        }
    }
}
