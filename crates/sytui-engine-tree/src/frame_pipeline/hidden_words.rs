//! Where the words of pictures of text can be put into the cells under them unseen.
//!
//! The words are for the terminal's own selection, copying and links. They show nothing when their
//! letters have the colour behind them and their picture is shown above them, so words over
//! anything but one flat colour, and pictures that something else covers, are left out.

use std::collections::BTreeSet;

use crate::{CompositeFrame, GraphicsFramePlacement, GraphicsFramePlan, PaintRect, PictureCaret};
use sytui_engine_frame::WordCells;

/// Hides the words `graphics` draws in the cells of `composite`, and shows those pictures above
/// them. `deferred` names the pictures the terminal will not show this frame.
pub(crate) fn hide_words(
    composite: &mut CompositeFrame,
    graphics: &mut GraphicsFramePlan,
    deferred: &BTreeSet<usize>,
) {
    let Some(cell) =
        graphics.geometry().map(sytui_engine_graphics::PixelGeometryIdentity::cell_dimensions)
    else {
        return;
    };
    let mut pictures: Vec<Picture> = graphics
        .placements()
        .iter()
        .filter(|placement| {
            graphics.admits_placement_source_order(placement.source_order())
                && !deferred.contains(&placement.source_order())
        })
        .filter_map(|placement| {
            let shown = placement.visible_destination()?;
            Some(Picture { placement: *placement, shown, raised: false })
        })
        .collect();
    pictures.sort_by_key(|picture| (picture.placement.z_index(), picture.placement.source_order()));
    for index in (0..pictures.len()).rev() {
        let (below, above) = pictures.split_at_mut(index + 1);
        let picture = &mut below[index];
        let source_order = picture.placement.source_order();
        // The caret goes along with the text it stands in.
        picture.raised = (graphics.draws_only_text(source_order)
            || graphics.caret() == Some(PictureCaret::Drawn(source_order)))
            && above.iter().all(|over| {
                // Above the text pictures cover one another in the order of their source.
                let in_order = over.placement.source_order() > source_order;
                (over.raised && in_order) || !overlap(over.shown, picture.shown)
            });
    }
    composite.hide_words(|word| {
        let position = |cells: usize, size: u32| {
            i32::try_from(cells).ok()?.checked_mul(i32::try_from(size).ok()?)
        };
        let (x, y) = (position(word.column, cell.width())?, position(word.row, cell.height())?);
        // The letters keep clear of the edges of their row, where a border may run.
        let edge = cell.height() / 8;
        let width = u32::try_from(word.width).ok()?.checked_mul(cell.width())?;
        let letters =
            PaintRect::new(x, y + i32::try_from(edge).ok()?, width, cell.height() - 2 * edge);
        ink(graphics, &pictures, letters, word)
    });
    let raised = pictures.iter().filter(|picture| picture.raised);
    graphics.show_above_text(raised.map(|picture| picture.placement.source_order()).collect());
}

struct Picture {
    placement: GraphicsFramePlacement,
    shown: PaintRect,
    /// Whether it is shown above the text of the cells.
    raised: bool,
}

/// The one colour behind `letters`, where their own picture is above them and nothing else is.
fn ink(
    graphics: &GraphicsFramePlan,
    pictures: &[Picture],
    letters: PaintRect,
    word: WordCells,
) -> Option<[u8; 3]> {
    let mut under_text = false;
    let mut over = Vec::new();
    for picture in pictures.iter().rev().filter(|picture| overlap(picture.shown, letters)) {
        if picture.raised {
            under_text = true;
            continue;
        }
        if !under_text {
            return None;
        }
        match flat_colour(graphics, picture, letters)? {
            [red, green, blue, u8::MAX] => return Some(blend(&over, [red, green, blue])),
            [_, _, _, 0] => {}
            translucent => over.push(translucent),
        }
    }
    word.background.filter(|_| under_text).map(|background| blend(&over, background))
}

/// `under` as seen through `over`, which begins with the topmost colour.
fn blend(over: &[[u8; 4]], under: [u8; 3]) -> [u8; 3] {
    over.iter().rev().fold(under, |under, [red, green, blue, alpha]| {
        let alpha = u16::from(*alpha);
        let mix = |over: u8, under: u8| {
            let sum = u16::from(over) * alpha + u16::from(under) * (255 - alpha);
            u8::try_from((sum + 127) / 255).unwrap_or(u8::MAX)
        };
        [mix(*red, under[0]), mix(*green, under[1]), mix(*blue, under[2])]
    })
}

/// The one colour `picture` has over all of `area`, transparent where it does not reach at all.
fn flat_colour(
    graphics: &GraphicsFramePlan,
    picture: &Picture,
    area: PaintRect,
) -> Option<[u8; 4]> {
    let placement = picture.placement;
    let resource =
        graphics.resources().iter().find(|resource| resource.resource() == placement.resource())?;
    let whole = placement.destination();
    if (whole.width, whole.height) != (resource.width(), resource.height())
        || placement.crop().is_some()
        || !contains(picture.shown, area)
    {
        return None;
    }
    let left = usize::try_from(area.x.checked_sub(whole.x)?).ok()? * 4;
    let top = usize::try_from(area.y.checked_sub(whole.y)?).ok()?;
    let wide = usize::try_from(area.width).ok()? * 4;
    let stride = usize::try_from(resource.width()).ok()? * 4;
    let mut rows =
        resource.rgba().chunks_exact(stride).skip(top).take(usize::try_from(area.height).ok()?);
    let first = *rows.clone().next()?.get(left..)?.first_chunk::<4>()?;
    rows.all(|row| {
        row.get(left..left + wide)
            .is_some_and(|pixels| pixels.as_chunks::<4>().0.iter().all(|pixel| *pixel == first))
    })
    .then_some(first)
}

fn edges(rect: PaintRect) -> [i64; 4] {
    let (x, y) = (i64::from(rect.x), i64::from(rect.y));
    [x, y, x + i64::from(rect.width), y + i64::from(rect.height)]
}

fn overlap(one: PaintRect, other: PaintRect) -> bool {
    let ([left, top, right, bottom], other) = (edges(one), edges(other));
    left < other[2] && other[0] < right && top < other[3] && other[1] < bottom
}

fn contains(outer: PaintRect, inner: PaintRect) -> bool {
    let (outer, inner) = (edges(outer), edges(inner));
    outer[0] <= inner[0] && outer[1] <= inner[1] && inner[2] <= outer[2] && inner[3] <= outer[3]
}
