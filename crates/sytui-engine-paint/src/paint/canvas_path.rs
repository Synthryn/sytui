//! `canvas.paths` version 1, all integers little endian; no padding/trailing bytes.
//!
//! Header: u8 version=1, u16 shape count (0..=256).
//! Each shape: u8 flags (bit0 fill, bit1 stroke; other bits rejected).
//! Fill: RGBA8 followed by u8 rule (0 nonzero, 1 evenodd).
//! Stroke: RGBA8, i32 width, u8 cap (0 butt,1 round,2 square),
//! u8 join (0 miter,1 round,2 bevel), i32 miter limit.
//! Then u16 command count (0..=4096), commands: u8 tag followed by i32s:
//! 0 MoveTo(x,y), 1 LineTo(x,y), 2 QuadTo(cx,cy,x,y),
//! 3 CubicTo(c1x,c1y,c2x,c2y,x,y), 4 Close (no coordinates).
//! Coordinates/width are signed 24.8 fixed-point logical pixels relative to
//! the canvas bounds origin; miter limit is a 24.8 dimensionless ratio.
//! Integer encoding cannot represent nonfinite values and is deterministic
//! across JS/Rust. Bounds, summary and stacking come from the host node, not
//! this payload. Decoding clips no geometry and validates before returning.
//! Total payload is bounded to 1 MiB minus one byte (host batches also carry
//! framing overhead, which remains enforced by the existing batch codec).

use super::{
    PaintColor, PaintError, PaintRect, Path, PathCap, PathCommand, PathFill, PathFillRule,
    PathJoin, PathStroke,
};

pub const MAX_CANVAS_SHAPES: usize = 256;
const MAX_BYTES: usize = 1_048_575;

/// Decode bounded shapes into the supplied reserved box.
///
/// # Errors
/// Rejects malformed, truncated, unknown-version/tag, trailing, oversized, or
/// geometrically invalid payloads.
pub fn decode(bytes: &[u8], bounds: PaintRect) -> Result<Vec<Path>, PaintError> {
    if bytes.len() > MAX_BYTES {
        return Err(PaintError::limit("canvas payload exceeds byte bound"));
    }
    let mut reader = Reader(bytes);
    if reader.byte()? != 1 {
        return Err(PaintError::invalid("unsupported canvas path version"));
    }
    let count = usize::from(u16::from_le_bytes(reader.take()?));
    if count > MAX_CANVAS_SHAPES {
        return Err(PaintError::limit("too many canvas shapes"));
    }
    let mut paths = Vec::new();
    for _ in 0..count {
        let flags = reader.byte()?;
        if flags & !3 != 0 {
            return Err(PaintError::invalid("unknown canvas flags"));
        }
        let mut path = Path::new(bounds, Vec::new());
        if flags & 1 != 0 {
            path.fill = Some(PathFill {
                color: reader.color()?,
                rule: match reader.byte()? {
                    0 => PathFillRule::NonZero,
                    1 => PathFillRule::EvenOdd,
                    _ => return Err(PaintError::invalid("unknown path fill rule")),
                },
            });
        }
        if flags & 2 != 0 {
            path.stroke = Some(PathStroke {
                color: reader.color()?,
                width: reader.int()?,
                cap: match reader.byte()? {
                    0 => PathCap::Butt,
                    1 => PathCap::Round,
                    2 => PathCap::Square,
                    _ => return Err(PaintError::invalid("unknown path cap")),
                },
                join: match reader.byte()? {
                    0 => PathJoin::Miter,
                    1 => PathJoin::Round,
                    2 => PathJoin::Bevel,
                    _ => return Err(PaintError::invalid("unknown path join")),
                },
                miter_limit: reader.int()?,
            });
        }
        let commands = usize::from(u16::from_le_bytes(reader.take()?));
        if commands > super::MAX_PATH_COMMANDS {
            return Err(PaintError::limit("too many path commands"));
        }
        for _ in 0..commands {
            path.commands.push(match reader.byte()? {
                0 => PathCommand::MoveTo(reader.int()?, reader.int()?),
                1 => PathCommand::LineTo(reader.int()?, reader.int()?),
                2 => {
                    PathCommand::QuadTo(reader.int()?, reader.int()?, reader.int()?, reader.int()?)
                }
                3 => PathCommand::CubicTo(
                    reader.int()?,
                    reader.int()?,
                    reader.int()?,
                    reader.int()?,
                    reader.int()?,
                    reader.int()?,
                ),
                4 => PathCommand::Close,
                _ => return Err(PaintError::invalid("unknown path command")),
            });
        }
        path.validate()?;
        paths.push(path);
    }
    if !reader.0.is_empty() {
        return Err(PaintError::invalid("trailing canvas path bytes"));
    }
    Ok(paths)
}

