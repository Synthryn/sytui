use super::*;
use crate::{
    LayoutAxis, LayoutInsets, LayoutLength, LayoutOverflow, NativeTextPolicy, PaintColor,
    PaintPoint, ResolvedStyleLength, StackingMetadata, StyleLength,
};

struct Hostile {
    yielded: usize,
}

impl Iterator for Hostile {
    type Item = StyleGradientStop;

    fn next(&mut self) -> Option<Self::Item> {
        self.yielded += 1;
        Some(stop(0, PaintColor::rgb(1, 2, 3)))
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        (0, None)
    }
}

struct Overstated {
    yielded: usize,
}

impl Iterator for Overstated {
    type Item = StyleGradientStop;

    fn next(&mut self) -> Option<Self::Item> {
        self.yielded += 1;
        Some(stop(0, PaintColor::rgb(1, 2, 3)))
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        (MAX_STYLE_GRADIENT_STOPS + 1, Some(MAX_STYLE_GRADIENT_STOPS + 1))
    }
}

fn stop(position: u16, color: PaintColor) -> StyleGradientStop {
    StyleGradientStop::try_new(position, color).expect("valid stop")
}

fn gradient() -> StyleGradient {
    StyleGradient::try_new(
        PaintPoint::new(0, 0),
        PaintPoint::new(4, 0),
        [stop(0, PaintColor::rgb(1, 2, 3)), stop(10_000, PaintColor::rgb(4, 5, 6))],
    )
    .expect("valid gradient")
}

fn valid_style() -> StyleIR {
    let layout = StyleLayout::try_new(
        LayoutAxis::Row,
        LayoutLength::Fixed(12),
        LayoutLength::Auto,
        1,
        LayoutInsets { top: 1, right: 2, bottom: 3, left: 4 },
    )
    .expect("valid layout");
    let border = StyleBorder::try_new(
        LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
        PaintColor::rgb(30, 31, 32),
    )
    .expect("valid border");
    let paint = StylePaint::try_new(
        PaintColor::rgb(10, 11, 12),
        PaintColor::rgb(20, 21, 22),
        border,
        2,
        Some(gradient()),
        None,
        OpacityIntent::group(128),
    )
    .expect("valid paint");
    StyleIR::try_new(
        layout,
        paint,
        LayoutOverflow::Clip,
        StackingMetadata::isolated(4, 7),
        NativeTextPolicy::Preferred,
    )
    .expect("valid style")
}

#[test]
fn defaults_are_admitted_and_cell_complete() {
    let style = StyleIR::default();
    assert_eq!(style, StyleIR::new());
    let rebuilt = StyleIR::try_new(
        style.layout,
        style.paint.clone(),
        style.overflow,
        style.stacking,
        style.text,
    )
    .expect("default style is admitted");
    assert_eq!(style, rebuilt);
    let fallback = style.cell_fallback();
    assert_eq!(fallback.layout(), style.layout);
    assert_eq!(fallback.paint().foreground(), style.paint.foreground);
    assert_eq!(fallback.paint().background(), style.paint.background);
    assert_eq!(fallback.paint().gradient(), CellGradientFallback::None);
    assert_eq!(fallback.paint().shadow(), CellShadowFallback::None);
    assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Opaque);
    assert_eq!(fallback.overflow(), style.overflow);
    assert_eq!(fallback.stacking(), style.stacking);
    assert_eq!(fallback.text(), style.text);
    assert!(fallback.validate().is_ok());
}

#[test]
fn bounds_reject_oversized_values_and_hostile_iterators() {
    let mut stops = Vec::with_capacity(MAX_STYLE_GRADIENT_STOPS + 1);
    for _ in 0..=MAX_STYLE_GRADIENT_STOPS {
        stops.push(stop(0, PaintColor::rgb(1, 0, 0)));
    }
    assert_eq!(
        StyleGradient::try_new(PaintPoint::new(0, 0), PaintPoint::new(1, 0), stops)
            .map_err(|error| error.kind()),
        Err(StyleErrorKind::LimitExceeded)
    );

    let mut hostile = Hostile { yielded: 0 };
    assert_eq!(
        StyleGradient::try_new(PaintPoint::new(0, 0), PaintPoint::new(1, 0), &mut hostile)
            .map_err(|error| error.kind()),
        Err(StyleErrorKind::LimitExceeded)
    );
    assert_eq!(hostile.yielded, MAX_STYLE_GRADIENT_STOPS + 1);

    let mut overstated = Overstated { yielded: 0 };
    assert_eq!(
        StyleGradient::try_new(PaintPoint::new(0, 0), PaintPoint::new(1, 0), &mut overstated)
            .map_err(|error| error.kind()),
        Err(StyleErrorKind::LimitExceeded)
    );
    assert_eq!(overstated.yielded, 0);
}

