use std::sync::{Mutex, MutexGuard, PoisonError};

use sytui_engine_markup::{
    Highlight, TokenClass, Window, count_lines, highlight, resolve_language,
};

const ALL: Window = Window { first_line: 0, line_limit: 4096, parse_budget: usize::MAX };

fn flat(language: &str, code: &str) -> Vec<(String, &'static str)> {
    highlight(language, code, ALL)
        .lines
        .into_iter()
        .flatten()
        .map(|token| (token.text, token.class.name()))
        .collect()
}

/// Every `(text, class)` pair is a token of the snippet; the snippet resolves to `grammar`.
fn expect(language: &str, grammar: &str, code: &str, pairs: &[(&str, &str)]) {
    let result = highlight(language, code, ALL);
    assert_eq!(result.language, grammar, "grammar of {language}");
    let tokens = flat(language, code);
    for (text, class) in pairs {
        assert!(
            tokens.iter().any(|(t, c)| t == text && c == class),
            "{language}: expected {text:?} as {class}, got {tokens:?}"
        );
    }
}

#[test]
fn systems_languages_classify_keywords_functions_numbers_and_strings() {
    let rust = "// c\nfn main() { let x: u32 = 42; println!(\"hi\\n\"); }";
    expect(
        "rust",
        "Rust",
        rust,
        &[
            ("fn", "keyword"),
            ("main", "function"),
            ("42", "number"),
            ("// c", "comment"),
            ("\\n", "escape"),
        ],
    );
    expect(
        "go",
        "Go",
        "package main\nfunc main() { fmt.Println(\"a\") }",
        &[("func", "keyword"), ("Println", "function"), ("\"a\"", "string")],
    );
    expect(
        "c",
        "C",
        "#include <stdio.h>\nint main(void) { return 0; }",
        &[("#include", "keyword"), ("int", "keyword"), ("0", "number")],
    );
    expect(
        "cpp",
        "C++",
        "template<typename T> class A { std::string s = \"x\"; };",
        &[("template", "keyword"), ("\"x\"", "string")],
    );
    expect(
        "c#",
        "C#",
        "public class A { void M() { var x = 1; } }",
        &[("class", "keyword"), ("var", "keyword"), ("M", "function")],
    );
    expect(
        "java",
        "Java",
        "public class A { private int x = 1; /* c */ }",
        &[("class", "keyword"), ("A", "type"), ("/* c */", "comment")],
    );
    expect(
        "zig",
        "Zig",
        "pub fn main() void { const x = 1; }",
        &[("fn", "keyword"), ("const", "keyword"), ("1", "number")],
    );
    expect(
        "swift",
        "Swift",
        "func f(a: Int) -> String { return \"x\" }",
        &[("func", "keyword"), ("\"x\"", "string")],
    );
    expect(
        "kotlin",
        "Kotlin",
        "fun f(a: Int): String { val x = 1; return \"x\" }",
        &[("fun", "keyword"), ("val", "keyword"), ("1", "number")],
    );
    expect(
        "scala",
        "Scala",
        "object A { def f(x: Int): String = \"a\" }",
        &[("object", "keyword"), ("def", "keyword"), ("f", "function")],
    );
    expect(
        "dart",
        "Dart",
        "void main() { var x = 'a'; }",
        &[("void", "keyword"), ("'a'", "string")],
    );
}

