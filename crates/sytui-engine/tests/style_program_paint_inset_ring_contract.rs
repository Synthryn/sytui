#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Part of the `style_program_paint_contract` contract, group `inset_ring`; shared fixtures live in `style_program_paint_common`.

mod style_program_paint_common;
use style_program_paint_common::*;

use sytui_engine::{AnsiColor, AnsiStyleTable, CommittedFrame, Engine};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, StylePaintColor,
    TransactionId,
};

const P4: u32 = 6;

/// Every program of the fixtures, as registrable packets and the ids to attach.
fn composed(indices: &[u32]) -> (Vec<Vec<u8>>, Vec<u32>) {
    fixture_packets_of(indices).into_iter().map(|(id, packet)| (packet, id)).unzip()
}

fn fixture_packets_of(indices: &[u32]) -> Vec<(u32, Vec<u8>)> {
    indices.iter().flat_map(|index| fixture_packets(*index)).collect()
}

#[test]
fn an_inset_shadow_paints_the_padding_box_edge_the_offset_points_away_from() {
    // `inset-shadow-sm`: `inset 0 2px 4px`; the 2px offset is one row, so the hole moves
    // down one row and the strip it uncovers is the top row of the box.
    let frame = shadowed("inset 0 2px 4px rgb(0 0 0 / 0.05)", "truecolor:ffffff");
    for column in 2..8 {
        assert_eq!(background(&frame, 2, column), rgb((191, 191, 191)), "top row, column {column}");
        assert_eq!(background(&frame, 3, column), rgb(WHITE), "middle row, column {column}");
        assert_eq!(background(&frame, 4, column), rgb(WHITE), "bottom row, column {column}");
    }
    // Nothing outside the box changes.
    assert_eq!(background(&frame, 1, 5), rgb(WHITE));
    assert_eq!(background(&frame, 2, 1), rgb(WHITE));
}

#[test]
fn a_ring_is_a_line_frame_on_the_edges_of_its_own_box_and_never_covers_a_neighbour() {
    // `ring-2 ring-red-500`: `0 0 0 2px`. Cells have no room to draw around the box
    // without painting over whatever sits beside it, so the box wears the ring.
    let mut scene = boxed(6, 3);
    scene.push(style(1, "padding", PropertyValue::Integer(2)));
    scene.push(style(1, "background", word("truecolor:ffffff")));
    scene.push(style(2, "background", word("white")));
    let (packets, ids) = composed(&[32, 33]);
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    let frame = commit(&mut engine, 20);
    let screen = frame.screen();
    // Box: columns 2..=7, rows 2..=4.
    for (row, column, glyph) in [
        (2, 2, "┌"),
        (2, 4, "─"),
        (2, 7, "┐"),
        (3, 2, "│"),
        (3, 7, "│"),
        (4, 2, "└"),
        (4, 5, "─"),
        (4, 7, "┘"),
    ] {
        assert_eq!(screen.text_at(row, column), Some(glyph), "edge {row},{column}");
        assert_eq!(foreground(&frame, row, column), rgb(RED_500), "edge {row},{column}");
        assert_eq!(background(&frame, row, column), AnsiColor::Ansi16(7));
    }
    for (row, column) in [(1, 1), (1, 5), (1, 8), (3, 1), (3, 8), (5, 1), (5, 4), (5, 8)] {
        assert_eq!(background(&frame, row, column), rgb(WHITE), "beside the box {row},{column}");
        assert!(
            matches!(screen.text_at(row, column), None | Some(" ")),
            "beside the box {row},{column}"
        );
    }
    for (row, column) in [(3, 3), (3, 5), (3, 6)] {
        assert_eq!(background(&frame, row, column), AnsiColor::Ansi16(7), "box {row},{column}");
        assert!(matches!(screen.text_at(row, column), None | Some(" ")), "box {row},{column}");
    }
}

#[test]
fn an_inset_ring_is_a_line_frame_and_leaves_the_interior_cells_alone() {
    // `ring-2 ring-inset`: `inset 0 0 0 2px`. A shaded one-cell frame would fill the edge
    // cells with the ring colour; the line frame keeps every background.
    let frame = shadowed("inset 0 0 0 2px #ff0000", "truecolor:ffffff");
    let screen = frame.screen();
    for (row, column, glyph) in [(2, 2, "┌"), (2, 4, "─"), (3, 2, "│"), (4, 7, "┘")] {
        assert_eq!(screen.text_at(row, column), Some(glyph), "edge {row},{column}");
        assert_eq!(foreground(&frame, row, column), rgb((255, 0, 0)), "edge {row},{column}");
    }
    for (row, column) in [(2, 2), (2, 5), (3, 2), (3, 4), (3, 7), (4, 4), (4, 7)] {
        assert_eq!(background(&frame, row, column), rgb(WHITE), "box {row},{column}");
    }
}

