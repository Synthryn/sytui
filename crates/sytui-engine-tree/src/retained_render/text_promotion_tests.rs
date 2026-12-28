use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use super::planning::align_to_cells;
use crate::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PaintNode, PaintRect,
    PixelDimensions, PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration,
    PixelGeometryWitness, ScreenPoint, ScreenSelection,
};

const COLUMNS: u16 = 20;
const ROWS: u32 = 6;
const CELL: (u32, u32) = (8, 16);
const CARD: PaintRect = PaintRect::new(0, 0, COLUMNS as u32 * CELL.0, ROWS * CELL.1);

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(id), name: text(name), value }
}

fn word(id: u64, name: &str, value: &str) -> Mutation {
    style(id, name, PropertyValue::Text(text(value)))
}

fn line(id: u64, parent: u64, value: &str) -> [Mutation; 3] {
    [
        Mutation::CreateText { handle: handle(id), parent: handle(parent), text: text(value) },
        Mutation::Append { parent: handle(parent), child: handle(id) },
        word(id, "foreground", "truecolor:ffffff"),
    ]
}

/// A square-cornered red card (2) filling the screen: a heading (3) carrying
/// `heading_style`, then two lines of plain text (4, 5). The card carries
/// `card_style`.
fn card(heading_style: (&str, i64), card_style: Option<(&str, i64)>) -> CommittedFrame {
    card_under(heading_style, card_style, Vec::new())
}

/// [`card`] with `extra` mutations applied after its lines.
fn card_under(
    heading_style: (&str, i64),
    card_style: Option<(&str, i64)>,
    extra: Vec<Mutation>,
) -> CommittedFrame {
    let size = |id| {
        [
            style(id, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(id, "height", PropertyValue::Integer(i64::from(ROWS))),
            word(id, "flex-direction", "column"),
        ]
    };
    let mut mutations = vec![Mutation::CreateRoot { handle: handle(1) }];
    mutations.extend(size(1));
    mutations.push(Mutation::CreateView { handle: handle(2), parent: handle(1) });
    mutations.push(Mutation::Append { parent: handle(1), child: handle(2) });
    mutations.extend(size(2));
    mutations.push(word(2, "background", "truecolor:ff0000"));
    if let Some((name, value)) = card_style {
        mutations.push(style(2, name, PropertyValue::Integer(value)));
    }
    mutations.extend(line(3, 2, "Title"));
    mutations.push(style(3, heading_style.0, PropertyValue::Integer(heading_style.1)));
    // The plain lines are cell text: the default family is the sans, which is pixels.
    mutations.extend(line(4, 2, "first line"));
    mutations.push(word(4, "fontFamily", "mono"));
    mutations.extend(line(5, 2, "second line"));
    mutations.push(word(5, "fontFamily", "mono"));
    mutations.extend(extra);
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    frame_of(mutations)
}

/// Applies the mutations to a new engine and commits a frame for a terminal with pixel graphics.
fn frame_of(mutations: Vec<Mutation>) -> CommittedFrame {
    frame_under(FramePipelineOptions::new(COLUMNS), mutations)
}

fn frame_under(options: FramePipelineOptions, mutations: Vec<Mutation>) -> CommittedFrame {
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    commit(&mut engine, options)
}

fn commit(engine: &mut Engine, options: FramePipelineOptions) -> CommittedFrame {
    let layout =
        engine.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: ROWS }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let observed = |width, height| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(CELL.0, CELL.1),
        observed(CARD.width, CARD.height),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine.commit_frame_with_pixel_geometry(options, geometry).expect("graphics frame")
}

/// Bounds and placement order of every text anchor, in source order.
fn anchors(frame: &CommittedFrame) -> Vec<(PaintRect, u64)> {
    frame
        .paint_snapshot()
        .paint()
        .iter()
        .filter_map(|node| match node {
            PaintNode::NativeTextAnchor(anchor) => Some((anchor.bounds, anchor.stacking.order)),
            _ => None,
        })
        .collect()
}

fn destinations(frame: &CommittedFrame) -> Vec<PaintRect> {
    frame.graphics().placements().iter().map(|placement| placement.destination()).collect()
}

