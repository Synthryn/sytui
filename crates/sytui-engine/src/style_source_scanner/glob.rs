use std::{collections::BTreeSet, path::Path};

use super::{
    ABSOLUTE_MAX_CANDIDATES, ABSOLUTE_MAX_DIAGNOSTICS, ABSOLUTE_MAX_DIRECTORY_DEPTH,
    ABSOLUTE_MAX_DIRECTORY_ENTRIES, ABSOLUTE_MAX_DYNAMIC_SLOT_BYTES, ABSOLUTE_MAX_DYNAMIC_SLOTS,
    ABSOLUTE_MAX_FILE_BYTES, ABSOLUTE_MAX_FILES, ABSOLUTE_MAX_GLOB_BYTES, ABSOLUTE_MAX_GLOBS,
    ABSOLUTE_MAX_PATH_BYTES, ABSOLUTE_MAX_TOKEN_BYTES, DEFAULT_IGNORE_GLOBS, DEFAULT_SOURCE_GLOBS,
    MAX_GLOB_EXPANSIONS, MAX_GLOB_MATCH_STATES, config::SourceScannerOptions,
};

pub(super) fn validate_glob_limits(options: &SourceScannerOptions) -> bool {
    let mut count = 0_usize;
    for glob in options
        .source_globs
        .iter()
        .chain(options.ignore_globs.iter())
        .chain(options.safelist.iter())
        .chain(options.blocklist.iter())
    {
        count = count.saturating_add(1);
        if count > options.max_globs
            || glob.len() > options.max_glob_bytes
            || (glob.contains('{') && expand_braces_bounded(glob, 0).is_none())
        {
            return true;
        }
    }
    if options.source_globs.is_empty() {
        DEFAULT_SOURCE_GLOBS.iter().any(|glob| {
            count = count.saturating_add(1);
            count > options.max_globs
                || glob.len() > options.max_glob_bytes
                || (glob.contains('{') && expand_braces_bounded(glob, 0).is_none())
        })
    } else {
        false
    }
}

pub(super) fn validate_scan_limits(options: &SourceScannerOptions) -> bool {
    options.max_file_bytes > ABSOLUTE_MAX_FILE_BYTES
        || options.max_candidates > ABSOLUTE_MAX_CANDIDATES
        || options.max_token_bytes > ABSOLUTE_MAX_TOKEN_BYTES
        || options.max_dynamic_slots > ABSOLUTE_MAX_DYNAMIC_SLOTS
        || options.max_dynamic_slot_bytes > ABSOLUTE_MAX_DYNAMIC_SLOT_BYTES
        || options.max_files > ABSOLUTE_MAX_FILES
        || options.max_path_bytes > ABSOLUTE_MAX_PATH_BYTES
        || options.max_directory_depth > ABSOLUTE_MAX_DIRECTORY_DEPTH
        || options.max_directory_entries > ABSOLUTE_MAX_DIRECTORY_ENTRIES
        || options.max_globs > ABSOLUTE_MAX_GLOBS
        || options.max_glob_bytes > ABSOLUTE_MAX_GLOB_BYTES
        || options.max_diagnostics > ABSOLUTE_MAX_DIAGNOSTICS
}
pub(super) fn normalize_relative_path(
    path: &Path,
    max_path_bytes: usize,
) -> Result<Option<String>, ()> {
    let mut identity = String::new();
    for component in path.components() {
        let Some(component) = component.as_os_str().to_str() else {
            return Ok(None);
        };
        if component.is_empty() || component == "." {
            continue;
        }
        if component == ".." {
            return Ok(None);
        }
        let separator = usize::from(!identity.is_empty());
        let Some(new_length) = identity
            .len()
            .checked_add(separator)
            .and_then(|length| length.checked_add(component.len()))
        else {
            return Err(());
        };
        if new_length > max_path_bytes {
            return Err(());
        }
        if separator != 0 {
            identity.push('/');
        }
        identity.push_str(component);
    }
    Ok(Some(identity))
}