#[test]
fn a_one_row_box_wears_the_ring_on_its_side_columns_only() {
    let mut scene = boxed(6, 1);
    scene.push(style(1, "padding", PropertyValue::Integer(2)));
    scene.push(style(1, "background", word("truecolor:ffffff")));
    scene.push(style(2, "background", word("white")));
    let (packets, ids) = composed(&[32, 33]);
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    let frame = commit(&mut engine, 20);
    let screen = frame.screen();
    assert_eq!(screen.text_at(2, 2), Some("│"));
    assert_eq!(screen.text_at(2, 7), Some("│"));
    assert!(matches!(screen.text_at(2, 4), None | Some(" ")));
}

/// `outline-2`, an optional `outline-offset-2`, and extra outline declarations on box 2.
fn outlined(extra: &[(&str, &str)], offset: bool) -> CommittedFrame {
    let mut packets = vec![record(
        120,
        "outline-2",
        &[("outline-style", "solid"), ("outline-width", "2px"), ("outline-color", "#2b7fff")],
    )];
    let mut ids = vec![120];
    if offset {
        packets.push(record(121, "outline-offset-2", &[("outline-offset", "2px")]));
        ids.push(121);
    }
    for (id, (property, value)) in (122..).zip(extra) {
        packets.push(record(id, "outline-extra", &[(property, value)]));
        ids.push(id);
    }
    let mut scene = boxed(6, 3);
    scene.push(style(1, "padding", PropertyValue::Integer(2)));
    scene.push(style(2, "background", word("white")));
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    commit(&mut engine, 20)
}

#[test]
fn an_outline_draws_outside_the_border_box_at_its_offset_without_moving_layout() {
    // Box: columns 2..=7, rows 2..=4. `outline-offset-2` is one cell (2px of an 8x16 cell is
    // never less than one) and the 2px width is one cell, so the outline's one-cell ring
    // sits two cells out: columns 0..=9, rows 0..=6, with a one-cell gap to the box.
    let frame = outlined(&[], true);
    let screen = frame.screen();
    for (row, column, glyph) in [
        (0, 0, "┌"),
        (0, 5, "─"),
        (0, 9, "┐"),
        (3, 0, "│"),
        (3, 9, "│"),
        (6, 0, "└"),
        (6, 5, "─"),
        (6, 9, "┘"),
    ] {
        assert_eq!(screen.text_at(row, column), Some(glyph), "outline {row},{column}");
        assert_eq!(foreground(&frame, row, column), rgb(BLUE_500), "colour {row},{column}");
    }
    for (row, column) in [(1, 1), (1, 5), (3, 1), (3, 8), (5, 5)] {
        assert_eq!(screen.text_at(row, column), None, "gap {row},{column}");
    }
    // Layout is untouched: the box keeps its cells and fill.
    assert_eq!(background(&frame, 2, 2), AnsiColor::Ansi16(7));
    assert_eq!(background(&frame, 4, 7), AnsiColor::Ansi16(7));

    // Without an offset the ring hugs the box: columns 1..=8, rows 1..=5.
    let frame = outlined(&[], false);
    let screen = frame.screen();
    assert_eq!(screen.text_at(1, 1), Some("┌"));
    assert_eq!(screen.text_at(1, 8), Some("┐"));
    assert_eq!(screen.text_at(5, 1), Some("└"));
    assert_eq!(screen.text_at(5, 8), Some("┘"));
    assert_eq!(screen.text_at(0, 0), None);

    // Style and colour apply: a dashed outline uses dashed runs; `outline-none` draws nothing.
    let frame = outlined(&[("outline-style", "dashed")], false);
    assert_eq!(frame.screen().text_at(1, 4), Some("┄"));
    assert_eq!(frame.screen().text_at(3, 1), Some("┆"));
    let frame = outlined(&[("outline-style", "none")], false);
    assert_eq!(frame.screen().text_at(1, 1), None);
}

