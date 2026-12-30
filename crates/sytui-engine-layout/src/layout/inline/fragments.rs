//! Seats the pieces of each line on cells and collects the parts of every node.

use std::sync::Arc;

use sytui_engine_core::SaturatingFrom;

use super::super::text_flow;
use super::super::types::NodeBox;
use super::super::units::LayoutUnits;
use super::InlineFragment;
use super::content::{InlineContent, Token};
use super::lines::Line;

/// Fractions of a cell [`InlineFragment::lead`] counts in.
const FRACTION: f32 = 64.0;

/// Where one node of the content is, relative to the content's top left corner.
#[derive(Clone, Debug)]
pub(crate) struct InlinePlaced {
    pub(crate) id: u64,
    /// The rectangle around all its parts; empty for a node on no line.
    pub(crate) rect: NodeBox,
    /// Whether it is on a line: a cut line drops the boxes past the cut.
    pub(crate) shown: bool,
    /// Its parts; none for an atomic box, which is laid out as a box of its own.
    pub(crate) parts: Arc<[InlineFragment]>,
}

/// A part before the rectangle it is relative to is known.
struct Part {
    /// The line it is on.
    line: usize,
    left: i64,
    top: i64,
    right: i64,
    height: u32,
    text_left: i64,
    lead: i32,
    /// Where it begins and ends before both are moved to a cell edge.
    exact: (f32, f32),
    text: Arc<str>,
    /// Where that text starts in the text of the content.
    from: usize,
    turned: bool,
}

/// An element that is open at this point of a line.
struct Open {
    item: usize,
    /// The column its part on this line starts at, and where that is exactly.
    left: i64,
    exact: f32,
    /// The rows of the tallest text in it so far.
    rows: u32,
}

/// The parts of every item, filled line by line.
struct Seats<'a> {
    content: &'a InlineContent,
    parts: Vec<Vec<Part>>,
    /// The elements open at this point, outermost first.
    open: Vec<Open>,
    /// The first column no piece of this line covers yet.
    free: i64,
    top: i64,
    line: usize,
}

fn nearest(cells: f32) -> i64 {
    i64::saturating_from((cells + 0.5).floor())
}

/// How far right of `column` the point `at` is, in 64ths of a cell.
fn past(column: i64, at: f32) -> i32 {
    i32::saturating_from(((at - f32::saturating_from(column)) * FRACTION).round())
}

impl InlineContent {
    /// Every node of the content on the lines it takes at `columns`, in document order.
    pub(crate) fn place(&self, columns: usize) -> Vec<InlinePlaced> {
        let mut seats = Seats {
            content: self,
            parts: self.items.iter().map(|_| Vec::new()).collect(),
            open: Vec::new(),
            free: 0,
            top: 0,
            line: 0,
        };
        let mut end = (0, 0);
        for line in self.lines(columns).iter() {
            seats.line(line);
            end = (seats.free, seats.top);
            seats.top += i64::from(line.height());
            seats.line += 1;
        }
        let mut parts = seats.parts;
        if self.bidi.is_some() {
            // The parts of a node follow its text: what is right comes first.
            for parts in &mut parts {
                parts.chunk_by_mut(|one, next| one.line == next.line).for_each(<[Part]>::reverse);
            }
        } else if self.mixed.is_some() {
            // Only text has a place in the text; the parts of an element stay as they are shown.
            for parts in &mut parts {
                parts.sort_by_key(|part| (part.line, part.from));
            }
        }
        self.items
            .iter()
            .zip(parts)
            .map(|(item, parts)| placed(item.id, item.atom.is_some(), parts, end, self.units))
            .collect()
    }

