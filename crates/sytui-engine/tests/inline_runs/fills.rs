use super::*;

const FILL: [u8; 4] = [0x10, 0x20, 0x30, 0xff];

/// The first pixel column of the fill and the first past it, on each row of cells that has one.
fn fills(frame: &CommittedFrame) -> Vec<(u32, u32)> {
    let mut rows = std::collections::BTreeMap::new();
    for placement in frame.graphics().placements() {
        let at = placement.destination();
        let resources = frame.graphics().resources();
        let held = resources.iter().find(|held| held.resource() == placement.resource());
        for (y, line) in
            (0..).zip(held.expect("resource").rgba().chunks_exact(at.width as usize * 4))
        {
            for (x, _) in (0..).zip(line.as_chunks::<4>().0).filter(|(_, pixel)| **pixel == FILL) {
                let row = at.y.saturating_add(y).unsigned_abs() / CELL.1;
                let x = at.x.saturating_add_unsigned(x).unsigned_abs();
                let (left, right) = rows.entry(row).or_insert((x, x + 1));
                (*left, *right) = ((*left).min(x), (*right).max(x + 1));
            }
        }
    }
    rows.into_values().collect()
}

#[test]
fn the_fill_of_a_run_begins_and_ends_with_its_text() {
    let runs = [Run::Sans("Wi "), Run::Boxed("iiWi iW ii"), Run::Sans(" ii")];
    let pixel = |cells: f64| (cells * f64::from(CELL.0)).round();
    for columns in [COLUMNS, 7] {
        let mut engine = row(&runs);
        let change = vec![
            style(handle(2), "width", PropertyValue::Integer(i64::from(columns))),
            style(handle(11), "background", text("truecolor:102030")),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ];
        engine
            .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, change).expect("batch"))
            .expect("batch applies");
        let all = placements(&mut engine);
        let (label, after) = (text_of(all.all(), &runs, 1), text_of(all.all(), &runs, 2));
        let begins: Vec<f64> = all
            .fragments(label.id)
            .expect("lines")
            .iter()
            .map(|part| {
                let cell = f64::from(label.rect.x) + f64::from(part.x + part.inset);
                pixel(cell + f64::from(part.lead) / 64.0)
            })
            .collect();
        let drawn = fills(&frame(&mut engine));
        let lefts: Vec<f64> = drawn.iter().map(|(left, _)| f64::from(*left)).collect();
        assert_eq!(lefts, begins, "in {columns} columns");
        let ends = drawn.last().map(|(_, right)| f64::from(*right));
        assert_eq!(ends, Some(pixel(start(&all, &after))), "in {columns} columns");
    }
}
