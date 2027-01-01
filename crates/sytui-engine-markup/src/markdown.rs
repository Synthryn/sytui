//! `CommonMark` and GFM parsing into a renderer-neutral block tree.
//!
//! Raw HTML never becomes markup: an inline tag is literal text and an HTML block is a code
//! block of language `html`.

use std::borrow::Cow;

use pulldown_cmark::{
    Alignment, BlockQuoteKind, CodeBlockKind, Event, HeadingLevel, LinkType, Options, Parser, Tag,
    TagEnd,
};

use crate::autolink::{hide_address_marks, restore_marks, split_autolinks};

/// The kinds of node a parsed document holds.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Kind {
    /// A run of inline text; `text` is the literal.
    Text,
    /// An inline code span; `text` is the code.
    InlineCode,
    /// Emphasis (`*x*`).
    Emphasis,
    /// Strong emphasis (`**x**`).
    Strong,
    /// Strikethrough (`~~x~~`).
    Strikethrough,
    /// A link; `text` is the destination, `info` the title.
    Link,
    /// An image; `text` is the source, `info` the title, children the alt text.
    Image,
    /// A soft line break inside a paragraph.
    SoftBreak,
    /// A hard line break.
    HardBreak,
    /// A paragraph; `flag` is set for the implicit paragraph of a tight list item.
    Paragraph,
    /// A heading; `level` is 1 to 6.
    Heading,
    /// A block quote; `info` is the GFM alert kind (`note`, `tip`, ...) or empty.
    BlockQuote,
    /// A fenced, indented or HTML code block; `text` is the code, `info` the info string.
    CodeBlock,
    /// A list; `flag` is set when ordered and `level` is the first number.
    List,
    /// A list item; `info` is `checked` or `unchecked` for a task item, empty otherwise.
    Item,
    /// A horizontal rule (`---`) between blocks.
    ThematicBreak,
    /// A table; `info` is the comma-separated column alignments.
    Table,
    /// A table row; `flag` is set on the header row.
    TableRow,
    /// One cell inside a table row.
    TableCell,
    /// A footnote's text, where the source defines it; `info` is the label its references show in
    /// brackets. Each reference is a text of its own with the label as its `info`.
    Footnote,
}

impl Kind {
    /// The camelCase name hosts use for this kind.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::InlineCode => "inlineCode",
            Self::Emphasis => "emphasis",
            Self::Strong => "strong",
            Self::Strikethrough => "strikethrough",
            Self::Link => "link",
            Self::Image => "image",
            Self::SoftBreak => "softBreak",
            Self::HardBreak => "hardBreak",
            Self::Paragraph => "paragraph",
            Self::Heading => "heading",
            Self::BlockQuote => "blockQuote",
            Self::CodeBlock => "codeBlock",
            Self::List => "list",
            Self::Item => "item",
            Self::ThematicBreak => "thematicBreak",
            Self::Table => "table",
            Self::TableRow => "tableRow",
            Self::TableCell => "tableCell",
            Self::Footnote => "footnote",
        }
    }

    const fn is_inline_container(self) -> bool {
        matches!(
            self,
            Self::Paragraph
                | Self::Heading
                | Self::Emphasis
                | Self::Strong
                | Self::Strikethrough
                | Self::TableCell
        )
    }

    const fn is_inline(self) -> bool {
        matches!(
            self,
            Self::Text
                | Self::InlineCode
                | Self::Emphasis
                | Self::Strong
                | Self::Strikethrough
                | Self::Link
                | Self::Image
                | Self::SoftBreak
                | Self::HardBreak
        )
    }
}

/// One node of the parsed tree.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Node {
    /// What the node is.
    pub kind: Kind,
    /// Literal text, code or destination, by kind.
    pub text: String,
    /// Info string, title, alert kind or alignments, by kind.
    pub info: String,
    /// Heading level or first list number.
    pub level: u32,
    /// Ordered list, header row or tight paragraph, by kind.
    pub flag: bool,
    /// Child nodes.
    pub children: Vec<Node>,
    /// Start of the node in the source as a UTF-16 offset (top-level blocks only).
    pub start: usize,
    /// End of the node in the source as a UTF-16 offset (top-level blocks only).
    pub end: usize,
}

impl Node {
    pub(crate) fn new(kind: Kind) -> Self {
        Self {
            kind,
            text: String::new(),
            info: String::new(),
            level: 0,
            flag: false,
            children: Vec::new(),
            start: 0,
            end: 0,
        }
    }
}

