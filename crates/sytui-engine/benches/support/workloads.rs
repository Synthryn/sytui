//! Deterministic retained-tree workloads shared by every frame benchmark.
//!
//! The trees mimic what the React host emits: styled views, wrapped text and
//! incremental `SetText` updates. Builders only use the public protocol so the
//! same workloads can be replayed through the engine and the native session.

#![cfg_attr(
    not(test),
    expect(
        clippy::expect_used,
        reason = "Benchmark fixtures fail immediately when a workload cannot be built."
    )
)]

use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StyleGradientStop, StyleGradientValue,
    StylePaintColor, StyleShadowValue, TransactionId,
};

const PARAGRAPH: [&str; 2] = [
    "The retained engine keeps a tree of styled nodes and re-solves only what changed, so streaming",
    "tokens should never repaint the whole transcript. Wide glyphs like 界 and é must stay aligned.",
];
const CODE: [&str; 4] = [
    "fn frame(engine: &mut Engine) -> Result<(), Error> {",
    "    let layout = engine.layout(viewport)?;",
    "    engine.commit_frame(columns).map(drop)",
    "}",
];
/// Rows used by the title bar and the composer.
const CHROME_ROWS: i64 = 4;
/// Streaming ticks before the model starts a new line (about 90 columns of tokens).
const LINE_TICKS: usize = 15;
const STREAM_TOKEN: &str = " token";

/// Monotonic handle and transaction allocator for one workload session.
#[derive(Clone, Debug)]
pub(crate) struct Ids {
    next_node: u64,
    next_transaction: u64,
}

impl Ids {
    pub(crate) fn new() -> Self {
        Self { next_node: 1, next_transaction: 1 }
    }

    pub(crate) fn node(&mut self) -> HostHandle {
        let id = self.next_node;
        self.next_node += 1;
        handle(id)
    }

    pub(crate) fn transaction(&mut self) -> Mutation {
        let id = self.next_transaction;
        self.next_transaction += 1;
        Mutation::Commit { transaction: TransactionId::new(id).expect("transaction") }
    }
}

pub(crate) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

pub(crate) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

fn word(handle: HostHandle, name: &str, value: &str) -> Mutation {
    style(handle, name, PropertyValue::Text(text(value)))
}

fn int(handle: HostHandle, name: &str, value: i64) -> Mutation {
    style(handle, name, PropertyValue::Integer(value))
}

