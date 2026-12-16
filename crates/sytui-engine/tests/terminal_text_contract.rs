#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A host that wants the terminal's own font everywhere turns pixel text off on a graphics
//! route: every label stays cells (bold and italic as cell attributes, sizes ignored), and the
//! rounded box under it is still drawn in pixels.

use sytui_engine::{AnsiStyleTable, CellRole, CommittedFrame, Engine, GraphicsFrameResource};
use sytui_protocol::PropertyValue;

mod promoted_text_common;
use promoted_text_common::*;

/// A `text-xl` semibold italic sans label in a rounded two-row card; `pixel_text` as the host sets it.
fn label_card(pixel_text: bool) -> Engine {
    let mut engine = labelled_card(
        "Hello",
        &[
            ("radius", PropertyValue::Integer(16)),
            ("height", PropertyValue::Integer(2)),
            ("foreground", text("truecolor:ffffff")),
            ("fontPx", PropertyValue::Integer(20)),
            ("fontWeight", PropertyValue::Integer(600)),
            ("emphasis", text("bold italic")),
        ],
    );
    engine.set_pixel_text(pixel_text);
    engine
}

fn has_ink(resource: &GraphicsFrameResource) -> bool {
    (0..resource.height())
        .flat_map(|y| (0..resource.width()).map(move |x| (x, y)))
        .any(|(x, y)| pixel(resource, x, y) == [255, 255, 255, 255])
}

/// The label as the terminal draws it: unconcealed cell text of row 0, and its first cell's style.
fn cell_label(frame: &CommittedFrame) -> (String, bool, bool, bool) {
    let table = AnsiStyleTable::new();
    let mut shown = String::new();
    let (mut bold, mut italic, mut concealed) = (false, false, false);
    for column in 0..usize::from(COLUMNS) {
        let cell = frame.screen().cell(0, column).expect("cell");
        if matches!(cell.role(), CellRole::Continuation { .. }) {
            continue;
        }
        let style = table.get(cell.style());
        match frame.screen().text_at(0, column) {
            Some(glyph) if !style.conceal => {
                shown.push_str(glyph);
                bold |= style.bold;
                italic |= style.italic;
            }
            Some(_) => concealed = true,
            None => shown.push(' '),
        }
    }
    (shown.trim().to_owned(), bold, italic, concealed)
}

#[test]
fn display_typography_is_a_pixel_label_by_default() {
    let frame = frame(&mut label_card(true));
    let (shown, _, _, concealed) = cell_label(&frame);
    assert_eq!(shown, "", "the surface draws the label");
    assert!(concealed, "the cells under it are concealed");
    assert!(frame.graphics().resources().iter().any(has_ink));
}

#[test]
fn with_pixel_text_off_a_display_label_in_a_rounded_box_is_cell_text() {
    let mut engine = label_card(false);
    let frame = frame(&mut engine);
    let (shown, bold, italic, concealed) = cell_label(&frame);

    assert_eq!(shown, "Hello", "the terminal draws the label");
    assert!(bold && italic, "weight and style become cell attributes");
    assert!(!concealed, "nothing hides the cells");
    assert!(
        !frame.graphics().resources().iter().any(has_ink),
        "no glyph raster: {:?}",
        frame.graphics().placements()
    );
    // The size is ignored by layout: five characters, five cells.
    let layout = engine
        .layout(sytui_engine::LayoutViewport { columns: 20, rows: 5 })
        .expect("layout");
    let label = layout.placements.iter().find(|placement| placement.id == 2).expect("card");
    assert_eq!((label.rect.width, label.rect.height), (12, 2));
    // The rounded box is still one pixel surface under the cells: transparent corner, card fill.
    let [placement] = frame.graphics().placements() else { panic!("one surface") };
    assert_eq!(
        (placement.destination().width, placement.destination().height),
        (12 * CELL.0, 2 * CELL.1)
    );
    let surface = frame
        .graphics()
        .resources()
        .iter()
        .find(|resource| resource.resource() == placement.resource())
        .expect("surface");
    assert_eq!(pixel(surface, 0, 0)[3], 0, "rounded corner");
    assert_eq!(pixel(surface, surface.width() / 2, surface.height() - 2), [32, 64, 128, 255]);
}

#[test]
fn with_pixel_text_off_text_under_group_opacity_stays_cell_text() {
    let mut engine = labelled_card(
        "Hello",
        &[("opacity", PropertyValue::Integer(128)), ("foreground", text("truecolor:ffffff"))],
    );
    engine.set_pixel_text(false);
    let frame = frame(&mut engine);
    let (shown, _, _, concealed) = cell_label(&frame);
    assert_eq!(shown, "Hello");
    assert!(!concealed && !frame.graphics().resources().iter().any(has_ink));
}

/// Sans labels whose proportional advances differ from the cell width must still land one
/// glyph per consecutive cell, in order, with none dropped.
#[test]
fn with_pixel_text_off_sans_labels_fill_consecutive_cells() {
    for label in ["Sessions", "Default", "Settings", "Notifications"] {
        let mut engine = labelled_card(
            label,
            &[
                ("width", PropertyValue::Integer(16)),
                ("foreground", text("truecolor:ffffff")),
                ("fontFamily", text("sans")),
            ],
        );
        engine.set_pixel_text(false);
        let frame = frame(&mut engine);
        let (shown, _, _, concealed) = cell_label(&frame);
        assert_eq!(shown, label);
        assert!(!concealed);
        for (column, expected) in label.chars().enumerate() {
            assert_eq!(
                frame.screen().text_at(0, column),
                Some(expected.to_string().as_str()),
                "{label} column {column}"
            );
        }
    }
}
