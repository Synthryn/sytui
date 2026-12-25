use std::sync::Arc;

use super::measurement::IntrinsicMeasurementKey;

use super::*;

fn collision_request(child_width: u32) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(4);
    root.height = LayoutLength::fixed(1);
    root.direction = LayoutAxis::Row;
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(child_width);
    child.height = LayoutLength::fixed(1);
    root.push_child(child);
    LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, root)
}

#[test]
fn stable_topology_reuses_path_and_range_metadata() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(1);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2]).expect("initial layout should solve");
    let old_paths = Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").node_paths);
    let old_ranges =
        Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").placement_ranges);

    let changed = collision_request(2);
    let actual = adapter
        .solve_incremental(&changed, &mut cache, &[1, 2])
        .expect("incremental layout should solve");
    let expected = LayoutAdapter::new().solve(&changed).expect("fresh layout should solve");

    assert_eq!(actual, expected);
    let snapshot = cache.snapshot.as_ref().expect("updated snapshot");
    assert!(Arc::ptr_eq(&old_paths, &snapshot.node_paths));
    assert!(Arc::ptr_eq(&old_ranges, &snapshot.placement_ranges));
    assert_eq!(snapshot.inherited_clips.len(), 2);
    assert_eq!(snapshot.containing_blocks.len(), 2);
}

#[test]
fn structural_change_rebuilds_path_and_range_metadata() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(1);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2]).expect("initial layout should solve");
    let old_paths = Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").node_paths);
    let old_ranges =
        Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").placement_ranges);

    let mut changed = collision_request(1);
    changed.root.children[0] = std::rc::Rc::new(LayoutNode::new(3));
    let actual = adapter
        .solve_incremental(&changed, &mut cache, &[1, 3])
        .expect("structural layout should solve");
    let expected = LayoutAdapter::new().solve(&changed).expect("fresh layout should solve");

    assert_eq!(actual, expected);
    let snapshot = cache.snapshot.as_ref().expect("updated snapshot");
    assert!(!Arc::ptr_eq(&old_paths, &snapshot.node_paths));
    assert!(!Arc::ptr_eq(&old_ranges, &snapshot.placement_ranges));
    assert_eq!(snapshot.inherited_clips.len(), 2);
    assert_eq!(snapshot.containing_blocks.len(), 2);
    assert!(!snapshot.inherited_clips.contains_key(&2));
    assert!(snapshot.inherited_clips.contains_key(&3));
}

#[test]
fn equal_fingerprint_does_not_authorize_structurally_stale_reuse() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(1);
    adapter
        .solve_incremental(&initial, &mut cache, &[1, 2])
        .expect("initial collision fixture solve");

    let changed = collision_request(2);
    let mut changed_cache = LayoutCache::new();
    adapter
        .solve_incremental(&changed, &mut changed_cache, &[1, 2])
        .expect("changed collision fixture solve");
    let changed_fingerprints =
        changed_cache.snapshot.as_ref().expect("changed snapshot").fingerprints.clone();
    let initial_fingerprint = cache
        .snapshot
        .as_ref()
        .expect("initial snapshot")
        .fingerprints
        .get(&(2, 1))
        .copied()
        .expect("initial child fingerprint");
    assert_ne!(initial_fingerprint, changed_fingerprints[&(2, 1)]);

    let snapshot = cache.snapshot.as_mut().expect("mutable initial snapshot");
    for key in [(1, 1), (2, 1)] {
        snapshot.fingerprints.insert(key, changed_fingerprints[&key]);
    }

    let result =
        adapter.solve_incremental(&changed, &mut cache, &[]).expect("collision-safe changed solve");
    assert_eq!(result.placements[1].rect.width, 2);
    assert_eq!(cache.stats().reused_nodes, 0);
}