pub(crate) fn batch(operations: Vec<Mutation>) -> MutationBatch {
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

/// Split a scene into commit-terminated batches below the protocol record limit.
fn chunked(ids: &mut Ids, operations: &[Mutation]) -> Vec<MutationBatch> {
    const CHUNK: usize = 3_000;
    operations
        .chunks(CHUNK)
        .map(|chunk| {
            let mut ops = chunk.to_vec();
            ops.push(ids.transaction());
            batch(ops)
        })
        .collect()
}

/// Append `view` below `parent` with the given text style words.
fn view(ops: &mut Vec<Mutation>, ids: &mut Ids, parent: HostHandle) -> HostHandle {
    let node = ids.node();
    ops.push(Mutation::CreateView { handle: node, parent });
    node
}

fn label(
    ops: &mut Vec<Mutation>,
    ids: &mut Ids,
    parent: HostHandle,
    value: &str,
    styles: &[(&str, &str)],
) -> HostHandle {
    let node = ids.node();
    ops.push(Mutation::CreateText { handle: node, parent, text: text(value) });
    for (name, setting) in styles {
        ops.push(word(node, name, setting));
    }
    node
}

/// One markdown-shaped assistant message; returns the final paragraph text node.
fn message(
    ops: &mut Vec<Mutation>,
    ids: &mut Ids,
    parent: HostHandle,
    index: usize,
) -> (HostHandle, HostHandle) {
    let block = view(ops, ids, parent);
    ops.push(word(block, "direction", "column"));
    ops.push(int(block, "padding-left", 2));
    ops.push(int(block, "margin", 0));
    let header = view(ops, ids, block);
    ops.push(word(header, "direction", "row"));
    ops.push(int(header, "gap", 1));
    label(ops, ids, header, "assistant", &[("foreground", "green"), ("emphasis", "bold")]);
    label(ops, ids, header, &format!("#{index}"), &[("foreground", "bright-black")]);
    label(ops, ids, block, "## Streaming notes", &[("foreground", "cyan"), ("emphasis", "bold")]);
    label(ops, ids, block, PARAGRAPH[0], &[]);
    let last = label(ops, ids, block, PARAGRAPH[1], &[]);
    for item in 0..3 {
        let row = view(ops, ids, block);
        ops.push(word(row, "direction", "row"));
        ops.push(int(row, "gap", 1));
        label(ops, ids, row, "•", &[("foreground", "yellow")]);
        label(
            ops,
            ids,
            row,
            &format!("List item {item} with `inline code` and **bold** markers"),
            &[],
        );
    }
    let code = view(ops, ids, block);
    ops.push(word(code, "direction", "column"));
    ops.push(word(code, "background", "bright-black"));
    ops.push(int(code, "padding", 1));
    for line in CODE {
        label(ops, ids, code, line, &[("foreground", "white")]);
    }
    (block, last)
}

/// Streaming transcript with a pinned composer: scroll view plus input row.
#[derive(Clone, Debug)]
pub(crate) struct Transcript {
    ids: Ids,
    pub(crate) scroll: HostHandle,
    pub(crate) composer_text: HostHandle,
    last_block: HostHandle,
    stream_node: HostHandle,
    stream_text: String,
    composer: String,
    ticks: usize,
}

impl Transcript {
    pub(crate) fn build(columns: u16, rows: u16, messages: usize) -> (Self, Vec<MutationBatch>) {
        let mut ids = Ids::new();
        let mut ops = Vec::new();
        let root = ids.node();
        ops.push(Mutation::CreateRoot { handle: root });
        ops.push(word(root, "direction", "column"));
        ops.push(int(root, "width", i64::from(columns)));
        ops.push(int(root, "height", i64::from(rows)));
        let title = view(&mut ops, &mut ids, root);
        ops.push(word(title, "background", "blue"));
        ops.push(int(title, "height", 1));
        label(&mut ops, &mut ids, title, " Agent console", &[("foreground", "white")]);
        let scroll = view(&mut ops, &mut ids, root);
        ops.push(word(scroll, "direction", "column"));
        ops.push(word(scroll, "overflow-y", "scroll"));
        ops.push(int(scroll, "height", i64::from(rows) - CHROME_ROWS));
        ops.push(Mutation::SetProperty {
            handle: scroll,
            name: text("followEnd"),
            value: PropertyValue::Bool(true),
        });
        let mut last_block = scroll;
        let mut stream_node = scroll;
        for index in 0..messages {
            (last_block, stream_node) = message(&mut ops, &mut ids, scroll, index);
        }
        let composer = view(&mut ops, &mut ids, root);
        ops.push(word(composer, "direction", "row"));
        ops.push(int(composer, "height", 3));
        ops.push(word(composer, "border", "white"));
        let composer_text = label(&mut ops, &mut ids, composer, "", &[]);
        // Start pinned to the newest content, like a chat that has been following the stream.
        ops.push(Mutation::SetProperty {
            handle: scroll,
            name: text("offsetRow"),
            value: PropertyValue::Integer(30_000),
        });
        let initial = chunked(&mut ids, &ops);
        let transcript = Self {
            ids,
            scroll,
            composer_text,
            last_block,
            stream_node,
            stream_text: PARAGRAPH[1].to_owned(),
            composer: String::new(),
            ticks: 0,
        };
        (transcript, initial)
    }

    /// One streaming tick: grow the last line; every `LINE_TICKS` ticks start a new line.
    pub(crate) fn stream_tick(&mut self) -> Vec<Mutation> {
        self.ticks += 1;
        let mut ops = Vec::new();
        if self.ticks.is_multiple_of(LINE_TICKS) {
            self.stream_text = String::new();
            self.stream_node =
                label(&mut ops, &mut self.ids, self.last_block, &self.stream_text, &[]);
        }
        self.stream_text.push_str(STREAM_TOKEN);
        ops.push(Mutation::SetText { handle: self.stream_node, text: text(&self.stream_text) });
        ops
    }

    /// Mutation for one keystroke in the composer.
    pub(crate) fn keystroke(&mut self) -> Vec<Mutation> {
        self.composer.push('k');
        vec![Mutation::SetText { handle: self.composer_text, text: text(&self.composer) }]
    }

    /// Resize the root view to a new terminal size.
    pub(crate) fn resize(&mut self, columns: u16, rows: u16) -> Vec<Mutation> {
        vec![
            int(handle(1), "width", i64::from(columns)),
            int(handle(1), "height", i64::from(rows)),
            int(self.scroll, "height", i64::from(rows) - CHROME_ROWS),
        ]
    }

    pub(crate) fn commit(&mut self, mut ops: Vec<Mutation>) -> MutationBatch {
        ops.push(self.ids.transaction());
        batch(ops)
    }
}

/// Long Markdown-shaped document: a followed scroll view of `lines` one-row paragraphs, each a
/// row of five runs (two of them styled spans) the way the Markdown component mounts them;
/// the last paragraph streams.
#[derive(Clone, Debug)]
pub(crate) struct Document {
    ids: Ids,
    last_block: HostHandle,
    stream_node: HostHandle,
    stream_text: String,
    ticks: usize,
}

/// Ticks per streamed line of the document; `SYTUI_BENCH_LINE_TICKS` raises it so a run holds one
/// streaming paragraph and no frame mounts a node.
#[expect(
    clippy::disallowed_methods,
    reason = "The benchmark workload reads its tuning from the environment."
)]
fn document_line_ticks() -> usize {
    std::env::var("SYTUI_BENCH_LINE_TICKS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(LINE_TICKS)
}

/// Ticks after which a streaming paragraph is emptied in place (no node mounts), so a long run
/// keeps its text as short as a short one; zero (the default) never empties it.
#[expect(
    clippy::disallowed_methods,
    reason = "The benchmark workload reads its tuning from the environment."
)]
fn document_text_reset_ticks() -> usize {
    std::env::var("SYTUI_BENCH_TEXT_RESET").ok().and_then(|value| value.parse().ok()).unwrap_or(0)
}