fn options() -> Options {
    Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_GFM
        | Options::ENABLE_FOOTNOTES
}

/// Parse `source` into its top-level blocks.
///
/// Offsets of the returned blocks are UTF-16 code units into `source`, so a host can slice a
/// JavaScript string with them.
#[must_use]
pub fn parse(source: &str) -> Vec<Node> {
    crate::highlight::warm_up();
    let mut builder = Builder::default();
    let mut offsets = Utf16Offsets::new(source);
    let mut depth = 0_usize;
    let mut span = (0_usize, 0_usize);
    let parsed = hide_address_marks(source);
    for (event, range) in Parser::new_ext(&parsed, options()).into_offset_iter() {
        if depth == 0 {
            span = (range.start, range.end);
        }
        match &event {
            Event::Start(_) => depth += 1,
            Event::End(_) => depth = depth.saturating_sub(1),
            _ => {}
        }
        let before = builder.blocks.len();
        builder.event(event);
        if depth == 0 && builder.blocks.len() > before {
            for block in &mut builder.blocks[before..] {
                block.start = offsets.at(span.0);
                block.end = offsets.at(span.1);
            }
        }
    }
    let mut blocks = builder.finish();
    if matches!(parsed, Cow::Owned(_)) {
        restore_marks(&mut blocks);
    }
    blocks
}

/// Converts ascending UTF-8 byte offsets to UTF-16 code-unit offsets in one forward pass.
struct Utf16Offsets<'a> {
    source: &'a str,
    byte: usize,
    unit: usize,
}

impl<'a> Utf16Offsets<'a> {
    const fn new(source: &'a str) -> Self {
        Self { source, byte: 0, unit: 0 }
    }

    fn at(&mut self, byte: usize) -> usize {
        let byte = byte.min(self.source.len());
        if byte < self.byte {
            self.byte = 0;
            self.unit = 0;
        }
        let mut end = byte;
        while !self.source.is_char_boundary(end) {
            end -= 1;
        }
        self.unit += self.source[self.byte..end].encode_utf16().count();
        self.byte = end;
        self.unit
    }
}

// Walking or dropping a tree recurses once per level, so hostile nesting must not build one.
const MAX_NESTING: usize = 64;

#[derive(Default)]
struct Builder {
    stack: Vec<Node>,
    blocks: Vec<Node>,
    in_link: usize,
    /// Open containers past the nesting limit; their content stays in the deepest one kept.
    dropped: usize,
}

impl Builder {
    fn finish(mut self) -> Vec<Node> {
        while !self.stack.is_empty() {
            self.close();
        }
        self.blocks
    }

    fn event(&mut self, event: Event<'_>) {
        match event {
            Event::Start(tag) => self.start(tag),
            Event::End(end) => self.end(end),
            Event::Text(text) => self.text(&text),
            Event::Code(code) => {
                let mut node = Node::new(Kind::InlineCode);
                node.text = code.into_string();
                self.push_inline(node);
            }
            Event::InlineHtml(html) | Event::Html(html) => self.text(&html),
            Event::FootnoteReference(label) => {
                let mut node = Node::new(Kind::Text);
                node.text = format!("[{label}]");
                node.info = label.into_string();
                self.push_inline(node);
            }
            Event::SoftBreak => self.push_inline(Node::new(Kind::SoftBreak)),
            Event::HardBreak => self.push_inline(Node::new(Kind::HardBreak)),
            Event::Rule => self.push_block(Node::new(Kind::ThematicBreak)),
            Event::TaskListMarker(checked) => {
                if self.dropped > 0 {
                    self.text(if checked { "[x] " } else { "[ ] " });
                } else if let Some(item) =
                    self.stack.iter_mut().rev().find(|n| n.kind == Kind::Item)
                {
                    if checked { "checked" } else { "unchecked" }.clone_into(&mut item.info);
                }
            }
            _ => {}
        }
    }

