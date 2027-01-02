use super::*;

const PIECES: [&str; 5] =
    ["Read the ", "long and winding guide", ", which ", "ends-here", " at last."];

/// The pieces of one paragraph, every other one in an inline element with `decoration`, whose
/// text is node `11` and `13`.
fn paragraph(columns: u16, family: Option<&str>, decoration: &[(&str, PropertyValue)]) -> Engine {
    wide(columns, |row| {
        let mut mutations = Vec::new();
        for (at, piece) in (0..).zip(PIECES) {
            let (node, boxed) = (handle(10 + at), handle(30 + at));
            let parent = if at % 2 == 0 { row } else { boxed };
            if at % 2 == 1 {
                mutations.push(Mutation::CreateView { handle: boxed, parent: row });
                mutations.push(style(boxed, "display", text("inline")));
                mutations.extend(
                    decoration.iter().map(|(name, value)| style(boxed, name, value.clone())),
                );
            }
            mutations.extend(sans(node, parent, piece, "normal"));
            mutations.extend(family.map(|family| style(node, "fontFamily", text(family))));
        }
        mutations
    })
}

/// The text on each line.
fn lines(engine: &mut Engine, columns: u16) -> Vec<String> {
    let all = engine
        .layout(LayoutViewport { columns: u32::from(columns), rows: u32::from(TALL) })
        .expect("layout")
        .placements;
    let mut lines: Vec<String> = Vec::new();
    for placement in &all {
        for part in all.fragments(placement.id).into_iter().flat_map(|parts| parts.iter()) {
            let row = usize::try_from(placement.rect.y).expect("row")
                + usize::try_from(part.y).expect("row");
            lines.resize(lines.len().max(row + 1), String::new());
            lines[row].push_str(&part.text);
        }
    }
    lines
}

#[test]
fn text_of_one_cell_a_letter_breaks_on_pixels_as_on_cells() {
    for columns in 10..50 {
        let mut engine = paragraph(columns, Some("mono"), &[]);
        let on_pixels = lines(&mut engine, columns);
        engine.set_cell_pixel_metrics(None);
        assert_eq!(on_pixels, lines(&mut engine, columns), "{columns} columns");
        assert_eq!(on_pixels.concat().replace(' ', ""), PIECES.concat().replace(' ', ""));
    }
}

/// The colour of the graphics at a pixel, transparent where there are none.
fn colour(frame: &CommittedFrame, x: i64, y: i64) -> [u8; 4] {
    let shown = |placed: &sytui_engine::GraphicsFramePlacement| {
        let surface =
            frame.graphics().resources().iter().find(|r| r.resource() == placed.resource())?;
        let at = placed.destination();
        let x = u32::try_from(x - i64::from(at.x)).ok().filter(|x| *x < surface.width())?;
        let y = u32::try_from(y - i64::from(at.y)).ok().filter(|y| *y < surface.height())?;
        let start = usize::try_from(y * surface.width() + x).ok()? * 4;
        let pixel: [u8; 4] = surface.rgba()[start..start + 4].try_into().ok()?;
        (pixel[3] > 0).then_some(pixel)
    };
    frame.graphics().placements().iter().rev().find_map(shown).unwrap_or_default()
}

#[test]
fn a_ring_goes_around_the_part_of_an_element_on_each_line() {
    // "Read the long" / "and winding" / "guide, which": the element is on columns 9 to 13, 0 to 11
    // and 0 to 5.
    let ring = [
        ("outline-style", text("solid")),
        ("outline-width", PropertyValue::Integer(2)),
        ("outline-color", text("truecolor:2461e6")),
    ];
    let mut engine = paragraph(14, Some("mono"), &ring);
    assert_eq!(lines(&mut engine, 14)[..3], ["Read the long", "and winding", "guide, which"]);
    let drawn = wide_frame(&mut engine, 14);
    let is_ring = |column: u32, row: u32, (dx, dy): (i64, i64)| {
        let (x, y) = (i64::from(column * CELL.0) + dx, i64::from(row * CELL.1) + dy);
        colour(&drawn, x, y) == [0x24, 0x61, 0xe6, 0xff]
    };
    let middle = i64::from(CELL.1 / 2);
    // The sides of each part, one pixel outside it.
    assert!(is_ring(9, 0, (-1, middle)), "left of the first line");
    assert!(is_ring(13, 0, (1, middle)), "right of the first line");
    assert!(is_ring(11, 1, (1, middle)), "right of the second line");
    assert!(is_ring(5, 2, (1, middle)), "right of the last line");
    // No side of the rectangle around all of them.
    assert!(!is_ring(0, 0, (1, middle)), "the words before the element");
    assert!(!is_ring(13, 2, (1, middle)), "the words after the element");
}
