//! The order a line that holds right-to-left text shows its pieces in, from left to right.
//!
//! Lines are broken and cut in the order of their text. A right-to-left block then shows what
//! comes first on the right, and keeps words of a left-to-right language in their own order. A
//! left-to-right block does the reverse where its text is shaped; in cells the terminal does.

use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::rc::Rc;

use unicode_bidi::{BidiClass, BidiInfo, Level, bidi_class};

use super::super::model::LayoutNode;
use super::super::style::{LayoutDisplay, LayoutText, LayoutTextPolicy, LayoutWhiteSpace};
use super::super::units::LayoutUnits;
use super::content::{Atom, InlineContent, OBJECT, Token};
use super::lines::{Line, Piece};
use super::{InlineFragment, LayoutInlineFlow, LayoutTextAlign};
use crate::{default_unicode_profile, segment_utf8};

/// The bidirectional levels of the text of a right-to-left block.
#[derive(Debug)]
pub(super) struct Bidi {
    /// The level of each byte of the text.
    levels: Vec<Level>,
    /// The text as a row of the terminal has it, with left-to-right letters for what the terminal
    /// does not turn with the words around it.
    row: String,
    /// The text of each left-to-right element, which the text around it does not reorder.
    isolates: Vec<(Range<usize>, usize)>,
    /// Where each atomic box is in the text.
    objects: HashMap<usize, usize>,
}

/// Where a stretch of a line goes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Order {
    /// Left of what comes before it.
    Leftward,
    /// With its neighbours of the same kind, in the order of the text: left-to-right words.
    Rightward,
    /// The same for right-to-left letters in cells, with the numbers and blanks between them:
    /// a terminal that shows them from the right orders all of these itself.
    Terminal,
    /// The same for the content of a left-to-right element.
    Isolate(usize),
}

/// A piece of text, a box or an empty element, with the text it shows in place of its own.
struct Unit {
    token: Token,
    cut: Option<Rc<str>>,
    /// See [`InlineFragment::turned`].
    turned: bool,
}

/// The text of one line, for the order its letters take in a row of the terminal.
struct Row {
    start: usize,
    end: usize,
    levels: Vec<Level>,
}

/// The bidirectional levels of the text of a left-to-right block.
#[derive(Debug, Eq, PartialEq)]
pub(super) struct Mixed {
    /// The level of each byte of the text.
    levels: Vec<Level>,
    /// Where each atomic box is in the text.
    objects: HashMap<usize, usize>,
}

impl Mixed {
    /// The levels of `text`, in which `turns` are the characters that open and close elements of
    /// another direction.
    pub(super) fn new(text: &str, turns: &[(usize, char)], objects: HashMap<usize, usize>) -> Self {
        let mut marked = String::with_capacity(text.len() + turns.len() * 3);
        let mut from = 0;
        for (at, mark) in turns {
            marked.push_str(&text[from..*at]);
            marked.push(*mark);
            from = *at;
        }
        marked.push_str(&text[from..]);
        let mut levels = BidiInfo::new(&marked, Some(Level::ltr())).levels;
        for (at, mark) in turns {
            // The marks before this one are out already.
            levels.drain(*at..*at + mark.len_utf8());
        }
        Self { levels, objects }
    }
}

impl std::hash::Hash for Mixed {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        // Every box is a character of the text, which is hashed with the content.
        self.levels.iter().for_each(|level| level.number().hash(state));
    }
}

impl Bidi {
    pub(super) fn new(
        text: &str,
        isolates: Vec<(Range<usize>, usize)>,
        objects: HashMap<usize, usize>,
    ) -> Self {
        let mut row = text.replace(OBJECT, &"a".repeat(OBJECT.len_utf8()));
        let levels = if isolates.is_empty() {
            BidiInfo::new(text, Some(Level::rtl())).levels
        } else {
            let mut around = text.to_owned();
            for (range, _) in &isolates {
                around.replace_range(range.clone(), &" ".repeat(range.len()));
                row.replace_range(range.clone(), &"a".repeat(range.len()));
            }
            BidiInfo::new(&around, Some(Level::rtl())).levels
        };
        Self { levels, row, isolates, objects }
    }