#[test]
fn absolute_children_leave_flow_and_intrinsic_geometry_untouched() {
    let mut flow = LayoutNode::new(2);
    flow.width = LayoutLength::fixed(3);
    flow.height = LayoutLength::fixed(1);

    let mut absolute = LayoutNode::new(3);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(4);
    absolute.height = LayoutLength::fixed(2);
    absolute.inset.left = LayoutInset::fixed(5);
    absolute.inset.top = LayoutInset::fixed(2);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(12);
    root.height = LayoutLength::fixed(6);
    root.set_children(vec![flow, absolute]);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 12, rows: 6 }, root))
        .expect("absolute layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 0, y: 0, width: 3, height: 1 });
    assert_eq!(result.placements[2].rect, LayoutRect { x: 5, y: 2, width: 4, height: 2 });
}

#[test]
fn absolute_insets_use_percentage_basis_and_deterministic_size_precedence() {
    let mut absolute = LayoutNode::new(2);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(4);
    absolute.height = LayoutLength::auto();
    absolute.inset.left = LayoutInset::percent(2_500);
    absolute.inset.right = LayoutInset::percent(2_500);
    absolute.inset.top = LayoutInset::percent(5_000);
    absolute.inset.bottom = LayoutInset::fixed(1);
    absolute.min_height = Some(3);
    absolute.max_height = Some(4);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(10);
    root.push_child(absolute);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
        .expect("absolute inset layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 5, y: 5, width: 4, height: 4 });
}

#[test]
fn absolute_descendants_use_the_nearest_positioned_padding_box() {
    let mut absolute = LayoutNode::new(3);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(2);
    absolute.height = LayoutLength::fixed(1);
    absolute.inset.left = LayoutInset::fixed(1);
    absolute.inset.top = LayoutInset::fixed(1);

    let mut positioned = LayoutNode::new(2);
    positioned.position = LayoutPosition::Relative;
    positioned.width = LayoutLength::fixed(8);
    positioned.height = LayoutLength::fixed(5);
    positioned.padding.left = 2;
    positioned.padding.top = 1;
    positioned.push_child(absolute);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(10);
    root.padding.left = 3;
    root.padding.top = 2;
    root.push_child(positioned);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
        .expect("nested absolute layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 3, y: 2, width: 8, height: 5 });
    // CSS 2.1 10.1: insets resolve against the containing block's padding box, so the
    // positioned ancestor's own padding (2, 1) no longer shifts the child (was 6, 4).
    assert_eq!(result.placements[2].rect, LayoutRect { x: 4, y: 3, width: 2, height: 1 });
}

#[test]
fn absolute_child_without_insets_sits_at_its_static_parent_origin() {
    let mut absolute = LayoutNode::new(3);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(0);
    absolute.height = LayoutLength::fixed(0);

    let mut item = LayoutNode::new(4);
    item.width = LayoutLength::fixed(6);
    item.height = LayoutLength::fixed(2);

    let mut parent = LayoutNode::new(2);
    parent.direction = LayoutAxis::Column;
    parent.set_children(vec![item, absolute]);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(10);
    root.padding.left = 3;
    root.padding.top = 4;
    root.push_child(parent);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
        .expect("static parent layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 3, y: 4, width: 17, height: 2 });
    assert_eq!(result.placements[2].rect, LayoutRect { x: 3, y: 4, width: 6, height: 2 });
    assert_eq!(result.placements[3].rect, LayoutRect { x: 3, y: 4, width: 0, height: 0 });
}

#[test]
fn intrinsic_cache_index_preserves_lru_and_invalidation() {
    let limits = IntrinsicMeasurementLimits::new(2, 8, 8, 8).expect("cache limits");
    let mut cache = IntrinsicMeasurementCache::with_limits(limits).expect("cache");
    let nodes = [LayoutNode::new(1), LayoutNode::new(2), LayoutNode::new(3)];
    let keys =
        nodes.map(|node| IntrinsicMeasurementKey::leaf(node.id, 1, 0, 0, 0, [0, 0], [20, 2]));

    for (key, width) in keys.iter().zip(1..=2) {
        cache.insert(key, LayoutSize { width, height: 1 }, 1);
    }
    assert_eq!(cache.get(&keys[0]).expect("first entry").width, 1);
    cache.insert(&keys[2], LayoutSize { width: 3, height: 1 }, 1);

    assert!(cache.get(&keys[0]).is_some());
    assert!(cache.get(&keys[1]).is_none());
    assert!(cache.get(&keys[2]).is_some());

    cache.invalidate_identity(1);
    assert_eq!(cache.stats().entries, 1);
    assert_eq!(cache.stats().weight, 1);
    cache.clear();
    assert_eq!(cache.stats().entries, 0);
    assert_eq!(cache.stats().weight, 0);
}

#[test]
fn dirty_leaf_with_only_a_new_content_revision_returns_the_retained_result_without_solving() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(2);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2]).expect("initial layout should solve");
    let before = cache.stats();

    let mut edited = collision_request(2);
    edited.root.child_mut(0).content_revision = 7;
    let actual = adapter
        .solve_incremental(&edited, &mut cache, &[2])
        .expect("unchanged layout should solve");
    let expected = LayoutAdapter::new().solve(&edited).expect("fresh layout should solve");

    assert_eq!(actual, expected);
    assert_eq!(cache.stats().no_op_solves, before.no_op_solves + 1);
    assert_eq!(cache.stats().solved_nodes, before.solved_nodes);

    let mut resized = collision_request(3);
    resized.root.child_mut(0).content_revision = 8;
    let actual = adapter.solve_incremental(&resized, &mut cache, &[2]).expect("resized layout");
    assert_eq!(actual, LayoutAdapter::new().solve(&resized).expect("fresh layout"));
    assert_eq!(cache.stats().no_op_solves, before.no_op_solves + 1);
}