#[test]
fn a_heading_in_a_plain_card_is_a_surface_of_its_own_box() {
    // `text-4xl` scales the text; `font-semibold` is a weight cells cannot draw.
    for heading_style in [("fontSize", 2), ("fontWeight", 600)] {
        let frame = card(heading_style, None);
        let anchors = anchors(&frame);
        let [heading, first, second] = anchors[..] else { panic!("three texts: {anchors:?}") };
        let cell = PixelDimensions::try_new(CELL.0, CELL.1).expect("cell");
        let heading_box = align_to_cells(heading.0, cell).expect("aligned");

        assert_eq!(destinations(&frame), [heading_box], "{heading_style:?}");
        assert!(heading_box.height < CARD.height, "{heading_style:?}: {heading_box:?}");
        let surface = frame.graphics().resources().first().expect("heading surface");
        assert_eq!(
            (surface.width(), surface.height()),
            (heading_box.width, heading_box.height),
            "{heading_style:?}"
        );

        assert!(frame.graphics().has_text_raster_coverage(heading.1), "{heading_style:?}");
        for plain in [first, second] {
            assert!(!frame.graphics().has_text_raster_coverage(plain.1), "{heading_style:?}");
        }
    }
}

#[test]
fn a_heading_in_a_translucent_card_stays_in_the_one_group_surface() {
    let frame = card(("fontSize", 2), Some(("opacity", 128)));
    assert_eq!(destinations(&frame), [CARD]);
    for (_, order) in anchors(&frame) {
        assert!(frame.graphics().has_text_raster_coverage(order));
    }
}

#[test]
fn font_mono_stays_native_at_base_size_and_rasterizes_when_explicitly_sized() {
    let size = |id| {
        [
            style(id, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(id, "height", PropertyValue::Integer(i64::from(ROWS))),
            word(id, "flex-direction", "column"),
        ]
    };
    let mut mutations = vec![Mutation::CreateRoot { handle: handle(1) }];
    mutations.extend(size(1));
    mutations.push(Mutation::CreateView { handle: handle(2), parent: handle(1) });
    mutations.push(Mutation::Append { parent: handle(1), child: handle(2) });
    mutations.extend(size(2));
    mutations.push(word(2, "background", "truecolor:101018"));
    // Base `font-mono` stays native cell text.
    mutations.extend(line(3, 2, "base mono"));
    mutations.push(word(3, "fontFamily", "mono"));
    // Explicitly sized `font-mono` (`fontPx: 14`, like `text-sm`) rasterizes via JetBrains Mono
    // while preserving its characters in screen cells for selection.
    mutations.extend(line(4, 2, "sized mono"));
    mutations.push(word(4, "fontFamily", "mono"));
    mutations.push(style(4, "fontPx", PropertyValue::Integer(14)));
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });

    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    let layout =
        engine.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: ROWS }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let observed = |width, height| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(CELL.0, CELL.1),
        observed(CARD.width, CARD.height),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame");

    let anchors = anchors(&frame);
    let [base_mono, sized_mono] = anchors[..] else { panic!("two mono texts: {anchors:?}") };
    assert!(!frame.graphics().has_text_raster_coverage(base_mono.1));
    assert!(frame.graphics().has_text_raster_coverage(sized_mono.1));
    // Both texts remain readable in screen cells for selection/copy.
    assert_eq!(frame.screen().text_at(0, 0), Some("b"));
    assert_eq!(frame.screen().text_at(1, 0), Some("s"));
}

#[test]
fn a_plain_fill_over_a_text_picture_is_pixels_too() {
    let mut cover = vec![
        Mutation::CreateView { handle: handle(6), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(6) },
        word(6, "position", "absolute"),
        word(6, "background", "truecolor:00ff00"),
    ];
    for (name, value) in [("top", 0), ("left", 0), ("width", i64::from(COLUMNS)), ("height", 2)] {
        cover.push(style(6, name, PropertyValue::Integer(value)));
    }
    let frame = card_under(("fontSize", 2), None, cover);
    let covered = PaintRect::new(0, 0, CARD.width, 2 * CELL.1);
    let destinations = destinations(&frame);
    assert!(destinations.contains(&covered), "{destinations:?}");
}

/// The rightmost inked column of each placement, top to bottom.
fn ink_widths(frame: &CommittedFrame) -> Vec<u32> {
    let graphics = frame.graphics();
    let mut placements: Vec<_> = graphics.placements().iter().collect();
    placements.sort_by_key(|placement| placement.destination().y);
    placements
        .iter()
        .map(|placement| {
            let surface = graphics
                .resources()
                .iter()
                .find(|resource| resource.resource() == placement.resource())
                .expect("surface");
            let row = usize::try_from(surface.width()).expect("width") * 4;
            surface
                .rgba()
                .chunks_exact(row)
                .filter_map(|pixels| {
                    pixels.as_chunks::<4>().0.iter().rposition(|pixel| pixel[3] > 0)
                })
                .max()
                .map_or(0, |last| u32::try_from(last).expect("column") + 1)
        })
        .collect()
}