    /// The ellipsis the block draws itself after a line of boxes, relative to the content.
    pub(crate) fn block_marker(&self, columns: usize) -> Option<InlineFragment> {
        let mut top = 0;
        for line in self.lines(columns).iter() {
            if let Some(at) = line.mark {
                let text = self.marker();
                return Some(InlineFragment {
                    x: u32::saturating_from(f64::from(at).round()),
                    y: top + line.above - self.units.rows,
                    width: u32::try_from(text_flow::cells(text))
                        .unwrap_or(u32::MAX)
                        .saturating_mul(self.units.columns),
                    height: self.units.rows,
                    inset: 0,
                    lead: 0,
                    edges: (0, 0),
                    text: text.into(),
                    turned: false,
                });
            }
            top += line.height();
        }
        None
    }
}

/// A node with its parts relative to the rectangle around them.
fn placed(
    id: u64,
    atomic: bool,
    parts: Vec<Part>,
    end: (i64, i64),
    units: LayoutUnits,
) -> InlinePlaced {
    let left = parts.iter().map(|part| part.left).min().unwrap_or(end.0);
    let top = parts.iter().map(|part| part.top).min().unwrap_or(end.1);
    let right = parts.iter().map(|part| part.right).max().unwrap_or(left);
    let bottom = parts.iter().map(|part| part.top + i64::from(part.height)).max().unwrap_or(top);
    let from = |start: i64, at: i64| u32::try_from(at - start).unwrap_or(0);
    let relative = |part: Part| InlineFragment {
        x: from(left, part.left),
        y: from(top, part.top),
        width: from(part.left, part.right),
        height: part.height,
        inset: from(part.left, part.text_left),
        lead: part.lead,
        // In finer units the columns are exact enough.
        edges: if units.is_cell() {
            (past(part.left, part.exact.0), past(part.right, part.exact.1))
        } else {
            (0, 0)
        },
        text: part.text,
        turned: part.turned,
    };
    InlinePlaced {
        id,
        rect: NodeBox { x: left, y: top, width: right - left, height: bottom - top },
        shown: !parts.is_empty(),
        parts: if atomic { Arc::default() } else { parts.into_iter().map(relative).collect() },
    }
}