#[test]
fn fallback_maps_every_rich_field_without_metadata_loss() {
    let layout = StyleLayout::try_new(
        LayoutAxis::Column,
        LayoutLength::Percent(5_000),
        LayoutLength::Auto,
        0,
        LayoutInsets::default(),
    )
    .expect("valid layout");
    let border = StyleBorder::try_new(
        LayoutInsets { top: 1, right: 2, bottom: 3, left: 4 },
        PaintColor::rgb(7, 8, 9),
    )
    .expect("valid border");
    let shadow = StyleShadow::try_new(PaintPoint::new(1, 1), 2, 0, PaintColor::rgba(1, 2, 3, 128))
        .expect("valid shadow");
    let paint = StylePaint::try_new(
        PaintColor::rgb(10, 11, 12),
        PaintColor::rgb(20, 21, 22),
        border,
        3,
        Some(gradient()),
        Some(shadow),
        OpacityIntent::group(128),
    )
    .expect("valid paint");
    let style = StyleIR::try_new(
        layout,
        paint,
        LayoutOverflow::Scroll,
        StackingMetadata::isolated(-3, 9),
        NativeTextPolicy::Required,
    )
    .expect("valid style");
    let fallback = style.cell_fallback();
    assert_eq!(fallback.layout(), layout);
    assert_eq!(fallback.paint().foreground(), PaintColor::rgb(10, 11, 12));
    assert_eq!(fallback.paint().background(), PaintColor::rgb(20, 21, 22));
    assert_eq!(fallback.paint().border(), border);
    assert_eq!(fallback.paint().radius(), 3);
    assert_eq!(
        fallback.paint().gradient(),
        CellGradientFallback::Solid(PaintColor::rgb(20, 21, 22))
    );
    assert_eq!(fallback.paint().shadow(), CellShadowFallback::None);
    assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Preblend(128));
    assert_eq!(fallback.overflow(), LayoutOverflow::Scroll);
    assert_eq!(fallback.stacking(), StackingMetadata::isolated(-3, 9));
    assert_eq!(fallback.text(), NativeTextPolicy::Required);
    assert!(fallback.validate().is_ok());
}

#[test]
fn hard_shadow_and_opacity_normalization_are_deterministic() {
    let shadow = StyleShadow::try_new(PaintPoint::new(1, 1), 0, 0, PaintColor::rgb(1, 2, 3))
        .expect("valid shadow");
    let paint = StylePaint::try_new(
        PaintColor::default(),
        PaintColor::default(),
        StyleBorder::none(),
        0,
        None,
        Some(shadow),
        OpacityIntent::alpha(u8::MAX),
    )
    .expect("valid paint");
    assert_eq!(paint.opacity(), OpacityIntent::Opaque);
    assert!(!paint.opacity().requires_compositing());
    assert_eq!(
        paint.cell_fallback().shadow(),
        CellShadowFallback::Hard { offset: PaintPoint::new(1, 1), color: PaintColor::rgb(1, 2, 3) }
    );

    assert_eq!(OpacityIntent::alpha(0), OpacityIntent::Transparent);
    assert_eq!(OpacityIntent::group(u8::MAX), OpacityIntent::Opaque);
}

#[test]
fn typed_lengths_survive_style_ir_and_resolve_at_the_boundary() {
    let layout = StyleLayout::try_new(
        LayoutAxis::Row,
        LayoutLength::Auto,
        LayoutLength::Auto,
        0,
        LayoutInsets::default(),
    )
    .expect("valid layout");
    let style = StyleIR::try_new_with_lengths(
        layout,
        StyleLength::viewport_width(5_000),
        StyleLength::pixel_logical(16),
        StylePaint::default(),
        LayoutOverflow::Visible,
        StackingMetadata::default(),
        NativeTextPolicy::default(),
    )
    .expect("typed style");
    assert_eq!(style.typed_width(), Some(&StyleLength::viewport_width(5_000)));
    assert_eq!(style.typed_height(), Some(&StyleLength::pixel_logical(16)));

    let context = crate::StyleResolutionContext::with_sizes(
        crate::LayoutSize { width: 20, height: 10 },
        crate::LayoutViewport { columns: 80, rows: 24 },
    )
    .with_pixel_metrics(crate::PixelDimensions::try_new(8, 16).expect("pixel metrics"));
    let cells = style
        .resolve_layout_lengths(&context, crate::StyleResolutionTarget::Cell)
        .expect("cell lengths");
    assert_eq!(cells.width(), ResolvedStyleLength::Cells(40));
    assert_eq!(cells.height(), ResolvedStyleLength::Cells(1));

    let native = style
        .resolve_layout_lengths(&context, crate::StyleResolutionTarget::Native)
        .expect("native lengths");
    assert_eq!(native.width(), ResolvedStyleLength::Pixels(320));
    assert_eq!(native.height(), ResolvedStyleLength::Pixels(16));
}

#[test]
fn canonical_bytes_use_fixed_little_endian_tags_and_golden_hash() {
    let style = valid_style();
    let bytes = style.canonical_bytes();
    assert_eq!(&bytes[..4], b"SIR\x01");
    assert_eq!(bytes.len(), 119);
    assert_eq!(bytes[4], 0); // row
    assert_eq!(bytes[5], 0); // fixed-length tag
    assert_eq!(&bytes[6..10], 12_u32.to_le_bytes());
    assert_eq!(style.stable_hash(), 15_884_300_637_214_960_457);
}
