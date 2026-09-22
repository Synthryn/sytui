use crate::ChildVtStyle;

use super::validation::default_style;

pub(super) fn merge_style(current: &ChildVtStyle, params: &[u32]) -> ChildVtStyle {
    if params.is_empty() {
        return default_style();
    }
    let mut active = current.params.clone();
    let mut index = 0;
    while index < params.len() {
        let parameter = params[index];
        match parameter {
            0 => active.clear(),
            1 | 2 => replace_group(&mut active, &[1, 2], parameter),
            3 => replace_group(&mut active, &[3], parameter),
            4 | 21 => replace_group(&mut active, &[4, 21], parameter),
            5 | 6 => replace_group(&mut active, &[5, 6], parameter),
            7 => replace_group(&mut active, &[7], parameter),
            8 => replace_group(&mut active, &[8], parameter),
            9 => replace_group(&mut active, &[9], parameter),
            10..=20 => replace_group(&mut active, &[parameter], parameter),
            22 => remove_group(&mut active, &[1, 2]),
            23 => remove_group(&mut active, &[3]),
            24 => remove_group(&mut active, &[4, 21]),
            25 => remove_group(&mut active, &[5, 6]),
            27 => remove_group(&mut active, &[7]),
            28 => remove_group(&mut active, &[8]),
            29 => remove_group(&mut active, &[9]),
            30..=37 | 90..=97 | 39 => {
                remove_color_group(&mut active, 38);
                if parameter != 39 {
                    active.push(parameter);
                }
            }
            40..=47 | 100..=107 | 49 => {
                remove_color_group(&mut active, 48);
                if parameter != 49 {
                    active.push(parameter);
                }
            }
            38 | 48 | 58 => {
                let length = if params.get(index + 1) == Some(&5) { 3 } else { 5 };
                remove_color_group(&mut active, parameter);
                let end = index.saturating_add(length).min(params.len());
                active.extend_from_slice(&params[index..end]);
                index = end;
                continue;
            }
            53 => replace_group(&mut active, &[53], parameter),
            54 => remove_group(&mut active, &[51, 52, 54]),
            55 => remove_group(&mut active, &[53, 55]),
            59 => remove_color_group(&mut active, 58),
            _ => {
                if !active.contains(&parameter) {
                    active.push(parameter);
                }
            }
        }
        index += 1;
    }
    ChildVtStyle { params: canonicalize_style(&active) }
}

fn replace_group(active: &mut Vec<u32>, group: &[u32], parameter: u32) {
    remove_group(active, group);
    active.push(parameter);
}

fn remove_group(active: &mut Vec<u32>, group: &[u32]) {
    active.retain(|value| !group.contains(value));
}

fn remove_color_group(active: &mut Vec<u32>, parameter: u32) {
    let group = match parameter {
        48 => &[40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 100, 101, 102, 103, 104, 105, 106, 107][..],
        58 => &[58, 59][..],
        _ => &[30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 90, 91, 92, 93, 94, 95, 96, 97][..],
    };
    let mut index = 0;
    while index < active.len() {
        if active[index] == parameter {
            let length = active.get(index + 1).map_or(1, |mode| if *mode == 5 { 3 } else { 5 });
            active.drain(index..(index + length).min(active.len()));
        } else if group.contains(&active[index]) {
            active.remove(index);
        } else {
            index += 1;
        }
    }
}

fn canonicalize_style(params: &[u32]) -> Vec<u32> {
    let mut groups: Vec<(u32, Vec<u32>)> = Vec::new();
    let mut index = 0;
    while index < params.len() {
        let parameter = params[index];
        let length = if matches!(parameter, 38 | 48 | 58) {
            if params.get(index + 1) == Some(&5) { 3 } else { 5 }
        } else {
            1
        };
        let end = index.saturating_add(length).min(params.len());
        let group = params[index..end].to_vec();
        groups.push((style_group_key(parameter), group));
        index = end;
    }
    groups.sort_by_key(|(key, group)| (*key, group.first().copied().unwrap_or_default()));
    groups.into_iter().flat_map(|(_, group)| group).collect()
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