    /// The text `line` shows, up to the blanks before its end or its ellipsis, `marker`.
    fn row(&self, line: &Line, marker: &str) -> Row {
        let ranges = line.pieces.iter().filter_map(|piece| match piece.token {
            Token::Text { start, end, .. } => {
                let kept = piece.cut.as_ref().map(|cut| cut.strip_suffix(marker).unwrap_or(cut));
                Some((start, kept.map_or(end, |kept| end.min(start + kept.len()))))
            }
            Token::Atom(item) => {
                self.objects.get(&item).map(|start| (*start, start + OBJECT.len_utf8()))
            }
            Token::Open(_) | Token::Close(_) => None,
        });
        let (start, end) =
            ranges.reduce(|all, next| (all.0.min(next.0), all.1.max(next.1))).unwrap_or_default();
        let text = self.row[start..end].trim_end();
        let levels = BidiInfo::new(text, Some(Level::ltr())).levels;
        Row { start, end: start + text.len(), levels }
    }

    fn order_at(&self, at: usize, in_cells: bool, row: &Row) -> Order {
        if let Some((_, item)) = self.isolates.iter().find(|(range, _)| range.contains(&at)) {
            return Order::Isolate(*item);
        }
        if at >= row.end {
            Order::Leftward
        } else if in_cells && row.levels[at - row.start].number() > 0 {
            Order::Terminal
        } else if self.levels[at].number() > 1 {
            Order::Rightward
        } else {
            Order::Leftward
        }
    }
}

/// The words and marks of `lines` where a right-to-left block of `columns` cells shows them.
///
/// The text is already broken into lines; one that is too long starts at the left edge. The parts
/// are relative to the block and in the order of the text.
#[must_use]
pub fn right_to_left_parts(
    lines: &str,
    columns: usize,
    align: LayoutTextAlign,
    ascii: bool,
) -> Vec<InlineFragment> {
    let policy = LayoutTextPolicy {
        white_space: LayoutWhiteSpace::Pre,
        inline: true,
        ..LayoutTextPolicy::default()
    };
    let mut text = LayoutNode::new(0);
    text.display = LayoutDisplay::Inline;
    text.rtl = true;
    text.text = Some(LayoutText { content: lines.into(), policy, size: 1, measure: None });
    let flow = LayoutInlineFlow { policy, align, ascii };
    let block = (flow, true, LayoutUnits::CELL);
    let content = InlineContent::new(block, [&text].into_iter(), &|_| Atom::default());
    let placed = content.place(columns);
    let left = placed.first().map_or(0, |text| u32::try_from(text.rect.x).unwrap_or(0));
    let parts = placed.iter().flat_map(|text| text.parts.iter().cloned());
    parts.map(|part| InlineFragment { x: part.x + left, ..part }).collect()
}

/// The character that shows `mark`, one side of a pair, in right-to-left text.
#[must_use]
pub const fn mirrored_mark(mark: char) -> Option<char> {
    Some(match mark {
        '(' => ')',
        ')' => '(',
        '[' => ']',
        ']' => '[',
        '{' => '}',
        '}' => '{',
        '<' => '>',
        '>' => '<',
        '\u{ab}' => '\u{bb}',
        '\u{bb}' => '\u{ab}',
        '\u{2039}' => '\u{203a}',
        '\u{203a}' => '\u{2039}',
        _ => return None,
    })
}

/// Whether `text` holds letters or numbers of a right-to-left script.
#[must_use]
pub fn holds_right_to_left(text: &str) -> bool {
    text.chars().any(|letter| {
        !letter.is_ascii()
            && matches!(bidi_class(letter), BidiClass::R | BidiClass::AL | BidiClass::AN)
    })
}