#[test]
fn web_languages_classify_tags_attributes_and_types() {
    expect(
        "ts",
        "TypeScript",
        "// c\nconst x: number = 42;\ninterface A { b: string }",
        &[
            ("const", "keyword"),
            ("number", "type"),
            ("interface", "keyword"),
            ("// c", "comment"),
            ("42", "number"),
        ],
    );
    expect(
        "tsx",
        "TypeScriptReact",
        "const a = <div className=\"x\">{y}</div>;",
        &[("<div", "tag"), ("className", "attribute"), ("\"x\"", "string")],
    );
    expect(
        "js",
        "JavaScript",
        "let s = 'a'; if (x === null) { return 1.5 }",
        &[("let", "keyword"), ("'a'", "string"), ("null", "constant")],
    );
    expect(
        "html",
        "HTML",
        "<div class=\"a\">t</div><!-- c -->",
        &[("<div", "tag"), ("class", "attribute"), ("<!-- c -->", "comment")],
    );
    expect(
        "css",
        "CSS",
        "a { color: #fff; margin: 0 }\n/* c */",
        &[("color", "property"), ("0", "number"), ("/* c */", "comment")],
    );
    expect("scss", "SCSS", "$a: 1; .b { color: red; }", &[("color", "property"), ("1", "number")]);
    expect(
        "xml",
        "XML",
        "<a b=\"c\">t</a>",
        &[("<a", "tag"), ("b", "attribute"), ("\"c\"", "string")],
    );
    expect(
        "php",
        "PHP",
        "<?php function f($a) { return \"x\"; }",
        &[("function", "keyword"), ("\"x\"", "string")],
    );
}

#[test]
fn scripting_languages_classify_comments_keywords_and_strings() {
    expect(
        "python",
        "Python",
        "# c\ndef f(a, b=2):\n    return \"s\"\nclass A(B): pass",
        &[
            ("def", "keyword"),
            ("f", "function"),
            ("# c", "comment"),
            ("class", "keyword"),
            ("2", "number"),
        ],
    );
    expect(
        "ruby",
        "Ruby",
        "def f(a)\n  puts \"x\" # c\nend",
        &[("def", "keyword"), ("puts", "function"), ("# c", "comment"), ("end", "keyword")],
    );
    expect(
        "bash",
        "Bourne Again Shell (bash)",
        "# c\nif [ -f x ]; then echo \"hi\"; fi",
        &[("# c", "comment"), ("echo", "function"), ("fi", "keyword")],
    );
    expect(
        "lua",
        "Lua",
        "local function f(a) return \"x\" end -- c",
        &[("local", "keyword"), ("-- c", "comment")],
    );
    expect("perl", "Perl", "my $x = \"a\"; # c", &[("my", "keyword"), ("# c", "comment")]);
    expect(
        "r",
        "R",
        "f <- function(x) { x + 1 } # c",
        &[("function", "keyword"), ("# c", "comment"), ("1", "number")],
    );
    expect(
        "elixir",
        "Elixir",
        "def f(a), do: \"x\" # c",
        &[("def", "keyword"), ("# c", "comment")],
    );
    expect(
        "haskell",
        "Haskell",
        "f :: Int -> String\nf x = \"a\" -- c",
        &[("-- c", "comment"), ("\"a\"", "string")],
    );
}

#[test]
fn data_and_markup_languages_classify_keys_values_and_diffs() {
    expect(
        "json",
        "JSON",
        "{\"a\": [1, true, null, \"s\"]}",
        &[("1", "number"), ("true", "constant"), ("null", "constant"), ("\"s\"", "string")],
    );
    expect(
        "yaml",
        "YAML",
        "a: 1\n# c\nb: \"s\"",
        &[("a", "tag"), ("1", "number"), ("# c", "comment"), ("\"s\"", "string")],
    );
    expect(
        "toml",
        "TOML",
        "[pkg]\nname = \"x\"\n# c",
        &[("name", "tag"), ("\"x\"", "string"), ("# c", "comment")],
    );
    expect(
        "sql",
        "SQL",
        "SELECT a, 1 FROM t WHERE b = 'x'; -- c",
        &[("SELECT", "keyword"), ("'x'", "string"), ("-- c", "comment")],
    );
    expect("markdown", "Markdown", "# Title\n\n**b**", &[(" Title", "heading")]);
    expect("diff", "Diff", "@@ -1 +1 @@\n-old\n+new", &[("old", "deleted"), ("new", "inserted")]);
    expect(
        "dockerfile",
        "Dockerfile",
        "FROM node:22\nRUN echo \"x\"",
        &[("FROM", "keyword"), ("\"x\"", "string")],
    );
    expect(
        "makefile",
        "Makefile",
        "all: dep\n\techo \"x\" # c",
        &[("# c", "comment"), ("\"x\"", "string")],
    );
    expect("nix", "Nix", "{ a = 1; b = \"x\"; }", &[("1", "number"), ("\"x\"", "string")]);
}

