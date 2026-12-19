//! Canonical byte form of `StyleIR` used for hashing and comparison.

use std::collections::BTreeMap;

use crate::{
    LayoutAlign, LayoutAxis, LayoutInsets, LayoutJustify, LayoutLength, LayoutOverflow,
    NativeTextPolicy, PaintColor, StackingMetadata, StyleCascadeProvenance, StyleLength,
    StylePropertyId,
};

use crate::TextAlign;

use super::{
    model::{StyleIR, StyleLayout},
    values::{OpacityIntent, StylePaint},
};

impl StyleIR {
    /// Return canonical bytes for all admitted style fields.
    ///
    /// Multi-byte integers are little-endian, enum values carry explicit
    /// variant tags, and optional values carry a one-byte presence tag. Each
    /// scalar uses a fixed-width representation; the gradient stop count is
    /// bounded by [`sytui_protocol::MAX_STYLE_PAINT_STOPS`].
    #[must_use]
    pub fn canonical_bytes(&self) -> Vec<u8> {
        let mut writer = CanonicalWriter::new();
        writer.u8(b'S');
        writer.u8(b'I');
        writer.u8(b'R');
        writer.u8(2);
        write_layout(&mut writer, self.layout);
        writer.u8(match self.text_align {
            TextAlign::Start => 0,
            TextAlign::Center => 1,
            TextAlign::End => 2,
        });
        write_paint(&mut writer, &self.paint);
        write_overflow(&mut writer, self.overflow);
        write_stacking(&mut writer, self.stacking);
        write_text_policy(&mut writer, self.text);
        write_typed_lengths(&mut writer, self.typed_width.as_ref(), self.typed_height.as_ref());
        write_cascade_provenance(&mut writer, self.cascade_provenance.as_ref());
        writer.finish()
    }

    /// Return a deterministic FNV-1a hash of [`Self::canonical_bytes`].
    pub(crate) fn stable_hash(&self) -> u64 {
        fnv1a(&self.canonical_bytes())
    }
}

const FNV_OFFSET: u64 = 14_695_981_039_346_656_037;
const FNV_PRIME: u64 = 1_099_511_628_211;

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash = FNV_OFFSET;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

struct CanonicalWriter {
    bytes: Vec<u8>,
}

impl CanonicalWriter {
    fn new() -> Self {
        Self { bytes: Vec::with_capacity(256) }
    }

    fn u8(&mut self, value: u8) {
        self.bytes.push(value);
    }

