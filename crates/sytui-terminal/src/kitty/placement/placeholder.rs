//! Kitty Unicode-placeholder placements for routes that cannot carry direct
//! placements (tmux re-renders the screen and drops cursor-anchored images).
//!
//! The image is placed once as a virtual placement (`a=p,U=1`) that names its
//! size in cells. Cells then show it: each one holds U+10EEEE, a row and a
//! column diacritic from [`KITTY_PLACEHOLDER_DIACRITICS`], and carries the image
//! id in the foreground colour (its top byte as a third diacritic) and the
//! placement id in the underline colour. Because the cells are ordinary text,
//! the multiplexer keeps them in its own screen model.

use core::fmt::Write as _;

mod touched;
pub(crate) use touched::TouchedCells;

/// Character that marks a cell as showing part of a Kitty image.
pub const KITTY_PLACEHOLDER: char = '\u{10EEEE}';

/// Combining marks that number rows and columns, in Kitty's fixed order
/// (`rowcolumn-diacritics.txt`): index `n` is the mark for row or column `n`.
pub const KITTY_PLACEHOLDER_DIACRITICS: [u32; 297] = [
    0x0305, 0x030D, 0x030E, 0x0310, 0x0312, 0x033D, 0x033E, 0x033F, 0x0346, 0x034A, 0x034B, 0x034C,
    0x0350, 0x0351, 0x0352, 0x0357, 0x035B, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369,
    0x036A, 0x036B, 0x036C, 0x036D, 0x036E, 0x036F, 0x0483, 0x0484, 0x0485, 0x0486, 0x0487, 0x0592,
    0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599, 0x059C, 0x059D, 0x059E, 0x059F, 0x05A0, 0x05A1,
    0x05A8, 0x05A9, 0x05AB, 0x05AC, 0x05AF, 0x05C4, 0x0610, 0x0611, 0x0612, 0x0613, 0x0614, 0x0615,
    0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065A, 0x065B, 0x065D, 0x065E, 0x06D6, 0x06D7, 0x06D8,
    0x06D9, 0x06DA, 0x06DB, 0x06DC, 0x06DF, 0x06E0, 0x06E1, 0x06E2, 0x06E4, 0x06E7, 0x06E8, 0x06EB,
    0x06EC, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073A, 0x073D, 0x073F, 0x0740, 0x0741, 0x0743,
    0x0745, 0x0747, 0x0749, 0x074A, 0x07EB, 0x07EC, 0x07ED, 0x07EE, 0x07EF, 0x07F0, 0x07F1, 0x07F3,
    0x0816, 0x0817, 0x0818, 0x0819, 0x081B, 0x081C, 0x081D, 0x081E, 0x081F, 0x0820, 0x0821, 0x0822,
    0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082A, 0x082B, 0x082C, 0x082D, 0x0951, 0x0953, 0x0954,
    0x0F82, 0x0F83, 0x0F86, 0x0F87, 0x135D, 0x135E, 0x135F, 0x17DD, 0x193A, 0x1A17, 0x1A75, 0x1A76,
    0x1A77, 0x1A78, 0x1A79, 0x1A7A, 0x1A7B, 0x1A7C, 0x1B6B, 0x1B6D, 0x1B6E, 0x1B6F, 0x1B70, 0x1B71,
    0x1B72, 0x1B73, 0x1CD0, 0x1CD1, 0x1CD2, 0x1CDA, 0x1CDB, 0x1CE0, 0x1DC0, 0x1DC1, 0x1DC3, 0x1DC4,
    0x1DC5, 0x1DC6, 0x1DC7, 0x1DC8, 0x1DC9, 0x1DCB, 0x1DCC, 0x1DD1, 0x1DD2, 0x1DD3, 0x1DD4, 0x1DD5,
    0x1DD6, 0x1DD7, 0x1DD8, 0x1DD9, 0x1DDA, 0x1DDB, 0x1DDC, 0x1DDD, 0x1DDE, 0x1DDF, 0x1DE0, 0x1DE1,
    0x1DE2, 0x1DE3, 0x1DE4, 0x1DE5, 0x1DE6, 0x1DFE, 0x20D0, 0x20D1, 0x20D4, 0x20D5, 0x20D6, 0x20D7,
    0x20DB, 0x20DC, 0x20E1, 0x20E7, 0x20E9, 0x20F0, 0x2CEF, 0x2CF0, 0x2CF1, 0x2DE0, 0x2DE1, 0x2DE2,
    0x2DE3, 0x2DE4, 0x2DE5, 0x2DE6, 0x2DE7, 0x2DE8, 0x2DE9, 0x2DEA, 0x2DEB, 0x2DEC, 0x2DED, 0x2DEE,
    0x2DEF, 0x2DF0, 0x2DF1, 0x2DF2, 0x2DF3, 0x2DF4, 0x2DF5, 0x2DF6, 0x2DF7, 0x2DF8, 0x2DF9, 0x2DFA,
    0x2DFB, 0x2DFC, 0x2DFD, 0x2DFE, 0x2DFF, 0xA66F, 0xA67C, 0xA67D, 0xA6F0, 0xA6F1, 0xA8E0, 0xA8E1,
    0xA8E2, 0xA8E3, 0xA8E4, 0xA8E5, 0xA8E6, 0xA8E7, 0xA8E8, 0xA8E9, 0xA8EA, 0xA8EB, 0xA8EC, 0xA8ED,
    0xA8EE, 0xA8EF, 0xA8F0, 0xA8F1, 0xAAB0, 0xAAB2, 0xAAB3, 0xAAB7, 0xAAB8, 0xAABE, 0xAABF, 0xAAC1,
    0xFE20, 0xFE21, 0xFE22, 0xFE23, 0xFE24, 0xFE25, 0xFE26, 0x10A0F, 0x10A38, 0x1D185, 0x1D186,
    0x1D187, 0x1D188, 0x1D189, 0x1D1AA, 0x1D1AB, 0x1D1AC, 0x1D1AD, 0x1D242, 0x1D243, 0x1D244,
];