/// A narrow `i`, a double-width `W` and a column for everything else, like a proportional face.
#[derive(Debug)]
struct Proportional;

impl LineMeasure for Proportional {
    fn advance(&self, text: &str) -> f32 {
        text.chars()
            .map(|character| match character {
                'i' => 0.4,
                'W' => 2.0,
                _ => 1.0,
            })
            .sum()
    }

    fn key(&self) -> u64 {
        1
    }
}

fn shaped() -> TextMeasure {
    TextMeasure(std::rc::Rc::new(Proportional))
}

fn wrapping() -> LayoutTextPolicy {
    LayoutTextPolicy { white_space: LayoutWhiteSpace::Normal, ..LayoutTextPolicy::default() }
}

#[test]
fn shaped_text_reserves_its_advance_rounded_up_and_not_a_column_per_character() {
    let measure = shaped();
    let policy = LayoutTextPolicy::default();
    // Eight narrow letters are 3.2 cells: four columns, and a row of capitals is wider than it counts.
    assert_eq!(text_flow::measure("iiiiiiii", &policy, 0, Some(&measure)), (4, 1));
    assert_eq!(text_flow::measure("iiiiiiii", &policy, 0, None), (8, 1));
    assert_eq!(text_flow::measure("WWW", &policy, 0, Some(&measure)), (6, 1));
    // 4.4 cells take five; an exact two cells take two, not a whole extra cell.
    assert_eq!(text_flow::measure("WWi", &policy, 0, Some(&measure)).0, 5);
    assert_eq!(text_flow::measure("iiiii", &policy, 0, Some(&measure)).0, 2);
}

#[test]
fn lines_break_where_the_shaped_widths_stop_fitting() {
    let measure = shaped();
    let policy = wrapping();
    // Six two-letter words are 0.8 cells each: three fit a four column line, not one.
    let narrow = "ii ii ii ii ii ii";
    assert_eq!(text_flow::flow_lines(narrow, &policy, 4, Some(&measure)).len(), 3);
    assert_eq!(text_flow::flow_lines(narrow, &policy, 4, None).len(), 6);
    // Seven characters fit eight columns by count, but two capital words need thirteen cells.
    let wide = "WWW WWW";
    assert_eq!(text_flow::flow_lines(wide, &policy, 8, None), ["WWW WWW"]);
    assert_eq!(text_flow::flow_lines(wide, &policy, 8, Some(&measure)), ["WWW", "WWW"]);
    // A word wider than the box breaks only when nothing else fits, at a grapheme boundary.
    let lines = text_flow::flow_lines("WWWWW", &policy, 4, Some(&measure));
    assert_eq!(lines, ["WW", "WW", "W"]);
}

