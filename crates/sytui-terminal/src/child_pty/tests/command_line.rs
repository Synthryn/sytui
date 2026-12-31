use super::super::command_line::{
    batch_command_line, command_line, find_program, is_batch_file, program_extensions,
};
use super::*;
use proptest::prelude::*;
use std::path::{Path, PathBuf};

/// The arguments a program reads from `line`, by the documented rules of `CommandLineToArgvW`.
fn split(line: &str) -> Vec<String> {
    let after_program = line.strip_prefix('"').and_then(|rest| rest.split_once('"'));
    let mut rest = after_program.expect("a quoted program").1.chars().peekable();
    let mut arguments = Vec::new();
    loop {
        while rest.next_if(|c| matches!(c, ' ' | '\t')).is_some() {}
        if rest.peek().is_none() {
            return arguments;
        }
        let (mut argument, mut quoted) = (String::new(), false);
        while let Some(character) = rest.next_if(|c| quoted || !matches!(c, ' ' | '\t')) {
            let mut backslashes = 0;
            if character == '\\' {
                backslashes = 1;
                while rest.next_if_eq(&'\\').is_some() {
                    backslashes += 1;
                }
                if rest.next_if_eq(&'"').is_none() {
                    argument.push_str(&"\\".repeat(backslashes));
                    continue;
                }
            }
            if character != '\\' && character != '"' {
                argument.push(character);
                continue;
            }
            argument.push_str(&"\\".repeat(backslashes / 2));
            if backslashes % 2 == 1 {
                argument.push('"');
            } else {
                quoted = !quoted;
            }
        }
        arguments.push(argument);
    }
}

fn strings(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| String::from(*word)).collect()
}

