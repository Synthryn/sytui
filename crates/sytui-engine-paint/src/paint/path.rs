//! Vector geometry uses signed 24.8 fixed point (256 ticks per logical paint
//! pixel), relative to `bounds`' origin. Integer storage excludes NaN/infinity
//! and preserves subpixel coverage. Bounds reserve and clip all path ink.

use super::{PaintColor, PaintError, PaintRect, StackingMetadata};

/// Fixed-point ticks per paint pixel.
pub const PATH_UNITS: i32 = 256;
/// Maximum absolute coordinate and stroke width, in fixed-point ticks.
pub const MAX_PATH_COORDINATE: i32 = 16_777_216;
/// Maximum commands per shape; shared with the custom-paint protocol.
pub const MAX_PATH_COMMANDS: usize = sytui_protocol::MAX_CUSTOM_PAINT_PATH_COMMANDS as usize;
pub(super) const MAX_SUMMARY_BYTES: usize = 16_384;

/// One local fixed-point vector command.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PathCommand {
    /// Begin a contour.
    MoveTo(i32, i32),
    /// Extend with a line.
    LineTo(i32, i32),
    /// Quadratic control and endpoint.
    QuadTo(i32, i32, i32, i32),
    /// Cubic controls and endpoint.
    CubicTo(i32, i32, i32, i32, i32, i32),
    /// Close the current contour.
    Close,
}

/// Interior winding rule.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PathFillRule {
    /// Fill pixels with a nonzero winding number.
    NonZero,
    /// Fill pixels crossed an odd number of times.
    EvenOdd,
}
/// Stroke endpoint shape.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PathCap {
    /// Flat cut at the endpoint.
    Butt,
    /// Semicircle past the endpoint.
    Round,
    /// Square extension past the endpoint.
    Square,
}
/// Stroke corner shape.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PathJoin {
    /// Sharp corner clipped by the miter limit.
    Miter,
    /// Rounded corner.
    Round,
    /// Flattened corner.
    Bevel,
}
/// A solid fill.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PathFill {
    /// Fill color.
    pub color: PaintColor,
    /// Winding rule.
    pub rule: PathFillRule,
}
/// Stroke dimensions use the same fixed-point units as coordinates. Miter
/// limit is a dimensionless ratio encoded with 256 ticks per unit.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PathStroke {
    /// Stroke color.
    pub color: PaintColor,
    /// Stroke width.
    pub width: i32,
    /// Endpoint shape.
    pub cap: PathCap,
    /// Corner shape.
    pub join: PathJoin,
    /// Miter limit ratio, 256 ticks per unit.
    pub miter_limit: i32,
}
/// One bounded vector shape. Fill is painted before stroke. Use an opacity
/// group to apply opacity once to overlapping fill and stroke.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Path {
    /// Reserved box in cells.
    pub bounds: PaintRect,
    /// Drawing commands in order.
    pub commands: Vec<PathCommand>,
    /// Optional fill.
    pub fill: Option<PathFill>,
    /// Optional stroke.
    pub stroke: Option<PathStroke>,
    /// Semantic summary used when pixels cannot be rendered.
    pub alt: Option<String>,
    /// Metadata for the stacking resolver.
    pub stacking: StackingMetadata,
}
impl Path {
    /// Construct an unstyled path in its reserved box.
    #[must_use]
    pub fn new(bounds: PaintRect, commands: Vec<PathCommand>) -> Self {
        Self {
            bounds,
            commands,
            fill: None,
            stroke: None,
            alt: None,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
        }
    }

    /// Whether painting this path inks any pixel: a fill or a positive-width
    /// stroke with a color that can be composited (alpha above zero).
    #[must_use]
    pub fn is_drawable(&self) -> bool {
        self.fill.is_some_and(|fill| fill.color.alpha != 0)
            || self.stroke.is_some_and(|stroke| stroke.width > 0 && stroke.color.alpha != 0)
    }

    /// Validate bounded geometry independently of paint-list resource admission.
    ///
    /// # Errors
    /// Rejects excess commands, out-of-range coordinates, missing contour starts,
    /// invalid stroke dimensions, and oversized summaries.
    pub fn validate(&self) -> Result<(), PaintError> {
        if self.commands.len() > MAX_PATH_COMMANDS {
            return Err(PaintError::limit("path command count exceeds 4096"));
        }
        let mut contour = false;
        for command in &self.commands {
            let coordinates: &[i32] = match command {
                PathCommand::MoveTo(x, y) => {
                    contour = true;
                    &[*x, *y]
                }
                PathCommand::LineTo(x, y) => &[*x, *y],
                PathCommand::QuadTo(a, b, c, d) => &[*a, *b, *c, *d],
                PathCommand::CubicTo(control1_x, control1_y, control2_x, control2_y, x, y) => {
                    &[*control1_x, *control1_y, *control2_x, *control2_y, *x, *y]
                }
                PathCommand::Close => &[],
            };
            if !contour {
                return Err(PaintError::geometry("path command precedes MoveTo"));
            }
            if coordinates.iter().any(|v| v.unsigned_abs() > MAX_PATH_COORDINATE as u32) {
                return Err(PaintError::geometry("path coordinate exceeds fixed-point bound"));
            }
        }
        if let Some(stroke) = self.stroke {
            if !(0..=MAX_PATH_COORDINATE).contains(&stroke.width) {
                return Err(PaintError::geometry("path stroke width is outside bounds"));
            }
            if !(PATH_UNITS..=MAX_PATH_COORDINATE).contains(&stroke.miter_limit) {
                return Err(PaintError::geometry("path miter limit is outside bounds"));
            }
        }
        if self.alt.as_ref().is_some_and(|alt| alt.len() > MAX_SUMMARY_BYTES) {
            return Err(PaintError::limit("path summary exceeds 16384 bytes"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_geometry_is_rejected_before_admission() {
        let bounds = PaintRect::new(0, 0, 16, 16);
        let path = Path::new(bounds, vec![PathCommand::Close]);
        assert!(path.validate().is_err());
        let mut path = Path::new(bounds, vec![PathCommand::MoveTo(0, 0); MAX_PATH_COMMANDS + 1]);
        assert!(path.validate().is_err());
        super::super::PaintIR::from_nodes(vec![super::super::PaintNode::Path(path.clone())])
            .unwrap_err();
        path.commands = vec![PathCommand::MoveTo(i32::MIN, 0)];
        assert!(path.validate().is_err());
        path.commands = vec![PathCommand::MoveTo(0, 0)];
        path.stroke = Some(PathStroke {
            color: PaintColor::rgb(1, 2, 3),
            width: -1,
            cap: PathCap::Butt,
            join: PathJoin::Miter,
            miter_limit: 1024,
        });
        assert!(path.validate().is_err());
        path.stroke.as_mut().expect("stroke").width = 256;
        path.validate().unwrap();
        path.stroke.as_mut().expect("stroke").miter_limit = 0;
        assert!(path.validate().is_err());
    }
}
