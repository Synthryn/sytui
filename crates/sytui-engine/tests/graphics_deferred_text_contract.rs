#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Proportional text whose image the terminal defers is drawn as cell text, one letter per
//! cell, so every letter shows until the image lands; shown again, the image owns the text.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
use std::collections::BTreeSet;

use graphics_transform_common::*;
use sytui_engine::{
    AnsiStyleTable, CommittedFrame, Engine, GraphicsDeferral, GraphicsFramePlan, NoGraphicsDeferral,
};
use sytui_protocol::{BoundedText, MAX_TEXT_BYTES, Mutation};

/// Defers every placement the plan carries, as a terminal out of upload budget.
struct DefersAll;

impl GraphicsDeferral for DefersAll {
    fn deferred_source_orders(&self, plan: &GraphicsFramePlan) -> BTreeSet<usize> {
        plan.placements().iter().map(|placement| placement.source_order()).collect()
    }
}

/// A flat card holding `label` in the proportional sans, which is pixels wherever it is drawn.
fn sans_card(label: &str) -> Engine {
    sans_card_styled(label, &[])
}

/// `sans_card` with extra styles on the card.
fn sans_card_styled(label: &str, card_styles: &[(&str, &str)]) -> Engine {
    let mut engine = flat_scene(card_styles);
    amend(
        &mut engine,
        vec![
            Mutation::CreateText {
                handle: handle(4),
                parent: handle(3),
                text: BoundedText::try_from_str(label, MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Append { parent: handle(3), child: handle(4) },
            style(handle(4), "fontFamily", text("sans")),
            style(handle(4), "foreground", text("truecolor:ffffff")),
        ],
    );
    engine
}

/// The letters the terminal draws as cells, in reading order; concealed cells hold text a
/// surface draws.
fn cell_letters(frame: &CommittedFrame) -> String {
    let table = AnsiStyleTable::new();
    (0..usize::from(ROWS))
        .flat_map(|row| (0..usize::from(COLUMNS)).map(move |column| (row, column)))
        .filter(|&(row, column)| {
            !table.get(frame.screen().cell(row, column).expect("cell").style()).conceal
        })
        .filter_map(|(row, column)| frame.screen().text_at(row, column))
        .collect::<String>()
        .replace(' ', "")
}

#[test]
fn deferred_proportional_text_shows_every_letter_in_cells() {
    for label in ["Next theme", "Mmm Wii lll", "Switch theme"] {
        let shown = kitty_frame(&mut sans_card(label));
        assert_eq!(cell_letters(&shown), "", "{label}: the image owns the text at rest");

        let deferred = kitty_frame_deferring(&mut sans_card(label), &DefersAll);
        assert_eq!(cell_letters(&deferred), label.replace(' ', ""), "{label}");
    }
}

#[test]
fn the_image_replaces_the_cell_text_when_it_lands() {
    let mut engine = sans_card("Next theme");
    let deferred = kitty_frame_deferring(&mut engine, &DefersAll);
    assert_eq!(cell_letters(&deferred), "Nexttheme");
    let landed = kitty_frame_deferring(&mut engine, &NoGraphicsDeferral);
    assert_eq!(cell_letters(&landed), "", "no letter is left in cells under the image");
    let again = kitty_frame_deferring(&mut engine, &DefersAll);
    assert_eq!(cell_letters(&again), "Nexttheme");
}

#[test]
fn a_label_shaped_narrower_than_its_cells_runs_past_its_box_instead_of_losing_letters() {
    // Narrow letters shape into about half the cells they take one per cell, and the label's box
    // is as wide as its shaped text.
    let label = "lilililili";
    let mut engine = sans_card_styled(label, &[("align-items", "start")]);
    let deferred = kitty_frame_deferring(&mut engine, &DefersAll);
    assert_eq!(cell_letters(&deferred), label);
}
