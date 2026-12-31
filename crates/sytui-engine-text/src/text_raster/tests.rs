use std::path::PathBuf;
use sytui_engine_core::SaturatingFrom;

use super::*;

const SANS_16: f32 = 16.0;
const NO_CALT: FontFeature = FontFeature { tag: *b"calt", value: 0 };

fn shape(system: &mut FontSystem, text: &str, request: &FontRequest, size: f32) -> ShapedText {
    system.shape(text, request, size, &[]).expect("shape")
}

fn ink(image: &RasterText) -> u64 {
    image.rgba.as_chunks::<4>().0.iter().map(|px| u64::from(px[3])).sum()
}

fn corpus() -> [(&'static str, &'static str, FontRequest, f32); 10] {
    let sans = FontRequest::sans;
    [
        ("latin", "Hamburgefonstiv 0123 jqy", sans(), 16.0),
        ("latin_bold_italic", "Weight 900 italic", sans().with_weight(900).italic(), 16.0),
        ("cjk", "你好，世界 mixed ab", sans(), 16.0),
        ("combining", "e\u{301} a\u{308} o\u{302}\u{323}", sans(), 20.0),
        ("ligature_mono", "-> => != <= ===", FontRequest::mono(), 16.0),
        ("ligature_sans", "a->b", sans(), 20.0),
        ("arabic", "مرحبا بالعالم", sans(), 20.0),
        ("emoji", "Ship it 😀👍🚀 ok", sans(), 20.0),
        ("bidi_ltr_paragraph", "Hello مرحبا بالعالم World 123", sans(), 20.0),
        ("bidi_rtl_paragraph", "مرحبا Hello World بالعالم", sans(), 20.0),
    ]
}

fn render(
    system: &mut FontSystem,
    text: &str,
    request: &FontRequest,
    size: f32,
    scale: f32,
) -> RasterText {
    let shaped = system.shape(text, request, size, &[]).expect("shape");
    rasterize(&mut GlyphAtlas::default(), &shaped, [20, 40, 220, 255], scale).expect("raster")
}

#[test]
fn corpus_renders_ink_inside_its_own_bounds_at_double_scale() {
    let mut system = FontSystem::new();
    for (name, text, request, size) in corpus() {
        let image = render(&mut system, text, &request, size, 2.0);
        assert!(image.width > 0 && image.height > 0, "{name}: empty bounds");
        assert_eq!(image.rgba.len(), image.width as usize * image.height as usize * 4, "{name}");
        assert!(ink(&image) > 0, "{name}: blank image");
        let again = render(&mut system, text, &request, size, 2.0);
        assert_eq!(again.rgba, image.rgba, "{name}: raster is not deterministic");
    }
}

#[test]
fn ligature_cluster_maps_two_source_graphemes_to_one_glyph() {
    let mut system = FontSystem::new();
    let text = "a->b";
    let with = shape(&mut system, text, &FontRequest::sans(), SANS_16);
    let without = system.shape(text, &FontRequest::sans(), SANS_16, &[NO_CALT]).expect("shape");
    assert_eq!(with.glyphs().len(), 3, "arrow ligature is one glyph");
    assert_eq!(without.glyphs().len(), 4);
    let arrow = with.glyphs()[1];
    assert_eq!(with.cluster_bytes(&arrow), 1..3);
    assert_eq!(with.cluster_glyph_count(&arrow), 1);
    // The interior caret splits the ligature evenly; it is a real boundary.
    let (start, mid, end) = (
        with.caret_x(1).expect("start"),
        with.caret_x(2).expect("interior"),
        with.caret_x(3).expect("end"),
    );
    assert!((mid - f32::midpoint(start, end)).abs() < 0.01);
    assert_eq!(with.byte_at_x(mid + 0.2), 2);
    assert_eq!(with.text_between(start + 0.1, end - 0.1), "->");
    // Selecting only the first half of the ligature yields the first scalar.
    assert_eq!(with.text_between(start, mid), "-");
    let mut atlas = GlyphAtlas::default();
    let a = rasterize(&mut atlas, &with, [0, 0, 0, 255], 1.0).expect("a");
    let b = rasterize(&mut atlas, &without, [0, 0, 0, 255], 1.0).expect("b");
    assert_ne!(a.rgba, b.rgba);
}