/// The pieces of `row`, which begin at the bytes `starts`, from left to right as a terminal that
/// turns right-to-left text shows them, and whether each is part of such text.
///
/// Rows are laid out for that terminal, so one that turns nothing needs them in this order.
#[must_use]
pub fn turned_row(row: &str, starts: &[usize]) -> Vec<(usize, bool)> {
    let info = BidiInfo::new(row, Some(Level::ltr()));
    let Some(line) = info.paragraphs.first() else { return Vec::new() };
    let levels = info.reordered_levels(line, line.range.clone());
    let levels: Vec<Level> = starts.iter().map(|start| levels[*start]).collect();
    let order = BidiInfo::reorder_visual(&levels);
    order.into_iter().map(|piece| (piece, levels[piece].is_rtl())).collect()
}

impl InlineContent {
    /// `line`, whose pieces follow the text, with its pieces from left to right.
    pub(super) fn left_to_right(&self, bidi: &Bidi, line: &Line) -> Line {
        let mut units = self.units(bidi, line);
        units.reverse();
        for kept in units.chunk_by_mut(|(_, one), (_, next)| one == next && *one != Order::Leftward)
        {
            kept.reverse();
        }
        self.shown(units.into_iter().map(|(unit, _)| unit).collect(), line)
    }

    /// `line` of a left-to-right block with its pieces from left to right; `None` when that is the
    /// order of the text, or cells draw right-to-left text on it, which the terminal turns.
    pub(super) fn reordered(&self, mixed: &Mixed, line: &Line) -> Option<Line> {
        // Blanks at the end of a line are not part of the words before them.
        let end = line.pieces.iter().filter_map(|piece| match piece.token {
            Token::Text { start, end, .. } => {
                let kept = self.text[start..end].trim_end();
                (!kept.is_empty()).then_some(start + kept.len())
            }
            Token::Atom(item) => mixed.objects.get(&item).map(|start| start + OBJECT.len_utf8()),
            Token::Open(_) | Token::Close(_) => None,
        });
        let end = end.max().unwrap_or(0);
        let level_at = |at: usize| {
            mixed.levels.get(at).copied().filter(|_| at < end).unwrap_or_else(Level::ltr)
        };
        let marker = self.marker();
        let mut held = self.held(line);
        let mut units = Vec::with_capacity(line.pieces.len());
        let mut levels: Vec<Option<Level>> = Vec::with_capacity(line.pieces.len());
        for piece in &line.pieces {
            match piece.token {
                Token::Text { item, start, end } => {
                    let ellipsized = piece.cut.as_ref().map(|cut| cut.strip_suffix(marker));
                    // A tab or another change of the text leaves it whole.
                    let kept = ellipsized.flatten().unwrap_or(piece.cut.as_deref().unwrap_or(""));
                    let end = if piece.cut.is_some() { start + kept.len() } else { end };
                    if self
                        .text
                        .get(start..end)
                        .is_none_or(|text| piece.cut.is_some() && text != kept)
                    {
                        return None;
                    }
                    let mut from = start;
                    while from < end {
                        let level = level_at(from);
                        if level.number() > 0 && self.items[item].measure.is_none() {
                            return None;
                        }
                        let to = (from..end).find(|at| level_at(*at) != level).unwrap_or(end);
                        let token = Token::Text { item, start: from, end: to };
                        units.push(Unit {
                            token,
                            cut: None,
                            turned: level.is_rtl() != self.items[item].reads_rtl,
                        });
                        levels.push(Some(level));
                        from = to;
                    }
                    if ellipsized.flatten().is_some() {
                        let token = Token::Text { item, start: end, end };
                        units.push(Unit { token, cut: Some(marker.into()), turned: false });
                        levels.push(Some(Level::ltr()));
                    }
                }
                Token::Atom(item) => {
                    let level =
                        mixed.objects.get(&item).map_or_else(Level::ltr, |at| level_at(*at));
                    units.push(Unit { token: piece.token, cut: None, turned: false });
                    levels.push(Some(level));
                }
                Token::Open(item) | Token::Close(item) => {
                    if piece.cut.is_none() && held.insert(item) {
                        units.push(Unit { token: Token::Open(item), cut: None, turned: false });
                        levels.push(None);
                    }
                }
            }
        }
        // An empty element goes with the words around it.
        let mut before = Level::ltr();
        let levels: Vec<Level> = (0..levels.len())
            .map(|index| {
                let after = levels[index..].iter().flatten().next().copied();
                before = levels[index].unwrap_or_else(|| before.min(after.unwrap_or(before)));
                before
            })
            .collect();
        if levels.iter().all(Level::is_ltr) && units.iter().all(|unit| !unit.turned) {
            return None;
        }
        let mut units: Vec<_> = units.into_iter().map(Some).collect();
        let order = BidiInfo::reorder_visual(&levels);
        let units = order.into_iter().filter_map(|index| units[index].take()).collect();
        Some(self.shown(units, line))
    }