pub(super) fn is_default_ignored_directory(identity: &str) -> bool {
    let Some(last) = identity.rsplit('/').next() else {
        return false;
    };
    matches!(
        last.to_ascii_lowercase().as_str(),
        ".cache"
            | ".git"
            | ".venv"
            | "__pycache__"
            | "build"
            | "coverage"
            | "dist"
            | "generated"
            | "node_modules"
            | "out"
            | "target"
            | "vendor"
            | "venv"
    )
}

pub(super) fn is_default_ignored(identity: &str) -> bool {
    if DEFAULT_IGNORE_GLOBS.iter().any(|pattern| glob_matches(pattern, identity)) {
        return true;
    }
    let mut components = identity.split('/');
    if components.any(|component| {
        matches!(
            component.to_ascii_lowercase().as_str(),
            ".cache"
                | ".git"
                | ".venv"
                | "__pycache__"
                | "build"
                | "coverage"
                | "dist"
                | "generated"
                | "node_modules"
                | "out"
                | "target"
                | "vendor"
                | "venv"
        )
    }) {
        return true;
    }
    let Some(file) = identity.rsplit('/').next() else {
        return false;
    };
    let lower = file.to_ascii_lowercase();
    lower == "generated.rs"
        || lower == "generated.py"
        || lower == "generated.ts"
        || lower == "generated.tsx"
        || lower.starts_with("generated.")
        || Path::new(file)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("map"))
        || lower.ends_with(".min.js")
        || lower.ends_with(".min.ts")
        || lower.contains(".gen.")
        || lower.contains(".generated.")
        || lower.ends_with("-generated.rs")
        || lower.ends_with("_generated.py")
}

pub(super) fn matches_any<I, S>(patterns: I, path: &str) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    patterns.into_iter().any(|pattern| glob_matches(pattern.as_ref(), path))
}

pub(super) fn glob_matches(pattern: &str, path: &str) -> bool {
    if pattern.trim().is_empty() {
        return false;
    }
    let normalized = pattern.replace('\\', "/");
    let normalized = normalized.trim_start_matches("./").trim_start_matches('/');
    for expanded in expand_braces(normalized) {
        let pattern_segments = expanded.split('/').collect::<Vec<_>>();
        let path_segments = path.split('/').collect::<Vec<_>>();
        if (pattern_segments.len() == 1
            && segment_matches(pattern_segments[0], path_segments.last().copied().unwrap_or("")))
            || match_segments(&pattern_segments, &path_segments)
        {
            return true;
        }
    }
    false
}

pub(super) fn match_segments(pattern: &[&str], path: &[&str]) -> bool {
    let mut states = BTreeSet::from([(0_usize, 0_usize)]);
    while let Some((pattern_index, path_index)) = states.pop_first() {
        if pattern_index == pattern.len() && path_index == path.len() {
            return true;
        }
        if pattern.get(pattern_index) == Some(&"**") {
            if states.len() >= MAX_GLOB_MATCH_STATES {
                return false;
            }
            states.insert((pattern_index + 1, path_index));
            if path_index < path.len() {
                if states.len() >= MAX_GLOB_MATCH_STATES {
                    return false;
                }
                states.insert((pattern_index, path_index + 1));
            }
        } else if path_index < path.len()
            && pattern
                .get(pattern_index)
                .is_some_and(|segment| segment_matches(segment, path[path_index]))
        {
            if states.len() >= MAX_GLOB_MATCH_STATES {
                return false;
            }
            states.insert((pattern_index + 1, path_index + 1));
        }
    }
    false
}

pub(super) fn segment_matches(pattern: &str, value: &str) -> bool {
    let pattern = pattern.as_bytes();
    let value = value.as_bytes();
    let mut states = BTreeSet::from([(0_usize, 0_usize)]);
    while let Some((pattern_index, value_index)) = states.pop_first() {
        if pattern_index == pattern.len() && value_index == value.len() {
            return true;
        }
        if pattern.get(pattern_index) == Some(&b'*') {
            if states.len() >= MAX_GLOB_MATCH_STATES {
                return false;
            }
            states.insert((pattern_index + 1, value_index));
            if value_index < value.len() {
                if states.len() >= MAX_GLOB_MATCH_STATES {
                    return false;
                }
                states.insert((pattern_index, value_index + 1));
            }
            continue;
        }
        if value_index >= value.len() {
            continue;
        }
        if pattern.get(pattern_index) == Some(&b'?')
            || pattern.get(pattern_index) == Some(&value[value_index])
        {
            states.insert((pattern_index + 1, value_index + 1));
        }
    }
    false
}

