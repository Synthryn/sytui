//! Breaks inline content into lines and seats every piece of a line on its cells.

use std::borrow::Cow;
use std::rc::Rc;

use sytui_engine_core::SaturatingFrom;

use super::super::style::LayoutTextWrap;
use super::super::text_flow::{self, WORD_BREAK_AFTER, chunk_ends, ellipsize, fewest_columns};
use super::super::units::LayoutUnits;
use super::LayoutTextAlign;
use super::content::{InlineContent, Item, Token};
use crate::default_unicode_profile;

/// A hair of slack that keeps an exact fit from breaking or taking a whole extra cell.
const HAIR: f32 = 1e-3;

/// One piece of a line, from left to right: a token, with the text it shows and where it starts.
#[derive(Clone, Debug)]
pub(super) struct Piece {
    pub(super) token: Token,
    /// The text shown in place of the token's own when the line was cut. An element's edge past
    /// the cut shows nothing.
    pub(super) cut: Option<Rc<str>>,
    /// Exact start, in cells from the content's left edge.
    pub(super) start: f32,
    /// See [`super::InlineFragment::turned`].
    pub(super) turned: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct Line {
    pub(super) pieces: Vec<Piece>,
    /// Exact end of its last piece.
    pub(super) end: f32,
    /// Where the ellipsis of the block itself starts: no text is there to show the one of a line
    /// of boxes.
    pub(super) mark: Option<f32>,
    /// Whole columns its pieces cover, wherever `text-align` moved them.
    pub(super) columns: u32,
    /// Rows above and below the bottom of the row its text sits on.
    pub(crate) above: u32,
    pub(crate) below: u32,
}

impl Line {
    pub(super) const fn height(&self) -> u32 {
        self.above + self.below
    }
}

/// Whole columns a line that ends at `end` covers.
fn columns_to(end: f32) -> u32 {
    u32::saturating_from(f64::from(end - HAIR).ceil().max(0.0))
}

/// The line being filled.
#[derive(Default)]
struct Open {
    tokens: Vec<Token>,
    at: f32,
}

/// Breaks the content for one width.
struct Breaker<'a> {
    content: &'a InlineContent,
    columns: usize,
    room: f32,
    lines: Vec<Vec<Token>>,
    line: Open,
}

impl InlineContent {
    /// The columns and rows the lines take when `columns` are available; none takes the fewest
    /// columns that cut no word its author does not let be cut.
    ///
    /// A box on a line counts with the width its content asks for in that room, whatever width it
    /// has now.
    pub(crate) fn measure(&self, columns: usize) -> (u32, u32) {
        let columns = if columns == 0 { self.fewest_columns(true) } else { columns };
        let lines = self.lines(columns);
        let room = u32::saturating_from(columns);
        let wanted = |line: &Line| {
            line.pieces.iter().fold(line.columns, |width, piece| match piece.token {
                Token::Atom(item) => {
                    let atom = self.items[item].atom.unwrap_or_default();
                    (width + atom.most.min(atom.least.max(room))).saturating_sub(atom.size.width)
                }
                _ => width,
            })
        };
        let mut width = lines.iter().map(wanted).max().unwrap_or(0);
        if width > room && self.items.iter().any(|item| item.atom.is_some()) {
            width = width.min(room.max(u32::saturating_from(self.fewest_columns(true))));
        }
        (width, lines.iter().map(Line::height).sum())
    }