/// How Kitty images reach the screen. Placeholders are for tmux, which redraws the screen itself.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum KittyPlacementMode {
    /// Cursor-anchored `a=p` placements.
    #[default]
    Direct,
    /// Virtual `U=1` placements shown through placeholder cells.
    Placeholder,
}

impl KittyPlacementMode {
    /// Whether this mode shows images through placeholder cells.
    #[must_use]
    pub const fn is_placeholder(self) -> bool {
        matches!(self, Self::Placeholder)
    }
}

/// SGR parameters selecting `id` as a colour: the 256-colour index when it
/// fits one byte, otherwise 24-bit RGB. An underline colour (58) is always 24-bit:
/// tmux 3.4 passes an indexed one on in a form Kitty does not read as the placement.
fn push_color(output: &mut String, prefix: u8, id: u32) {
    let id = id & 0x00ff_ffff;
    #[expect(
        clippy::let_underscore_must_use,
        reason = "formatting into an in-memory buffer cannot fail"
    )]
    let _ = if id < 256 && prefix != 58 {
        write!(output, "{prefix};5;{id}")
    } else {
        write!(output, "{prefix};2;{};{};{}", id >> 16, (id >> 8) & 0xff, id & 0xff)
    };
}

/// The background a placeholder cell must carry. Writing a placeholder replaces the cell, so the
/// colour that was under the image has to be written again with it.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum KittyPlaceholderBackground {
    /// The terminal's own background.
    #[default]
    Default,
    /// One of the 256 palette colours.
    Indexed(u8),
    /// A 24-bit colour.
    Rgb(u8, u8, u8),
}

/// The cells of one frame, row by row, for the placeholder cells drawn over them: each cell's
/// background, and whether it holds a visible glyph of its own.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyPlaceholderBackdrop {
    columns: u32,
    cells: Vec<KittyPlaceholderBackground>,
    glyphs: Vec<bool>,
    glyph_writes: String,
    glyph_write_ends: Vec<u32>,
}

impl KittyPlaceholderBackdrop {
    /// Take `cells` as rows of `columns` backgrounds. A trailing partial row is ignored.
    #[must_use]
    pub const fn new(columns: u32, cells: Vec<KittyPlaceholderBackground>) -> Self {
        Self {
            columns,
            cells,
            glyphs: Vec::new(),
            glyph_writes: String::new(),
            glyph_write_ends: Vec::new(),
        }
    }

    /// Mark the cells that hold a visible glyph, in the order of the backgrounds. A placeholder
    /// would replace the glyph, so those cells keep their text and show no image.
    #[must_use]
    pub fn with_glyphs(mut self, glyphs: Vec<bool>) -> Self {
        self.glyphs = glyphs;
        self
    }

    /// Give the bytes that write each glyph again: the SGR for its attributes and foreground
    /// (no reset and no background) followed by its text. `writes` holds them in cell order and
    /// `ends[n]` is where the bytes of cell `n` end. A cell with no bytes is never written again.
    #[must_use]
    pub fn with_glyph_writes(mut self, writes: String, ends: Vec<u32>) -> Self {
        self.glyph_writes = writes;
        self.glyph_write_ends = ends;
        self
    }

    fn index(&self, column: u32, row: u32) -> Option<usize> {
        if column >= self.columns {
            return None;
        }
        usize::try_from(u64::from(row) * u64::from(self.columns) + u64::from(column))
            .ok()
            .filter(|index| *index < self.cells.len())
    }

