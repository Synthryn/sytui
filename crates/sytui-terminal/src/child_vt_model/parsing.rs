use crate::ChildVtStyle;

/// Applies SGR `params` to `current`. A colour (`38;5;n`, `48;2;r;g;b`) is one unit, so its
/// channel values are never read as attribute codes.
pub(super) fn merge_style(current: &ChildVtStyle, params: &[u32]) -> ChildVtStyle {
    if params.is_empty() {
        return ChildVtStyle::default();
    }
    let mut active = units(&current.params);
    for unit in units(params) {
        let code = unit[0];
        let (cleared, kept): (&[u32], bool) = match code {
            0 => {
                active.clear();
                continue;
            }
            1 | 2 => (&[1, 2], true),
            22 => (&[1, 2], false),
            23 => (&[3], false),
            4 | 21 => (&[4, 21], true),
            24 => (&[4, 21], false),
            5 | 6 => (&[5, 6], true),
            25 => (&[5, 6], false),
            27 => (&[7], false),
            28 => (&[8], false),
            29 => (&[9], false),
            54 => (&[51, 52, 54], false),
            55 => (&[53, 55], false),
            30..=39 | 90..=97 => {
                active.retain(|unit| !matches!(unit[0], 30..=39 | 90..=97));
                (&[], code != 39)
            }
            40..=49 | 100..=107 => {
                active.retain(|unit| !matches!(unit[0], 40..=49 | 100..=107));
                (&[], code != 49)
            }
            58 | 59 => (&[58, 59], code == 58),
            _ => (&[], true),
        };
        active.retain(|unit| !cleared.contains(&unit[0]) && unit[0] != code);
        if kept {
            active.push(unit);
        }
    }
    active.sort_by_key(|unit| (style_group_key(unit[0]), unit[0]));
    ChildVtStyle { params: active.concat() }
}

/// Splits parameters into single codes and whole colours; every unit has at least one parameter.
fn units(params: &[u32]) -> Vec<Vec<u32>> {
    let mut out = Vec::new();
    let mut index = 0;
    while index < params.len() {
        let length = match (params[index], params.get(index + 1)) {
            (38 | 48 | 58, Some(5)) => 3,
            (38 | 48 | 58, _) => 5,
            _ => 1,
        };
        let end = index.saturating_add(length).min(params.len());
        out.push(params[index..end].to_vec());
        index = end;
    }
    out
}

fn style_group_key(parameter: u32) -> u32 {
    match parameter {
        1 | 2 => 1,
        3 => 2,
        4 | 21 => 3,
        5 | 6 => 4,
        7 => 5,
        8 => 6,
        9 => 7,
        10..=20 => 8,
        30..=39 | 90..=97 => 9,
        40..=49 | 100..=107 => 10,
        53..=59 => 11,
        _ => 100,
    }
}