#[test]
fn a_shaped_word_wider_than_the_box_breaks_after_a_separator_before_any_grapheme() {
    let measure = shaped();
    let policy = LayoutTextPolicy { overflow_wrap: LayoutOverflowWrap::BreakWord, ..wrapping() };
    let word = "/Users/me/some_deeply/nested.file-name.tsx";
    for columns in 8..=20 {
        let lines = text_flow::flow_lines(word, &policy, columns, Some(&measure));
        assert_eq!(lines.concat(), word, "{columns}: {lines:?}");
        for line in &lines[..lines.len() - 1] {
            assert!(
                measure.0.advance(line) <= f32::from(u16::try_from(columns).unwrap()),
                "{lines:?}"
            );
            let tail = line.chars().last().expect("a line");
            assert!(
                "/-_.".contains(tail) || line[1..].find(['/', '-', '_', '.']).is_none(),
                "{columns}: {lines:?}"
            );
        }
    }
}

#[test]
fn truncation_and_clamping_cut_by_shaped_width() {
    let measure = shaped();
    let truncate = LayoutTextPolicy { truncate: true, ..LayoutTextPolicy::default() };
    // Five columns: two capitals (four cells) and the one-cell ellipsis.
    assert_eq!(paint_text("WWWWWW", &truncate, 5, false, Some(&measure)), "WW\u{2026}");
    // Narrow letters keep all of their characters in the same five columns.
    assert_eq!(paint_text("iiiiiiiiii", &truncate, 5, false, Some(&measure)), "iiiiiiiiii");
    let clamp = LayoutTextPolicy { line_clamp: Some(1), ..wrapping() };
    assert_eq!(paint_text("WW WW WW", &clamp, 6, false, Some(&measure)), "WW\u{2026}");
}

/// A row of single-row leaves, run `index` being node `2 + index`: each is given its cells and the
/// advance (in 64ths of a cell) before it in its line, all of one group.
fn inline_row(width: u32, wrap: bool, runs: &[(u32, u32)]) -> LayoutResult {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(width);
    root.height = LayoutLength::fixed(4);
    root.direction = LayoutAxis::Row;
    root.wrap = wrap;
    root.align = LayoutAlign::Start;
    root.align_content = LayoutAlign::Start;
    for (index, (columns, before)) in runs.iter().enumerate() {
        let mut run = LayoutNode::new(2 + u64::try_from(index).expect("index"));
        run.intrinsic = Some(LayoutSize { width: columns + 1, height: 1 });
        run.inline = Some(LayoutInline {
            group: 2,
            before: *before,
            advance: 64 * columns,
            columns: *columns,
            height: 1,
        });
        root.push_child(run);
    }
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 4 }, root))
        .expect("layout")
}

fn lead_of(result: &LayoutResult, id: u64) -> Option<i32> {
    result.placements.iter().find(|placement| placement.id == id).expect("run").text_lead
}

#[test]
fn a_run_of_a_line_starts_at_its_exact_offset_from_its_box() {
    // Exact starts 0, 2.3 and 2.7 cells sit on boxes of 2, 1 and 4 cells: the leads are what the
    // boxes' rounding left over.
    let result = inline_row(20, false, &[(2, 0), (1, 147), (4, 173)]);
    assert_eq!(
        [lead_of(&result, 2), lead_of(&result, 3), lead_of(&result, 4)],
        [Some(0), Some(19), Some(-19)]
    );
    let widths: Vec<u32> = result.placements.iter().skip(1).map(|run| run.rect.width).collect();
    assert_eq!(widths, [2, 1, 4], "the cells a line gives its runs are not their own advance");
}

