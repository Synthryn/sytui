use super::*;
use crate::NativeTextSelectionPoint;

fn retained_overlay() -> crate::NativeOverlay {
    crate::NativeOverlay {
        placement: None,
        kind: String::from("retained"),
        id: String::from("90"),
        owner: String::from("4"),
        x: 3,
        y: 1,
        width: None,
        height: None,
        z_index: 2,
        clip_to_owner: None,
        retained_root: Some(String::from("2")),
        backdrop: None,
    }
}

#[test]
fn retained_overlay_commands_reject_rectangles_and_unknown_tags() {
    assert_eq!(
        parse_layout_overlay(&retained_overlay(), &BTreeMap::new()).expect("retained command"),
        LayoutOverlay::retained(90, 4, 2, 3, 1, 2)
    );
    let mut width = retained_overlay();
    width.width = Some(0);
    let mut height = retained_overlay();
    height.height = Some(1);
    let mut clip = retained_overlay();
    clip.clip_to_owner = Some(false);
    let mut unknown = retained_overlay();
    unknown.kind = String::from("unknown");
    let mut missing_root = retained_overlay();
    missing_root.retained_root = None;
    for invalid in [width, height, clip, unknown, missing_root] {
        parse_layout_overlay(&invalid, &BTreeMap::new()).unwrap_err();
    }
}

#[test]
fn rectangle_overlay_commands_keep_dimension_and_mode_bounds() {
    let mut rectangle = retained_overlay();
    rectangle.kind = String::from("rectangle");
    rectangle.retained_root = None;
    rectangle.width = Some(sytui_engine::MAX_LAYOUT_DIMENSION);
    rectangle.height = Some(1);
    rectangle.clip_to_owner = Some(true);
    assert_eq!(
        parse_layout_overlay(&rectangle, &BTreeMap::new()).expect("rectangle command"),
        LayoutOverlay::rectangle(
            90,
            4,
            sytui_engine::LayoutRect {
                x: 3,
                y: 1,
                width: sytui_engine::MAX_LAYOUT_DIMENSION,
                height: 1,
            },
            2,
            true
        )
    );
    rectangle.clip_to_owner = None;
    parse_layout_overlay(&rectangle, &BTreeMap::new()).unwrap_err();
    rectangle.clip_to_owner = Some(true);
    rectangle.retained_root = Some(String::from("2"));
    parse_layout_overlay(&rectangle, &BTreeMap::new()).unwrap_err();
    rectangle.retained_root = None;
    rectangle.width = Some(sytui_engine::MAX_LAYOUT_DIMENSION + 1);
    parse_layout_overlay(&rectangle, &BTreeMap::new()).unwrap_err();
}

#[test]
fn stale_selection_is_clamped_and_ordered_in_shrunken_commit_viewport() {
    let selection = parse_text_selection(
        NativeTextSelection {
            anchor: NativeTextSelectionPoint { column: 5, row: 50 },
            extent: NativeTextSelectionPoint { column: 3, row: 60 },
            left: None,
            right: None,
        },
        20,
        40,
    );

    assert_eq!(selection.start(), ScreenPoint::new(39, 3));
    assert_eq!(selection.end(), ScreenPoint::new(39, 5));
}

fn placed(node: Option<&str>, kind: &str) -> crate::NativeOverlayPlacement {
    crate::NativeOverlayPlacement {
        kind: String::from(kind),
        node: node.map(String::from),
        ..crate::NativeOverlayPlacement::default()
    }
}

#[test]
fn a_placed_root_places_every_overlay_of_it() {
    let mut root = retained_overlay();
    root.id = String::from("91");
    root.owner = String::from("2");
    root.placement =
        Some(crate::NativeOverlayPlacement { right: Some(1), ..placed(None, "within") });
    let (overlays, _) =
        parse_context_overlays(Some(vec![retained_overlay(), root.clone()])).expect("overlays");
    let rule = LayoutOverlayRule::Within {
        owner: None,
        column: sytui_engine::LayoutOverlayInset::Trailing(1),
        row: sytui_engine::LayoutOverlayInset::Leading(0),
    };
    assert_eq!(
        overlays,
        [LayoutOverlay::placed(90, 4, 2, rule, 2), LayoutOverlay::placed(91, 2, 2, rule, 2)]
    );

    let mut child = retained_overlay();
    child.placement.clone_from(&root.placement);
    parse_context_overlays(Some(vec![child])).unwrap_err();
    for invalid in [
        placed(None, "anchored"),
        placed(Some("5"), "anchored"),
        placed(Some("5"), "arrow"),
        placed(None, "beside"),
        crate::NativeOverlayPlacement { left: Some(1), right: Some(1), ..placed(None, "within") },
    ] {
        root.placement = Some(invalid);
        parse_context_overlays(Some(vec![root.clone()])).unwrap_err();
    }
}
