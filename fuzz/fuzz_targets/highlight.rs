//! The syntax highlighter (syntect grammars with the fancy-regex engine).
//!
//! Byte 0 picks the language, byte 1 the window; the rest is the code.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_engine_markup::{Window, count_lines, highlight, resolve_language};

const LANGUAGES: &[&str] = &[
    "rust",
    "ts",
    "tsx",
    "js",
    "jsx",
    "python",
    "bash",
    "json",
    "yaml",
    "toml",
    "html",
    "css",
    "go",
    "c",
    "cpp",
    "java",
    "markdown",
    "diff",
    "sql",
    "ruby",
    "php",
    "lua",
    "swift",
    "kotlin",
    "zig",
    "dockerfile",
    "makefile",
    "xml",
    "vue",
    "svelte",
    "text",
    "no-such-language",
];

fuzz_target!(|data: &[u8]| {
    if data.len() < 2 {
        return;
    }
    let language = LANGUAGES[usize::from(data[0]) % LANGUAGES.len()];
    let Ok(code) = std::str::from_utf8(&data[2..]) else { return };
    let total = count_lines(code);
    let window = Window {
        first_line: usize::from(data[1] & 0x0f),
        line_limit: 1 + usize::from(data[1] >> 4) * 8,
        parse_budget: 512,
    };
    let _ = resolve_language(language);
    let result = highlight(language, code, window);
    assert_eq!(result.total_lines, total);
    assert!(result.lines.len() <= window.line_limit);
    if result.complete {
        // Tokens of the window must reproduce the source lines exactly.
        for (offset, tokens) in result.lines.iter().enumerate() {
            let line: String = tokens.iter().map(|token| token.text.as_str()).collect();
            let source = code.split_inclusive('\n').nth(window.first_line.min(total) + offset);
            let source = source.map(|line| line.strip_suffix('\n').unwrap_or(line));
            let source = source.map(|line| line.strip_suffix('\r').unwrap_or(line));
            assert_eq!(Some(line.as_str()), source, "highlighted line differs from the source");
        }
    }
});
