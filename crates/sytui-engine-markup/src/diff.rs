//! Line diff of two texts, returned as one unified-diff hunk that holds every line.
//!
//! The result keeps unchanged lines so a viewer can collapse and expand them; it is the Myers
//! shortest edit script over lines, bounded by [`MAX_EDITS`] so a pathological pair cannot cost
//! quadratic memory.

use std::collections::HashMap;

/// Most inserted-plus-deleted lines Myers searches for; a changed middle needing more is shown
/// as one block of deletions followed by one block of insertions.
pub const MAX_EDITS: usize = 1024;

#[derive(Clone, Copy)]
enum Op {
    Equal,
    Delete,
    Insert,
}

/// The shortest edit script of `a` into `b`, or `None` when it needs more than `max_edits` edits.
fn myers(left: &[u32], right: &[u32], max_edits: usize) -> Option<Vec<Op>> {
    let (left_len, right_len) = (left.len(), right.len());
    let max = max_edits.min(left_len + right_len);
    // `k` is the diagonal `x - y`; index `off + k` keeps every access unsigned.
    let off = max + 1;
    let mut furthest = vec![0_usize; 2 * max + 3];
    let mut trace: Vec<Vec<usize>> = Vec::new();
    let mut found = None;
    'search: for cost in 0..=max {
        trace.push(furthest[off - cost - 1..=off + cost + 1].to_vec());
        let mut idx = off - cost;
        while idx <= off + cost {
            let mut x = if idx == off - cost
                || (idx != off + cost && furthest[idx - 1] < furthest[idx + 1])
            {
                furthest[idx + 1]
            } else {
                furthest[idx - 1] + 1
            };
            let mut y = x + off - idx;
            while x < left_len && y < right_len && left[x] == right[y] {
                x += 1;
                y += 1;
            }
            furthest[idx] = x;
            if x >= left_len && y >= right_len {
                found = Some(cost);
                break 'search;
            }
            idx += 2;
        }
    }
    let last = found?;
    let mut ops = Vec::new();
    let (mut x, mut y) = (left_len, right_len);
    for cost in (0..=last).rev() {
        if cost == 0 {
            ops.extend(std::iter::repeat_n(Op::Equal, x));
            break;
        }
        let snapshot = &trace[cost];
        let base = off - cost - 1;
        let idx = x + off - y;
        let prev = if idx == off - cost
            || (idx != off + cost && snapshot[idx - 1 - base] < snapshot[idx + 1 - base])
        {
            idx + 1
        } else {
            idx - 1
        };
        let prev_x = snapshot[prev - base];
        let prev_y = prev_x + off - prev;
        while x > prev_x && y > prev_y {
            ops.push(Op::Equal);
            x -= 1;
            y -= 1;
        }
        ops.push(if x == prev_x { Op::Insert } else { Op::Delete });
        x = prev_x;
        y = prev_y;
    }
    ops.reverse();
    Some(ops)
}

fn push_line(out: &mut String, marker: char, text: &str) {
    out.push(marker);
    out.push_str(text);
    out.push('\n');
}

fn range(count: usize) -> String {
    if count == 0 { "0,0".to_owned() } else { format!("1,{count}") }
}

/// A unified diff of `old` into `new` as a single hunk of every line, or `""` when both are
/// empty. Lines split on `\n` with a trailing `\r` dropped, and a final newline starts no line.
#[must_use]
pub fn diff<'a>(old: &'a str, new: &'a str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    if a.is_empty() && b.is_empty() {
        return String::new();
    }
    let prefix = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let suffix =
        a[prefix..].iter().rev().zip(b[prefix..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (mid_a, mid_b) = (&a[prefix..a.len() - suffix], &b[prefix..b.len() - suffix]);
    let mut ids: HashMap<&str, u32> = HashMap::new();
    let mut intern = |lines: &[&'a str]| -> Vec<u32> {
        lines
            .iter()
            .map(|&line| {
                let next = u32::try_from(ids.len()).unwrap_or(u32::MAX);
                *ids.entry(line).or_insert(next)
            })
            .collect()
    };
    let (ids_a, ids_b) = (intern(mid_a), intern(mid_b));
    let script = myers(&ids_a, &ids_b, MAX_EDITS).unwrap_or_else(|| {
        let mut all = vec![Op::Delete; ids_a.len()];
        all.extend(std::iter::repeat_n(Op::Insert, ids_b.len()));
        all
    });
    let mut out = format!("@@ -{} +{} @@\n", range(a.len()), range(b.len()));
    for line in &a[..prefix] {
        push_line(&mut out, ' ', line);
    }
    let (mut i, mut j) = (0, 0);
    for op in script {
        match op {
            Op::Equal => {
                push_line(&mut out, ' ', mid_a[i]);
                i += 1;
                j += 1;
            }
            Op::Delete => {
                push_line(&mut out, '-', mid_a[i]);
                i += 1;
            }
            Op::Insert => {
                push_line(&mut out, '+', mid_b[j]);
                j += 1;
            }
        }
    }
    for line in &a[a.len() - suffix..] {
        push_line(&mut out, ' ', line);
    }
    out
}
