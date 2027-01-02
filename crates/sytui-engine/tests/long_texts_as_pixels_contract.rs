#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Long texts are drawn as pixels together, however many of their letters are out of view.

mod handle_fixture;
mod style_fixture;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

mod promoted_text_common;
use promoted_text_common::*;

#[test]
fn two_long_texts_in_view_do_not_turn_the_page_into_cells() {
    let mut engine = labelled_card(
        "",
        &[("direction", text("column")), ("foreground", text("truecolor:ffffff"))],
    );
    let mut mutations = Vec::new();
    for node in [3, 4] {
        let item = handle(node);
        let long = BoundedText::try_from_str(&"some words ".repeat(3_700), MAX_TEXT_BYTES);
        let long = long.expect("text");
        mutations.push(Mutation::CreateText { handle: item, parent: handle(2), text: long });
        mutations.push(style(item, "height", PropertyValue::Integer(1)));
        mutations.push(style(item, "overflow", text("hidden")));
        mutations.push(style(item, "opacity", PropertyValue::Integer(128)));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    let frame = frame(&mut engine);
    assert!(!frame.graphics().is_cell_only_fallback(), "the page stays on pixels");
    for resource in frame.graphics().resources() {
        let inked = |y| (0..resource.width()).any(|x| pixel(resource, x, y)[3] > 0);
        assert!((0..resource.height()).any(inked), "a text in view has ink");
    }
    assert_eq!(frame.graphics().placements().len(), 2);
}