#[test]
fn a_wrapped_line_starts_its_first_run_on_a_cell() {
    // The second run starts 3.4 cells into the text, but wraps onto a line of its own.
    let result = inline_row(5, true, &[(3, 0), (3, 218), (1, 450)]);
    assert_eq!(lead_of(&result, 2), Some(0));
    assert_eq!(lead_of(&result, 3), Some(0), "a run that opens a line is on a cell");
    assert_eq!(lead_of(&result, 4), Some(450 - 218 - 3 * 64), "later runs follow it");
}

#[test]
fn text_with_no_flow_style_wraps_at_words_and_its_content_shrinks_to_the_box() {
    let policy = LayoutTextPolicy::default();
    let text = "alpha beta gamma delta epsilon zeta";
    assert_eq!(
        text_flow::flow_lines(text, &policy, 20, None),
        ["alpha beta gamma ", "delta epsilon zeta"]
    );
    // A box of its own never narrows below its longest word, nor does the content of a parent
    // box unless the author lets words break; then one long token breaks at the parent's width.
    let token = "abcdefghijklmnopqrstuvwxyz ok";
    assert!(text_flow::measure(token, &policy, 0, None).0 >= 26);
    let inline = LayoutTextPolicy { inline: true, ..policy };
    assert!(text_flow::measure(token, &inline, 0, None).0 >= 26);
    let breaking = LayoutTextPolicy { overflow_wrap: LayoutOverflowWrap::BreakWord, ..inline };
    assert!(text_flow::measure(token, &breaking, 0, None).0 <= 2);
    assert_eq!(
        text_flow::flow_lines(token, &breaking, 10, None),
        ["abcdefghij", "klmnopqrst", "uvwxyz ok"]
    );
    // `nowrap` keeps the line whole.
    let nowrap = LayoutTextPolicy { white_space: LayoutWhiteSpace::NoWrap, ..inline };
    assert_eq!(text_flow::flow_lines(text, &nowrap, 20, None), [text]);
}

#[test]
fn overlay_owner_in_a_skipped_subtree_is_admitted() {
    let mut kept = LayoutNode::new(2);
    kept.width = LayoutLength::fixed(2);
    kept.height = LayoutLength::fixed(1);
    let mut owner = LayoutNode::new(4);
    owner.width = LayoutLength::fixed(1);
    owner.height = LayoutLength::fixed(1);
    kept.push_child(owner);
    let kept = std::rc::Rc::new(kept);
    let request = |width: u32| {
        let mut root = LayoutNode::new(1);
        root.width = LayoutLength::fixed(6);
        root.height = LayoutLength::fixed(1);
        root.direction = LayoutAxis::Row;
        root.children.push(std::rc::Rc::clone(&kept));
        let mut sibling = LayoutNode::new(3);
        sibling.width = LayoutLength::fixed(width);
        sibling.height = LayoutLength::fixed(1);
        root.push_child(sibling);
        let mut request = LayoutRequest::new(LayoutViewport { columns: 6, rows: 1 }, root);
        let rect = LayoutRect { x: 0, y: 0, width: 1, height: 1 };
        request.overlays.push(LayoutOverlay::rectangle(100, 4, rect, 0, false));
        request
    };
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    adapter.solve_incremental(&request(1), &mut cache, &[1, 2, 3, 4]).expect("initial solve");
    let changed = request(2);
    let actual = adapter.solve_incremental(&changed, &mut cache, &[3]).expect("skipping solve");
    assert_eq!(actual, LayoutAdapter::new().solve(&changed).expect("fresh solve"));
}