impl Document {
    pub(crate) fn build(columns: u16, rows: u16, lines: usize) -> (Self, Vec<MutationBatch>) {
        let mut ids = Ids::new();
        let mut ops = Vec::new();
        let root = ids.node();
        ops.push(Mutation::CreateRoot { handle: root });
        ops.push(word(root, "direction", "column"));
        ops.push(int(root, "width", i64::from(columns)));
        ops.push(int(root, "height", i64::from(rows)));
        let scroll = view(&mut ops, &mut ids, root);
        ops.push(word(scroll, "direction", "column"));
        ops.push(word(scroll, "overflow-y", "scroll"));
        ops.push(int(scroll, "height", i64::from(rows)));
        ops.push(Mutation::SetProperty {
            handle: scroll,
            name: text("followEnd"),
            value: PropertyValue::Bool(true),
        });
        let mut last_block = scroll;
        let mut stream_node = scroll;
        for line in 0..lines {
            last_block = view(&mut ops, &mut ids, scroll);
            ops.push(word(last_block, "direction", "row"));
            label(&mut ops, &mut ids, last_block, &format!("Line {line}: the "), &[]);
            let strong = view(&mut ops, &mut ids, last_block);
            label(&mut ops, &mut ids, strong, "retained", &[("emphasis", "bold")]);
            label(&mut ops, &mut ids, last_block, " engine re-solves ", &[]);
            let code = view(&mut ops, &mut ids, last_block);
            ops.push(word(code, "background", "bright-black"));
            ops.push(int(code, "padding-left", 1));
            ops.push(int(code, "padding-right", 1));
            label(&mut ops, &mut ids, code, "only", &[("foreground", "white")]);
            stream_node = label(&mut ops, &mut ids, last_block, " what changed.", &[]);
        }
        ops.push(Mutation::SetProperty {
            handle: scroll,
            name: text("offsetRow"),
            value: PropertyValue::Integer(i64::try_from(lines).expect("lines")),
        });
        let initial = chunked(&mut ids, &ops);
        let stream_text = "streaming".to_owned();
        (Self { ids, last_block, stream_node, stream_text, ticks: 0 }, initial)
    }