#[test]
fn composed_gradient_utilities_resolve_the_stops_variable_across_candidates() {
    let mut scene = boxed(5, 1);
    scene.push(style(2, "background", word("default")));
    // Real compiler output of `bg-linear-to-r`, `from-red-500` and `to-blue-500`: the stops
    // variable is written by `from-`/`to-` and read by `bg-linear-to-r`.
    let (packets, ids) = composed(&[11, 12, 13]);
    let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
    let frame = commit(&mut engine, 20);
    for column in 0..5_u32 {
        let t = (f64::from(column) + 0.5) / 5.0;
        let channel = |from: u8, to: u8| {
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "an interpolated byte"
            )]
            let byte = (f64::from(from) + (f64::from(to) - f64::from(from)) * t).round() as u8;
            byte
        };
        let expected = (
            channel(RED_500.0, BLUE_500.0),
            channel(RED_500.1, BLUE_500.1),
            channel(RED_500.2, BLUE_500.2),
        );
        let AnsiColor::TrueColor { red, green, blue } =
            background(&frame, 0, usize::try_from(column).unwrap())
        else {
            panic!(
                "cell {column} has no truecolor background: {:?}",
                engine.take_style_diagnostics()
            );
        };
        assert_eq!((red, green, blue), expected, "cell {column}");
    }
}

#[test]
fn composed_ring_and_shadow_colour_utilities_retain_a_typed_shadow() {
    for (candidates, spread, alpha) in
        [(&[32, 33][..], 2, 255..=255), (&[15, 34][..], 0, 127..=128)]
    {
        let mut scene = boxed(6, 3);
        scene.push(style(2, "background", word("white")));
        let (packets, ids) = composed(candidates);
        let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
        let styles = engine.node(handle(2)).expect("node").styles().clone();
        let Some(PropertyValue::Shadow(Some(shadow))) = styles.get("shadow") else {
            panic!(
                "{candidates:?} retain a typed shadow: {styles:?} {:?}",
                engine.take_style_diagnostics()
            );
        };
        assert_eq!(shadow.spread(), spread, "{candidates:?}");
        let StylePaintColor::Rgba { red, green, blue, alpha: got } = shadow.color() else {
            panic!("{candidates:?} shadow colour is not rgba: {:?}", shadow.color());
        };
        assert_eq!((red, green, blue), RED_500, "{candidates:?}");
        assert!(alpha.contains(&got), "{candidates:?} alpha {got}");
        // The only diagnostic allowed is the undecided `@supports` verdict of the oklab branch.
        let diagnostics = engine.take_style_diagnostics();
        assert!(
            diagnostics.iter().all(|d| d.code == "SYTUI_CONDITION_SUPPORTS_UNDECIDED"),
            "{candidates:?} {diagnostics:?}"
        );
    }
}

#[test]
fn padded_programs_render_with_cell_padding_resolved_by_the_layout_rule() {
    // `p-4` is 16px = 2 columns x 1 row; `min(24px, 50%)` of a 10-column parent is 3 columns.
    let mut scene = boxed(10, 4);
    scene.push(Mutation::CreateView { handle: handle(3), parent: handle(2) });
    scene.push(Mutation::Append { parent: handle(2), child: handle(3) });
    scene.push(Mutation::SetProperty {
        handle: handle(3),
        name: text("text"),
        value: PropertyValue::Text(text("x")),
    });
    scene.extend(size(3, 4, 1));
    let mut engine = engine_for(vec![fixture(P4)], scene, &[(2, &[P4])], 20, 8);
    let frame = commit(&mut engine, 20);
    assert_eq!(frame.screen().text_at(1, 2), Some("x"), "p-4 offsets the child by (2, 1)");

    let mut scene = boxed(10, 4);
    scene.push(Mutation::CreateView { handle: handle(3), parent: handle(2) });
    scene.push(Mutation::Append { parent: handle(2), child: handle(3) });
    scene.push(Mutation::SetProperty {
        handle: handle(3),
        name: text("text"),
        value: PropertyValue::Text(text("x")),
    });
    scene.extend(size(3, 4, 1));
    let mut engine = engine_for(
        vec![record(104, "pl-min", &[("padding-left", "min(24px, 50%)")])],
        scene,
        &[(2, &[104])],
        20,
        8,
    );
    let frame = commit(&mut engine, 20);
    assert_eq!(frame.screen().text_at(0, 3), Some("x"), "min() resolves to 3 columns");
}

#[test]
fn a_translucent_text_colour_composites_over_the_boxs_own_background() {
    let mut scene = boxed(6, 1);
    scene.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("text"),
        value: PropertyValue::Text(text("hi")),
    });
    scene.push(style(2, "background", word("truecolor:2b7fff")));
    scene.push(style(2, "foreground", word("truecolor:fb2c3680")));
    let mut engine = engine_for(vec![], scene, &[], 20, 8);
    let frame = commit(&mut engine, 20);
    assert_eq!(frame.screen().text_at(0, 0), Some("h"));
    assert_eq!(foreground(&frame, 0, 0), rgb(composite(RED_500, BLUE_500, 128)));
    assert_eq!(background(&frame, 0, 0), rgb(BLUE_500));
}