#[test]
fn combining_sequence_is_one_selectable_grapheme() {
    let mut system = FontSystem::new();
    let text = "e\u{301}x";
    let shaped = shape(&mut system, text, &FontRequest::sans(), SANS_16);
    assert_eq!(shaped.caret_x(1), None, "inside a grapheme");
    assert!(shaped.caret_x(3).is_some());
    assert_eq!(shaped.text_between(0.0, shaped.caret_x(3).expect("x") + 0.1), "e\u{301}");
    // A search for the bare base or the bare mark must not split the grapheme.
    assert_eq!(shaped.find("e").len(), 0);
    assert_eq!(shaped.find("\u{301}").len(), 0);
    let hits = shaped.find("e\u{301}");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].bytes, 0..3);
    assert_eq!(shaped.find("x")[0].bytes, 3..4);
}

#[test]
fn cjk_falls_back_to_bundled_face_and_maps_utf8_ranges() {
    let mut system = FontSystem::new();
    let text = "ab你好c";
    let shaped = shape(&mut system, text, &FontRequest::sans(), SANS_16);
    assert_eq!(shaped.glyphs().len(), 5);
    let widths: Vec<f32> = shaped.glyphs().windows(2).map(|w| w[1].x - w[0].x).collect();
    assert!((widths[2] - SANS_16).abs() < 0.01, "CJK advances one em: {widths:?}");
    let (x0, x1) = (shaped.caret_x(2).expect("你"), shaped.caret_x(8).expect("c"));
    assert_eq!(shaped.text_between(x0 + 1.0, x1 - 1.0), "你好");
    let hit = &shaped.find("好")[0];
    assert_eq!(hit.bytes, 5..8);
    assert_eq!(hit.spans.len(), 1);
    assert!((hit.spans[0].0 - (x0 + SANS_16)).abs() < 0.01);
    assert!((hit.spans[0].1 - x1).abs() < 0.01);
}

#[test]
fn search_spans_equal_caret_geometry_and_skip_overlaps() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, "Hello hello", &FontRequest::sans(), SANS_16);
    let hits = shaped.find("llo");
    assert_eq!(hits.iter().map(|h| h.bytes.clone()).collect::<Vec<_>>(), vec![2..5, 8..11]);
    let (lo, hi) = (shaped.caret_x(2).expect("lo"), shaped.caret_x(5).expect("hi"));
    assert_eq!(hits[0].spans, vec![(lo, hi)]);
    let all = shaped.spans_for(0..11).expect("all");
    assert_eq!(all.len(), 1);
    assert!((all[0].1 - shaped.advance()).abs() < 0.01 && all[0].0.abs() < 0.01);
    let aaa = shape(&mut system, "aaaa", &FontRequest::sans(), SANS_16);
    assert_eq!(aaa.find("aa").len(), 2, "matches do not overlap");
}

#[test]
fn caret_roundtrip_holds_for_every_boundary_in_mixed_text() {
    let mut system = FontSystem::new();
    let text = "Ab->e\u{301}你好 x";
    let shaped = shape(&mut system, text, &FontRequest::mono(), SANS_16);
    let mut boundaries: Vec<usize> = text.char_indices().map(|(i, _)| i).collect();
    boundaries.push(text.len());
    let mut roundtrips = 0;
    for byte in boundaries {
        if let Some(x) = shaped.caret_x(byte) {
            assert_eq!(shaped.byte_at_x(x), byte, "byte {byte} at x {x}");
            roundtrips += 1;
        }
    }
    assert_eq!(roundtrips, 10, "all grapheme boundaries (9 graphemes + end)");
}