#[test]
fn only_arguments_that_need_quotes_get_them() {
    let line = command_line(
        r"C:\Program Files\tool.exe",
        &strings(&["-e", "", "a b", r"C:\dir\", r"C:\my dir\", r#"say "hi""#, r"\", r#"a\"b"#]),
    );
    assert_eq!(
        line.expect("quotable"),
        r#""C:\Program Files\tool.exe" -e "" "a b" C:\dir\ "C:\my dir\\" "say \"hi\"" \ "a\\\"b""#
    );
    assert_eq!(command_line("a\"b", &[]), Err(ChildPtyError::InvalidCommand));
}

proptest! {
    #[test]
    fn a_program_reads_back_the_arguments_it_was_given(
        arguments in prop::collection::vec("[ab \t\"\\\\%é]{0,12}", 0..5)
    ) {
        let line = command_line("tool.exe", &arguments).expect("quotable");
        prop_assert_eq!(split(&line), arguments);
    }
}

#[test]
fn a_command_line_windows_would_cut_is_refused() {
    let long = vec!["x".repeat(32_000)];
    command_line("tool.exe", &long).expect("short enough for a program");
    assert_eq!(
        batch_command_line("tool.cmd", &long),
        Err(ChildPtyError::CommandLineLimit { actual: 32_043, maximum: 8_191 })
    );
    // "tool.exe" in quotes, and a space before each argument.
    assert_eq!(
        command_line("tool.exe", &["x".repeat(16_000), "y".repeat(17_000)]),
        Err(ChildPtyError::CommandLineLimit { actual: 33_012, maximum: 32_766 })
    );
}

#[test]
fn a_batch_file_gets_its_arguments_inside_quotes() {
    let line = batch_command_line(
        r"C:\my tools\npm.cmd",
        &strings(&["run", "", "a&calc", "x|y>z^!", "a=b", r"C:\dir\", "ü"]),
    );
    assert_eq!(
        line.expect("quotable"),
        concat!(
            r#"cmd.exe /d /e:on /v:off /s /c ""C:\my tools\npm.cmd" run "" "a&calc" "#,
            r#""x|y>z^!" "a=b" "C:\dir\\" "ü"""#
        )
    );
}

#[test]
fn a_batch_argument_that_could_run_as_a_command_is_refused() {
    for hostile in ["\"&calc&\"", "%PATH%", "100%", "a\r\ncalc", "a\ncalc", "\u{1a}"] {
        assert_eq!(
            batch_command_line("tool.cmd", &strings(&["fine", hostile])),
            Err(ChildPtyError::UnsafeBatchArgument { index: 2 }),
            "{hostile:?}"
        );
    }
    assert_eq!(
        batch_command_line("100%\\tool.cmd", &[]),
        Err(ChildPtyError::UnsafeBatchArgument { index: 0 })
    );
}

#[test]
fn a_batch_file_is_known_by_the_name_windows_opens() {
    for name in ["a.bat", "a.CMD", "a.exe.cmd", "a.bat.", "a.cmd . ."] {
        assert!(is_batch_file(name), "{name:?}");
    }
    for name in ["a.exe", "cmd", "bat", "a.cmd.exe", "a.bat\\tool.exe"] {
        assert!(!is_batch_file(name), "{name:?}");
    }
}

#[test]
fn only_kinds_windows_can_start_are_looked_for() {
    assert_eq!(program_extensions(Some(".CMD;.js; .Exe;;.PS1")), ["cmd", "exe"]);
    assert_eq!(program_extensions(None), ["com", "exe", "bat", "cmd"]);
}

/// A folder with empty files, removed on drop.
struct Folder(PathBuf);

impl Folder {
    fn with(name: &str, files: &[&str]) -> Self {
        let path =
            std::env::temp_dir().join(format!("sytui-find-program-{}-{name}", std::process::id()));
        std::fs::create_dir_all(path.join("folder.exe")).expect("create folder");
        for file in files {
            std::fs::write(path.join(file), "").expect("create file");
        }
        Self(path)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).expect("remove folder");
    }
}

#[test]
fn a_program_is_found_as_the_windows_shell_finds_it() {
    let first = Folder::with("first", &["npm", "tool.exe", "tool.cmd", "only.cmd"]);
    let second = Folder::with("second", &["npm.cmd", "tool.exe", "node-22.1.exe"]);
    let extensions = program_extensions(Some(".EXE;.CMD"));
    let find = |name: &str| {
        let search = [PathBuf::new(), PathBuf::from("."), first.0.clone(), second.0.clone()];
        find_program(name, &second.0, search, &extensions)
    };
    assert_eq!(find("tool"), Some(first.0.join("tool.exe")));
    assert_eq!(find("tool.cmd"), Some(first.0.join("tool.cmd")));
    assert_eq!(find("npm"), Some(second.0.join("npm.cmd")), "not the script beside it");
    assert_eq!(find("node-22.1"), Some(second.0.join("node-22.1.exe")));
    assert_eq!(find("folder.exe"), None);
    assert_eq!(find("absent"), None);
    // A path starts from the working directory and may name a file without an extension.
    assert_eq!(find("./only"), None);
    assert_eq!(find("./tool"), Some(second.0.join("./tool.exe")));
    let script = first.0.join("npm");
    assert_eq!(find(script.to_str().expect("path")), Some(script));
}

/// Windows would look for such a name in this process's own folder on the drive. Elsewhere it is an
/// ordinary file name, so there a file shows that the name itself is refused.
#[cfg(not(windows))]
#[test]
fn a_drive_without_a_root_is_refused() {
    let folder = Folder::with("drive", &["C:tool.exe"]);
    let extensions = program_extensions(None);
    for name in ["C:tool.exe", "C:tool", "C:"] {
        assert_eq!(find_program(name, &folder.0, [], &extensions), None, "{name}");
    }
}

#[test]
fn the_current_directory_is_searched_only_when_named() {
    // Tests run in the crate's folder.
    assert!(Path::new("Cargo.toml").is_file());
    let find = |name| find_program(name, Path::new("."), [PathBuf::new(), ".".into()], &[]);
    assert_eq!(find("Cargo.toml"), None);
    assert_eq!(find("./Cargo.toml"), Some(PathBuf::from("././Cargo.toml")));
}
