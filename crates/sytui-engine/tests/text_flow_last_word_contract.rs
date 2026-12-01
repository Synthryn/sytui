#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Wrapped text keeps its last word at every width, in a padded and bordered column.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::{Engine, LayoutViewport};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

const HELP: &str = "Folder of user themes, one .json file per theme; empty means <home>/themes.";

/// The rows a settings card draws at `columns`: a bordered, padded column holding a label and
/// the help text, which carries `help_styles`.
fn rows_at(columns: u32, help_styles: &[(&str, PropertyValue)]) -> Vec<String> {
    let (root, card, label, help) = (handle(1), handle(2), handle(3), handle(4));
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: card, parent: root },
        Mutation::CreateText { handle: label, parent: card, text: text("User themes folder") },
        Mutation::CreateText { handle: help, parent: card, text: text(HELP) },
        style(root, "width", PropertyValue::Integer(i64::from(columns))),
        style(root, "height", PropertyValue::Integer(30)),
        style(card, "borderWidth", PropertyValue::Integer(1)),
        style(card, "border", PropertyValue::Text(text("white"))),
        style(card, "padding", PropertyValue::Integer(1)),
    ];
    operations.extend(help_styles.iter().map(|(name, value)| style(help, name, value.clone())));
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns, rows: 30 }).expect("layout");
    let frame = engine.commit_frame(u16::try_from(columns).expect("columns")).expect("frame");
    (0..30)
        .map(|row| {
            (0..columns as usize)
                .map(|column| frame.screen().text_at(row, column).unwrap_or(" ").to_owned())
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .filter(|row| !row.trim().is_empty())
        .collect()
}

fn letters(rows: &[String]) -> String {
    rows.concat().chars().filter(|c| !c.is_whitespace() && !"│┌┐└┘─".contains(*c)).collect()
}

#[test]
fn every_width_paints_every_word_of_the_help_text() {
    let styled = [("foreground", PropertyValue::Text(text("gray")))];
    let indented = [("paddingLeft", PropertyValue::Integer(3))];
    for help_styles in [&[][..], &styled[..], &indented[..]] {
        for columns in 20..=60 {
            let rows = rows_at(columns, help_styles);
            assert!(
                letters(&rows).contains(&letters(&[HELP.to_owned()])),
                "{columns} columns lose words:\n{}",
                rows.join("\n")
            );
        }
    }
}