#[test]
fn arabic_is_shaped_right_to_left_with_maps_into_the_source() {
    let mut system = FontSystem::new();
    let text = "سلام";
    let shaped = shape(&mut system, text, &FontRequest::sans(), 20.0);
    assert_ne!(shaped.glyphs().len(), 0);
    for glyph in shaped.glyphs() {
        let range = shaped.cluster_bytes(glyph);
        assert!(range.end <= text.len() && text.is_char_boundary(range.start));
    }
    assert!(shaped.caret_x(0).expect("start") > shaped.caret_x(text.len()).expect("end"));
    assert_eq!(shaped.text_between(-1.0, shaped.advance() + 1.0), text);
    let lam_alef = shaped.find("لا");
    assert_eq!(lam_alef.len(), 1, "lam+alef is inside سلام");
    assert_eq!(lam_alef[0].bytes, 2..6);
    assert_eq!(lam_alef[0].spans.len(), 1);
    assert_eq!(shaped.find(text)[0].spans.len(), 1);
}

#[test]
fn weights_from_100_to_900_thicken_strokes_monotonically() {
    let mut system = FontSystem::new();
    let mut previous = 0;
    for weight in [100, 300, 500, 700, 900] {
        let request = FontRequest::sans().with_weight(weight);
        let image = render(&mut system, "Hlmn", &request, 24.0, 1.0);
        let total = ink(&image);
        assert!(total > previous, "weight {weight} must add ink ({total} <= {previous})");
        previous = total;
    }
    let regular = render(&mut system, "Hlmn", &FontRequest::sans(), 24.0, 1.0);
    let italic = render(&mut system, "Hlmn", &FontRequest::sans().italic(), 24.0, 1.0);
    assert_ne!(regular.rgba, italic.rgba);
}

#[test]
fn a_face_without_a_bold_is_thickened_for_bold_text() {
    let mut system = FontSystem::new();
    for text in ["مرحبا", "你好"] {
        let mut drawn =
            |weight| render(&mut system, text, &FontRequest::sans().with_weight(weight), 16.0, 1.0);
        let (regular, medium, bold) = (drawn(400), drawn(500), drawn(700));
        assert_eq!(ink(&medium), ink(&regular), "{text}");
        assert!(ink(&bold) * 100 > ink(&regular) * 115, "{text}");
        let shaped = |system: &mut FontSystem, weight| {
            shape(system, text, &FontRequest::sans().with_weight(weight), 16.0).advance()
        };
        assert_eq!(
            shaped(&mut system, 700).to_bits(),
            shaped(&mut system, 400).to_bits(),
            "{text}"
        );
    }
}

#[test]
fn weight_outside_css_range_is_rejected() {
    let mut system = FontSystem::new();
    for weight in [0, 99, 901] {
        let result = system.shape("x", &FontRequest::sans().with_weight(weight), 16.0, &[]);
        assert!(
            matches!(result, Err(ShapeError::Font(FontError::WeightOutOfRange(w))) if w == weight)
        );
    }
    assert_eq!(
        system.shape("a\nb", &FontRequest::sans(), 16.0, &[]).err(),
        Some(ShapeError::LineBreak)
    );
    assert_eq!(
        system.shape("a", &FontRequest::sans(), 0.0, &[]).err(),
        Some(ShapeError::InvalidSize)
    );
}

#[test]
fn atlas_keys_on_glyph_size_scale_and_subpixel_phase() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, "iiii", &FontRequest::sans(), SANS_16);
    let mut atlas = GlyphAtlas::default();
    rasterize(&mut atlas, &shaped, [0, 0, 0, 255], 1.0).expect("first");
    // Four pens at fractional advances land on distinct quarter-pixel phases.
    let first = atlas.rasterized();
    assert!((2..=4).contains(&first), "phases cached separately, got {first}");
    rasterize(&mut atlas, &shaped, [255, 0, 0, 255], 1.0).expect("same key set, other color");
    assert_eq!(atlas.rasterized(), first, "color never keys the atlas");
    rasterize(&mut atlas, &shaped, [0, 0, 0, 255], 2.0).expect("scale");
    assert!(atlas.rasterized() > first, "device scale is part of the key");
    let before = atlas.rasterized();
    let bigger = shape(&mut system, "iiii", &FontRequest::sans(), 18.0);
    rasterize(&mut atlas, &bigger, [0, 0, 0, 255], 1.0).expect("size");
    assert!(atlas.rasterized() > before, "logical size is part of the key");
}