#[test]
fn common_aliases_and_case_resolve_to_the_same_grammar() {
    for (alias, grammar) in [
        ("sh", "Bourne Again Shell (bash)"),
        ("zsh", "Bourne Again Shell (bash)"),
        ("shell", "Bourne Again Shell (bash)"),
        ("ts", "TypeScript"),
        ("TypeScript", "TypeScript"),
        ("js", "JavaScript"),
        ("py", "Python"),
        ("rs", "Rust"),
        ("yml", "YAML"),
        ("golang", "Go"),
        ("c++", "C++"),
        ("csharp", "C#"),
        ("md", "Markdown"),
        ("patch", "Diff"),
        ("JSONC", "JSON"),
    ] {
        assert_eq!(resolve_language(alias), Some(grammar), "{alias}");
    }
}

#[test]
fn unknown_and_plain_languages_return_one_plain_token_per_line() {
    for language in ["", "text", "nonexistent-lang", "plaintext"] {
        let result = highlight(language, "a b\n\nc", ALL);
        assert_eq!(result.language, "");
        assert!(result.complete);
        let lines: Vec<Vec<(&str, TokenClass)>> = result
            .lines
            .iter()
            .map(|line| line.iter().map(|t| (t.text.as_str(), t.class)).collect())
            .collect();
        assert_eq!(
            lines,
            vec![vec![("a b", TokenClass::Plain)], vec![], vec![("c", TokenClass::Plain)]]
        );
    }
}

#[test]
fn a_window_returns_only_its_lines_and_the_total() {
    let code = "a\nb\nc\nd\ne\nf\n";
    assert_eq!(count_lines(code), 6);
    assert_eq!(count_lines("a\nb"), 2);
    assert_eq!(count_lines(""), 0);
    let result =
        highlight("rust", code, Window { first_line: 2, line_limit: 2, parse_budget: usize::MAX });
    assert_eq!(result.total_lines, 6);
    let text: Vec<String> =
        result.lines.iter().map(|l| l.iter().map(|t| t.text.as_str()).collect()).collect();
    assert_eq!(text, ["c", "d"]);
    let past =
        highlight("rust", code, Window { first_line: 9, line_limit: 3, parse_budget: usize::MAX });
    assert_eq!(past.lines.len(), 0);
}

#[test]
fn line_terminators_never_reach_tokens_and_crlf_is_one_break() {
    let result = highlight("rust", "let a = 1;\r\nlet b = 2;\r\n", ALL);
    assert_eq!(result.total_lines, 2);
    for line in &result.lines {
        assert!(line.iter().all(|t| !t.text.contains(['\r', '\n'])));
    }
}

#[test]
fn a_block_comment_carries_its_class_across_lines() {
    let result = highlight("rust", "/* one\n two\n three */ let x = 1;", ALL);
    let classes: Vec<TokenClass> = result.lines.iter().map(|l| l[0].class).collect();
    assert_eq!(classes, [TokenClass::Comment, TokenClass::Comment, TokenClass::Comment]);
    assert!(result.lines[2].iter().any(|t| t.text == "let" && t.class == TokenClass::Keyword));
}

#[test]
fn a_very_long_line_is_left_plain_and_the_next_line_still_parses() {
    let code = format!("{}\nfn x() {{}}", "a".repeat(10_000));
    let result = highlight("rust", &code, ALL);
    assert_eq!(result.lines[0].len(), 1);
    assert_eq!(result.lines[0][0].class, TokenClass::Plain);
    assert!(result.lines[1].iter().any(|t| t.text == "fn" && t.class == TokenClass::Keyword));
}

fn big_rust(lines: usize) -> String {
    let mut code = String::new();
    for i in 0..lines {
        code.push_str("fn f");
        code.push_str(&i.to_string());
        code.push_str("(a: u32) -> u32 { a + ");
        code.push_str(&i.to_string());
        code.push_str(" } // n");
        code.push_str(&i.to_string());
        code.push('\n');
    }
    code
}

fn window(language: &str, code: &str, first_line: usize, parse_budget: usize) -> Highlight {
    highlight(language, code, Window { first_line, line_limit: 8, parse_budget })
}