    /// The lines at `columns`, clamped, cut and aligned as the block asks.
    pub(crate) fn lines(&self, columns: usize) -> Rc<[Line]> {
        if let Some((_, lines)) = self.laid.borrow().iter().find(|(at, _)| *at == columns) {
            return Rc::clone(lines);
        }
        let mut broken = self.broken(columns);
        if self.flow.policy.wrap == LayoutTextWrap::Balance {
            broken = fewest_columns(self.fewest_columns(false), columns, broken, |narrower| {
                self.broken(narrower)
            });
        }
        let clamp = self.flow.policy.line_clamp.and_then(|rows| usize::try_from(rows).ok());
        let hidden = clamp.is_some_and(|rows| broken.len() > rows);
        if let Some(rows) = clamp {
            broken.truncate(rows);
        }
        let last = broken.len().saturating_sub(1);
        let lines: Rc<[Line]> = broken
            .into_iter()
            .enumerate()
            .map(|(index, tokens)| {
                let mut line = self.seated(&tokens);
                let marked = self.flow.policy.truncate || (clamp.is_some() && index == last);
                if marked && ((hidden && index == last) || line.columns as usize > columns) {
                    self.cut(&mut line, columns);
                }
                if let Some(bidi) = &self.bidi {
                    line = self.left_to_right(bidi, &line);
                } else if let Some(turned) =
                    self.mixed.as_ref().and_then(|mixed| self.reordered(mixed, &line))
                {
                    line = turned;
                }
                line.columns = columns_to(line.end);
                self.align(&mut line, columns);
                line
            })
            .collect();
        let mut laid = self.laid.borrow_mut();
        // A solve asks for the narrowest, the widest and the final width.
        if laid.len() == 3 {
            laid.remove(0);
        }
        laid.push((columns, Rc::clone(&lines)));
        lines
    }

    /// The width of the widest piece no line can end inside, with the boxes as wide as they are or
    /// as `narrow` as their content gets.
    fn fewest_columns(&self, narrow: bool) -> usize {
        let cell = self.cell_width();
        let mut widest = cell;
        for word in &self.words {
            let mut at = 0.0;
            for token in self.trimmed(&self.tokens[word.tokens.clone()]) {
                match token {
                    Token::Text { item, .. }
                        if self.items[item].shrinks() && self.wraps_lines() =>
                    {
                        widest = widest.max(at + cell);
                        at = 0.0;
                    }
                    Token::Atom(item) if narrow => {
                        let atom = self.items[item].atom.unwrap_or_default();
                        at = self.after(at, token) - f32::saturating_from(atom.size.width)
                            + f32::saturating_from(atom.least);
                    }
                    _ => at = self.after(at, token),
                }
            }
            widest = widest.max(at);
        }
        usize::saturating_from(f64::from(widest - HAIR).ceil())
    }

    /// The tokens of each line when a line holds `columns`.
    fn broken(&self, columns: usize) -> Vec<Vec<Token>> {
        let mut breaker = Breaker {
            content: self,
            columns,
            room: f32::saturating_from(columns) + self.hair(),
            lines: Vec::new(),
            line: Open::default(),
        };
        for word in &self.words {
            breaker.word(&self.tokens[word.tokens.clone()]);
            if word.ends_line {
                breaker.end_line(false);
            }
        }
        // What is left without a width, such as a line break at the very end, opens no line.
        if breaker.line.at > 0.0 || breaker.lines.is_empty() {
            breaker.end_line(false);
        } else if let Some(last) = breaker.lines.last_mut() {
            last.append(&mut breaker.line.tokens);
        }
        breaker.lines
    }

    pub(super) fn text_of(&self, token: Token) -> &str {
        match token {
            Token::Text { start, end, .. } => &self.text[start..end],
            _ => "",
        }
    }

    /// `tokens` without the spaces they end in.
    fn trimmed(&self, tokens: &[Token]) -> Vec<Token> {
        let mut kept = tokens.to_vec();
        self.trim(&mut kept, |_| true);
        kept
    }

    /// Take the spaces off the end of a line, as far as `goes` allows for the text they are in.
    fn trim(&self, tokens: &mut Vec<Token>, goes: impl Fn(&Item) -> bool) {
        for index in (0..tokens.len()).rev() {
            match tokens[index] {
                Token::Open(_) | Token::Close(_) => {}
                Token::Atom(_) => return,
                Token::Text { item, start, end } => {
                    if !goes(&self.items[item]) {
                        return;
                    }
                    let kept = self.text[start..end].trim_end_matches(' ').len();
                    if kept > 0 {
                        tokens[index] = Token::Text { item, start, end: start + kept };
                        return;
                    }
                    tokens.remove(index);
                }
            }
        }
    }

    /// The units a cell is wide.
    pub(super) fn cell_width(&self) -> f32 {
        f32::saturating_from(self.units.columns)
    }

