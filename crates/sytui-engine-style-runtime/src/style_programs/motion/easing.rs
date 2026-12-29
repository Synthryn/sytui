//! CSS easing functions as the program motion evaluates them: linear progress in `0..=1` in,
//! eased progress out. A curve may leave `0..=1` (overshoot).
use std::sync::Arc;

/// Where the jumps of `steps()` fall.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Jump {
    Start,
    End,
    None,
    Both,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Curve {
    /// `x1, y1, x2, y2` of the two control points.
    Bezier([f64; 4]),
    Steps {
        count: u16,
        jump: Jump,
    },
    /// `linear()`: `(output, input)` points with inputs that never decrease.
    Points(Arc<[(f64, f64)]>),
}

/// Halvings that find a bezier's parameter; past `f64` progress precision the result is fixed.
const BISECTIONS: u32 = 40;

fn numbers(text: &str, name: &str) -> Option<Vec<f64>> {
    let args = text.strip_prefix(name)?.strip_prefix('(')?.strip_suffix(')')?;
    args.split([',', ' ']).map(|part| part.parse().ok().filter(|v: &f64| v.is_finite())).collect()
}

impl Curve {
    pub(super) const EASE: Self = Self::Bezier([0.25, 0.1, 0.25, 1.0]);
    pub(super) const LINEAR: Self = Self::Bezier([0.0, 0.0, 1.0, 1.0]);

    /// The canonical timing text the style lowering writes.
    pub(super) fn parse(text: &str) -> Option<Self> {
        let bezier = |x1, y1, x2, y2| Some(Self::Bezier([x1, y1, x2, y2]));
        match text {
            "linear" => return Some(Self::LINEAR),
            "ease" => return Some(Self::EASE),
            "ease-in" => return bezier(0.42, 0.0, 1.0, 1.0),
            "ease-out" => return bezier(0.0, 0.0, 0.58, 1.0),
            "ease-in-out" => return bezier(0.42, 0.0, 0.58, 1.0),
            "step-start" => return Some(Self::Steps { count: 1, jump: Jump::Start }),
            "step-end" => return Some(Self::Steps { count: 1, jump: Jump::End }),
            _ => {}
        }
        if let Some(points) = numbers(text, "cubic-bezier") {
            let [x1, y1, x2, y2] = points.as_slice() else { return None };
            return ((0.0..=1.0).contains(x1) && (0.0..=1.0).contains(x2))
                .then_some(Self::Bezier([*x1, *y1, *x2, *y2]));
        }
        if let Some(flat) = numbers(text, "linear") {
            let points: Arc<[(f64, f64)]> =
                flat.as_chunks::<2>().0.iter().map(|&[output, input]| (output, input)).collect();
            return (points.len() > 1).then_some(Self::Points(points));
        }
        let args = text.strip_prefix("steps(")?.strip_suffix(')')?;
        let (count, position) = args.split_once(',')?;
        let count: u16 = count.parse().ok().filter(|count| *count > 0)?;
        let jump = match position {
            "start" => Jump::Start,
            "end" => Jump::End,
            "both" => Jump::Both,
            "none" if count > 1 => Jump::None,
            _ => return None,
        };
        Some(Self::Steps { count, jump })
    }

    /// The eased progress at the linear progress `x`.
    pub(super) fn at(&self, x: f64) -> f64 {
        let x = x.clamp(0.0, 1.0);
        match self {
            Self::Bezier(points) => bezier(*points, x),
            Self::Steps { count, jump } => steps(*count, *jump, x),
            Self::Points(points) => piecewise(points, x),
        }
    }
}

fn bezier([x1, y1, x2, y2]: [f64; 4], x: f64) -> f64 {
    if x <= 0.0 || x >= 1.0 {
        return x;
    }
    let on = |a: f64, b: f64, t: f64| {
        let u = 1.0 - t;
        3.0 * u * u * t * a + 3.0 * u * t * t * b + t * t * t
    };
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..BISECTIONS {
        let middle = f64::midpoint(low, high);
        if on(x1, x2, middle) < x {
            low = middle;
        } else {
            high = middle;
        }
    }
    on(y1, y2, f64::midpoint(low, high))
}

fn steps(count: u16, jump: Jump, x: f64) -> f64 {
    let jumps = match jump {
        Jump::Start | Jump::End => f64::from(count),
        Jump::None => f64::from(count) - 1.0,
        Jump::Both => f64::from(count) + 1.0,
    };
    let early = if matches!(jump, Jump::Start | Jump::Both) { 1.0 } else { 0.0 };
    ((x * f64::from(count)).floor() + early).min(jumps) / jumps
}

/// The segment that holds `x`, extended past the outermost points.
fn piecewise(points: &[(f64, f64)], x: f64) -> f64 {
    let after = points.iter().position(|&(_, input)| input > x).unwrap_or(points.len() - 1);
    let next = after.clamp(1, points.len() - 1);
    let ((from, start), (to, end)) = (points[next - 1], points[next]);
    if end <= start {
        return if x < start { from } else { to };
    }
    from + (to - from) * (x - start) / (end - start)
}