#[test]
fn atlas_evicts_least_recently_used_glyphs_under_budget() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, "abcdefghijklmnopqrstuvwxyz", &FontRequest::sans(), 32.0);
    let mut atlas = GlyphAtlas::with_budget(2_000);
    let image = rasterize(&mut atlas, &shaped, [0, 0, 0, 255], 1.0).expect("raster");
    assert!(ink(&image) > 0);
    assert!(atlas.len() < 26, "budget bounds the cache, held {}", atlas.len());
    assert!(!atlas.is_empty());
    // Output is identical whether glyphs came from the cache or were re-rasterized.
    let again = rasterize(&mut atlas, &shaped, [0, 0, 0, 255], 1.0).expect("raster");
    assert_eq!(image, again);
}

#[test]
fn image_covers_ink_overhang_and_layout_box() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, "fj", &FontRequest::sans().italic(), 40.0);
    let image =
        rasterize(&mut GlyphAtlas::default(), &shaped, [0, 0, 0, 255], 1.0).expect("raster");
    assert!(image.origin_y < 0, "ascender above baseline");
    assert!(f32::saturating_from(image.width) >= shaped.advance().ceil());
    assert!(
        i64::from(image.height)
            >= i64::saturating_from((shaped.ascent() + shaped.descent()).floor())
    );
    // Premultiplied invariant: no channel exceeds alpha.
    assert!(image.rgba.as_chunks::<4>().0.iter().all(|px| px[..3].iter().all(|c| *c <= px[3])));
    assert!(rasterize(&mut GlyphAtlas::default(), &shaped, [0, 0, 0, 255], 0.0).is_none());
}

#[test]
fn user_font_file_is_loaded_and_preferred_by_family_name() {
    let mut system = FontSystem::new();
    let before = system.face_count();
    let missing = system.add_font_file(std::path::Path::new("/nonexistent/none.ttf"));
    assert!(matches!(missing, Err(FontError::Unreadable(_))));
    assert_eq!(system.face_count(), before);
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("assets/fonts");
    system.add_font_dir(&dir).expect("assets directory holds fonts");
    assert!(system.face_count() > before, "directory scan adds faces");
    let named = FontRequest {
        family: FontFamily::Named("JetBrains Mono".into()),
        weight: 400,
        italic: false,
        tabular_figures: false,
        rtl: false,
    };
    let shaped = shape(&mut system, "iW", &named, SANS_16);
    let advance = shaped.glyphs()[1].x - shaped.glyphs()[0].x;
    assert!((advance - 0.6 * SANS_16).abs() < 0.2, "monospace advance, got {advance}");
}

/// Pixel span of the first occurrence of `needle`; it must be one block.
fn span(shaped: &ShapedText, needle: &str) -> (f32, f32) {
    let start = shaped.source().find(needle).expect("needle in source");
    let spans = shaped.spans_for(start..start + needle.len()).expect("grapheme boundaries");
    assert_eq!(spans.len(), 1, "{needle:?} is one visual block: {spans:?}");
    spans[0]
}

const WORD: &str = "مرحبا";

#[test]
fn ltr_paragraph_keeps_latin_in_place_and_reverses_the_arabic_run() {
    let mut system = FontSystem::new();
    let text = format!("abc {WORD} def");
    let shaped = shape(&mut system, &text, &FontRequest::sans(), 20.0);
    // Visual order, left to right: "abc ", the Arabic word, " def".
    let (abc, word, def) = (span(&shaped, "abc"), span(&shaped, WORD), span(&shaped, "def"));
    assert!(abc.0.abs() < 0.01, "the paragraph starts at the left edge");
    assert!(abc.1 <= word.0, "{abc:?} {word:?}");
    assert!(word.1 <= def.0, "{word:?} {def:?}");
    assert!((def.1 - shaped.advance()).abs() < 0.01);
    // Inside the Arabic word the logical start is on the right.
    let mut letters = WORD.char_indices().map(|(i, c)| span(&shaped, &WORD[i..i + c.len_utf8()]));
    let (first, last) = (letters.next().expect("first"), letters.next_back().expect("last"));
    assert!(first.0 > last.0, "first letter {first:?} right of last {last:?}");
    assert!((first.1 - word.1).abs() < 0.01);
    // Caret edges of the whole line follow the LTR paragraph.
    assert!(shaped.caret_x(0).expect("start").abs() < 0.01);
    assert!((shaped.caret_x(text.len()).expect("end") - shaped.advance()).abs() < 0.01);
}