    /// `line` with `units` from left to right in place of its pieces.
    fn shown(&self, units: Vec<Unit>, line: &Line) -> Line {
        // An edge that a cut left out has no width.
        let edges: HashSet<Token> = line
            .pieces
            .iter()
            .filter(|piece| piece.cut.is_none())
            .map(|piece| self.physical(piece.token))
            .filter(|token| matches!(token, Token::Open(_) | Token::Close(_)))
            .collect();
        let chains: Vec<Vec<usize>> = units.iter().map(|unit| self.around(unit.token)).collect();
        let mut last = HashMap::new();
        for (index, chain) in chains.iter().enumerate() {
            last.extend(chain.iter().map(|item| (*item, index)));
        }

        let mut shown = Line { pieces: Vec::new(), end: 0.0, ..*line };
        if line.mark.is_some() {
            shown.mark = Some(0.0);
            shown.end = self.marker_cells();
        }
        let mut opened = HashSet::new();
        let mut open: &[usize] = &[];
        for (index, (unit, chain)) in units.into_iter().zip(&chains).enumerate() {
            let shared = open.iter().zip(chain).take_while(|(one, other)| one == other).count();
            for item in open[shared..].iter().rev() {
                let has_edge = last.get(item) == Some(&(index - 1));
                self.show_edge(
                    &mut shown,
                    Token::Close(*item),
                    has_edge && edges.contains(&Token::Close(*item)),
                );
            }
            for item in &chain[shared..] {
                let has_edge = opened.insert(*item);
                self.show_edge(
                    &mut shown,
                    Token::Open(*item),
                    has_edge && edges.contains(&Token::Open(*item)),
                );
            }
            if !matches!(unit.token, Token::Open(_)) {
                self.show(&mut shown, unit.token, unit.cut, unit.turned);
            }
            open = chain;
        }
        for item in open.iter().rev() {
            self.show_edge(&mut shown, Token::Close(*item), edges.contains(&Token::Close(*item)));
        }
        shown
    }

    /// The elements `token` is in, outermost first, with the one that holds its text.
    fn around(&self, token: Token) -> Vec<usize> {
        let mut at = match token {
            Token::Text { item, .. } | Token::Open(item) | Token::Close(item) => Some(item),
            Token::Atom(item) => self.items[item].parent,
        };
        let mut chain = Vec::new();
        while let Some(item) = at {
            chain.push(item);
            at = self.items[item].parent;
        }
        chain.reverse();
        chain
    }

    fn show(&self, line: &mut Line, token: Token, cut: Option<Rc<str>>, turned: bool) {
        let start = self.before(line.end, token);
        let text = cut.as_deref().unwrap_or_else(|| self.text_of(token));
        line.end = start + self.width_at(start, token, text);
        line.pieces.push(Piece { token, cut, start, turned });
    }

    fn show_edge(&self, line: &mut Line, token: Token, has_edge: bool) {
        if has_edge {
            self.show(line, token, None, false);
        } else {
            line.pieces.push(Piece { token, cut: Some("".into()), start: line.end, turned: false });
        }
    }

    /// The elements around the text and boxes of `line`.
    fn held(&self, line: &Line) -> HashSet<usize> {
        let pieces = line.pieces.iter();
        pieces
            .filter(|piece| matches!(piece.token, Token::Text { .. } | Token::Atom(_)))
            .flat_map(|piece| self.around(piece.token))
            .collect()
    }