    /// The background at a zero-based cell; the terminal default outside the grid.
    #[must_use]
    pub fn at(&self, column: u32, row: u32) -> KittyPlaceholderBackground {
        self.index(column, row).and_then(|index| self.cells.get(index).copied()).unwrap_or_default()
    }

    /// Whether a zero-based cell holds a visible glyph; never outside the grid.
    #[must_use]
    pub fn has_glyph(&self, column: u32, row: u32) -> bool {
        self.index(column, row).and_then(|index| self.glyphs.get(index).copied()).unwrap_or(false)
    }

    /// The bytes that write the glyph of a zero-based cell again, when it has any.
    pub(crate) fn glyph_write(&self, column: u32, row: u32) -> Option<&str> {
        let index = self.index(column, row)?;
        let offset = |index: usize| {
            self.glyph_write_ends.get(index).and_then(|end| usize::try_from(*end).ok())
        };
        let start = index.checked_sub(1).map_or(Some(0), offset)?;
        self.glyph_writes.get(start..offset(index)?).filter(|write| !write.is_empty())
    }
}

fn push_background(output: &mut String, background: KittyPlaceholderBackground) {
    #[expect(
        clippy::let_underscore_must_use,
        reason = "formatting into an in-memory buffer cannot fail"
    )]
    let _ = match background {
        KittyPlaceholderBackground::Default => write!(output, "\x1b[49m"),
        KittyPlaceholderBackground::Indexed(index) => write!(output, "\x1b[48;5;{index}m"),
        KittyPlaceholderBackground::Rgb(red, green, blue) => {
            write!(output, "\x1b[48;2;{red};{green};{blue}m")
        }
    };
}

/// Encode one text cell again over `background`: `glyph` is its entry in the backdrop's glyph
/// writes. The pen is left in the glyph's style, so the caller resets it after the last cell.
pub(crate) fn encode_glyph_cell(
    output: &mut String,
    column: u32,
    row: u32,
    background: KittyPlaceholderBackground,
    glyph: &str,
) {
    #[expect(
        clippy::let_underscore_must_use,
        reason = "formatting into an in-memory buffer cannot fail"
    )]
    let _ = write!(output, "\x1b[{};{}H\x1b[0m", row + 1, column + 1);
    if background != KittyPlaceholderBackground::Default {
        push_background(output, background);
    }
    output.push_str(glyph);
}

/// Absolute cell rectangle shown by one virtual placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct PlaceholderRect {
    pub(crate) column: u32,
    pub(crate) row: u32,
    pub(crate) columns: u32,
    pub(crate) rows: u32,
}

impl PlaceholderRect {
    /// The rectangle a placement footprint covers.
    ///
    /// # Errors
    ///
    /// Returns a static reason when the footprint starts left of or above the screen.
    pub(crate) fn of(footprint: crate::TerminalPlacementGeometry) -> Result<Self, &'static str> {
        let origin = |value| {
            u32::try_from(value)
                .map_err(|_| "Kitty placeholder placement has no absolute terminal origin")
        };
        Ok(Self {
            column: origin(footprint.x)?,
            row: origin(footprint.y)?,
            columns: footprint.columns,
            rows: footprint.rows,
        })
    }

    const fn contains(self, column: u32, row: u32) -> bool {
        column >= self.column
            && column - self.column < self.columns
            && row >= self.row
            && row - self.row < self.rows
    }
}

/// Encode blanks over the cells of `before` that no rectangle of `after` covers.
///
/// Those cells still hold the placeholder text of a placement that left them, and the cell diff
/// does not write them again because the screen's own content there did not change. A cell with
/// a glyph never held a placeholder, so it is left alone. Rows are positioned absolutely, like
/// [`encode_placeholder_cells`]; the result is empty when no cell was left.
// shortcut: a blank is written with its background only, so a styled blank (an underlined
// space) loses its decoration until the cell diff writes it; restore from full cell styles
// when the backdrop carries them.
pub(crate) fn encode_vacated_cells(
    before: &[PlaceholderRect],
    after: &[PlaceholderRect],
    backdrop: &KittyPlaceholderBackdrop,
) -> Vec<u8> {
    let mut cells = String::new();
    let mut current = None;
    for rect in before.iter().filter(|rect| !after.contains(rect)) {
        for row in rect.row..rect.row.saturating_add(rect.rows) {
            let mut positioned = false;
            for column in rect.column..rect.column.saturating_add(rect.columns) {
                if backdrop.index(column, row).is_none()
                    || backdrop.has_glyph(column, row)
                    || after.iter().any(|shown| shown.contains(column, row))
                {
                    positioned = false;
                    continue;
                }
                if !positioned {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "formatting into an in-memory buffer cannot fail"
                    )]
                    let _ = write!(cells, "\x1b[{};{}H", row + 1, column + 1);
                    positioned = true;
                }
                let background = backdrop.at(column, row);
                if current != Some(background) {
                    push_background(&mut cells, background);
                    current = Some(background);
                }
                cells.push(' ');
            }
        }
    }
    if !cells.is_empty() {
        cells.push_str("\x1b[49m");
    }
    cells.into_bytes()
}