#[test]
fn rtl_paragraph_starts_at_the_right_edge_with_latin_to_its_left() {
    let mut system = FontSystem::new();
    let text = format!("{WORD} abc");
    let request = FontRequest { rtl: true, ..FontRequest::sans() };
    let shaped = shape(&mut system, &text, &request, 20.0);
    let width = shaped.advance();
    // The logical
    // start sits at the right edge and the Latin run follows to its left,
    // still reading left to right.
    let (word, abc) = (span(&shaped, WORD), span(&shaped, "abc"));
    assert!((word.1 - width).abs() < 0.01);
    assert!(abc.1 < word.0);
    assert!(abc.0.abs() < 0.01);
    let mut letters = "abc".char_indices().map(|(i, _)| span(&shaped, &"abc"[i..=i]));
    let (a, c) = (letters.next().expect("a"), letters.next_back().expect("c"));
    assert!(a.0 < c.0);
    // Caret edges of the whole line follow the RTL paragraph.
    assert!((shaped.caret_x(0).expect("start") - width).abs() < 0.01);
    assert!(shaped.caret_x(text.len()).expect("end").abs() < 0.01);
}

#[test]
fn a_line_that_starts_with_arabic_keeps_the_direction_of_its_element() {
    let mut system = FontSystem::new();
    let text = format!(" {WORD} end");
    let shaped = shape(&mut system, &text, &FontRequest::sans(), 20.0);
    let (word, end) = (span(&shaped, WORD), span(&shaped, "end"));
    assert!(word.0 > 1.0, "the blank before the word stays at the left: {word:?}");
    assert!(word.1 < end.0, "{word:?} {end:?}");
    assert!((end.1 - shaped.advance()).abs() < 0.01);
}

#[test]
fn mixed_line_width_is_the_sum_of_its_directional_pieces() {
    let mut system = FontSystem::new();
    let request = FontRequest::sans();
    let mixed = shape(&mut system, &format!("abc {WORD} def"), &request, 20.0);
    let parts = [
        shape(&mut system, "abc ", &request, 20.0),
        shape(&mut system, WORD, &request, 20.0),
        shape(&mut system, " def", &request, 20.0),
    ];
    let sum: f32 = parts.iter().map(ShapedText::advance).sum();
    assert!((mixed.advance() - sum).abs() < 0.01, "{} vs {sum}", mixed.advance());
}

#[test]
fn logical_selection_across_a_direction_boundary_is_visually_split() {
    let mut system = FontSystem::new();
    let text = format!("abc {WORD} def");
    let shaped = shape(&mut system, &text, &FontRequest::sans(), 20.0);
    // The whole Arabic word is one contiguous block.
    assert_eq!(shaped.find(WORD)[0].spans.len(), 1);
    // "c " plus the first two Arabic letters: the letters sit at the right
    // end of the Arabic block, the Latin part at its left, so two spans.
    let first_two: String = WORD.chars().take(2).collect();
    let selected = format!("c {first_two}");
    let start = text.find(&selected).expect("selection in source");
    let spans = shaped.spans_for(start..start + selected.len()).expect("boundaries");
    assert_eq!(spans.len(), 2, "{spans:?}");
    assert!(spans[0].1 < spans[1].0, "gap between the Latin and Arabic pieces: {spans:?}");
    assert!((spans[1].1 - span(&shaped, WORD).1).abs() < 0.01);
    assert!((spans[0].0 - span(&shaped, "c ").0).abs() < 0.01);
}