#[test]
fn shared_placements_share_one_digest_and_detach_on_edit() {
    let adapter = LayoutAdapter::new();
    let solved = adapter.solve(&collision_request(2)).expect("layout should solve");
    let shared = solved.clone();
    assert!(shared.placements.shares_array_with(&solved.placements));
    assert_eq!(shared.geometry_hash(), solved.geometry_hash());

    let mut edited = solved.clone();
    edited.placements[1].rect.width += 1;
    assert!(!edited.placements.shares_array_with(&solved.placements));
    assert_ne!(edited.geometry_hash(), solved.geometry_hash());
    // The original keeps its array and its hash.
    assert_eq!(solved.placements[1].rect.width, 2);
    assert_eq!(solved.geometry_hash(), shared.geometry_hash());
    // Equal geometry in another array hashes alike.
    let rebuilt = adapter.solve(&collision_request(2)).expect("layout should solve");
    assert!(!rebuilt.placements.shares_array_with(&solved.placements));
    assert_eq!(rebuilt.placements, solved.placements);
    assert_eq!(rebuilt.geometry_hash(), solved.geometry_hash());
}

const SETTING_HELP: &str =
    "Folder of user themes, one .json file per theme; empty means <home>/themes.";

/// The box a text leaf is given must hold every row its width wraps to: at each width, in a
/// padded and bordered column, with a padded text box, plain and nested one more box deep, in
/// cells and in shaped widths.
#[test]
fn wrapped_text_box_holds_every_row_its_width_wraps_to() {
    for (deep, proportional) in [(false, false), (true, false), (false, true), (true, true)] {
        for columns in 20..=60 {
            let measure = proportional.then(shaped);
            let mut text = LayoutNode::new(4);
            text.text = Some(LayoutText {
                content: SETTING_HELP.into(),
                policy: LayoutTextPolicy::default(),
                size: 1,
                measure: measure.clone(),
            });
            text.padding = LayoutInsets { top: 0, right: 0, bottom: 0, left: 3 };
            let mut inner = LayoutNode::new(3);
            inner.padding = LayoutInsets { top: 0, right: 1, bottom: 0, left: 1 };
            inner.border = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
            if deep {
                let mut wrapper = LayoutNode::new(5);
                wrapper.push_child(text);
                inner.push_child(wrapper);
            } else {
                inner.push_child(text);
            }
            let mut root = LayoutNode::new(1);
            root.push_child(inner);
            let result = LayoutAdapter::new()
                .solve(&LayoutRequest::new(LayoutViewport { columns, rows: 40 }, root))
                .expect("layout");
            let placed = result.placements.iter().find(|p| p.id == 4).expect("text");
            let rows = text_flow::flow_lines(
                SETTING_HELP,
                &LayoutTextPolicy::default(),
                usize::try_from(placed.content_rect.width).expect("width"),
                measure.as_ref(),
            )
            .len();
            assert!(
                usize::try_from(placed.content_rect.height).expect("height") >= rows,
                "{columns} columns deep={deep} proportional={proportional}: {rows} rows wrap into {:?}",
                placed.content_rect
            );
        }
    }
}

/// A 39-row column: a spacer, then a section of a heading and two centred two-row items
/// (ids 10..), each holding a one-row label (ids 20..).
fn centred_items(spacer: LayoutLength) -> LayoutResult {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(10);
    root.height = LayoutLength::fixed(39);
    let mut gap = LayoutNode::new(2);
    gap.height = spacer;
    gap.flex_shrink = 0;
    root.push_child(gap);
    let mut section = LayoutNode::new(3);
    section.height = LayoutLength::fixed(5);
    section.flex_shrink = 0;
    let mut heading = LayoutNode::new(4);
    heading.height = LayoutLength::fixed(1);
    section.push_child(heading);
    for id in [10, 11] {
        let mut item = LayoutNode::new(id);
        item.direction = LayoutAxis::Row;
        item.align = LayoutAlign::Center;
        item.min_height = Some(2);
        let mut label = LayoutNode::new(id + 10);
        label.width = LayoutLength::fixed(4);
        label.height = LayoutLength::fixed(1);
        item.push_child(label);
        section.push_child(item);
    }
    root.push_child(section);
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 10, rows: 39 }, root))
        .expect("layout")
}