/// Encode the placeholder cells that show `image_id`/`placement_id` over `rect`. `origin` is the
/// column and row of the virtual placement's box that the first cell of `rect` shows. Only the
/// cells in `touched` are written: the others still hold what an earlier frame wrote.
///
/// Each run of cells is positioned absolutely, so the caller brackets the result with
/// cursor save/restore. Columns past the diacritic table carry no marks and
/// continue from the cell to their left, as Kitty specifies. Every cell is
/// written over the colour `beneath` names for it, that of the picture under this one, and
/// else over the background `backdrop` holds for it; without either the cells take the
/// terminal's own background. A cell holds one placeholder, so the background is all that shows
/// through a transparent picture. A cell whose own glyph `backdrop` records is skipped, so text
/// under an image stays readable.
///
/// # Errors
///
/// Returns a static reason when the rectangle needs a row beyond the diacritic
/// table or the placement id exceeds the 24 bits its colour can carry.
pub(crate) fn encode_placeholder_cells(
    image_id: u32,
    placement_id: u32,
    rect: PlaceholderRect,
    origin: (u32, u32),
    backdrop: Option<&KittyPlaceholderBackdrop>,
    beneath: impl Fn(u32, u32) -> Option<KittyPlaceholderBackground>,
    touched: &TouchedCells,
) -> Result<Vec<u8>, &'static str> {
    let table = &KITTY_PLACEHOLDER_DIACRITICS;
    let last_row = origin.1.checked_add(rect.rows);
    if last_row.and_then(|rows| usize::try_from(rows).ok()).is_none_or(|rows| rows > table.len()) {
        return Err("Kitty placeholder placement has more rows than the diacritic table");
    }
    if placement_id > 0x00ff_ffff {
        return Err("Kitty placement id does not fit a placeholder underline colour");
    }
    let mut cells = String::new();
    let mut sgr = String::from("\x1b[");
    push_color(&mut sgr, 38, image_id);
    sgr.push(';');
    push_color(&mut sgr, 58, placement_id);
    sgr.push('m');
    cells.push_str(&sgr);
    let high_byte = image_id >> 24;
    let high = (high_byte != 0)
        .then(|| usize::try_from(high_byte).ok().and_then(|index| table.get(index)))
        .flatten()
        .and_then(|mark| char::from_u32(*mark));
    // The background in force when these cells are written is unknown, so the first one states it.
    let mut current = None;
    for row in 0..rect.rows {
        let mut positioned = false;
        let row_mark = usize::try_from(origin.1 + row)
            .ok()
            .and_then(|index| table.get(index))
            .and_then(|mark| char::from_u32(*mark));
        for column in 0..rect.columns {
            let at = (rect.column + column, rect.row + row);
            if !touched.contains(at.0, at.1)
                || backdrop.is_some_and(|backdrop| backdrop.has_glyph(at.0, at.1))
            {
                positioned = false;
                continue;
            }
            if !positioned {
                // shortcut: a cell past the diacritic table that follows a skipped glyph has no
                // left neighbour to continue from; number wide columns explicitly if screens
                // wider than the table need text over images.
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "formatting into an in-memory buffer cannot fail"
                )]
                let _ = write!(cells, "\x1b[{};{}H", rect.row + 1 + row, rect.column + 1 + column);
                positioned = true;
            }
            let background = beneath(at.0, at.1).unwrap_or_else(|| {
                backdrop
                    .map_or(KittyPlaceholderBackground::Default, |backdrop| backdrop.at(at.0, at.1))
            });
            if current != Some(background) {
                push_background(&mut cells, background);
                current = Some(background);
            }
            cells.push(KITTY_PLACEHOLDER);
            let column_mark = usize::try_from(origin.0.saturating_add(column))
                .ok()
                .and_then(|index| table.get(index))
                .and_then(|mark| char::from_u32(*mark));
            if let Some(column_mark) = column_mark {
                cells.extend(row_mark);
                cells.push(column_mark);
                cells.extend(high);
            }
        }
    }
    if current.is_none() {
        return Ok(Vec::new());
    }
    cells.push_str("\x1b[39;49;59m");
    Ok(cells.into_bytes())
}

#[cfg(test)]
mod tests;