#[test]
fn caret_roundtrips_for_every_boundary_of_a_bidirectional_line() {
    let mut system = FontSystem::new();
    let text = format!("ab {WORD} cd 12");
    let shaped = shape(&mut system, &text, &FontRequest::mono(), 16.0);
    let mut seen = 0;
    for (byte, _) in text.char_indices().chain([(text.len(), ' ')]) {
        if let Some(x) = shaped.caret_x(byte) {
            let back = shaped.byte_at_x(x);
            // A boundary between directions has two visual positions; the
            // round trip may land on the other side but never on a different
            // grapheme.
            assert_eq!(
                shaped.caret_x(back).map(|v| (v - x).abs() < 0.01),
                Some(true),
                "byte {byte}"
            );
            seen += 1;
        }
    }
    assert!(seen >= text.chars().count(), "every scalar boundary has a caret ({seen})");
}

#[test]
fn bracket_in_a_right_to_left_run_is_mirrored() {
    let mut system = FontSystem::new();
    let request = FontRequest::sans();
    let rtl = FontRequest { rtl: true, ..request.clone() };
    let wrapped = shape(&mut system, &format!("{WORD}(x)"), &rtl, 20.0);
    let open = wrapped.source().find('(').expect("open");
    let close = wrapped.source().find(')').expect("close");
    // In a right-to-left line "(" at the logical
    // earlier position is drawn to the right of ")".
    assert!(wrapped.caret_x(open).expect("open") > wrapped.caret_x(close).expect("close"));
    let glyph_of = |byte: usize| {
        wrapped
            .glyphs()
            .iter()
            .find(|g| wrapped.cluster_bytes(g).start == byte)
            .map(|g| g.glyph)
            .expect("glyph")
    };
    let ltr = shape(&mut system, "(x)", &request, 20.0);
    let ltr_open = ltr.glyphs()[0].glyph;
    let ltr_close = ltr.glyphs()[2].glyph;
    assert_eq!(glyph_of(open), ltr_close, "'(' uses the mirrored glyph");
    assert_eq!(glyph_of(close), ltr_open, "')' uses the mirrored glyph");
}

const EMOJI_LINE: &str = "😀👍🚀";

fn pixel(image: &RasterText, x: i32, y: i32) -> [u8; 4] {
    let (col, row) = (x - image.origin_x, y - image.origin_y);
    assert!(col >= 0 && row >= 0, "({x}, {y}) is outside the image");
    let at = (usize::saturating_from(row) * image.width as usize + usize::saturating_from(col)) * 4;
    [image.rgba[at], image.rgba[at + 1], image.rgba[at + 2], image.rgba[at + 3]]
}

#[test]
fn emoji_render_in_their_own_colors_whatever_the_text_color() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, EMOJI_LINE, &FontRequest::sans(), 20.0);
    let mut atlas = GlyphAtlas::default();
    let blue = rasterize(&mut atlas, &shaped, [20, 40, 220, 255], 2.0).expect("blue text");
    let red = rasterize(&mut atlas, &shaped, [220, 20, 20, 255], 2.0).expect("red text");
    assert_eq!(blue, red, "color glyphs ignore the text color");
    // The face is a real emoji: opaque pixels with strong yellow (the face
    // and the rocket flame carry R and G high with B low) are present.
    let yellow = blue
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|px| px[3] == 255 && px[0] > 200 && px[1] > 150 && px[2] < 90)
        .count();
    assert!(yellow > 100, "yellow emoji pixels: {yellow}");
    // And not a single-color silhouette: many distinct opaque colors.
    let distinct: std::collections::HashSet<[u8; 3]> = blue
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|px| px[3] == 255)
        .map(|px| [px[0], px[1], px[2]])
        .collect();
    assert!(distinct.len() > 20, "distinct colors: {}", distinct.len());
}

#[test]
fn text_alpha_is_the_opacity_of_a_color_glyph() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, "😀", &FontRequest::sans(), 20.0);
    let mut atlas = GlyphAtlas::default();
    let full = rasterize(&mut atlas, &shaped, [255, 255, 255, 255], 2.0).expect("opaque");
    let half = rasterize(&mut atlas, &shaped, [255, 255, 255, 128], 2.0).expect("translucent");
    assert_eq!(full.rgba.len(), half.rgba.len());
    for (a, b) in full.rgba.as_chunks::<4>().0.iter().zip(half.rgba.as_chunks::<4>().0.iter()) {
        // Premultiplied: every channel scales by 128/255.
        for channel in 0..4 {
            let expected = (u32::from(a[channel]) * 128 + 127) / 255;
            assert!(u32::from(b[channel]).abs_diff(expected) <= 1, "{a:?} vs {b:?}");
        }
    }
}