    /// One streaming tick: grow the last line; every `LINE_TICKS` ticks start a new line.
    pub(crate) fn stream_tick(&mut self) -> Vec<Mutation> {
        self.ticks += 1;
        let mut ops = Vec::new();
        if self.ticks.is_multiple_of(document_line_ticks()) {
            self.stream_text = String::new();
            self.stream_node =
                label(&mut ops, &mut self.ids, self.last_block, &self.stream_text, &[]);
        }
        let reset = document_text_reset_ticks();
        if reset > 0 && self.ticks.is_multiple_of(reset) {
            self.stream_text.clear();
        }
        self.stream_text.push_str(STREAM_TOKEN);
        ops.push(Mutation::SetText { handle: self.stream_node, text: text(&self.stream_text) });
        ops.push(self.ids.transaction());
        ops
    }

    pub(crate) fn commit(ops: Vec<Mutation>) -> MutationBatch {
        batch(ops)
    }
}

/// Dense dashboard: a grid of bordered, gradient-filled cards with live values.
#[derive(Clone, Debug)]
pub(crate) struct Dashboard {
    ids: Ids,
    pub(crate) scroll: HostHandle,
    pub(crate) cards: Vec<HostHandle>,
    values: Vec<HostHandle>,
}

impl Dashboard {
    pub(crate) fn build(columns: u16, rows: u16, card_rows: usize) -> (Self, Vec<MutationBatch>) {
        let mut ids = Ids::new();
        let mut ops = Vec::new();
        let root = ids.node();
        ops.push(Mutation::CreateRoot { handle: root });
        ops.push(word(root, "direction", "column"));
        ops.push(int(root, "width", i64::from(columns)));
        ops.push(int(root, "height", i64::from(rows)));
        let scroll = view(&mut ops, &mut ids, root);
        ops.push(word(scroll, "direction", "column"));
        ops.push(word(scroll, "overflow-y", "scroll"));
        ops.push(int(scroll, "flex-grow", 1));
        let mut cards = Vec::new();
        let mut values = Vec::new();
        for row in 0..card_rows {
            let strip = view(&mut ops, &mut ids, scroll);
            ops.push(word(strip, "direction", "row"));
            ops.push(int(strip, "gap", 1));
            for column in 0..4 {
                let card = view(&mut ops, &mut ids, strip);
                ops.push(word(card, "direction", "column"));
                ops.push(int(card, "flex-grow", 1));
                ops.push(int(card, "height", 7));
                ops.push(int(card, "padding", 1));
                ops.push(int(card, "borderWidth", 1));
                ops.push(word(card, "border", "cyan"));
                ops.push(style(card, "gradient", gradient(row * 4 + column)));
                ops.push(style(card, "shadow", shadow()));
                label(
                    &mut ops,
                    &mut ids,
                    card,
                    &format!("Service {row}-{column}"),
                    &[("emphasis", "bold"), ("foreground", "white")],
                );
                let value = label(&mut ops, &mut ids, card, "42.0 ms", &[("foreground", "green")]);
                label(&mut ops, &mut ids, card, "▁▂▃▄▅▆▇█▇▆▅▄▃▂▁", &[("foreground", "yellow")]);
                label(
                    &mut ops,
                    &mut ids,
                    card,
                    "p95 118 ms · 0.3% err",
                    &[("foreground", "bright-black")],
                );
                cards.push(card);
                values.push(value);
            }
        }
        let initial = chunked(&mut ids, &ops);
        (Self { ids, scroll, cards, values }, initial)
    }