fn rect_of(result: &LayoutResult, id: u64) -> LayoutRect {
    result.placements.iter().find(|placement| placement.id == id).expect("node").rect
}

#[test]
fn a_centred_label_keeps_its_boxs_top_row_below_a_fractional_ancestor() {
    // 55% of 39 rows is 21.45: the section starts mid-row, the items at 22.45 and 24.45 and
    // their labels, centred at +0.5, on the tie that must stay on the upper row.
    for spacer in [LayoutLength::fixed(21), LayoutLength::percent(5500)] {
        let result = centred_items(spacer);
        let heading = rect_of(&result, 4);
        let (first, second) = (rect_of(&result, 10), rect_of(&result, 11));
        assert_eq!(heading.y, 21);
        assert_eq!((first.y, first.height), (22, 2));
        assert_eq!((second.y, second.height), (24, 2));
        assert_eq!(rect_of(&result, 20).y, first.y);
        assert_eq!(rect_of(&result, 21).y, second.y);
        assert_eq!(rect_of(&result, 20).height, 1);
    }
}

#[test]
fn a_sibling_after_a_half_row_box_stays_below_it_at_a_fractional_ancestor() {
    // The section starts at 21.45; its first child is 3.5 rows tall, so the second starts at
    // offset 3.5, a half row that is not centring and must follow cumulative rounding.
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(10);
    root.height = LayoutLength::fixed(39);
    let mut gap = LayoutNode::new(2);
    gap.height = LayoutLength::percent(5500);
    gap.flex_shrink = 0;
    root.push_child(gap);
    let mut section = LayoutNode::new(3);
    section.height = LayoutLength::fixed(7);
    section.flex_shrink = 0;
    let mut tall = LayoutNode::new(4);
    tall.height = LayoutLength::percent(5000);
    tall.flex_shrink = 0;
    section.push_child(tall);
    let mut next = LayoutNode::new(5);
    next.height = LayoutLength::fixed(1);
    next.flex_shrink = 0;
    section.push_child(next);
    root.push_child(section);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 10, rows: 39 }, root))
        .expect("layout");
    let (tall, next) = (rect_of(&result, 4), rect_of(&result, 5));
    // 21.45..24.95 covers rows 21..=24; the sibling at 24.95 takes row 25.
    assert_eq!((tall.y, tall.height), (21, 4));
    assert_eq!(next.y, 25);
}

fn grow_from_zero(id: u64) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.flex_grow = 1;
    node.flex_basis = LayoutLength::fixed(0);
    node
}

#[test]
fn calc_in_a_flexed_parent_follows_the_solved_width() {
    let request = |columns: u32| {
        let mut root = LayoutNode::new(1);
        root.width = LayoutLength::fixed(columns);
        root.direction = LayoutAxis::Row;
        let mut pane = grow_from_zero(2);
        // `w-[calc(100%-4ch)]`
        let mut child = LayoutNode::new(3);
        child.height = LayoutLength::fixed(1);
        child.calc.width = Some(LayoutCalcLength {
            basis_points: 10_000,
            offset: -4 * LayoutCalcLength::OFFSET_SCALE,
        });
        pane.push_child(child);
        root.push_child(pane);
        let mut side = LayoutNode::new(4);
        side.width = LayoutLength::fixed(10);
        root.push_child(side);
        LayoutRequest::new(LayoutViewport { columns, rows: 4 }, root)
    };
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    for columns in [40, 30, 40] {
        let result = adapter
            .solve_incremental(&request(columns), &mut cache, &[1, 2, 3, 4])
            .expect("layout");
        assert_eq!(rect_of(&result, 3).width, columns - 14);
    }
}

