//! The text of a group of inline-level children, collapsed and cut at its break opportunities.

use std::cell::RefCell;
use std::hash::{Hash, Hasher};
use std::rc::Rc;

use super::super::helpers::IdHasher;
use super::super::model::{LayoutNode, LayoutSize};
use super::super::style::{
    LayoutOverflowWrap, LayoutText, LayoutTextPolicy, LayoutTextWrap, LayoutWhiteSpace,
    LayoutWordBreak, TextMeasure,
};
use super::super::text_flow::{collapsible, transformed, wraps};
use super::super::units::LayoutUnits;
use super::lines::Line;
use super::visual::{Bidi, Mixed};
use super::{LayoutInlineFlow, Level, holds_right_to_left, level};
use crate::{break_segments, default_unicode_profile, is_line_break, segment_utf8};

/// What stands in the text for an atomic box, which a line may end before and after.
pub(super) const OBJECT: char = '\u{fffc}';

/// The characters that open and close text of a direction of its own.
const LEFT_TO_RIGHT: char = '\u{2066}';
const RIGHT_TO_LEFT: char = '\u{2067}';
const END_OF_ISOLATE: char = '\u{2069}';

/// The columns and rows an atomic box takes on its line.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub(crate) struct Atom {
    /// Its border box.
    pub(crate) size: LayoutSize,
    /// The columns of it where its content is as narrow as it gets, and as wide.
    pub(crate) least: u32,
    pub(crate) most: u32,
    /// The rows of it below the row its text ends on.
    pub(crate) below: u32,
    /// Its margins above and below.
    pub(crate) margin: (u32, u32),
}

impl Atom {
    pub(super) const fn rows_below(self) -> u32 {
        self.below + self.margin.1
    }

    pub(super) const fn rows_above(self) -> u32 {
        (self.size.height + self.margin.0).saturating_sub(self.below)
    }
}

/// One node of the group: a text leaf, an inline element or an atomic box.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(super) struct Item {
    pub(super) id: u64,
    /// The element of the group it is in; none for a child of the block.
    pub(super) parent: Option<usize>,
    /// Whether it is right-to-left in a right-to-left block, and so begins at its right edge.
    pub(super) rtl: bool,
    /// Whether its own text is read from the right.
    pub(super) reads_rtl: bool,
    /// Margin outside the left and right edge.
    pub(super) margin: (i32, i32),
    /// Border and padding inside the left and right edge.
    pub(super) edge: (u32, u32),
    pub(super) policy: LayoutTextPolicy,
    /// Rows its text is tall.
    pub(super) size: u32,
    pub(super) measure: Option<TextMeasure>,
    pub(super) atom: Option<Atom>,
}

impl Item {
    fn of(node: &LayoutNode, parent: Option<usize>, rtl: bool, atom: Option<Atom>) -> Self {
        let text = node.text.as_ref();
        Self {
            id: node.id,
            parent,
            rtl: rtl && node.rtl,
            reads_rtl: node.rtl,
            margin: (node.margin.left, node.margin.right),
            // The edges of an atomic box are inside its size.
            edge: if atom.is_some() {
                (0, 0)
            } else {
                (node.border.left + node.padding.left, node.border.right + node.padding.right)
            },
            policy: text.map_or(node.inline_flow.policy, |text| text.policy),
            size: text.map_or(1, |text| text.size.max(1)),
            measure: text.and_then(|text| text.measure.clone()),
            atom,
        }
    }

    /// Whether spaces at the end of a line vanish even where the line was not wrapped.
    pub(super) const fn collapses(&self) -> bool {
        !matches!(self.policy.white_space, LayoutWhiteSpace::Pre | LayoutWhiteSpace::PreWrap)
    }

    /// Whether a word of this text that no line holds is cut.
    pub(super) fn cuts(&self) -> bool {
        wraps(&self.policy) && self.policy.overflow_wrap != LayoutOverflowWrap::Normal
    }

    /// Whether cutting a word counts in the narrowest width of its box (`wrap-anywhere`).
    pub(super) fn shrinks(&self) -> bool {
        wraps(&self.policy) && self.policy.overflow_wrap == LayoutOverflowWrap::Anywhere
    }

    /// Whether a line may end between any two of its letters (`break-all`).
    fn fills_lines(&self) -> bool {
        self.policy.word_break == LayoutWordBreak::BreakAll
    }
}

/// A step along the lines; `usize` names an [`Item`].
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(super) enum Token {
    Open(usize),
    Close(usize),
    Atom(usize),
    /// `text[start..end]`.
    Text {
        item: usize,
        start: usize,
        end: usize,
    },
}

/// Tokens no line ends between.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(super) struct Word {
    pub(super) tokens: std::ops::Range<usize>,
    /// Whether the line ends after it whatever room is left.
    pub(super) ends_line: bool,
}

