//! Which file a command names on Windows, and the one command line that carries its arguments.
//!
//! Windows hands a program a single string. Programs split it by the rules of
//! `CommandLineToArgvW`; `cmd.exe`, which runs batch files, has rules of its own, under which some
//! arguments cannot be passed at all. Those are refused.

use std::path::{Path, PathBuf};

use super::validation::ChildPtyError;

/// The longest command line `CreateProcessW` takes, without its closing NUL.
const MAX_COMMAND_LINE_UNITS: usize = 32_766;
/// The longest command line `cmd.exe` reads.
const MAX_BATCH_COMMAND_LINE_UNITS: usize = 8_191;
/// Of the kinds `PATHEXT` can list, the ones that start without another program's help.
const STARTABLE_EXTENSIONS: [&str; 4] = ["com", "exe", "bat", "cmd"];

/// The extensions a name without one is tried with, in the order `PATHEXT` gives.
pub(super) fn program_extensions(path_extensions: Option<&str>) -> Vec<String> {
    let listed: Vec<String> = path_extensions
        .unwrap_or_default()
        .split(';')
        .map(|extension| extension.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|extension| STARTABLE_EXTENSIONS.contains(&extension.as_str()))
        .collect();
    if listed.is_empty() { STARTABLE_EXTENSIONS.map(String::from).to_vec() } else { listed }
}

/// The file `name` stands for. A name with a separator or a drive is a path from `directory`; any
/// other is looked up in the absolute directories of `search`, never in the current one.
///
/// `C:tool.exe` is refused: Windows would look for it in this process's own folder on that drive.
pub(super) fn find_program(
    name: &str,
    directory: &Path,
    search: impl IntoIterator<Item = PathBuf>,
    extensions: &[String],
) -> Option<PathBuf> {
    if matches!(name.as_bytes(), [_, b':', rest @ ..] if !matches!(rest, [b'/' | b'\\', ..])) {
        return None;
    }
    let has_extension = Path::new(name).extension().is_some();
    let named_by_path = name.contains(['/', '\\', ':']);
    let find_in = |directory: &Path| {
        let exact = || Some(directory.join(name)).filter(|path| is_file(path));
        let extended = || {
            extensions
                .iter()
                .map(|extension| directory.join(format!("{name}.{extension}")))
                .find(|path| is_file(path))
        };
        if has_extension {
            return exact().or_else(extended);
        }
        // Next to `npm.cmd` lies `npm`, a script for other systems: only a path may mean that one.
        extended().or_else(|| if named_by_path { exact() } else { None })
    };
    if named_by_path {
        return find_in(directory);
    }
    search.into_iter().filter(|directory| directory.is_absolute()).find_map(|path| find_in(&path))
}

/// Whether `path` is a file to start. The links to Store apps cannot be followed, so none is.
fn is_file(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|metadata| !metadata.is_dir())
}

/// Whether Windows would run `program` with `cmd.exe`. It ignores dots and spaces at the end.
pub(super) fn is_batch_file(program: &str) -> bool {
    Path::new(program.trim_end_matches(['.', ' '])).extension().is_some_and(|extension| {
        extension.eq_ignore_ascii_case("bat") || extension.eq_ignore_ascii_case("cmd")
    })
}

/// The command line from which `program` reads exactly `arguments`.
pub(super) fn command_line(program: &str, arguments: &[String]) -> Result<String, ChildPtyError> {
    // No file name holds a quote, and no escape for one exists in the first word.
    if program.contains('"') {
        return Err(ChildPtyError::InvalidCommand);
    }
    let mut line = format!("\"{program}\"");
    for argument in arguments {
        line.push(' ');
        if argument.is_empty() || argument.contains([' ', '\t', '\n', '\u{b}', '"']) {
            push_quoted(&mut line, argument);
        } else {
            line.push_str(argument);
        }
    }
    within(line, MAX_COMMAND_LINE_UNITS)
}

/// The command line with which `cmd.exe` runs the batch file `script`.
///
/// `cmd.exe` expands `%NAME%` inside quotes too, ends a quoted part at any `"` and a command at a
/// line break, so text with one of these could run as a command. Everything else is safe in quotes.
pub(super) fn batch_command_line(
    script: &str,
    arguments: &[String],
) -> Result<String, ChildPtyError> {
    let words = || std::iter::once(script).chain(arguments.iter().map(String::as_str));
    let unsafe_word = |word: &str| word.contains(['"', '%']) || word.contains(char::is_control);
    if let Some(index) = words().position(unsafe_word) {
        return Err(ChildPtyError::UnsafeBatchArgument { index });
    }
    // `/d` skips the AutoRun commands, `/v:off` leaves `!` alone, and `/s` makes the outermost
    // quotes the ones that are removed.
    let mut line = format!("cmd.exe /d /e:on /v:off /s /c \"\"{script}\"");
    for argument in arguments {
        line.push(' ');
        let plain = |c: char| c.is_ascii_alphanumeric() || "#$*+-./:?@\\_".contains(c);
        // A script that adds quotes of its own must not have them undone by a final backslash.
        if argument.is_empty() || argument.ends_with('\\') || !argument.chars().all(plain) {
            push_quoted(&mut line, argument);
        } else {
            line.push_str(argument);
        }
    }
    line.push('"');
    within(line, MAX_BATCH_COMMAND_LINE_UNITS)
}

/// Appends `argument` in quotes. Backslashes count as escapes only before a quote, so those before
/// an inner quote or the closing one are doubled.
fn push_quoted(line: &mut String, argument: &str) {
    line.push('"');
    let mut backslashes = 0;
    for character in argument.chars() {
        if character == '"' {
            line.extend(std::iter::repeat_n('\\', backslashes + 1));
        }
        backslashes = if character == '\\' { backslashes + 1 } else { 0 };
        line.push(character);
    }
    line.extend(std::iter::repeat_n('\\', backslashes));
    line.push('"');
}

fn within(line: String, maximum: usize) -> Result<String, ChildPtyError> {
    let actual = line.encode_utf16().count();
    if actual > maximum {
        return Err(ChildPtyError::CommandLineLimit { actual, maximum });
    }
    Ok(line)
}