#[test]
fn emoji_sit_on_the_baseline_and_do_not_replace_text_glyphs() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, "a😀b", &FontRequest::sans(), 20.0);
    assert_eq!(shaped.faces().len(), 2, "sans for the letters, the emoji face for the emoji");
    let emoji = shaped
        .glyphs()
        .iter()
        .find(|glyph| shaped.cluster_bytes(glyph).start == 1)
        .expect("emoji glyph");
    assert_eq!(shaped.cluster_bytes(emoji), 1..5);
    assert_ne!(emoji.face, shaped.glyphs()[0].face);
    // The emoji advance is about one em, wider than a lowercase letter.
    let a = span(&shaped, "a");
    let face = span(&shaped, "😀");
    assert!(face.1 - face.0 > (a.1 - a.0) * 1.5, "{face:?} vs {a:?}");
    let image =
        rasterize(&mut GlyphAtlas::default(), &shaped, [0, 0, 0, 255], 1.0).expect("raster");
    assert!(
        image.origin_y < 0 && image.origin_y + i32::saturating_from(image.height) > 0,
        "spans the baseline"
    );
}

#[test]
fn emoji_presentation_selector_draws_a_red_heart_whatever_the_text_color() {
    let mut system = FontSystem::new();
    let shaped = shape(&mut system, "\u{2764}\u{FE0F}", &FontRequest::sans(), 20.0);
    let image =
        rasterize(&mut GlyphAtlas::default(), &shaped, [0, 0, 255, 255], 2.0).expect("raster");
    let red = image
        .rgba
        .as_chunks::<4>()
        .0
        .iter()
        .filter(|px| px[3] == 255 && px[0] > 180 && px[1] < 100 && px[2] < 100)
        .count();
    assert!(red > 100, "red heart pixels: {red}");
}

fn colr_fixture() -> FontSystem {
    let mut system = FontSystem::new();
    system
        .add_font_file(
            &PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/text_raster/colr-v0-test.ttf"),
        )
        .expect("COLR fixture");
    system
}

#[test]
fn colr_v0_layers_paint_with_their_cpal_colors() {
    // Fixture design (1000 upem): "red" covers x 100..500, "blue" x 500..900,
    // both y 0..700. At 20 px (scale 1) the red layer is 2..10 px right of
    // the origin, the blue one 10..18, and both rise 14 px above the baseline.
    let mut system = colr_fixture();
    let request = FontRequest {
        family: FontFamily::Named("SyTUI COLR Test".into()),
        weight: 400,
        italic: false,
        tabular_figures: false,
        rtl: false,
    };
    let shaped = shape(&mut system, "\u{E000}", &request, 20.0);
    let image =
        rasterize(&mut GlyphAtlas::default(), &shaped, [0, 255, 0, 255], 1.0).expect("raster");
    assert_eq!(pixel(&image, 6, -7), [255, 0, 0, 255], "red layer");
    assert_eq!(pixel(&image, 14, -7), [0, 0, 255, 255], "blue layer");
    assert_eq!(pixel(&image, 0, -7)[3], 0, "left of the layers");
    assert_eq!(pixel(&image, 6, 3)[3], 0, "below the baseline");
    // The text color is not used: no green anywhere.
    assert!(image.rgba.as_chunks::<4>().0.iter().all(|px| px[1] == 0));
}

#[test]
fn mono_size_for_advance_makes_every_glyph_advance_one_cell() {
    let mut system = FontSystem::new();
    let request = FontRequest::mono();
    // Cell widths from the terminal's cell-size probe, in logical pixels.
    for cell_width in [7.0_f32, 8.0, 9.5, 16.0] {
        let size = system.size_for_advance(&request, cell_width).expect("size");
        let shaped = shape(&mut system, "iWm0.", &request, size);
        for pair in shaped.glyphs().windows(2) {
            let advance = pair[1].x - pair[0].x;
            assert!((advance - cell_width).abs() < 0.01, "{advance} != {cell_width}");
        }
        assert!((shaped.advance() - 5.0 * cell_width).abs() < 0.05);
    }
    assert_eq!(system.size_for_advance(&request, 0.0), Err(ShapeError::InvalidSize));
}