/// A group of inline-level children as one paragraph.
#[derive(Clone, Debug)]
pub(crate) struct InlineContent {
    pub(super) flow: LayoutInlineFlow,
    /// What its widths, edges, boxes and lines are counted in.
    pub(super) units: LayoutUnits,
    pub(super) items: Vec<Item>,
    pub(super) text: String,
    pub(super) tokens: Vec<Token>,
    pub(super) words: Vec<Word>,
    /// How the lines are ordered in a right-to-left block.
    pub(super) bidi: Option<Rc<Bidi>>,
    /// How the lines of a left-to-right block are ordered when it holds right-to-left text that is
    /// drawn as shaped text.
    pub(super) mixed: Option<Rc<Mixed>>,
    /// A hash of all of the above.
    key: u64,
    /// The lines last made, with the columns they were made for.
    pub(super) laid: RefCell<Vec<(usize, Rc<[Line]>)>>,
}

impl PartialEq for InlineContent {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key
            && self.flow == other.flow
            && self.units == other.units
            && self.items == other.items
            && self.text == other.text
            && self.tokens == other.tokens
            && self.words == other.words
            && self.bidi.is_some() == other.bidi.is_some()
            && self.mixed == other.mixed
    }
}

/// Collects the tokens and the collapsed text of the children in document order.
struct Builder {
    items: Vec<Item>,
    text: String,
    tokens: Vec<Token>,
    /// The piece of `text` each text or atomic box stands for, by ascending start.
    spans: Vec<(std::ops::Range<usize>, usize)>,
    /// The element whose children are being added.
    parent: Option<usize>,
    /// Offsets into `text` after which a line ends in any case.
    forced: Vec<usize>,
    /// Whether a space now would follow another one that collapses, or start the text.
    after_space: bool,
    /// Whether the block is right-to-left.
    rtl: bool,
    /// The text of the outermost left-to-right elements of a right-to-left block.
    isolates: Vec<(std::ops::Range<usize>, usize)>,
    /// Whether the element whose children are being added is right-to-left.
    reads_rtl: bool,
    /// Where an element of a left-to-right block changes the direction, and back, with the
    /// character that says so.
    turns: Vec<(usize, char)>,
}

impl Builder {
    fn node(&mut self, node: &LayoutNode, atom_of: &dyn Fn(&LayoutNode) -> Atom) {
        let item = self.items.len();
        match level(node) {
            Level::Atomic => {
                self.items.push(Item::of(node, self.parent, self.rtl, Some(atom_of(node))));
                self.tokens.push(Token::Atom(item));
                let start = self.text.len();
                self.text.push(OBJECT);
                self.spans.push((start..self.text.len(), item));
                self.after_space = false;
            }
            Level::Text | Level::Span => {
                self.items.push(Item::of(node, self.parent, self.rtl, None));
                self.tokens.push(Token::Open(item));
                let start = self.text.len();
                let turns = !self.rtl && node.rtl != self.reads_rtl;
                if turns {
                    self.turns.push((start, if node.rtl { RIGHT_TO_LEFT } else { LEFT_TO_RIGHT }));
                }
                if let Some(text) = &node.text {
                    self.leaf(item, text);
                }
                let parent = self.parent.replace(item);
                let around = std::mem::replace(&mut self.reads_rtl, node.rtl);
                for child in &node.children {
                    self.node(child, atom_of);
                }
                self.reads_rtl = around;
                self.parent = parent;
                if turns {
                    self.turns.push((self.text.len(), END_OF_ISOLATE));
                }
                if self.rtl && !node.rtl && start < self.text.len() {
                    // Those inside it are part of its own text.
                    self.isolates.retain(|(range, _)| range.start < start);
                    self.isolates.push((start..self.text.len(), item));
                }
                self.tokens.push(Token::Close(item));
            }
            Level::Block | Level::OutOfFlow => {}
        }
    }

    fn leaf(&mut self, item: usize, text: &LayoutText) {
        let content = transformed(&text.content, &text.policy);
        let mut start = self.text.len();
        let mut characters = content.chars().peekable();
        while let Some(character) = characters.next() {
            let breaks = is_line_break(character);
            let (keeps_breaks, keeps_spaces) = match text.policy.white_space {
                LayoutWhiteSpace::Pre | LayoutWhiteSpace::PreWrap => (true, true),
                LayoutWhiteSpace::PreLine => (true, false),
                LayoutWhiteSpace::Unauthored
                | LayoutWhiteSpace::Normal
                | LayoutWhiteSpace::NoWrap => (false, false),
            };
            if breaks && keeps_breaks {
                if character == '\r' {
                    characters.next_if_eq(&'\n');
                }
                self.close_text(item, start);
                self.text.push('\n');
                self.forced.push(self.text.len());
                start = self.text.len();
                self.after_space = true;
            } else if !keeps_spaces && (breaks || collapsible(character)) {
                if !self.after_space {
                    self.text.push(' ');
                }
                self.after_space = true;
            } else {
                self.text.push(character);
                self.after_space = false;
            }
        }
        self.close_text(item, start);
    }