pub(super) fn expand_braces(pattern: &str) -> Vec<String> {
    expand_braces_bounded(pattern, 0).unwrap_or_default()
}

pub(super) fn expand_braces_bounded(pattern: &str, depth: usize) -> Option<Vec<String>> {
    if depth >= MAX_GLOB_EXPANSIONS {
        return None;
    }
    let Some(open) = find_unescaped(pattern, '{', 0) else {
        return Some(vec![pattern.to_owned()]);
    };
    let Some(close) = matching_brace(pattern, open) else {
        return Some(vec![pattern.to_owned()]);
    };
    let body = &pattern[open + 1..close];
    let alternatives = if let Some(range) = numeric_range(body) {
        range
    } else {
        let alternatives = split_brace_alternatives(body);
        if alternatives.len() <= 1 {
            if body.contains("..") {
                return None;
            }
            return Some(vec![pattern.to_owned()]);
        }
        alternatives
    };
    let mut expanded = Vec::new();
    for alternative in alternatives {
        let replacement = format!("{}{}{}", &pattern[..open], alternative, &pattern[close + 1..]);
        for value in expand_braces_bounded(&replacement, depth + 1)? {
            if expanded.len() >= MAX_GLOB_EXPANSIONS {
                return None;
            }
            expanded.push(value);
        }
    }
    if expanded.is_empty() { Some(vec![pattern.to_owned()]) } else { Some(expanded) }
}

pub(super) fn find_unescaped(source: &str, needle: char, start: usize) -> Option<usize> {
    let mut escaped = false;
    for (offset, character) in source[start..].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
        } else if character == needle {
            return Some(start + offset);
        }
    }
    None
}

pub(super) fn matching_brace(source: &str, open: usize) -> Option<usize> {
    let mut depth = 0_usize;
    let mut escaped = false;
    for (offset, character) in source[open..].char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
            continue;
        }
        match character {
            '{' => depth = depth.checked_add(1)?,
            '}' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(open + offset);
                }
            }
            _ => {}
        }
    }
    None
}

pub(super) fn split_brace_alternatives(body: &str) -> Vec<String> {
    let mut alternatives = Vec::new();
    let mut start = 0;
    let mut depth = 0_usize;
    let mut escaped = false;
    for (offset, character) in body.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if character == '\\' {
            escaped = true;
            continue;
        }
        match character {
            '{' => depth = depth.saturating_add(1),
            '}' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                alternatives.push(body[start..offset].to_owned());
                start = offset + character.len_utf8();
            }
            _ => {}
        }
    }
    alternatives.push(body[start..].to_owned());
    alternatives
}

pub(super) fn numeric_range(body: &str) -> Option<Vec<String>> {
    let parts = body.split("..").collect::<Vec<_>>();
    if parts.len() != 2 && parts.len() != 3 {
        return None;
    }
    let start = parts[0].parse::<i64>().ok()?;
    let end = parts[1].parse::<i64>().ok()?;
    let default_step = if start <= end { 1 } else { -1 };
    let step = parts.get(2).map_or(Some(default_step), |value| value.parse().ok())?;
    if step == 0 || (start < end && step < 0) || (start > end && step > 0) {
        return None;
    }
    if start == end {
        return Some(vec![start.to_string()]);
    }
    let distance = i128::from(end) - i128::from(start);
    let step = i128::from(step);
    let count = (distance.unsigned_abs() / step.unsigned_abs())
        + u128::from(distance.unsigned_abs() % step.unsigned_abs() != 0)
        + 1;
    if count > MAX_GLOB_EXPANSIONS as u128 {
        return None;
    }
    let mut values = Vec::with_capacity(count as usize);
    let mut current = start;
    loop {
        values.push(current.to_string());
        if current == end {
            break;
        }
        current = current.checked_add(i64::try_from(step).ok()?)?;
        if (step > 0 && current > end) || (step < 0 && current < end) {
            break;
        }
    }
    Some(values)
}