    fn start(&mut self, tag: Tag<'_>) {
        if self.past_nesting_limit(&tag) {
            self.dropped += 1;
            if matches!(
                tag,
                Tag::BlockQuote(_) | Tag::List(_) | Tag::Item | Tag::FootnoteDefinition(_)
            ) {
                self.close_implicit_paragraph();
            }
            return;
        }
        let node = match tag {
            Tag::Heading { level, .. } => {
                let mut node = Node::new(Kind::Heading);
                node.level = heading_level(level);
                node
            }
            Tag::BlockQuote(kind) => {
                let mut node = Node::new(Kind::BlockQuote);
                kind.map_or("", alert_name).clone_into(&mut node.info);
                node
            }
            Tag::CodeBlock(kind) => {
                let mut node = Node::new(Kind::CodeBlock);
                if let CodeBlockKind::Fenced(info) = kind {
                    info.trim().clone_into(&mut node.info);
                }
                node
            }
            Tag::HtmlBlock => {
                let mut node = Node::new(Kind::CodeBlock);
                "html".clone_into(&mut node.info);
                node
            }
            Tag::List(start) => {
                let mut node = Node::new(Kind::List);
                node.flag = start.is_some();
                node.level = u32::try_from(start.unwrap_or(0)).unwrap_or(u32::MAX);
                node
            }
            Tag::Item => Node::new(Kind::Item),
            Tag::FootnoteDefinition(label) => {
                let mut node = Node::new(Kind::Footnote);
                node.info = label.into_string();
                node
            }
            Tag::Table(aligns) => {
                let mut node = Node::new(Kind::Table);
                node.info = aligns.iter().map(|a| alignment_name(*a)).collect::<Vec<_>>().join(",");
                node
            }
            Tag::TableHead => {
                let mut node = Node::new(Kind::TableRow);
                node.flag = true;
                node
            }
            Tag::TableRow => Node::new(Kind::TableRow),
            Tag::TableCell => Node::new(Kind::TableCell),
            Tag::Emphasis => Node::new(Kind::Emphasis),
            Tag::Strong => Node::new(Kind::Strong),
            Tag::Strikethrough => Node::new(Kind::Strikethrough),
            Tag::Link { link_type, dest_url, title, .. } => {
                self.in_link += 1;
                let mut node = Node::new(Kind::Link);
                node.text = if link_type == LinkType::Email {
                    format!("mailto:{dest_url}")
                } else {
                    dest_url.into_string()
                };
                node.info = title.into_string();
                node
            }
            Tag::Image { dest_url, title, .. } => {
                self.in_link += 1;
                let mut node = Node::new(Kind::Image);
                node.text = dest_url.into_string();
                node.info = title.into_string();
                node
            }
            _ => Node::new(Kind::Paragraph),
        };
        if node.kind.is_inline() {
            self.open_implicit_paragraph();
        } else {
            self.close_implicit_paragraph();
        }
        self.stack.push(node);
    }

    fn past_nesting_limit(&mut self, tag: &Tag<'_>) -> bool {
        match tag {
            Tag::BlockQuote(_)
            | Tag::FootnoteDefinition(_)
            | Tag::Emphasis
            | Tag::Strong
            | Tag::Strikethrough
            | Tag::Link { .. }
            | Tag::Image { .. } => self.dropped > 0 || self.stack.len() >= MAX_NESTING,
            // A list is kept only with room for its items.
            Tag::List(_) => self.dropped > 0 || self.stack.len() + 1 >= MAX_NESTING,
            Tag::Item => {
                self.close_implicit_paragraph();
                self.stack.last().is_none_or(|n| n.kind != Kind::List)
            }
            _ => false,
        }
    }

    fn end(&mut self, end: TagEnd) {
        let nests = matches!(
            end,
            TagEnd::BlockQuote(_)
                | TagEnd::FootnoteDefinition
                | TagEnd::List(_)
                | TagEnd::Item
                | TagEnd::Emphasis
                | TagEnd::Strong
                | TagEnd::Strikethrough
                | TagEnd::Link
                | TagEnd::Image
        );
        if nests && self.dropped > 0 {
            self.dropped -= 1;
            if matches!(
                end,
                TagEnd::BlockQuote(_) | TagEnd::List(_) | TagEnd::Item | TagEnd::FootnoteDefinition
            ) {
                self.close_implicit_paragraph();
            }
            return;
        }
        if matches!(end, TagEnd::Link | TagEnd::Image) {
            self.in_link = self.in_link.saturating_sub(1);
        }
        self.close_implicit_paragraph();
        self.close();
    }

    fn close(&mut self) {
        let Some(mut node) = self.stack.pop() else { return };
        if node.kind.is_inline_container() {
            node.children = self.autolinked(node.children);
        }
        self.attach(node);
    }

    fn autolinked(&self, children: Vec<Node>) -> Vec<Node> {
        if self.in_link > 0 {
            return children;
        }
        let mut out = Vec::with_capacity(children.len());
        for child in children {
            if child.kind == Kind::Text && child.info.is_empty() {
                out.extend(split_autolinks(&child.text));
            } else {
                out.push(child);
            }
        }
        out
    }

