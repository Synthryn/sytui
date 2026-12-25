#![expect(clippy::expect_used, reason = "fixtures fail at once")]
//! `text-align` inherits, and it is part of a picture's identity.
mod handle_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod promoted_text_common;
mod style_fixture;
use promoted_text_common::*;
use sytui_engine::{CommittedFrame, Engine, GraphicsFrameResource};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

/// Boxes of 12 by 2 cells, one under the other; `(on the box, on its text)` name the alignment of each.
fn boxes(label: &str, aligns: &[(Option<&str>, Option<&str>)]) -> Engine {
    let root = handle(1);
    let int = PropertyValue::Integer;
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "width", int(i64::from(COLUMNS))),
        style(root, "height", int(i64::from(ROWS))),
        style(root, "flexDirection", text("column")),
        style(root, "background", text("truecolor:101010")),
    ];
    for (index, (on_box, on_text)) in (0_u64..).zip(aligns) {
        let (card, line) = (handle(10 + index * 2), handle(11 + index * 2));
        mutations.extend([
            Mutation::CreateView { handle: card, parent: root },
            Mutation::CreateView { handle: line, parent: card },
            Mutation::SetProperty {
                handle: line,
                name: BoundedText::try_from_str("text", MAX_TEXT_BYTES).expect("name"),
                value: text(label),
            },
            style(card, "width", int(12)),
            style(card, "height", int(2)),
            style(card, "background", text("truecolor:204080")),
            style(line, "width", int(12)),
            style(line, "foreground", text("truecolor:ffffff")),
            Mutation::Append { parent: root, child: card },
            Mutation::Append { parent: card, child: line },
        ]);
        mutations.extend(on_box.map(|align| style(card, "textAlign", text(align))));
        mutations.extend(on_text.map(|align| style(line, "textAlign", text(align))));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    engine
}

/// Left and right edge of the light ink in each placed picture that has any, top to bottom.
fn inks(frame: &CommittedFrame) -> Vec<(u32, u32)> {
    let picture = |id| -> &GraphicsFrameResource {
        frame.graphics().resources().iter().find(|one| one.resource() == id).expect("resource")
    };
    frame
        .graphics()
        .placements()
        .iter()
        .filter_map(|placement| {
            let picture = picture(placement.resource());
            let xs = (0..picture.width())
                .filter(|&x| {
                    (0..picture.height()).any(|y| {
                        let [red, _, _, alpha] = pixel(picture, x, y);
                        alpha > 64 && red > 128
                    })
                })
                .collect::<Vec<_>>();
            Some((*xs.first()?, *xs.last()? + 1))
        })
        .collect()
}

#[test]
fn text_takes_the_alignment_of_its_box() {
    let width = 12 * CELL.0;
    for (align, want) in [("center", width / 2), ("end", width)] {
        let frame = frame(&mut boxes("i", &[(Some(align), None)]));
        let ink = inks(&frame);
        let &(left, right) = ink.first().expect("ink");
        let edge = if align == "center" { u32::midpoint(left, right) } else { right };
        assert!(edge.abs_diff(want) <= 2, "{align}: ink {left}..{right} against {want}");
    }
}

#[test]
fn the_same_word_aligned_differently_is_two_pictures() {
    let frame = frame(&mut boxes("i", &[(None, None), (None, Some("center"))]));
    let ink = inks(&frame);
    assert_eq!(ink.len(), 2, "{ink:?}");
    assert_ne!(ink.first(), ink.last(), "{ink:?}");
}
