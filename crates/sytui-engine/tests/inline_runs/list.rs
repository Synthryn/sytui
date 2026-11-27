//! A list's marker column on the pixel route: each item is a row of a marker and a body.

use super::*;

/// The markers of an ordered list reaching two digits: proportional widths differ per digit.
const MARKERS: [&str; 6] = ["9.", "10.", "11.", "12.", "13.", "20."];

/// A column of items, each a row (gap of one cell) of a marker text and a body text; the marker
/// of item `n` is node `100 + 10 n + 1`, its body `100 + 10 n + 2`. `marker_style` styles each marker.
fn list(marker_style: &[(&str, PropertyValue)]) -> Engine {
    let (root, column) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: column, parent: root },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(TALL))),
        style(root, "background", text("truecolor:101010")),
        style(column, "flex-direction", text("column")),
        Mutation::Append { parent: root, child: column },
    ];
    for (index, marker) in (0_u64..).zip(MARKERS) {
        let item = handle(100 + 10 * index);
        mutations.push(Mutation::CreateView { handle: item, parent: column });
        mutations.push(style(item, "flex-direction", text("row")));
        mutations.push(style(item, "gap", PropertyValue::Integer(1)));
        mutations.extend(sans(handle(101 + 10 * index), item, marker, "pre"));
        for (name, value) in marker_style {
            mutations.push(style(handle(101 + 10 * index), name, value.clone()));
        }
        mutations.extend(sans(handle(102 + 10 * index), item, "body", "pre"));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    engine
}

/// The cell each item's body starts at.
fn body_columns(engine: &mut Engine) -> Vec<i32> {
    let all = placements(engine);
    (0_u64..)
        .zip(MARKERS)
        .map(|(index, _)| {
            all.iter().find(|placement| placement.id == 102 + 10 * index).expect("body").rect.x
        })
        .collect()
}

/// Where the ink of item `index`'s marker ends, in pixels: the rightmost inked column left of its body.
fn marker_ink_end(frame: &CommittedFrame, index: u32, body: i32) -> i64 {
    let body_edge = i64::from(body) * i64::from(CELL.0);
    *ink_columns(frame, index).range(..body_edge).next_back().expect("the marker draws ink")
}

#[test]
fn bodies_follow_the_proportional_width_of_unsized_markers() {
    // The cause of the ragged list: "10." and "12." are wider than "11." and "13." in the
    // proportional face, so the cells a marker rounds up to differ and push the body along.
    let mut engine = list(&[]);
    let columns = body_columns(&mut engine);
    assert!(columns.windows(2).any(|pair| pair[0] != pair[1]), "bodies start at {columns:?}");
}

#[test]
fn a_marker_column_sized_to_the_widest_marker_puts_every_body_in_one_column() {
    let widest = MARKERS.iter().map(|marker| marker.len()).max().expect("markers");
    let mut engine =
        list(&[("width", PropertyValue::Integer(i64::try_from(widest).expect("width")))]);
    let columns = body_columns(&mut engine);
    assert!(columns.windows(2).all(|pair| pair[0] == pair[1]), "bodies start at {columns:?}");
    assert_eq!(columns[0], i32::try_from(widest).expect("width") + 1, "the column, then the gap");
}

#[test]
fn right_aligned_markers_end_on_one_pixel_column() {
    let widest = i64::try_from(MARKERS.iter().map(|marker| marker.len()).max().expect("markers"))
        .expect("width");
    let mut engine = list(&[("width", PropertyValue::Integer(widest)), ("textAlign", text("end"))]);
    let body = body_columns(&mut engine)[0];
    let frame = frame_sized(&mut engine, CELL, (COLUMNS, TALL));
    let ends: Vec<i64> =
        (0_u32..).zip(MARKERS).map(|(index, _)| marker_ink_end(&frame, index, body)).collect();
    let (least, most) = (ends.iter().min().expect("ends"), ends.iter().max().expect("ends"));
    assert!(most - least <= 1, "marker ink ends at {ends:?}");
}

#[test]
fn a_marker_column_that_changes_moves_every_body_with_it() {
    // A list that grows from nine items to ten widens its column: bodies already drawn follow.
    let mut engine = list(&[("width", PropertyValue::Integer(2))]);
    assert!(body_columns(&mut engine).iter().all(|column| *column == 3));
    let mut mutations: Vec<Mutation> = (0_u64..)
        .zip(MARKERS)
        .map(|(index, _)| style(handle(101 + 10 * index), "width", PropertyValue::Integer(3)))
        .collect();
    mutations.push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    assert!(body_columns(&mut engine).iter().all(|column| *column == 4));
}
