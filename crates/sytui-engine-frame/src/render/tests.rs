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