/// The checkpoint cache is process-wide: large inputs from parallel tests evict each other.
fn lock_cache() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(PoisonError::into_inner)
}

#[test]
fn a_distant_window_equals_the_same_lines_of_a_full_parse() {
    let _cache = lock_cache();
    let code = big_rust(700);
    let full = highlight(
        "rust",
        &code,
        Window { first_line: 0, line_limit: 4096, parse_budget: usize::MAX },
    );
    for first in [0, 130, 399, 640] {
        let part = window("rust", &code, first, usize::MAX);
        assert_eq!(part.lines, full.lines[first..first + 8], "window at {first}");
    }
}

#[test]
fn an_exhausted_parse_budget_is_incomplete_and_repeated_calls_converge() {
    let _cache = lock_cache();
    // A unique first line: checkpoints survive for any source sharing a prefix.
    let code = format!("// convergence fixture\n{}", big_rust(900));
    let mut calls = 0;
    let converged = loop {
        let part = window("rust", &code, 800, 200);
        calls += 1;
        if part.complete {
            break part;
        }
        // An incomplete window is plain text, never a stale or partial highlight.
        assert!(part.lines.iter().all(|l| l.len() == 1 && l[0].class == TokenClass::Plain));
        assert!(calls < 20, "did not converge");
    };
    assert!(calls > 1, "the first call should not reach line 800 on a 200 line budget");
    assert_eq!(converged.lines, window("rust", &code, 800, usize::MAX).lines);
}

#[test]
fn an_edit_invalidates_checkpoints_after_it_and_keeps_those_before() {
    let _cache = lock_cache();
    let mut code = big_rust(700);
    let before = window("rust", &code, 600, usize::MAX).lines;
    assert!(before[0].iter().any(|t| t.class == TokenClass::Keyword));
    // Open a block comment on line 10: everything after it becomes comment.
    code = code.replacen("fn f10(", "/* fn f10(", 1);
    let after = window("rust", &code, 600, usize::MAX).lines;
    assert!(after.iter().all(|l| l.iter().all(|t| t.class == TokenClass::Comment)));
    let head = window("rust", &code, 0, usize::MAX).lines;
    assert!(head[0].iter().any(|t| t.text == "fn" && t.class == TokenClass::Keyword));
}

/// Highlights two other large inputs so the cache drops whatever it held for the first language.
fn evict_cache() {
    let filler = "x = 1\n".repeat(300);
    for language in ["python", "go"] {
        let _ = window(language, &filler, 0, 0);
    }
}

#[test]
fn appending_to_the_code_reuses_the_prefix_and_matches_a_fresh_parse() {
    let _cache = lock_cache();
    let base = big_rust(600);
    let _ = window("rust", &base, 590, usize::MAX);
    let grown = format!("{base}let tail = \"x\";\n");
    let reused = window("rust", &grown, 596, usize::MAX).lines;
    evict_cache();
    let fresh = window("rust", &grown, 596, usize::MAX).lines;
    assert_eq!(reused, fresh);
    assert!(reused.last().is_some_and(|l| l.iter().any(|t| t.text == "let")));
}

#[test]
fn code_that_grows_resumes_from_its_last_line() {
    let line = |index: usize| format!("const value{index} = `open ${{{index}}}\n  and closed`;\n");
    let code: String = (0..40).map(line).collect();
    let mut previous = 0;
    for end in (1..code.len()).step_by(7) {
        let full = highlight("ts", &code[..end], ALL);
        let tail = highlight("ts", &code[..end], Window { first_line: previous, ..ALL });
        assert_eq!(tail.lines, full.lines[previous..], "at byte {end}");
        previous = full.total_lines - 1;
    }
    // Line 599 is 87 lines past the last periodic checkpoint: only the remembered tail reaches it
    // with no parse budget.
    let long: String = (0..300).map(line).collect();
    let last = Window { first_line: 599, line_limit: 2, parse_budget: 0 };
    assert!(highlight("ts", &long, ALL).complete);
    assert!(highlight("ts", &format!("{long}let more = 1;"), last).complete);
}