    const fn hair(&self) -> f32 {
        if self.units.is_cell() { HAIR } else { LayoutUnits::SLACK }
    }

    /// How many units a column of `item` is wide in what [`text_flow`] counts its widths in:
    /// shaped text is measured in units already.
    const fn column_units(&self, item: &Item) -> usize {
        if item.measure.is_some() { 1 } else { item.size as usize * self.units.columns as usize }
    }

    /// `text`, which starts at `at`, with blanks for its tabs.
    pub(super) fn without_tabs<'t>(&self, text: &'t str, at: f32) -> Cow<'t, str> {
        without_tabs(text, at / self.cell_width())
    }

    /// Where `token` starts when the tokens before it end at `at`. On the cell grid, text the
    /// terminal draws in cells and any box start on a whole cell.
    pub(super) fn before(&self, at: f32, token: Token) -> f32 {
        let whole = match token {
            Token::Open(item) => self.items[item].edge.0 > 0,
            Token::Close(_) => false,
            Token::Atom(_) => true,
            Token::Text { item, .. } => self.items[item].measure.is_none(),
        };
        if whole && self.units.is_cell() { (at - HAIR).ceil() } else { at }
    }

    pub(super) fn width_at(&self, at: f32, token: Token, text: &str) -> f32 {
        let signed = |cells: i32| {
            if cells < 0 {
                -f32::saturating_from(cells.unsigned_abs())
            } else {
                f32::saturating_from(cells.unsigned_abs())
            }
        };
        let cells = |cells: u32| f32::saturating_from(cells);
        match token {
            Token::Open(item) => signed(self.items[item].margin.0) + cells(self.items[item].edge.0),
            Token::Close(item) => {
                cells(self.items[item].edge.1) + signed(self.items[item].margin.1)
            }
            Token::Atom(item) => {
                let Item { atom, margin, .. } = &self.items[item];
                cells(atom.unwrap_or_default().size.width) + signed(margin.0) + signed(margin.1)
            }
            Token::Text { item, .. } => {
                let item = &self.items[item];
                if let Some(measure) = &item.measure {
                    return measure.0.advance(text);
                }
                let columns = text_flow::cells(&self.without_tabs(text, at));
                cells(item.size) * f32::saturating_from(columns) * self.cell_width()
            }
        }
    }

    /// Where the line is after `token`, which its last token left at `at`.
    fn after(&self, at: f32, token: Token) -> f32 {
        let token = self.physical(token);
        let start = self.before(at, token);
        start + self.width_at(start, token, self.text_of(token))
    }

    /// The pieces of one line, each text whole, with where they start.
    fn seated(&self, tokens: &[Token]) -> Line {
        let mut whole: Vec<Token> = Vec::with_capacity(tokens.len());
        for &token in tokens {
            match (token, whole.last_mut()) {
                (
                    Token::Text { item, end, .. },
                    Some(Token::Text { item: held, end: held_end, .. }),
                ) if *held == item => *held_end = end,
                _ => whole.push(token),
            }
        }
        let mut line =
            Line { pieces: Vec::new(), end: 0.0, mark: None, columns: 0, above: 0, below: 0 };
        for token in whole {
            let drawn = self.physical(token);
            let start = self.before(line.end, drawn);
            line.end = start + self.width_at(start, drawn, self.text_of(token));
            line.pieces.push(Piece { token, cut: None, start, turned: false });
        }
        self.set_height(&mut line);
        line.columns = columns_to(line.end);
        line
    }

    fn set_height(&self, line: &mut Line) {
        let row = self.units.rows;
        (line.above, line.below) =
            line.pieces.iter().fold((row, 0), |(above, below), piece| match piece.token {
                Token::Text { item, .. } => (above.max(self.items[item].size * row), below),
                Token::Atom(item) => {
                    let atom = self.items[item].atom.unwrap_or_default();
                    (above.max(atom.rows_above()), below.max(atom.rows_below()))
                }
                Token::Open(_) | Token::Close(_) => (above, below),
            });
    }

    /// The ellipsis of a cut line.
    pub(super) const fn marker(&self) -> &'static str {
        if self.flow.ascii { "..." } else { "\u{2026}" }
    }

    pub(super) fn marker_cells(&self) -> f32 {
        f32::saturating_from(text_flow::cells(self.marker())) * self.cell_width()
    }

    /// End the line with an ellipsis inside `columns`: in the last text, or after the last box,
    /// that leaves room for it.
    fn cut(&self, line: &mut Line, columns: usize) {
        let marker = self.marker();
        let room = f32::saturating_from(columns) + self.hair();
        for index in (0..line.pieces.len()).rev() {
            let (token, start) = (line.pieces[index].token, line.pieces[index].start);
            let Token::Text { item, .. } = token else {
                if matches!(token, Token::Atom(_)) && self.mark_after(line, index, room) {
                    return;
                }
                continue;
            };
            let left = room - start;
            // The marker follows a letter, unless there is no text before it to follow.
            let first =
                !line.pieces[..index].iter().any(|piece| matches!(piece.token, Token::Text { .. }));
            let needed =
                self.width_at(start, token, marker) + if first { 0.0 } else { self.cell_width() };
            if left < needed {
                continue;
            }
            let item = &self.items[item];
            let columns = usize::saturating_from(f64::from(left).floor()) / self.column_units(item);
            let shown =
                ellipsize(self.text_of(token), columns, marker, true, item.measure.as_ref());
            line.end = start + self.width_at(start, token, &shown);
            line.pieces[index].cut = Some(shown.into());
            self.drop_from(line, index + 1);
            return;
        }
    }

    /// Drop the pieces from `index` on. The elements there still open and close, without a width.
    fn drop_from(&self, line: &mut Line, index: usize) {
        let hidden = line.pieces.split_off(index);
        let edges = hidden
            .into_iter()
            .filter(|piece| matches!(piece.token, Token::Open(_) | Token::Close(_)))
            .map(|piece| Piece { cut: Some("".into()), start: line.end, ..piece });
        line.pieces.extend(edges);
        self.set_height(line);
    }

    /// End the line with an ellipsis after the box at `index`, unless it does not fit in `room`.
    /// The text that comes next shows it, else the last one before, else the block.
    fn mark_after(&self, line: &mut Line, index: usize, room: f32) -> bool {
        let boxed = line.pieces[index].token;
        let at = line.pieces[index].start;
        let at = at + self.width_at(at, boxed, "");
        let place = self.tokens.iter().position(|token| *token == boxed).unwrap_or(0);
        let text = |token: &&Token| matches!(token, Token::Text { .. });
        let (before, after) = self.tokens.split_at(place);
        let Some(&Token::Text { item, start, .. }) =
            after.iter().find(text).or_else(|| before.iter().rev().find(text))
        else {
            let end = at + self.marker_cells();
            if end > room {
                return false;
            }
            line.end = end;
            line.mark = Some(at);
            self.drop_from(line, index + 1);
            return true;
        };
        let token = Token::Text { item, start, end: start };
        let start = self.before(at, token);
        let end = start + self.width_at(start, token, self.marker());
        if end > room {
            return false;
        }
        line.end = end;
        self.drop_from(line, index + 1);
        let shown = |token, cut: &str| Piece { token, cut: Some(cut.into()), start, turned: false };
        let marked = [
            shown(Token::Open(item), ""),
            shown(token, self.marker()),
            shown(Token::Close(item), ""),
        ];
        line.pieces.splice((index + 1)..=index, marked);
        self.set_height(line);
        true
    }

    /// Move the line right by its share of the free room: exactly where shaped text allows it,
    /// to the cell before it where the line holds anything that sits on whole cells.
    fn align(&self, line: &mut Line, columns: usize) {
        let free = f32::saturating_from(columns) - line.end;
        // A right-to-left line that does not fit runs out of the block on the left.
        let runs_out = free < 0.0 && self.bidi.is_some();
        let share = match self.flow.align {
            _ if runs_out => free,
            LayoutTextAlign::Start => return,
            LayoutTextAlign::Center => free / 2.0,
            LayoutTextAlign::End => free,
        };
        // An unbounded width has no edge to align to.
        let widest = crate::MAX_LINE_COLUMNS.saturating_mul(self.units.columns as usize);
        if (free <= 0.0 && !runs_out) || columns >= widest {
            return;
        }
        let shaped = line.pieces.iter().all(|piece| match piece.token {
            Token::Text { item, .. } => self.items[item].measure.is_some(),
            Token::Open(item) | Token::Close(item) => self.items[item].edge == (0, 0),
            Token::Atom(_) => false,
        });
        let exact = shaped || !self.units.is_cell();
        let by = if exact { share } else { (share + HAIR).floor() };
        line.end += by;
        line.mark = line.mark.map(|at| at + by);
        for piece in &mut line.pieces {
            piece.start += by;
        }
    }
}

