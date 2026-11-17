//! Original SyTUI icon geometry, authored for this project (MIT); no third-party artwork.
//!
//! Every icon is stroked polyline geometry on a 24x24 logical grid with a two-unit
//! round stroke; its color is the owning node's foreground (currentColor).
use crate::paint::{Path, PathCap, PathCommand, PathJoin, PathStroke};
use crate::{PaintColor, PaintRect};

type Contours = &'static [&'static [(i32, i32)]];

/// Fixed-point ticks per logical unit.
const UNIT: i32 = 256;
/// Stroke width in grid units.
const STROKE: i32 = 2;

#[rustfmt::skip]
const ICONS: &[(&str, Contours)] = &[
    ("check", &[&[(4,12),(9,17),(20,6)]]),
    ("close", &[&[(5,5),(19,19)], &[(19,5),(5,19)]]),
    ("plus", &[&[(4,12),(20,12)], &[(12,4),(12,20)]]),
    ("minus", &[&[(4,12),(20,12)]]),
    ("chevron-up", &[&[(5,16),(12,9),(19,16)]]),
    ("chevron-down", &[&[(5,8),(12,15),(19,8)]]),
    ("chevron-left", &[&[(16,5),(9,12),(16,19)]]),
    ("chevron-right", &[&[(8,5),(15,12),(8,19)]]),
    ("arrow-up", &[&[(5,11),(12,4),(19,11)], &[(12,4),(12,20)]]),
    ("arrow-down", &[&[(5,13),(12,20),(19,13)], &[(12,4),(12,20)]]),
    ("arrow-left", &[&[(11,5),(4,12),(11,19)], &[(4,12),(20,12)]]),
    ("arrow-right", &[&[(13,5),(20,12),(13,19)], &[(4,12),(20,12)]]),
    ("search", &[&[(16,10),(14,5),(9,3),(4,5),(2,10),(4,15),(9,17),(14,15),(16,10)], &[(15,16),(21,22)]]),
    ("menu", &[&[(4,6),(20,6)], &[(4,12),(20,12)], &[(4,18),(20,18)]]),
    ("info", &[&[(12,2),(19,5),(22,12),(19,19),(12,22),(5,19),(2,12),(5,5),(12,2)], &[(12,7),(12,7)], &[(12,11),(12,17)]]),
    ("warning", &[&[(12,3),(22,21),(2,21),(12,3)], &[(12,9),(12,14)], &[(12,18),(12,18)]]),
    ("error", &[&[(7,2),(17,2),(22,7),(22,17),(17,22),(7,22),(2,17),(2,7),(7,2)], &[(8,8),(16,16)], &[(16,8),(8,16)]]),
    ("star", &[&[(12,2),(15,9),(22,9),(17,14),(19,22),(12,18),(5,22),(7,14),(2,9),(9,9),(12,2)]]),
    ("heart", &[&[(12,21),(3,12),(2,7),(5,3),(9,3),(12,6),(15,3),(19,3),(22,7),(21,12),(12,21)]]),
    ("folder", &[&[(2,5),(9,5),(12,8),(22,8),(22,20),(2,20),(2,5)]]),
    ("file", &[&[(5,2),(14,2),(20,8),(20,22),(5,22),(5,2)], &[(14,2),(14,8),(20,8)]]),
    ("copy", &[&[(8,8),(21,8),(21,22),(8,22),(8,8)], &[(4,17),(3,17),(3,2),(16,2),(16,4)]]),
    ("trash", &[&[(3,6),(21,6)], &[(6,6),(7,22),(17,22),(18,6)], &[(9,6),(9,2),(15,2),(15,6)], &[(10,10),(10,18)], &[(14,10),(14,18)]]),
    ("settings", &[&[(10,2),(14,2),(15,6),(19,5),(22,9),(19,12),(22,15),(19,19),(15,18),(14,22),(10,22),(9,18),(5,19),(2,15),(5,12),(2,9),(5,5),(9,6),(10,2)], &[(12,8),(16,12),(12,16),(8,12),(12,8)]]),
    ("play", &[&[(6,3),(21,12),(6,21),(6,3)]]),
    ("pause", &[&[(7,3),(7,21)], &[(17,3),(17,21)]]),
    ("user", &[&[(12,2),(17,5),(17,10),(12,13),(7,10),(7,5),(12,2)], &[(3,22),(4,17),(8,15),(16,15),(20,17),(21,22)]]),
];

/// Names of the bundled icons.
pub fn names() -> impl Iterator<Item = &'static str> {
    ICONS.iter().map(|(name, _)| *name)
}

/// Whether `name` is a bundled icon. Unknown names have no vector artwork.
#[must_use]
pub fn is_known(name: &str) -> bool {
    ICONS.iter().any(|(known, _)| *known == name)
}

/// Build one stroked icon in 24-unit grid coordinates (24.8 fixed point).
#[must_use]
pub fn path(name: &str, bounds: PaintRect, color: PaintColor) -> Option<Path> {
    let (_, contours) = ICONS.iter().find(|(known, _)| *known == name)?;
    let commands = contours
        .iter()
        .flat_map(|contour| {
            contour.iter().enumerate().map(|(index, (x, y))| {
                let (x, y) = (x * UNIT, y * UNIT);
                if index == 0 { PathCommand::MoveTo(x, y) } else { PathCommand::LineTo(x, y) }
            })
        })
        .collect();
    let mut path = Path::new(bounds, commands);
    path.stroke = Some(PathStroke {
        color,
        width: STROKE * UNIT,
        cap: PathCap::Round,
        join: PathJoin::Round,
        miter_limit: 4 * UNIT,
    });
    Some(path)
}