impl Seats<'_> {
    fn line(&mut self, line: &Line) {
        // The last piece with a width ends on the cell the line ends in.
        let last = line
            .pieces
            .iter()
            .rposition(|piece| matches!(piece.token, Token::Text { .. } | Token::Atom(_)));
        let exact = line.pieces.first().map_or(0.0, |piece| piece.start);
        let start = nearest(exact);
        self.free = start;
        for open in &mut self.open {
            (open.left, open.exact, open.rows) = (start, exact, 0);
        }
        for (index, piece) in line.pieces.iter().enumerate() {
            match piece.token {
                Token::Open(item) => {
                    let held = &self.content.items[item];
                    let (margin, edge) =
                        if piece.cut.is_some() { (0, 0) } else { (held.margin.0, held.edge.0) };
                    let left = nearest(piece.start) + i64::from(margin);
                    let left = if margin < 0 { left } else { left.max(self.free) };
                    self.free = left + i64::from(edge);
                    let exact = piece.start + f32::saturating_from(margin);
                    self.open.push(Open { item, left, exact, rows: 0 });
                }
                Token::Text { item, .. } => {
                    // Up to what is next to it on the line, past edges that take no room.
                    let end = line.pieces[index + 1..]
                        .iter()
                        .find(|next| !self.is_bare_edge(next.token))
                        .map_or(line.end, |next| next.start);
                    let ends = if last == Some(index) {
                        nearest((end - 1e-3).ceil())
                    } else {
                        nearest(end)
                    };
                    self.text(line, item, piece, (ends, end));
                }
                Token::Atom(item) => self.atom(line, item, piece.start),
                Token::Close(item) => {
                    let Some(open) = self.open.pop() else { continue };
                    let held = &self.content.items[item];
                    let (edge, margin) =
                        if piece.cut.is_some() { (0, 0) } else { (held.edge.1, held.margin.1) };
                    let right = (self.free + i64::from(edge)).max(open.left);
                    self.part(line, &open, (right, piece.start + f32::saturating_from(edge)));
                    self.free = right + i64::from(margin);
                }
            }
        }
        let open = std::mem::take(&mut self.open);
        for open in &open {
            self.part(line, open, (self.free, line.end));
        }
        self.open = open;
    }

    /// Whether `token` is an edge of an element without margin, border or padding there.
    fn is_bare_edge(&self, token: Token) -> bool {
        let items = &self.content.items;
        match token {
            Token::Open(item) => items[item].margin.0 == 0 && items[item].edge.0 == 0,
            Token::Close(item) => items[item].margin.1 == 0 && items[item].edge.1 == 0,
            Token::Atom(_) | Token::Text { .. } => false,
        }
    }

    /// Note the part of `open` on this line up to the column `right`, or `end` exactly. The text of
    /// a leaf has already noted its own.
    fn part(&mut self, line: &Line, open: &Open, (right, end): (i64, f32)) {
        let Open { item, left, exact, rows } = *open;
        let rows = rows.max(self.content.units.rows);
        let top = self.top + i64::from(line.above - rows.min(line.above));
        // One that is on this line twice has other text between its parts.
        let held = self.parts[item].last_mut();
        if let Some(held) = held.filter(|part| part.top == top && part.right >= left) {
            held.right = right;
            held.exact.1 = end;
        } else if right > left {
            self.parts[item].push(Part {
                line: self.line,
                left,
                top,
                right,
                height: rows,
                text_left: left,
                lead: 0,
                exact: (exact, end),
                text: Arc::default(),
                from: 0,
                turned: false,
            });
        }
    }

    /// Note the text of `piece`, which ends in the column before `ends`, or at `end` exactly.
    fn text(
        &mut self,
        line: &Line,
        item: usize,
        piece: &super::lines::Piece,
        (ends, end): (i64, f32),
    ) {
        let units = self.content.units;
        let rows = self.content.items[item].size * units.rows;
        for open in &mut self.open {
            open.rows = open.rows.max(rows);
        }
        let text_left = nearest(piece.start).max(self.free);
        // Text narrower than a cell still has one to be drawn and hit in.
        let right = ends.max(text_left + 1);
        let (left, exact) =
            self.open.last().map_or((text_left, piece.start), |open| (open.left, open.exact));
        self.free = right;
        let shown = match (&piece.cut, piece.token) {
            (Some(cut), _) => &**cut,
            (None, Token::Text { start, end, .. }) => &self.content.text[start..end],
            _ => "",
        };
        // In finer units the start is exact, and the view in cells tells the lead.
        let lead = if units.is_cell() { past(text_left, piece.start) } else { 0 };
        self.parts[item].push(Part {
            line: self.line,
            left,
            top: self.top + i64::from(line.above - rows),
            right,
            height: rows,
            text_left,
            lead,
            exact: (exact, end),
            text: if self.content.items[item].measure.is_none() {
                self.content.without_tabs(shown, piece.start).into()
            } else {
                shown.into()
            },
            from: if let Token::Text { start, .. } = piece.token { start } else { 0 },
            turned: piece.turned,
        });
        if let Some(open) = self.open.last_mut() {
            (open.left, open.exact) = (right, end);
        }
    }

    fn atom(&mut self, line: &Line, item: usize, start: f32) {
        let held = &self.content.items[item];
        let atom = held.atom.unwrap_or_default();
        let left = nearest(start).max(self.free) + i64::from(held.margin.0);
        let right = left + i64::from(atom.size.width);
        self.parts[item].push(Part {
            line: self.line,
            left,
            top: self.top + i64::from(line.above) - i64::from(atom.size.height)
                + i64::from(atom.below),
            right,
            height: atom.size.height,
            text_left: left,
            lead: 0,
            exact: (f32::saturating_from(left), f32::saturating_from(right)),
            text: Arc::default(),
            from: 0,
            turned: false,
        });
        self.free = right + i64::from(held.margin.1);
    }
}