/// `text`, which starts `at` cells into its line, with blanks up to the next stop for each tab.
fn without_tabs(text: &str, at: f32) -> Cow<'_, str> {
    if !text.contains('\t') {
        return Cow::Borrowed(text);
    }
    let stop = default_unicode_profile().tab_size.max(1);
    let start = usize::saturating_from(f64::from(at).max(0.0));
    let mut shown = String::with_capacity(text.len() + stop);
    let mut column = start;
    for (index, piece) in text.split('\t').enumerate() {
        if index > 0 {
            let blanks = stop - column % stop;
            shown.extend(std::iter::repeat_n(' ', blanks));
            column += blanks;
        }
        shown.push_str(piece);
        column += text_flow::cells(piece);
    }
    Cow::Owned(shown)
}

impl Breaker<'_> {
    fn end_line(&mut self, wrapped: bool) {
        let mut tokens = std::mem::take(&mut self.line).tokens;
        self.content.trim(&mut tokens, |item| wrapped || item.collapses());
        self.lines.push(tokens);
    }

    fn push(&mut self, token: Token) {
        self.line.at = self.content.after(self.line.at, token);
        self.line.tokens.push(token);
    }

    /// Whether anything that takes room is on the line.
    fn has_content(&self) -> bool {
        self.line.tokens.iter().any(|token| matches!(token, Token::Text { .. } | Token::Atom(_)))
    }

    fn end_of(&self, tokens: &[Token]) -> f32 {
        let trimmed = self.content.trimmed(tokens);
        trimmed.into_iter().fold(self.line.at, |at, token| self.content.after(at, token))
    }

    /// Put a word on the line, or on the next one when only that has the room. A word no line
    /// holds is cut where its text may be, and overflows elsewhere.
    fn word(&mut self, tokens: &[Token]) {
        if self.content.wraps_lines() && self.end_of(tokens) > self.room {
            if self.has_content() {
                self.end_line(true);
            }
            if self.end_of(tokens) > self.room {
                for &token in tokens {
                    self.cut(token);
                }
                return;
            }
        }
        for &token in tokens {
            self.push(token);
        }
    }

    /// Put one token of a word wider than a line on as many lines as it needs.
    fn cut(&mut self, token: Token) {
        let content = self.content;
        let Token::Text { item: index, start, end } = token else {
            self.push(token);
            return;
        };
        let item = &content.items[index];
        let text = &content.text[start..end];
        let shown = text.trim_end_matches(' ');
        let from = content.before(self.line.at, token);
        let fits = |at: f32| at + content.width_at(at, token, shown) <= self.room;
        if !item.cuts() || shown.is_empty() || fits(from) {
            self.push(token);
            return;
        }
        let scale = content.column_units(item);
        let left = usize::saturating_from(f64::from(self.room - from).floor().max(0.0)) / scale;
        // A line that has something on it leaves the first letter to the next one.
        let first = if self.has_content() { left } else { left.max(1) };
        let columns = self.columns / scale;
        let mut at = start;
        for cut in chunk_ends(shown, first, columns, &WORD_BREAK_AFTER, item.measure.as_ref()) {
            if at > start || cut == 0 {
                self.end_line(true);
            }
            if cut > 0 {
                self.push(Token::Text { item: index, start: at, end: start + cut });
                at = start + cut;
            }
        }
        if at < end {
            self.push(Token::Text { item: index, start: at, end });
        }
    }
}