#[test]
fn text_transform_programs_retain_every_keyword_for_layout_and_paint() {
    for word in ["uppercase", "lowercase", "capitalize"] {
        let program = record(105, word, &[("text-transform", word)]);
        let engine = engine_for(vec![program], boxed(5, 1), &[(2, &[105])], 20, 8);
        let styles = engine.node(handle(2)).expect("node").styles().clone();
        assert_eq!(styles.get("text-transform"), Some(&PropertyValue::Text(text(word))), "{word}");
    }
}

struct Quota {
    held: usize,
}

impl sytui_engine::RichStyleBudget for Quota {
    fn reserve(&mut self, additional: usize) -> sytui_engine::EngineResult<()> {
        self.held += additional;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        self.held = self
            .held
            .checked_sub(bytes)
            .ok_or_else(|| sytui_engine::EngineError::internal("underflow"))?;
        Ok(())
    }
}

/// A projected gradient owns exactly its stops, so a clone's reservation covers what deleting
/// the node later releases.
#[test]
fn a_projected_gradient_is_released_as_charged_after_a_rich_clone() {
    let mut scene = boxed(5, 1);
    scene.push(style(2, "background", word("default")));
    let gradient = record(
        105,
        "bg-linear-to-r from-red-500 via-green-500 to-blue-500",
        &[("background-image", "linear-gradient(to right, #fb2c36, #00ff00, #2b7fff)")],
    );
    let mut engine = engine_for(vec![gradient], scene, &[(2, &[105])], 20, 8);
    let _ = commit(&mut engine, 20);
    let mut quota = Quota { held: 0 };
    let mut clone = engine.try_clone_rich(&mut quota).expect("clone");
    assert_eq!(quota.held, engine.rich_style_resident_bytes().expect("resident"));
    clone
        .apply_batch_with_rich_budget(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::Remove { parent: handle(1), child: handle(2) },
                    Mutation::Delete { handle: handle(2) },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("batch"),
            &mut quota,
        )
        .expect("delete releases what the clone charged");
    let remaining = clone.rich_style_resident_bytes().expect("resident");
    drop(clone);
    sytui_engine::RichStyleBudget::release_after_drop(&mut quota, remaining).expect("retirement");
}

fn no_effect_properties(engine: &mut Engine) -> Vec<String> {
    engine
        .take_style_diagnostics()
        .into_iter()
        .filter(|diagnostic| diagnostic.code == "SYTUI_STYLE_NO_EFFECT")
        .map(|diagnostic| format!("{}:{}", diagnostic.candidate, diagnostic.property))
        .collect()
}

#[test]
fn a_flex_only_utility_on_a_block_container_is_reported_once_with_its_remedy() {
    let packets = vec![
        record(900, "flex-col", &[("flex-direction", "column")]),
        record(901, "gap-1", &[("row-gap", "4px"), ("column-gap", "4px")]),
    ];
    let mut engine = engine_for(packets, boxed(6, 3), &[(2, &[900, 901])], 20, 8);
    let diagnostics = engine.take_style_diagnostics();
    let reported: Vec<_> = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.code == "SYTUI_STYLE_NO_EFFECT")
        .map(|diagnostic| (diagnostic.candidate.as_str(), diagnostic.property.as_str()))
        .collect();
    // One per program: the first flex-only property each one sets.
    assert_eq!(reported, [("flex-col", "flex-direction"), ("gap-1", "row-gap")]);
    assert!(diagnostics.iter().all(|diagnostic| diagnostic.remedy.contains("`flex`")));
}

#[test]
fn the_same_utilities_on_a_flex_container_are_not_reported() {
    let packets = vec![
        record(910, "flex", &[("display", "flex")]),
        record(911, "flex-col", &[("flex-direction", "column")]),
        record(912, "gap-1", &[("row-gap", "4px"), ("column-gap", "4px")]),
    ];
    let mut engine = engine_for(packets, boxed(6, 3), &[(2, &[910, 911, 912])], 20, 8);
    assert_eq!(no_effect_properties(&mut engine), Vec::<String>::new());
}