    fn u16(&mut self, value: u16) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u32(&mut self, value: u32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn i32(&mut self, value: i32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u64(&mut self, value: u64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn color(&mut self, value: PaintColor) {
        self.u8(value.red);
        self.u8(value.green);
        self.u8(value.blue);
        self.u8(value.alpha);
    }

    fn rich_color(&mut self, value: sytui_protocol::StylePaintColor) {
        match value {
            sytui_protocol::StylePaintColor::TerminalDefault => self.u8(0),
            sytui_protocol::StylePaintColor::Ansi16(index) => {
                self.u8(1);
                self.u8(index);
            }
            sytui_protocol::StylePaintColor::Ansi256(index) => {
                self.u8(2);
                self.u8(index);
            }
            sytui_protocol::StylePaintColor::Rgba { red, green, blue, alpha } => {
                self.u8(3);
                self.color(PaintColor::rgba(red, green, blue, alpha));
            }
        }
    }

    fn insets(&mut self, value: LayoutInsets) {
        self.u32(value.top);
        self.u32(value.right);
        self.u32(value.bottom);
        self.u32(value.left);
    }

    fn finish(self) -> Vec<u8> {
        self.bytes
    }
}

fn write_layout(writer: &mut CanonicalWriter, value: StyleLayout) {
    writer.u8(match value.direction {
        LayoutAxis::Row => 0,
        LayoutAxis::Column => 1,
    });
    write_length(writer, value.width);
    write_length(writer, value.height);
    writer.u32(value.gap);
    writer.insets(value.padding);
    writer.u8(match value.justify {
        LayoutJustify::Start => 0,
        LayoutJustify::Center => 1,
        LayoutJustify::End => 2,
        LayoutJustify::SpaceBetween => 3,
        LayoutJustify::SpaceAround => 4,
        LayoutJustify::SpaceEvenly => 5,
        LayoutJustify::Stretch => 6,
    });
    writer.u8(match value.align {
        LayoutAlign::Start => 0,
        LayoutAlign::Center => 1,
        LayoutAlign::End => 2,
        LayoutAlign::Stretch => 3,
        LayoutAlign::Baseline => 4,
        LayoutAlign::SpaceBetween => 5,
        LayoutAlign::SpaceAround => 6,
        LayoutAlign::SpaceEvenly => 7,
    });
}

fn write_length(writer: &mut CanonicalWriter, value: LayoutLength) {
    match value {
        LayoutLength::Fixed(value) => {
            writer.u8(0);
            writer.u32(value);
        }
        LayoutLength::Percent(value) => {
            writer.u8(1);
            writer.u32(value);
        }
        LayoutLength::Auto => {
            writer.u8(2);
            writer.u32(0);
        }
        LayoutLength::Flex { grow, shrink } => {
            writer.u8(3);
            writer.u32(grow);
            writer.u32(shrink);
        }
    }
}

fn write_paint(writer: &mut CanonicalWriter, value: &StylePaint) {
    writer.color(value.foreground);
    writer.color(value.background);
    writer.insets(value.border.widths);
    writer.color(value.border.color);
    writer.u32(value.radius);
    for corner in value.corner_radii {
        match corner {
            Some(radius) => {
                writer.u8(1);
                writer.u32(radius);
            }
            None => writer.u8(0),
        }
    }
    match &value.gradient {
        Some(gradient) => {
            writer.u8(1);
            writer.u16(u16::try_from(gradient.stops().len()).unwrap_or(u16::MAX));
            for stop in gradient.stops() {
                writer.u16(stop.position());
                writer.rich_color(stop.color());
            }
        }
        None => writer.u8(0),
    }
    match value.gradient_direction {
        Some(crate::style_ir::GradientDirection::Angle(degrees)) => {
            writer.u8(1);
            writer.u16(degrees);
        }
        Some(crate::style_ir::GradientDirection::Corner { right, bottom }) => {
            writer.u8(2);
            writer.u8(u8::from(right) | (u8::from(bottom) << 1));
        }
        None => writer.u8(0),
    }
    match value.gradient_shape {
        crate::GradientShape::Line => writer.u8(0),
        crate::GradientShape::Radial => writer.u8(1),
        crate::GradientShape::Conic { from } => {
            writer.u8(2);
            writer.u16(from);
        }
    }
    match value.shadow {
        Some(shadow) => {
            writer.u8(1);
            writer.i32(shadow.offset_x());
            writer.i32(shadow.offset_y());
            writer.u32(shadow.blur_radius());
            writer.u32(shadow.spread());
            writer.rich_color(shadow.color());
            writer.u8(u8::from(value.shadow_inset));
        }
        None => writer.u8(0),
    }
    write_opacity(writer, value.opacity);
}

fn write_opacity(writer: &mut CanonicalWriter, value: OpacityIntent) {
    match value.canonical() {
        OpacityIntent::Opaque => {
            writer.u8(0);
            writer.u8(u8::MAX);
        }
        OpacityIntent::Transparent => {
            writer.u8(1);
            writer.u8(0);
        }
        OpacityIntent::Alpha(value) => {
            writer.u8(2);
            writer.u8(value);
        }
        OpacityIntent::Group(value) => {
            writer.u8(3);
            writer.u8(value);
        }
    }
}

fn write_overflow(writer: &mut CanonicalWriter, value: LayoutOverflow) {
    writer.u8(match value {
        LayoutOverflow::Clip => 0,
        LayoutOverflow::Scroll => 1,
        LayoutOverflow::Visible => 2,
        LayoutOverflow::Hidden => 3,
    });
}

fn write_stacking(writer: &mut CanonicalWriter, value: StackingMetadata) {
    writer.i32(value.z_index);
    writer.u64(value.order);
    writer.u8(u8::from(value.context));
}

fn write_text_policy(writer: &mut CanonicalWriter, value: NativeTextPolicy) {
    writer.u8(match value {
        NativeTextPolicy::Required => 0,
        NativeTextPolicy::Preferred => 1,
        NativeTextPolicy::Allowed => 2,
    });
}

fn write_typed_lengths(
    writer: &mut CanonicalWriter,
    width: Option<&StyleLength>,
    height: Option<&StyleLength>,
) {
    if width.is_none() && height.is_none() {
        return;
    }
    writer.u8(0xf0);
    write_optional_style_length(writer, width);
    write_optional_style_length(writer, height);
}

fn write_optional_style_length(writer: &mut CanonicalWriter, value: Option<&StyleLength>) {
    match value {
        Some(value) => {
            writer.u8(1);
            write_style_length(writer, value);
        }
        None => writer.u8(0),
    }
}

fn write_style_length(writer: &mut CanonicalWriter, value: &StyleLength) {
    match value {
        StyleLength::Layout(length) => {
            writer.u8(0);
            write_length(writer, *length);
        }
        StyleLength::PixelLogical(pixels) => {
            writer.u8(1);
            writer.u32(*pixels);
        }
        StyleLength::Viewport { axis, basis_points } => {
            writer.u8(2);
            writer.u8(style_axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::Container { axis, basis_points } => {
            writer.u8(3);
            writer.u8(style_axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::MinMax { minimum, maximum } => {
            writer.u8(4);
            write_style_length(writer, minimum);
            write_style_length(writer, maximum);
        }
    }
}

const fn style_axis_tag(axis: crate::StyleUnitAxis) -> u8 {
    match axis {
        crate::StyleUnitAxis::Width => 0,
        crate::StyleUnitAxis::Height => 1,
    }
}

fn write_cascade_provenance(
    writer: &mut CanonicalWriter,
    provenance: Option<&BTreeMap<StylePropertyId, StyleCascadeProvenance>>,
) {
    let Some(provenance) = provenance else { return };
    writer.u8(0xf1);
    writer.u16(u16::try_from(provenance.len()).unwrap_or(u16::MAX));
    for (property, value) in provenance {
        writer.u32(property.get());
        writer.u8(value.layer().precedence());
        writer.u16(value.order());
    }
}