    fn attach(&mut self, node: Node) {
        match self.stack.last_mut() {
            Some(parent) => parent.children.push(node),
            None => self.blocks.push(node),
        }
    }

    fn open_implicit_paragraph(&mut self) {
        // A quote holds bare inline content only where the containers inside it were dropped.
        if self
            .stack
            .last()
            .is_some_and(|n| matches!(n.kind, Kind::Item | Kind::BlockQuote | Kind::Footnote))
        {
            let mut paragraph = Node::new(Kind::Paragraph);
            paragraph.flag = true;
            self.stack.push(paragraph);
        }
    }

    fn close_implicit_paragraph(&mut self) {
        if self.stack.last().is_some_and(|n| n.kind == Kind::Paragraph && n.flag) {
            self.close();
        }
    }

    fn push_block(&mut self, node: Node) {
        self.close_implicit_paragraph();
        self.attach(node);
    }

    fn push_inline(&mut self, node: Node) {
        self.open_implicit_paragraph();
        self.attach(node);
    }

    fn text(&mut self, text: &str) {
        if let Some(block) = self.stack.last_mut().filter(|n| n.kind == Kind::CodeBlock) {
            block.text.push_str(text);
            return;
        }
        self.open_implicit_paragraph();
        if let Some(last) = self.stack.last_mut().and_then(|p| p.children.last_mut())
            && last.kind == Kind::Text
            && last.info.is_empty()
        {
            last.text.push_str(text);
            return;
        }
        let mut node = Node::new(Kind::Text);
        text.clone_into(&mut node.text);
        self.push_inline(node);
    }
}

const fn heading_level(level: HeadingLevel) -> u32 {
    match level {
        HeadingLevel::H1 => 1,
        HeadingLevel::H2 => 2,
        HeadingLevel::H3 => 3,
        HeadingLevel::H4 => 4,
        HeadingLevel::H5 => 5,
        HeadingLevel::H6 => 6,
    }
}

const fn alert_name(kind: BlockQuoteKind) -> &'static str {
    match kind {
        BlockQuoteKind::Note => "note",
        BlockQuoteKind::Tip => "tip",
        BlockQuoteKind::Important => "important",
        BlockQuoteKind::Warning => "warning",
        BlockQuoteKind::Caution => "caution",
    }
}

const fn alignment_name(alignment: Alignment) -> &'static str {
    match alignment {
        Alignment::None => "none",
        Alignment::Left => "left",
        Alignment::Center => "center",
        Alignment::Right => "right",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tree as `kind=literal(children)`.
    fn outline(nodes: &[Node]) -> String {
        nodes
            .iter()
            .map(|node| {
                let mut out = node.kind.name().to_owned();
                if !node.text.is_empty() {
                    out = format!("{out}={}", node.text);
                }
                if !node.children.is_empty() {
                    out = format!("{out}({})", outline(&node.children));
                }
                out
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn a_bare_address_keeps_its_stars() {
        assert_eq!(
            outline(&parse("https://a.io/x*y*z and **www.b.io/q**")),
            "paragraph(link=https://a.io/x*y*z(text=https://a.io/x*y*z) text= and  \
             strong(link=http://www.b.io/q(text=www.b.io/q)))"
        );
    }

    /// The GFM extensions, on examples after the specification's.
    #[test]
    fn gfm_extensions_parse_as_specified() {
        for (source, expected) in [
            ("~~Hi~~ there", "paragraph(strikethrough(text=Hi) text= there)"),
            ("Not ~~~this~~~.", "paragraph(text=Not ~~~this~~~.)"),
            (
                "| a |\n| - |\n| b \\| c |\nd",
                "table(tableRow(tableCell(text=a)) tableRow(tableCell(text=b | c)) \
                 tableRow(tableCell(text=d)))",
            ),
            ("- [ ] a\n- [x] b", "list(item(paragraph(text=a)) item(paragraph(text=b)))"),
            (
                "(www.a.com/q+(b)) www.a.com.",
                "paragraph(text=( link=http://www.a.com/q+(b)(text=www.a.com/q+(b)) text=)  \
                 link=http://www.a.com(text=www.a.com) text=.)",
            ),
        ] {
            assert_eq!(outline(&parse(source)), expected, "{source:?}");
        }
    }

    /// Wiki links open a link from text the author never marked as one, so model output must not
    /// get them. `Options::all()` would turn them on as well.
    #[test]
    fn wiki_links_stay_off() {
        assert!(!options().contains(Options::ENABLE_WIKILINKS));
    }
}