#[test]
fn bundled_coverage_names_the_glyphs_only_a_terminal_font_draws() {
    for covered in ['a', '→', '─', '●', '你', 'م', '\t', '\u{FE0F}'] {
        assert!(bundled_covers(covered), "{covered:?}");
    }
    for missing in ['✓', '✔', '◜', '⠋'] {
        assert!(!bundled_covers(missing), "{missing:?}");
    }
}

#[test]
fn glyphs_the_sans_face_lacks_come_from_the_mono_face_at_its_advance() {
    let mut system = FontSystem::new();
    let sans = shape(&mut system, "a", &FontRequest::sans(), SANS_16);
    let rule = shape(&mut system, "─", &FontRequest::sans(), SANS_16);
    let mono = shape(&mut system, "─", &FontRequest::mono(), SANS_16);
    assert!(rule.glyphs().iter().all(|g| g.glyph != 0), "the rule draws .notdef");
    assert!((rule.advance() - mono.advance()).abs() < 0.01);
    let both = shape(&mut system, "a─", &FontRequest::sans(), SANS_16);
    assert!((both.advance() - sans.advance() - rule.advance()).abs() < 0.01);
}

#[test]
fn a_grapheme_no_face_covers_draws_no_missing_glyph_box() {
    let mut system = FontSystem::new();
    let mut atlas = GlyphAtlas::default();
    for text in ["✓", "◜"] {
        let shaped = shape(&mut system, text, &FontRequest::sans(), SANS_16);
        assert!(shaped.glyphs().iter().all(|g| g.glyph == 0), "{text:?} has a face");
        let image = rasterize(&mut atlas, &shaped, [255; 4], 2.0).expect("raster");
        assert_eq!(ink(&image), 0, "{text:?} drew a box");
    }
}

#[test]
fn braille_draws_its_raised_dots_in_one_cell() {
    let mut system = FontSystem::new();
    let mut atlas = GlyphAtlas::default();
    let cell = shape(&mut system, "a", &FontRequest::mono(), SANS_16).advance();
    let mut draw = |text| {
        let shaped = shape(&mut system, text, &FontRequest::mono(), SANS_16);
        assert!((shaped.advance() - cell).abs() < 0.01, "{text:?} is not one cell wide");
        ink(&rasterize(&mut atlas, &shaped, [255; 4], 2.0).expect("raster"))
    };
    let (none, one, all) = (draw("\u{2800}"), draw("\u{2801}"), draw("\u{28ff}"));
    assert_eq!(none, 0);
    assert!(one > 0);
    // Eight equal dots, give or take the rounding of their edges.
    assert!(all.abs_diff(8 * one) < one / 2, "{all} against {one}");
}

#[test]
fn tabular_figures_give_every_digit_one_width() {
    let mut system = FontSystem::new();
    let mut width = |text, tabular_figures| {
        let request = FontRequest { tabular_figures, ..FontRequest::sans() };
        shape(&mut system, text, &request, SANS_16).advance()
    };
    assert!(width("1111", false) < width("0000", false), "the face's default figures differ");
    assert!((width("1111", true) - width("0000", true)).abs() < 0.01);
}

/// The bundled emoji have no joined glyphs; the fonts of macOS do.
#[cfg(target_os = "macos")]
#[test]
fn a_joined_emoji_and_a_flag_are_one_picture_where_a_font_has_them() {
    let mut system = FontSystem::new();
    system.load_system_fonts();
    let mut width = |text: &str| shape(&mut system, text, &FontRequest::sans(), 16.0).advance();
    let one = width("👨");
    for joined in ["👨\u{200d}👩\u{200d}👧", "🇩🇪", "👋🏽"] {
        assert!(width(joined) < one * 1.5, "{joined} is {} wide, one is {one}", width(joined));
        assert!(joined.chars().all(|c| c == '\u{200d}' || pixels_draw(c)), "{joined}");
    }
}