    /// The pieces of `line` in the order of the text, each going one way.
    fn units(&self, bidi: &Bidi, line: &Line) -> Vec<(Unit, Order)> {
        let row = bidi.row(line, self.marker());
        let mut held = self.held(line);
        let mut units = Vec::with_capacity(line.pieces.len());
        for piece in &line.pieces {
            match piece.token {
                Token::Text { .. } => self.split_text(bidi, &row, piece, &mut units),
                Token::Atom(item) => {
                    let at = bidi.objects.get(&item).copied().unwrap_or(row.end);
                    let order = bidi.order_at(at, false, &row);
                    units.push(self.unit(piece.token, None, order));
                }
                // Nothing on this line is in it, but its edges may show.
                Token::Open(item) | Token::Close(item) => {
                    if piece.cut.is_none() && held.insert(item) {
                        let token = Token::Open(item);
                        units.push(self.unit(token, None, Order::Leftward));
                    }
                }
            }
        }
        for index in 1..units.len().saturating_sub(1) {
            if matches!(units[index].0.token, Token::Open(_))
                && units[index - 1].1 == units[index + 1].1
            {
                units[index].1 = units[index - 1].1;
            }
        }
        units
    }

    /// A piece of a right-to-left line that goes by `order`.
    fn unit(&self, token: Token, cut: Option<Rc<str>>, order: Order) -> (Unit, Order) {
        let ltr = matches!(order, Order::Rightward | Order::Isolate(_));
        let turned = ltr && matches!(token, Token::Text { item, .. } if self.items[item].reads_rtl);
        (Unit { token, cut, turned }, order)
    }

    fn split_text(&self, bidi: &Bidi, row: &Row, piece: &Piece, units: &mut Vec<(Unit, Order)>) {
        let Token::Text { item, start, end } = piece.token else { return };
        let in_cells = self.items[item].measure.is_none();
        let token = |range: Range<usize>| Token::Text { item, start: range.start, end: range.end };
        let mut end = end;
        let mut marker = None;
        if let Some(cut) = &piece.cut {
            let kept = cut.strip_suffix(self.marker());
            marker = kept.map(|_| Rc::from(self.marker()));
            let kept = kept.unwrap_or(cut);
            if !self.text[start..end].starts_with(kept) {
                units.push(self.unit(piece.token, piece.cut.clone(), Order::Leftward));
                return;
            }
            end = start + kept.len();
        }
        let mut from = start;
        while from < end {
            let order = bidi.order_at(from, in_cells, row);
            let to = self.text[from..end]
                .char_indices()
                .map(|(at, _)| from + at)
                .find(|at| bidi.order_at(*at, in_cells, row) != order)
                .unwrap_or(end);
            if in_cells && order == Order::Leftward {
                // Marks and blanks between the words; shaped text orders its own.
                let text = &self.text[from..to];
                let segmented = segment_utf8(text.as_bytes(), default_unicode_profile());
                let mut at = 0;
                units.extend(segmented.clusters().iter().map(|cluster| {
                    let range = at..cluster.source_end;
                    at = cluster.source_end;
                    let mark = text[range.clone()].chars().next().and_then(mirrored_mark);
                    let cut = mark.map(|mark| Rc::from(String::from(mark)));
                    self.unit(token(from + range.start..from + range.end), cut, order)
                }));
            } else {
                units.push(self.unit(token(from..to), None, order));
            }
            from = to;
        }
        if marker.is_some() {
            units.push(self.unit(token(end..end), marker, Order::Leftward));
        }
    }

    /// `token` as its edge is drawn: a right-to-left element opens with its right edge.
    pub(super) fn physical(&self, token: Token) -> Token {
        match token {
            Token::Open(item) if self.items[item].rtl => Token::Close(item),
            Token::Close(item) if self.items[item].rtl => Token::Open(item),
            _ => token,
        }
    }
}