/// Encode only geometry/styles; bounds, alt and stacking are host metadata.
///
/// Colors serialize as RGBA, not palette identities.
///
/// # Errors
/// Rejects invalid geometry and payloads exceeding shape, command or byte bounds.
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub fn encode(paths: &[Path]) -> Result<Vec<u8>, PaintError> {
    if paths.len() > MAX_CANVAS_SHAPES {
        return Err(PaintError::limit("too many canvas shapes"));
    }
    let mut out = vec![1];
    out.extend_from_slice(
        &u16::try_from(paths.len()).map_err(|_| PaintError::limit("shape count"))?.to_le_bytes(),
    );
    for path in paths {
        path.validate()?;
        out.push(u8::from(path.fill.is_some()) | (u8::from(path.stroke.is_some()) << 1));
        if let Some(fill) = path.fill {
            color(&mut out, fill.color);
            out.push(match fill.rule {
                PathFillRule::NonZero => 0,
                PathFillRule::EvenOdd => 1,
            });
        }
        if let Some(stroke) = path.stroke {
            color(&mut out, stroke.color);
            out.extend_from_slice(&stroke.width.to_le_bytes());
            out.push(match stroke.cap {
                PathCap::Butt => 0,
                PathCap::Round => 1,
                PathCap::Square => 2,
            });
            out.push(match stroke.join {
                PathJoin::Miter => 0,
                PathJoin::Round => 1,
                PathJoin::Bevel => 2,
            });
            out.extend_from_slice(&stroke.miter_limit.to_le_bytes());
        }
        out.extend_from_slice(
            &u16::try_from(path.commands.len())
                .map_err(|_| PaintError::limit("command count"))?
                .to_le_bytes(),
        );
        for command in &path.commands {
            let (tag, coords): (u8, &[i32]) = match command {
                PathCommand::MoveTo(x, y) => (0, &[*x, *y]),
                PathCommand::LineTo(x, y) => (1, &[*x, *y]),
                PathCommand::QuadTo(a, b, c, d) => (2, &[*a, *b, *c, *d]),
                PathCommand::CubicTo(control1_x, control1_y, control2_x, control2_y, x, y) => {
                    (3, &[*control1_x, *control1_y, *control2_x, *control2_y, *x, *y])
                }
                PathCommand::Close => (4, &[]),
            };
            out.push(tag);
            for value in coords {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
        if out.len() > MAX_BYTES {
            return Err(PaintError::limit("canvas payload exceeds byte bound"));
        }
    }
    Ok(out)
}
fn color(out: &mut Vec<u8>, color: PaintColor) {
    out.extend_from_slice(&[color.red, color.green, color.blue, color.alpha]);
}
struct Reader<'a>(&'a [u8]);
impl Reader<'_> {
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn take<const N: usize>(&mut self) -> Result<[u8; N], PaintError> {
        let bytes = self.0.get(..N).ok_or_else(|| PaintError::invalid("truncated canvas path"))?;
        let value = bytes.try_into().map_err(|_| PaintError::invalid("truncated canvas path"))?;
        self.0 = &self.0[N..];
        Ok(value)
    }
    fn byte(&mut self) -> Result<u8, PaintError> {
        Ok(self.take::<1>()?[0])
    }
    fn int(&mut self) -> Result<i32, PaintError> {
        Ok(i32::from_le_bytes(self.take()?))
    }
    fn color(&mut self) -> Result<PaintColor, PaintError> {
        let [r, g, b, a] = self.take()?;
        Ok(PaintColor::rgba(r, g, b, a))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn codec_round_trip_and_hostile_inputs() {
        let bounds = PaintRect::new(2, 3, 10, 10);
        let mut path = Path::new(
            bounds,
            vec![
                PathCommand::MoveTo(128, 256),
                PathCommand::LineTo(512, 768),
                PathCommand::QuadTo(0, 256, 512, 768),
                PathCommand::CubicTo(-256, 0, 256, 512, 768, 1024),
                PathCommand::Close,
            ],
        );
        path.fill =
            Some(PathFill { color: PaintColor::rgba(1, 2, 3, 4), rule: PathFillRule::EvenOdd });
        path.stroke = Some(PathStroke {
            color: PaintColor::rgb(5, 6, 7),
            width: 256,
            cap: PathCap::Round,
            join: PathJoin::Bevel,
            miter_limit: 1024,
        });
        let bytes = encode(&[path.clone()]).expect("encode");
        assert_eq!(decode(&bytes, bounds).expect("decode"), vec![path]);
        for end in 0..bytes.len() {
            decode(&bytes[..end], bounds).unwrap_err();
        }
        for bad in
            [vec![1, 1, 1], vec![1, 1, 0, 0, 1, 16], vec![1, 1, 0, 0, 1, 0, 255], vec![1, 0, 0, 1]]
        {
            decode(&bad, bounds).unwrap_err();
        }
        let simple = Path::new(bounds, vec![PathCommand::MoveTo(-256, 128)]);
        assert_eq!(
            encode(&[simple]).expect("encode"),
            vec![1, 1, 0, 0, 1, 0, 0, 0, 255, 255, 255, 128, 0, 0, 0,]
        );
    }
}