    fn close_text(&mut self, item: usize, start: usize) {
        if start < self.text.len() {
            self.tokens.push(Token::Text { item, start, end: self.text.len() });
            self.spans.push((start..self.text.len(), item));
        }
    }
}

impl InlineContent {
    /// The content of `children` in a block that is `rtl` or not, laid out in `units`. Its atomic
    /// boxes take what `atom_of` says.
    pub(crate) fn new<'a>(
        (flow, rtl, units): (LayoutInlineFlow, bool, LayoutUnits),
        children: impl Iterator<Item = &'a LayoutNode>,
        atom_of: &dyn Fn(&LayoutNode) -> Atom,
    ) -> Self {
        let mut built = Builder {
            items: Vec::new(),
            text: String::new(),
            tokens: Vec::new(),
            spans: Vec::new(),
            parent: None,
            forced: Vec::new(),
            after_space: true,
            rtl,
            isolates: Vec::new(),
            reads_rtl: rtl,
            turns: Vec::new(),
        };
        for child in children {
            built.node(child, atom_of);
        }
        let Builder { items, text, tokens, spans, forced, isolates, turns, .. } = built;
        let objects = || {
            let boxes = spans.iter().filter(|(_, item)| items[*item].atom.is_some());
            boxes.map(|(range, item)| (*item, range.start)).collect()
        };
        let bidi = rtl.then(|| Rc::new(Bidi::new(&text, isolates, objects())));
        let mixed = (!rtl
            && (!turns.is_empty() || holds_right_to_left(&text))
            && items.iter().any(|item| item.measure.is_some()))
        .then(|| Rc::new(Mixed::new(&text, &turns, objects())));
        let mut content = Self {
            flow,
            units,
            items,
            text,
            tokens: Vec::new(),
            words: Vec::new(),
            bidi,
            mixed,
            key: 0,
            laid: RefCell::default(),
        };
        let ends = content.word_ends(&spans, &forced);
        content.split(tokens, &ends);
        content.key = content.hash_all();
        content
    }

    fn hash_all(&self) -> u64 {
        let mut hasher = IdHasher::default();
        (self.flow, &self.items, &self.text, &self.tokens, self.bidi.is_some()).hash(&mut hasher);
        if let Some(mixed) = &self.mixed {
            mixed.hash(&mut hasher);
        }
        if !self.units.is_cell() {
            self.units.hash(&mut hasher);
        }
        hasher.finish()
    }

    /// Identity of everything the size of the lines depends on.
    pub(crate) const fn key(&self) -> u64 {
        self.key
    }

    /// This content with other boxes for its atomic items.
    pub(crate) fn with_atoms(&self, atom_of: &dyn Fn(u64) -> Option<Atom>) -> Self {
        let mut content = Self { laid: RefCell::default(), ..self.clone() };
        for item in &mut content.items {
            if item.atom.is_some() {
                item.atom = atom_of(item.id).or(item.atom);
            }
        }
        content.key = content.hash_all();
        content
    }

    /// The policy of the innermost box around both items: it decides whether a line may end
    /// between them.
    fn policy_around(&self, before: usize, after: usize) -> &LayoutTextPolicy {
        // An item stands after the element it is in, so the later one is never around the other.
        let (mut one, mut other) = (Some(before), Some(after));
        while one != other {
            if one > other {
                one = one.and_then(|item| self.items[item].parent);
            } else {
                other = other.and_then(|item| self.items[item].parent);
            }
        }
        one.map_or(&self.flow.policy, |item| &self.items[item].policy)
    }

    /// Offsets a line may end at, each with whether it has to.
    fn word_ends(
        &self,
        spans: &[(std::ops::Range<usize>, usize)],
        forced: &[usize],
    ) -> Vec<(usize, bool)> {
        let mut ends = Vec::new();
        if !self.wraps_lines() {
            ends.extend(forced.iter().map(|stop| (*stop, true)));
            return ends;
        }
        let holder = |offset: usize| {
            let at = spans.partition_point(|span| span.0.start <= offset).checked_sub(1)?;
            spans.get(at).filter(|span| offset < span.0.end).map(|span| span.1)
        };
        let keep_all = self.flow.policy.word_break == LayoutWordBreak::KeepAll;
        let mut start = 0;
        for stop in forced.iter().copied().chain([self.text.len()]) {
            let is_forced = self.text[start..stop].ends_with('\n');
            let line = &self.text[start..stop - usize::from(is_forced)];
            let mut at = start;
            let pieces = break_segments(line, default_unicode_profile(), keep_all);
            let last = pieces.len().saturating_sub(1);
            for (index, piece) in pieces.into_iter().enumerate() {
                self.letter_ends(at..at + piece.len(), spans, &mut ends);
                at += piece.len();
                if index == last {
                    break;
                }
                let before = holder(at - piece.chars().next_back().map_or(1, char::len_utf8));
                let policy = match (before, holder(at)) {
                    // The space vanishes at the end of the line, so its own box decides.
                    (Some(before), _) if piece.ends_with(' ') => &self.items[before].policy,
                    (Some(before), Some(after)) => self.policy_around(before, after),
                    _ => &self.flow.policy,
                };
                if wraps(policy) {
                    ends.push((at, false));
                }
            }
            if is_forced {
                ends.push((stop, true));
            }
            start = stop;
        }
        ends
    }

    /// The ends inside one piece of the text that its `break-all` letters add. Text around them in
    /// the same piece keeps its words whole.
    fn letter_ends(
        &self,
        piece: std::ops::Range<usize>,
        spans: &[(std::ops::Range<usize>, usize)],
        ends: &mut Vec<(usize, bool)>,
    ) {
        let first = spans.partition_point(|span| span.0.end <= piece.start);
        for (span, item) in spans[first..].iter().take_while(|span| span.0.start < piece.end) {
            let item = &self.items[*item];
            if item.atom.is_some() || !item.fills_lines() || !wraps(&item.policy) {
                continue;
            }
            let start = span.start.max(piece.start);
            // No line starts with the space after a letter.
            let letters = self.text[start..span.end.min(piece.end)].trim_end_matches(' ');
            let segmented = segment_utf8(letters.as_bytes(), default_unicode_profile());
            let clusters = segmented.clusters();
            let inner = clusters.len().saturating_sub(1);
            ends.extend(
                clusters[..inner].iter().map(|cluster| (start + cluster.source_end, false)),
            );
        }
    }

    /// Whether the block lets its lines wrap at all: `truncate` and `text-wrap: nowrap` do not.
    pub(super) fn wraps_lines(&self) -> bool {
        !self.flow.policy.truncate && self.flow.policy.wrap != LayoutTextWrap::NoWrap
    }

    /// Cut the text tokens at `ends` and group the tokens into words. An element that closes at
    /// the end of a word belongs to it; one that opens there belongs to the next.
    fn split(&mut self, tokens: Vec<Token>, ends: &[(usize, bool)]) {
        let mut ends = ends.iter().copied().peekable();
        // The offset the tokens so far reach, and the end met there that waits for closing tags.
        let mut reached = 0;
        let mut due: Option<bool> = None;
        let mut first = 0;
        for token in tokens {
            if !matches!(token, Token::Close(_))
                && let Some(ends_line) = due.take()
            {
                self.words.push(Word { tokens: first..self.tokens.len(), ends_line });
                first = self.tokens.len();
            }
            match token {
                Token::Open(_) | Token::Close(_) => self.tokens.push(token),
                Token::Atom(_) => {
                    self.tokens.push(token);
                    reached += OBJECT.len_utf8();
                    // A mandatory break right after the box is one character further.
                    due = Self::end_at(&mut ends, reached);
                }
                Token::Text { item, start, end } => {
                    reached = start;
                    while reached < end {
                        if let Some(ends_line) = due.take() {
                            self.words.push(Word { tokens: first..self.tokens.len(), ends_line });
                            first = self.tokens.len();
                        }
                        let stop = ends.peek().map_or(end, |(at, _)| (*at).min(end));
                        self.tokens.push(Token::Text { item, start: reached, end: stop });
                        reached = stop;
                        due = Self::end_at(&mut ends, reached);
                    }
                }
            }
            // The newline of a mandatory break is in no token.
            while let Some((at, true)) = ends.peek().copied()
                && at == reached + 1
                && self.text[reached..].starts_with('\n')
            {
                ends.next();
                if due.replace(true) == Some(true) {
                    self.words.push(Word { tokens: first..self.tokens.len(), ends_line: true });
                    first = self.tokens.len();
                }
                reached = at;
            }
        }
        if first < self.tokens.len() {
            let ends_line = due == Some(true);
            self.words.push(Word { tokens: first..self.tokens.len(), ends_line });
        }
    }

    fn end_at(
        ends: &mut std::iter::Peekable<impl Iterator<Item = (usize, bool)>>,
        reached: usize,
    ) -> Option<bool> {
        ends.next_if(|(at, _)| *at == reached).map(|(_, ends_line)| ends_line)
    }
}