#[test]
fn text_inverse_and_text_intensity_programs_reverse_and_dim_the_cells_and_inherit() {
    let mut scene = boxed(6, 1);
    scene.push(Mutation::CreateText { handle: handle(3), parent: handle(2), text: text("ab") });
    scene.push(Mutation::Append { parent: handle(2), child: handle(3) });
    let packets = vec![
        record(1, "inverse", &[("text-inverse", "inverse")]),
        record(2, "dim", &[("text-intensity", "dim")]),
    ];
    let mut engine = engine_for(packets, scene, &[(2, &[1, 2])], 20, 8);
    let frame = commit(&mut engine, 20);
    let table = AnsiStyleTable::new();
    // The text node inherits both from its box, as it does bold and italic.
    for column in 0..2 {
        let style = table.get(frame.screen().cell(0, column).expect("cell").style());
        assert!(style.reverse && style.dim, "column {column}: {style:?}");
    }
}

#[test]
fn pixel_route_lowers_outline_focus_ring_without_double_cell_outline() {
    for rounded in [false, true] {
        let mut packets = vec![
            record(
                120,
                "outline-2",
                &[
                    ("outline-style", "solid"),
                    ("outline-width", "2px"),
                    ("outline-color", "#2b7fff"),
                ],
            ),
            record(121, "outline-offset-2", &[("outline-offset", "2px")]),
        ];
        let mut ids = vec![120, 121];
        if rounded {
            packets.push(record(122, "rounded-md", &[("border-radius", "6px")]));
            ids.push(122);
        }
        let mut scene = boxed(6, 3);
        scene.push(style(1, "padding", PropertyValue::Integer(2)));
        scene.push(style(2, "background", word("truecolor:ffffff")));
        let mut engine = engine_for(packets, scene, &[(2, &ids)], 20, 8);
        let layout =
            engine.layout(sytui_engine::LayoutViewport { columns: 20, rows: 8 }).expect("layout");
        let generation =
            sytui_engine::PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
        let observed = |width, height| {
            sytui_engine::PixelGeometryEvidence::observed(
                sytui_engine::PixelDimensions::try_new(width, height).expect("dimensions"),
                generation.clone(),
            )
        };
        let witness = sytui_engine::PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            observed(8, 16),
            observed(20 * 8, 8 * 16),
        )
        .expect("witness");
        let geometry =
            sytui_engine::PixelGeometry::from_observed(&layout, Some(&witness), &generation)
                .expect("geometry")
                .expect("observed geometry");
        let frame = engine
            .commit_frame_with_pixel_geometry(sytui_engine::FramePipelineOptions::new(20), geometry)
            .expect("pixel frame");

        // The ring is rasterized in BLUE_500 strictly outside the box (device px 16..64 x 32..80),
        // on all four sides, and no placement clips it.
        let (mut left, mut right, mut top, mut bottom) = (i64::MAX, i64::MIN, i64::MAX, i64::MIN);
        for placement in frame.graphics().placements() {
            assert_eq!(
                placement.visible_destination(),
                Some(placement.destination()),
                "rounded={rounded}: the ring placement must not be clipped"
            );
            let resource = frame
                .graphics()
                .resources()
                .iter()
                .find(|resource| resource.resource() == placement.resource())
                .expect("placement resource");
            let origin = placement.destination();
            let width = resource.width() as usize;
            for (index, px) in resource.rgba().chunks_exact(4).enumerate() {
                if (px[0], px[1], px[2]) != BLUE_500 || px[3] == 0 {
                    continue;
                }
                let x = i64::from(origin.x) + (index % width) as i64;
                let y = i64::from(origin.y) + (index / width) as i64;
                assert!(
                    !((16..64).contains(&x) && (32..80).contains(&y)),
                    "rounded={rounded}: ring pixel ({x},{y}) lies inside the box"
                );
                left = left.min(x);
                right = right.max(x);
                top = top.min(y);
                bottom = bottom.max(y);
            }
        }
        assert!(
            left < 16 && right >= 64 && top < 32 && bottom >= 80,
            "rounded={rounded}: ring must surround the box on all sides, got x {left}..={right} y {top}..={bottom}"
        );
        assert_eq!(16 - left, right - 63, "rounded={rounded}: ring is symmetric horizontally");
        assert_eq!(32 - top, bottom - 79, "rounded={rounded}: ring is symmetric vertically");
        // No redundant cell box-drawing outline is drawn when pixels own the outline.
        assert_eq!(frame.screen().text_at(0, 0), None, "rounded={rounded}");
        assert_eq!(frame.screen().text_at(1, 1), None, "rounded={rounded}");
        // The box fill itself is preserved on the cell layer for a square box.
        if !rounded {
            assert_eq!(
                background(&frame, 2, 2),
                AnsiColor::TrueColor { red: 255, green: 255, blue: 255 },
                "square box fill stays in cells while outline is pixels"
            );
        }
    }
}
