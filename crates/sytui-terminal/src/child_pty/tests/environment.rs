use super::super::environment::environment_block;

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

/// The entries of a block, once its closing empty one is seen and removed.
fn entries(inherited: &[(&str, &str)]) -> Vec<String> {
    let block = environment_block(inherited.iter().map(|(name, value)| (wide(name), wide(value))));
    let text = String::from_utf16(&block).expect("UTF-16");
    let entries = text.strip_suffix("\0\0").expect("two closing NULs");
    entries.split('\0').map(String::from).collect()
}

#[test]
fn a_block_is_sorted_without_regard_to_case() {
    assert_eq!(
        entries(&[
            ("windir", "w"),
            ("Path", "p"),
            ("=C:", r"C:\x"),
            ("ALPHA", "ä=1"),
            ("émile", "")
        ]),
        [
            r"=C:=C:\x",
            "ALPHA=ä=1",
            "COLORTERM=truecolor",
            "Path=p",
            "TERM=xterm-256color",
            "windir=w",
            "émile=",
        ]
    );
}

#[test]
fn the_outer_terminal_is_not_named_whatever_the_case() {
    assert_eq!(
        entries(&[("Wt_Session", "1"), ("TERM_PROGRAM", "x"), ("term", "dumb"), ("ColorTerm", "")]),
        ["COLORTERM=truecolor", "TERM=xterm-256color"]
    );
}

#[test]
fn the_console_of_the_host_is_not_switched_on_in_the_child() {
    assert_eq!(
        entries(&[("SYTUI_CONSOLE", "1"), ("SYTUI_LOG", "warn")]),
        ["COLORTERM=truecolor", "SYTUI_LOG=warn", "TERM=xterm-256color"]
    );
}

#[test]
fn a_name_given_twice_keeps_its_last_value() {
    assert_eq!(entries(&[("PATH", "a"), ("Path", "b")])[1], "Path=b");
}
