#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Text from strangers takes as many rows on the screen as layout gave it, whatever it holds:
//! more would cover what stands below, fewer would leave a gap or lose its end.

mod handle_fixture;
mod style_fixture;

use handle_fixture::handle;
use style_fixture::style;
use sytui_engine::{Engine, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

/// Words, controls, escape sequences, breaks, joiners, marks, wide letters and direction marks.
const PIECES: &[&str] = &[
    "a",
    "word ",
    " ",
    "   ",
    "-",
    "\u{1b}",
    "\u{1b}[2J",
    "\u{1b}]0;x\u{7}",
    "\u{9b}3A",
    "\0",
    "\u{8}",
    "\u{7f}",
    "\t",
    "\n",
    "\r",
    "\r\n",
    "\u{b}",
    "\u{c}",
    "\u{85}",
    "\u{2028}",
    "\u{2029}",
    "\u{ad}",
    "\u{a0}",
    "\u{200b}",
    "\u{200c}",
    "\u{200d}",
    "\u{2060}",
    "\u{feff}",
    "\u{fe0f}",
    "\u{600}",
    "\u{200e}",
    "\u{202a}",
    "\u{202c}",
    "\u{202e}",
    "\u{2067}",
    "\u{2069}",
    "e\u{301}\u{301}\u{301}",
    "\u{4e2d}\u{6587}",
    "\u{ff21}",
    "\u{1f600}",
    "\u{1f468}\u{200d}\u{1f469}\u{200d}\u{1f467}",
    "\u{1f1e9}\u{1f1ea}",
    "\u{1f1e9}",
    "\u{5d0}\u{5d1}",
    "\u{628}\u{627}",
    "\u{915}\u{94d}\u{937}",
    "\u{1781}\u{17d2}\u{1798}\u{17c2}",
    "\u{e0041}",
    "\u{e000}",
];

/// Stands at the end of every text, and is in no piece.
const END: &str = "#";
const ROWS: u32 = 40;

struct Rng(u64);

impl Rng {
    fn below(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % u64::try_from(bound).expect("bound")).expect("index")
    }
}

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

/// `hostile` in a box as wide as the screen, and the word `tail` below it.
fn page(hostile: &str, columns: u16, white_space: &str) -> Engine {
    let (root, view, label, tail) = (handle(1), handle(2), handle(3), handle(4));
    let mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: view, parent: root },
        Mutation::CreateText { handle: label, parent: view, text: bounded(hostile) },
        Mutation::CreateText { handle: tail, parent: root, text: bounded("tail") },
        style(root, "width", PropertyValue::Integer(columns.into())),
        style(label, "white-space", PropertyValue::Text(bounded(white_space))),
        Mutation::Append { parent: view, child: label },
        Mutation::Append { parent: root, child: view },
        Mutation::Append { parent: root, child: tail },
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ];
    let mut engine = Engine::new();
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

#[test]
fn hostile_text_is_drawn_on_the_rows_it_was_measured_for() {
    for seed in 1..=200 {
        let mut rng = Rng(seed * 0x9e37_79b9);
        let count = rng.below(16);
        let mut hostile: String = (0..count).map(|_| PIECES[rng.below(PIECES.len())]).collect();
        hostile.push_str(END);
        let columns = u16::try_from(10 + rng.below(24)).expect("columns");
        for white_space in ["normal", "pre-wrap"] {
            let case = format!("seed {seed}, {columns} columns, {white_space}: {hostile:?}");
            let mut engine = page(&hostile, columns, white_space);
            let viewport = LayoutViewport { columns: columns.into(), rows: ROWS };
            let layout = engine.layout(viewport).expect("layout");
            let label = layout.placements.all().iter().find(|place| place.id == 3).expect("label");
            let measured = usize::try_from(label.rect.height).expect("height");

            let frame = engine.commit_frame(columns).expect("frame");
            let screen = frame.screen();
            let rows_of = |wanted: &str| -> Vec<usize> {
                (0..screen.rows())
                    .filter(|&row| {
                        (0..screen.columns()).any(|column| {
                            screen.text_at(row, column).is_some_and(|text| text.contains(wanted))
                        })
                    })
                    .collect()
            };
            assert_eq!(rows_of(END), [measured - 1], "the last row, {case}");
            let below: String = (0..4).filter_map(|at| screen.text_at(measured, at)).collect();
            assert_eq!(below, "tail", "the row below, {case}");
        }
    }
}