    /// Hover feedback: recolor one card border.
    pub(crate) fn hover(&mut self, card: usize, on: bool) -> MutationBatch {
        let target = self.cards[card % self.cards.len()];
        let value = if on { "yellow" } else { "cyan" };
        let ops = vec![word(target, "border", value), self.ids.transaction()];
        batch(ops)
    }

    /// Live metric refresh for a handful of cards.
    pub(crate) fn metrics(&mut self, tick: usize) -> MutationBatch {
        let mut ops = Vec::new();
        for slot in 0..4 {
            let index = (tick * 4 + slot) % self.values.len();
            ops.push(Mutation::SetText {
                handle: self.values[index],
                text: text(&format!("{}.{} ms", 20 + tick % 50, slot)),
            });
        }
        ops.push(self.ids.transaction());
        batch(ops)
    }

    /// Scroll the dashboard to an absolute row.
    pub(crate) fn scroll_to(&mut self, row: i64) -> MutationBatch {
        batch(vec![
            Mutation::SetProperty {
                handle: self.scroll,
                name: text("offsetRow"),
                value: PropertyValue::Integer(row),
            },
            self.ids.transaction(),
        ])
    }
}

fn grey(level: u8) -> StylePaintColor {
    StylePaintColor::Rgba { red: level, green: level / 2, blue: 255 - level, alpha: 255 }
}

fn gradient(seed: usize) -> PropertyValue {
    let base = u8::try_from(seed % 120).expect("seed");
    PropertyValue::Gradient(Some(
        StyleGradientValue::new(vec![
            StyleGradientStop::new(0, grey(base)).expect("stop"),
            StyleGradientStop::new(10_000, grey(base + 100)).expect("stop"),
        ])
        .expect("gradient"),
    ))
}

fn shadow() -> PropertyValue {
    PropertyValue::Shadow(Some(
        StyleShadowValue::new(0, 0, 1, 0, StylePaintColor::Ansi16(0)).expect("shadow"),
    ))
}

/// A counter text above many plain text leaves, like the PTY `leaf-2000-direct` fixture.
#[derive(Clone, Debug)]
pub(crate) struct Leaves {
    ids: Ids,
    counter: HostHandle,
}

impl Leaves {
    pub(crate) fn build(columns: u16, rows: u16, leaves: usize) -> (Self, Vec<MutationBatch>) {
        let mut ids = Ids::new();
        let mut ops = Vec::new();
        let root = ids.node();
        ops.push(Mutation::CreateRoot { handle: root });
        ops.push(word(root, "direction", "column"));
        ops.push(int(root, "width", i64::from(columns)));
        ops.push(int(root, "height", i64::from(rows)));
        let counter = label(&mut ops, &mut ids, root, "keys: 0", &[]);
        for index in 0..leaves {
            label(&mut ops, &mut ids, root, &format!("leaf {index}"), &[]);
        }
        let initial = chunked(&mut ids, &ops);
        (Self { ids, counter }, initial)
    }

    /// Replace the counter text; callers choose whether the new text changes the node's width.
    pub(crate) fn set_counter(&mut self, value: &str) -> MutationBatch {
        let ops = vec![
            Mutation::SetText { handle: self.counter, text: text(value) },
            self.ids.transaction(),
        ];
        batch(ops)
    }
}