#[test]
fn the_same_words_at_two_sizes_are_two_surfaces() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
        word(1, "flex-direction", "column"),
    ];
    for (id, px) in [(2, 14), (3, 12)] {
        mutations.extend(line(id, 1, "Settings"));
        mutations.push(style(id, "fontPx", PropertyValue::Integer(px)));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });

    let widths = ink_widths(&frame_of(mutations));
    let [large, small] = widths[..] else { panic!("two surfaces: {widths:?}") };
    assert!(small < large, "the 14px line is {large} px wide, the 12px line {small} px");
}

#[test]
fn the_same_words_aligned_two_ways_are_two_surfaces() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
        word(1, "flex-direction", "column"),
    ];
    for (id, align) in [(2, "start"), (3, "end")] {
        mutations.extend(line(id, 1, "Settings"));
        mutations.push(word(id, "text-align", align));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });

    let widths = ink_widths(&frame_of(mutations));
    let [start, end] = widths[..] else { panic!("two surfaces: {widths:?}") };
    assert!(start < end, "the start line ends at {start} px, the end line at {end} px");
}

#[test]
fn selected_words_are_drawn_in_the_selection_pair() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
        word(1, "flex-direction", "column"),
    ];
    mutations.extend(line(2, 1, "Settings"));
    mutations.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("selectable"),
        value: PropertyValue::Bool(true),
    });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut options = FramePipelineOptions::new(COLUMNS);
    options.selection = Some(ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(0, 3)));

    let frame = frame_under(options, mutations);
    let surface = &frame.graphics().resources()[0];
    let row = usize::try_from(surface.width()).expect("width") * 4;
    let first_line: Vec<(usize, [u8; 4])> = surface
        .rgba()
        .chunks_exact(row)
        .take(CELL.1 as usize)
        .flat_map(|pixels| pixels.as_chunks::<4>().0.iter().copied().enumerate())
        .collect();
    let selected = (CELL.0 * 4) as usize;
    assert!(first_line.iter().any(|(x, pixel)| *x < selected && *pixel == [59, 79, 156, 255]));
    assert!(first_line.iter().any(|(x, pixel)| *x < selected && *pixel == [255, 255, 255, 255]));
    // Past the selection the words keep their own color and nothing is filled.
    assert!(first_line.iter().all(|(x, pixel)| *x < selected || *pixel != [59, 79, 156, 255]));
    assert!(first_line.iter().any(|(x, pixel)| *x >= selected && pixel[3] > 0));
}

#[test]
fn a_field_draws_the_letters_selected_in_its_own_value() {
    let filled = |selection: (i64, i64)| {
        let mut mutations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
            word(1, "flex-direction", "column"),
        ];
        mutations.extend(line(2, 1, "Settings"));
        for (name, value) in [
            ("inputSelectionStart", selection.0),
            ("inputSelectionEnd", selection.1),
            ("inputCursor", selection.1),
        ] {
            mutations.push(Mutation::SetProperty {
                handle: handle(2),
                name: text(name),
                value: PropertyValue::Integer(value),
            });
        }
        mutations
            .push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
        let frame = frame_of(mutations);
        let surface = &frame.graphics().resources()[0];
        let row = usize::try_from(surface.width()).expect("width") * 4;
        let columns: Vec<usize> = surface
            .rgba()
            .chunks_exact(row)
            .flat_map(|pixels| pixels.as_chunks::<4>().0.iter().enumerate())
            .filter(|(_, pixel)| **pixel == [59, 79, 156, 255])
            .map(|(x, _)| x)
            .collect();
        (columns.iter().min().copied(), columns.iter().max().copied())
    };

    let (first, second) = (filled((0, 4)), filled((4, 8)));
    assert_eq!(first.0, Some(0), "the first letters are filled from the edge");
    assert!(second.0 > first.0, "the later letters leave the first ones alone: {second:?}");
    assert!(second.1 > first.1, "the fill reaches the later letters: {first:?} {second:?}");
    assert_eq!(filled((4, 4)), (None, None), "a bare caret selects nothing");
}

