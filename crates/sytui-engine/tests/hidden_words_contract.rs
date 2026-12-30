#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! The words of pictures of text, hidden in the cells under them for the terminal's own selection.

mod handle_fixture;
mod style_fixture;

use handle_fixture::handle;
use style_fixture::style;
use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
    SentText,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    StyleGradientStop, StyleGradientValue, StylePaintColor, TransactionId,
};

const COLUMNS: u16 = 40;
const ROWS: u16 = 6;

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

/// A page of colour `101010` with `label` in white in a box of 30x3 cells with these styles.
fn page(label: &str, extra: &[(&str, PropertyValue)]) -> Engine {
    let (root, card, words) = (handle(1), handle(2), handle(3));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: card, parent: root },
        Mutation::CreateText {
            handle: words,
            parent: card,
            text: BoundedText::try_from_str(label, MAX_TEXT_BYTES).expect("label"),
        },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(root, "foreground", text("truecolor:ffffff")),
        style(root, "fontFamily", text("sans")),
        style(card, "width", PropertyValue::Integer(30)),
        style(card, "height", PropertyValue::Integer(3)),
        Mutation::Append { parent: card, child: words },
        Mutation::Append { parent: root, child: card },
    ];
    mutations.extend(extra.iter().map(|(name, value)| style(card, name, value.clone())));
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.set_pixel_text(true);
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

fn frame(engine: &mut Engine, sent_text: SentText) -> CommittedFrame {
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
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
        observed(8, 16),
        observed(u32::from(COLUMNS) * 8, u32::from(ROWS) * 16),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions { sent_text, ..FramePipelineOptions::new(COLUMNS) },
            geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("graphics frame")
}

/// The text of each block of text sizing in `frame`.
fn words(frame: &CommittedFrame) -> Vec<String> {
    let sent = frame.ansi().as_str();
    let blocks = sent.split("\x1b]66;").skip(1);
    blocks
        .map(|block| {
            let block = block.split('\x1b').next().expect("block ends");
            block.split_once(';').expect("block has text").1.to_owned()
        })
        .collect()
}

fn raised(frame: &CommittedFrame) -> usize {
    let graphics = frame.graphics();
    let above = |placement: &&sytui_engine::GraphicsFramePlacement| {
        graphics.is_above_text(placement.source_order())
    };
    graphics.placements().iter().filter(above).count()
}

#[test]
fn the_words_of_a_picture_are_under_it_in_the_colour_behind_them() {
    let shown = frame(&mut page("Press a button", &[]), SentText::UnderPictures);
    assert_eq!(words(&shown).concat().replace(' ', ""), "Pressabutton");
    assert_eq!(raised(&shown), 1, "{:?}", shown.graphics().placements());
    assert!(shown.ansi().as_str().contains("38;2;16;16;16"), "{:?}", shown.ansi().as_str());

    // Selecting, copying and hit testing keep reading the cells as they were laid out.
    let plain = frame(&mut page("Press a button", &[]), SentText::AsRead);
    assert_eq!(shown.screen(), plain.screen());
    assert_eq!((words(&plain).len(), raised(&plain)), (0, 0));
}

#[test]
fn a_changed_word_is_written_whole_and_the_others_not_at_all() {
    let mut engine = page("Press a button", &[]);
    frame(&mut engine, SentText::UnderPictures);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText {
                handle: handle(3),
                text: BoundedText::try_from_str("Press a buttom", MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    let sent = words(&frame(&mut engine, SentText::UnderPictures)).concat();
    assert!(sent.contains("buttom") && !sent.contains("Press"), "{sent:?}");
}

#[test]
fn words_that_would_show_are_left_out() {
    let [from, to] = [(0, 0), (10_000, 255)].map(|(position, blue)| {
        let color = StylePaintColor::Rgba { red: 0, green: 0, blue, alpha: 255 };
        StyleGradientStop::new(position, color).expect("stop")
    });
    let gradient = StyleGradientValue::new(vec![from, to]).expect("gradient");
    let shaded = [("gradient", PropertyValue::Gradient(Some(gradient)))];
    assert_eq!(words(&frame(&mut page("Shaded", &shaded), SentText::UnderPictures)), [""; 0]);
    // An emoji has colours of its own.
    let sent = words(&frame(&mut page("go \u{1f680} up", &[]), SentText::UnderPictures)).concat();
    assert_eq!(sent.replace(' ', ""), "goup");
}

#[test]
fn a_page_in_a_named_colour_is_not_sent_in_the_terminals_own_background() {
    let mut engine = Engine::new();
    let root = handle(1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "background", text("black")),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let mut options = FramePipelineOptions::new(4);
    options.ansi.own_background = Some([0, 0, 0]);
    let sent = engine.commit_frame_with_options(options).expect("frame");
    let sent = sent.ansi().as_str().to_owned();
    assert!(!sent.contains("48;2;0;0;0"), "{sent:?}");
}