#[test]
fn a_shrink_wrapped_row_of_zero_basis_items_shows_each_of_them() {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(60);
    root.align = LayoutAlign::Start;
    let mut row = LayoutNode::new(2);
    row.direction = LayoutAxis::Row;
    for (id, label) in [(3, "Account"), (4, "Password")] {
        let mut tab = grow_from_zero(id);
        tab.text = Some(LayoutText {
            content: Arc::from(label),
            policy: LayoutTextPolicy::default(),
            size: 1,
            measure: None,
        });
        row.push_child(tab);
    }
    root.push_child(row);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 60, rows: 5 }, root))
        .expect("layout");
    assert_eq!(rect_of(&result, 2).width, 15);
    assert_eq!((rect_of(&result, 3).width, rect_of(&result, 4).width), (7, 8));
}

fn label(id: u64, content: &str) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.text = Some(LayoutText {
        content: Arc::from(content),
        policy: LayoutTextPolicy::default(),
        size: 1,
        measure: None,
    });
    node
}

fn solve_in(columns: u32, configure: impl FnOnce(&mut LayoutNode)) -> LayoutResult {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(columns);
    root.align = LayoutAlign::Start;
    configure(&mut root);
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns, rows: 9 }, root))
        .expect("layout")
}

#[test]
fn calc_in_a_content_sized_parent_resolves_once_against_the_content_width() {
    for axis in [LayoutAxis::Column, LayoutAxis::Row] {
        for (offset, expected) in [(-2, 6), (4, 12)] {
            let result = solve_in(40, |root| {
                root.direction = axis;
                let mut card = LayoutNode::new(2);
                card.border = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
                let mut child = label(3, "8 cells.");
                child.calc.width = Some(LayoutCalcLength {
                    basis_points: 10_000,
                    offset: offset * LayoutCalcLength::OFFSET_SCALE,
                });
                card.push_child(child);
                root.push_child(card);
            });
            assert_eq!(rect_of(&result, 2).width, 10, "{axis:?}: the parent keeps its width");
            assert_eq!(rect_of(&result, 3).width, expected, "{axis:?}");
        }
    }
}

#[test]
fn calc_inside_calc_in_a_content_sized_parent_uses_the_outer_result() {
    let less_two = Some(LayoutCalcLength {
        basis_points: 10_000,
        offset: -2 * LayoutCalcLength::OFFSET_SCALE,
    });
    let result = solve_in(40, |root| {
        let mut card = LayoutNode::new(2);
        let mut outer = LayoutNode::new(3);
        outer.calc.width = less_two;
        let mut inner = label(4, "ten cells.");
        inner.calc.width = less_two;
        outer.push_child(inner);
        card.push_child(outer);
        root.push_child(card);
    });
    let widths = [2, 3, 4].map(|id| rect_of(&result, id).width);
    assert_eq!(widths, [10, 8, 6]);
}

fn wide_tabs(id: u64) -> LayoutNode {
    let mut row = LayoutNode::new(id);
    row.direction = LayoutAxis::Row;
    for (child, content) in [(10, "a long first label"), (11, "a long second label")] {
        let mut tab = label(child, content);
        tab.flex_grow = 1;
        tab.flex_basis = LayoutLength::fixed(0);
        row.push_child(tab);
    }
    row
}

#[test]
fn a_zero_basis_row_stays_between_its_insets() {
    let row = |right: LayoutInset| {
        let result = solve_in(20, |root| {
            root.height = LayoutLength::fixed(9);
            let mut row = wide_tabs(2);
            row.position = LayoutPosition::Absolute;
            row.inset.left = LayoutInset::Fixed(4);
            row.inset.right = right;
            root.push_child(row);
        });
        let rect = rect_of(&result, 2);
        (rect.x, rect.width)
    };
    assert_eq!(row(LayoutInset::Fixed(4)), (4, 12));
    assert_eq!(row(LayoutInset::Unset), (4, 16));
}

#[test]
fn a_zero_basis_row_stays_in_its_grid_cell() {
    let result = solve_in(20, |root| {
        root.display = LayoutDisplay::Grid;
        root.grid.columns = vec![LayoutGridTrack::fixed(10), LayoutGridTrack::fixed(10)];
        root.push_child(wide_tabs(2));
        root.push_child(label(3, "beside"));
    });
    assert_eq!(rect_of(&result, 2).width, 10);
}