#[test]
fn a_long_field_value_scrolls_to_its_caret_without_shrinking() {
    let field = |value: &str, caret: bool| {
        let mut mutations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
            word(1, "flex-direction", "column"),
        ];
        mutations.extend(line(2, 1, value));
        mutations.push(style(2, "width", PropertyValue::Integer(i64::from(COLUMNS))));
        mutations.push(style(2, "height", PropertyValue::Integer(1)));
        let property = |name: &str, value| Mutation::SetProperty {
            handle: handle(2),
            name: text(name),
            value,
        };
        mutations.push(property("inputFocused", PropertyValue::Bool(caret)));
        if caret {
            let end = i64::try_from(value.len()).expect("length");
            mutations.push(property("inputCursor", PropertyValue::Integer(end)));
            // The viewport the host keeps counts cells, one for each grapheme.
            let left = end - i64::from(COLUMNS) + 1;
            mutations.push(property("inputViewportTopLine", PropertyValue::Integer(0)));
            mutations
                .push(property("inputViewportLeftColumn", PropertyValue::Integer(left.max(0))));
            mutations.push(property("inputWrap", PropertyValue::Bool(false)));
        }
        mutations
            .push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
        frame_of(mutations)
    };
    // How many rows the tallest ink spans: a shrunk line is shorter.
    let height = |frame: &CommittedFrame| {
        let surface = &frame.graphics().resources()[0];
        let row = usize::try_from(surface.width()).expect("width") * 4;
        surface
            .rgba()
            .chunks_exact(row)
            .filter(|pixels| pixels.as_chunks::<4>().0.iter().any(|pixel| pixel[3] > 0))
            .count()
    };
    // Only the last graphemes hold a descender, so a taller line means the end is showing.
    let long = "H".repeat(80) + "gHHHHHHHH";
    // Unfocused, the field shows its start at full size.
    assert_eq!(height(&field(&long, false)), height(&field("HHHH", false)));
    // With the caret at the end, it shows the end at full size.
    assert_eq!(height(&field(&long, true)), height(&field("HHgH", false)));
}

#[test]
fn a_field_that_scrolls_without_new_text_draws_its_new_position() {
    let batch = |mutations: Vec<Mutation>| {
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch")
    };
    let commit_mark = |id| Mutation::Commit { transaction: TransactionId::new(id).expect("id") };
    let property = |name: &str, value| Mutation::SetProperty {
        handle: handle(2),
        name: text(name),
        value: PropertyValue::Integer(value),
    };
    let field = |left| {
        let mut mutations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
            style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
            word(1, "flex-direction", "column"),
        ];
        mutations.extend(line(2, 1, "the quick brown fox jumps over the lazy dog"));
        mutations.push(style(2, "width", PropertyValue::Integer(i64::from(COLUMNS))));
        mutations.push(style(2, "height", PropertyValue::Integer(1)));
        mutations.push(property("inputViewportTopLine", 0));
        mutations.push(property("inputViewportLeftColumn", left));
        mutations.push(commit_mark(1));
        mutations
    };
    let pixels = |frame: &CommittedFrame| frame.graphics().resources()[0].rgba().to_vec();
    let options = || FramePipelineOptions::new(COLUMNS);

    let mut engine = Engine::new();
    engine.apply_batch(&batch(field(20))).expect("field");
    let before = pixels(&commit(&mut engine, options()));
    let home = vec![property("inputViewportLeftColumn", 0), commit_mark(2)];
    engine.apply_batch(&batch(home)).expect("scroll");
    let after = pixels(&commit(&mut engine, options()));

    assert_ne!(after, before);
    assert_eq!(after, pixels(&frame_of(field(0))));
}

#[test]
fn a_selected_tall_line_is_marked_over_its_whole_height() {
    let mut mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
        word(1, "flex-direction", "column"),
    ];
    mutations.extend(line(2, 1, "Settings"));
    mutations.push(style(2, "fontSize", PropertyValue::Integer(2)));
    mutations.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("selectable"),
        value: PropertyValue::Bool(true),
    });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut options = FramePipelineOptions::new(COLUMNS);
    options.selection = Some(ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(0, 3)));

    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    engine.set_cell_pixel_metrics(PixelDimensions::try_new(CELL.0, CELL.1).ok());
    // The first commit tells the engine its text is pixels; the next layout sizes rows for it.
    commit(&mut engine, FramePipelineOptions::new(COLUMNS));
    let frame = commit(&mut engine, options);
    let surface = &frame.graphics().resources()[0];
    let width = usize::try_from(surface.width()).expect("width");
    let second_row = surface
        .rgba()
        .as_chunks::<4>()
        .0
        .iter()
        .skip(width * (CELL.1 as usize + CELL.1 as usize / 2))
        .take(width);
    assert!(second_row.into_iter().any(|pixel| *pixel == [59, 79, 156, 255]));
}
