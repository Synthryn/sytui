use super::*;

fn text(bytes: &[u8]) -> String {
    String::from_utf8(bytes.to_vec()).expect("placeholder cells are UTF-8")
}

fn mark(index: usize) -> char {
    char::from_u32(KITTY_PLACEHOLDER_DIACRITICS[index]).expect("table entries are scalar values")
}

#[test]
fn diacritic_table_matches_kittys_published_order() {
    let table = KITTY_PLACEHOLDER_DIACRITICS;
    assert_eq!(table.len(), 297);
    assert_eq!(&table[..4], &[0x0305, 0x030D, 0x030E, 0x0310]);
    assert_eq!(table[296], 0x1D244);
    assert!(table.windows(2).all(|pair| pair[0] < pair[1]), "strictly ascending, so unique");
    assert!(table.iter().all(|value| char::from_u32(*value).is_some()));
}

#[test]
fn small_ids_use_the_palette_colour_and_large_ids_use_rgb() {
    let rect = PlaceholderRect { column: 0, row: 0, columns: 1, rows: 1 };
    let small = text(&encode_placeholder_cells(7, 3, rect, (0, 0), None).expect("cells"));
    assert!(small.starts_with("\x1b[38;5;7;58;2;0;0;3m"), "{small:?}");
    let large = text(
        &encode_placeholder_cells(0x0012_3456, 0x0001_0203, rect, (0, 0), None).expect("cells"),
    );
    assert!(large.starts_with("\x1b[38;2;18;52;86;58;2;1;2;3m"), "{large:?}");
}

#[test]
fn top_id_byte_travels_as_a_third_diacritic() {
    let rect = PlaceholderRect { column: 0, row: 0, columns: 1, rows: 1 };
    let cells = text(&encode_placeholder_cells(0x0200_0005, 1, rect, (0, 0), None).expect("cells"));
    let expected = format!("{KITTY_PLACEHOLDER}{}{}{}", mark(0), mark(0), mark(2));
    assert!(cells.contains(&expected), "{cells:?}");
    assert!(cells.starts_with("\x1b[38;5;5;58;2;0;0;1m"), "colour holds only the low 24 bits");
}

#[test]
fn multi_row_image_numbers_each_row_and_column() {
    let rect = PlaceholderRect { column: 4, row: 9, columns: 3, rows: 2 };
    let cells = text(&encode_placeholder_cells(9, 1, rect, (0, 0), None).expect("cells"));
    let cell =
        |row: usize, column: usize| format!("{KITTY_PLACEHOLDER}{}{}", mark(row), mark(column));
    let expected = format!(
        "\x1b[38;5;9;58;2;0;0;1m\x1b[10;5H\x1b[49m{}{}{}\x1b[11;5H{}{}{}\x1b[39;49;59m",
        cell(0, 0),
        cell(0, 1),
        cell(0, 2),
        cell(1, 0),
        cell(1, 1),
        cell(1, 2),
    );
    assert_eq!(cells, expected);
}

#[test]
fn columns_past_the_table_continue_without_marks() {
    let rect = PlaceholderRect { column: 0, row: 0, columns: 299, rows: 1 };
    let cells = text(&encode_placeholder_cells(1, 1, rect, (0, 0), None).expect("cells"));
    let tail = format!(
        "{KITTY_PLACEHOLDER}{}{}{KITTY_PLACEHOLDER}{KITTY_PLACEHOLDER}\x1b[39;49;59m",
        mark(0),
        mark(296)
    );
    assert!(cells.ends_with(&tail), "{cells:?}");
    assert_eq!(cells.matches(KITTY_PLACEHOLDER).count(), 299);
}

#[test]
fn unrepresentable_rectangles_are_rejected() {
    let tall = PlaceholderRect { column: 0, row: 0, columns: 1, rows: 298 };
    encode_placeholder_cells(1, 1, tall, (0, 0), None).unwrap_err();
    let rect = PlaceholderRect { column: 0, row: 0, columns: 1, rows: 1 };
    encode_placeholder_cells(1, 0x0100_0000, rect, (0, 0), None).unwrap_err();
}

#[test]
fn placement_mode_prefers_placeholders_behind_tmux_or_without_direct_support() {
    use KittyPlacementMode::{Direct, Placeholder};
    assert_eq!(KittyPlacementMode::select(false, false), Direct);
    assert_eq!(KittyPlacementMode::select(true, false), Placeholder);
    assert_eq!(KittyPlacementMode::select(false, true), Placeholder);
    assert_eq!(KittyPlacementMode::select(true, true), Placeholder);
    assert_eq!(KittyPlacementMode::default(), Direct);
}

#[test]
fn only_a_confirmed_rejection_of_direct_placement_selects_placeholders() {
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, KittyStaticFeature, KittyStaticProfile, ProbeGeneration,
    };
    let generation = ProbeGeneration::new(4, "direct").expect("generation");
    let record = |state, session| {
        CapabilityEvidenceRecord::new(
            state,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session,
            1,
        )
    };
    let profile = KittyStaticProfile::unknown(generation.clone());
    assert!(!profile.direct_placement_unsupported(&generation), "unknown is not a rejection");
    let rejected = profile
        .clone()
        .with_evidence(KittyStaticFeature::Placement, record(CapabilityEvidence::Unsupported, 4));
    assert!(rejected.direct_placement_unsupported(&generation));
    let other = ProbeGeneration::new(4, "ssh").expect("generation");
    assert!(!rejected.direct_placement_unsupported(&other), "evidence is route scoped");
    let supported = profile
        .with_evidence(KittyStaticFeature::Placement, record(CapabilityEvidence::Supported, 4));
    assert!(!supported.direct_placement_unsupported(&generation));
    let unsupported = rejected.direct_placement_unsupported(&generation);
    assert_eq!(KittyPlacementMode::select(false, unsupported), KittyPlacementMode::Placeholder);
}

#[test]
fn each_cell_repeats_the_background_that_was_under_it() {
    use KittyPlaceholderBackground::{Default, Indexed, Rgb};
    let backdrop = KittyPlaceholderBackdrop::new(
        4,
        vec![
            Default,
            Default,
            Default,
            Default, //
            Default,
            Rgb(34, 34, 38),
            Rgb(34, 34, 38),
            Indexed(4),
        ],
    );
    let rect = PlaceholderRect { column: 1, row: 1, columns: 3, rows: 1 };
    let cells =
        text(&encode_placeholder_cells(9, 1, rect, (0, 0), Some(&backdrop)).expect("cells"));
    let cell = |column: usize| format!("{KITTY_PLACEHOLDER}{}{}", mark(0), mark(column));
    let expected = format!(
        "\x1b[38;5;9;58;2;0;0;1m\x1b[2;2H\x1b[48;2;34;34;38m{}{}\x1b[48;5;4m{}\x1b[39;49;59m",
        cell(0),
        cell(1),
        cell(2),
    );
    assert_eq!(cells, expected);
}

#[test]
fn a_cell_outside_the_backdrop_takes_the_terminal_background() {
    let backdrop = KittyPlaceholderBackdrop::new(1, vec![KittyPlaceholderBackground::Rgb(1, 2, 3)]);
    assert_eq!(backdrop.at(0, 0), KittyPlaceholderBackground::Rgb(1, 2, 3));
    assert_eq!(backdrop.at(1, 0), KittyPlaceholderBackground::Default);
    assert_eq!(backdrop.at(0, 1), KittyPlaceholderBackground::Default);
}
