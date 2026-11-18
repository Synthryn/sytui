use super::COMPACT_STYLE_MARKER;

use crate::{
    CompositeClip, LayoutRect, PaintSurface, TextStyle, VisualLayer, compose,
    default_unicode_profile,
};
use sytui_engine_text::{TextLayoutOptions, TextRun, TextRunBuffer};

fn frame(text: &str, columns: usize) -> crate::TextFrame {
    let run = TextRun::new(text, TextStyle::new(1)).expect("text run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(columns, TextLayoutOptions::default())
        .expect("text frame")
}

fn underlay_and_overlay(
    background: Option<TextStyle>,
    background_clip: Option<CompositeClip>,
    overlay_text: &str,
) -> crate::CompositeFrame {
    let underlay = PaintSurface::new(frame("XY", 2), VisualLayer::Content, 0);
    let mut overlay = PaintSurface::new(frame(overlay_text, 2), VisualLayer::Popover, 1);
    if let Some(background) = background {
        overlay =
            overlay.with_background(LayoutRect { x: 0, y: 0, width: 2, height: 1 }, background);
    }
    if let Some(clip) = background_clip {
        overlay = overlay.with_background_clip(clip);
    }
    compose(2, 1, &[underlay, overlay]).expect("composite")
}

/// An explicit default background: a style without colors that still fills.
fn default_background() -> TextStyle {
    TextStyle::new(COMPACT_STYLE_MARKER)
}

#[test]
fn default_background_clears_monochrome_underlay_and_keeps_overlay_text() {
    let composite = underlay_and_overlay(Some(default_background()), None, "O");
    let screen = composite.screen();

    assert_eq!(screen.text_at(0, 0), Some("O"));
    assert_eq!(screen.text_at(0, 1), None);
}

#[test]
fn a_surface_without_a_background_preserves_the_underlay() {
    let composite = underlay_and_overlay(None, None, "O");
    let screen = composite.screen();

    assert_eq!(screen.text_at(0, 0), Some("O"));
    assert_eq!(screen.text_at(0, 1), Some("Y"));
}

#[test]
fn default_background_respects_clipped_bounds() {
    let clip = CompositeClip::new(1, 0, 1, 1);
    let composite = underlay_and_overlay(Some(default_background()), Some(clip), "");
    let screen = composite.screen();

    assert_eq!(screen.text_at(0, 0), Some("X"));
    assert_eq!(screen.text_at(0, 1), None);
}

fn styled_frame(text: &str, style: TextStyle) -> crate::TextFrame {
    let run = TextRun::new(text, style).expect("text run");
    TextRunBuffer::new(&[run], default_unicode_profile())
        .expect("text buffer")
        .layout(text.len(), TextLayoutOptions::default())
        .expect("text frame")
}

fn veil(bounds: LayoutRect) -> crate::Veil {
    crate::Veil {
        bounds,
        color: (0, 0, 0),
        alpha: 128,
        depth: crate::AnsiColorDepth::TrueColor,
        background: false,
    }
}

#[test]
fn a_veil_fades_the_glyphs_below_it_and_keeps_their_backgrounds() {
    use crate::CompactColor::TrueColor;
    let background = TrueColor { red: 20, green: 40, blue: 60 };
    let style = super::compact_style_from_parts(
        None,
        TrueColor { red: 200, green: 100, blue: 50 },
        background,
    );
    let text = PaintSurface::new(styled_frame("abd", style), VisualLayer::Content, 0);
    let veil_surface = PaintSurface::new(frame("", 3), VisualLayer::Popover, 1)
        .with_origin(0, 0)
        .with_veil(veil(LayoutRect { x: 0, y: 0, width: 3, height: 1 }));
    let above =
        PaintSurface::new(styled_frame("c", style), VisualLayer::Popover, 2).with_origin(2, 0);
    let composite = compose(3, 1, &[text, veil_surface, above]).expect("composite");
    let screen = composite.screen();
    let faded = super::compact_style_from_parts(
        None,
        TrueColor { red: 100, green: 50, blue: 25 },
        background,
    );
    assert_eq!(screen.cell(0, 0).expect("cell").style(), faded, "under the veil");
    assert_eq!(screen.cell(0, 1).expect("cell").style(), faded, "under the veil");
    assert_eq!(screen.text_at(0, 2), Some("c"));
    assert_eq!(screen.cell(0, 2).expect("cell").style(), style, "above the veil");
}

#[test]
fn a_veil_leaves_the_text_it_covers_in_the_cells() {
    let text = PaintSurface::new(frame("XY", 2), VisualLayer::Content, 0);
    let veil_surface = PaintSurface::new(frame("", 2), VisualLayer::Popover, 1)
        .with_origin(0, 0)
        .with_veil(veil(LayoutRect { x: 0, y: 0, width: 2, height: 1 }));
    let composite = compose(2, 1, &[text, veil_surface]).expect("composite");
    assert_eq!(composite.screen().text_at(0, 0), Some("X"));
    assert_eq!(composite.screen().text_at(0, 1), Some("Y"));
}
