#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on setup errors.")]

use std::{fs, io, path::PathBuf, process::Command};
use sytui_engine::{
    SourceDiagnosticKind, SourceScanner, SourceScannerOptions, StyleBundle, StyleBundleErrorKind,
    StyleTheme, canonical_style_catalog,
};

struct Fixture(PathBuf);
impl Fixture {
    fn new(name: &str) -> io::Result<Self> {
        for suffix in 0..1000 {
            let path = std::env::temp_dir()
                .join(format!("sytui-selected-{}-{name}-{suffix}", std::process::id()));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        Err(io::Error::other("fixture directory capacity exhausted"))
    }
    fn write(&self, name: &str, bytes: impl AsRef<[u8]>) {
        fs::write(self.0.join(name), bytes).expect("fixture source");
    }
    fn scan(&self) -> sytui_engine::SourceScanResult {
        StyleBundle::scan_sdk_sources(&self.0, SourceScannerOptions::default())
            .expect("selected scan")
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn non_style_occurrences_do_not_hide_a_late_style() {
    let fixture = Fixture::new("late").expect("fixture");
    let mut source = "const value = \"ordinary\";\n".repeat(16_385);
    source.push_str("const late = \"p-1\";\n");
    fixture.write("source.ts", &source);
    let generic = SourceScanner::default().scan(&fixture.0).expect("generic scan");
    assert!(
        generic
            .diagnostics()
            .iter()
            .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::TooManyCandidates)
    );
    let selected = fixture.scan();
    assert!(selected.selected_complete());
    let expected = source.rfind("p-1").expect("late spelling");
    assert!(selected.candidates().iter().any(|candidate| candidate.source() == "p-1"
        && candidate.span().start() == expected
        && candidate.span().end() == expected + 3));
    assert!(selected.selected_rejections().expect("rejections") > 16_384);
    assert!(selected.candidates().len() < 16_384);
}

#[test]
fn canonical_ordinary_rejections_have_exact_length_subsets_without_diagnostic_records() {
    let fixture = Fixture::new("length").expect("fixture");
    let condition = "(\n      count < completedLines.length &&\n      count < MAX_STREAM_BATCH_ENTRIES &&\n      completedLines[count]?.role === role\n    )";
    let children = "[\n      renderHeader(viewport),\n      renderOutputPanel(state, controllers, viewport, outputRows, focused),\n      renderKeyboardLegend(controllers, viewport, legendRows, focused),\n      renderConfirmationDialog(controllers),\n      renderCommandPalette(state, controllers),\n    ]";
    fixture.write("source.tsx", format!("while {condition} {{ count += 1; }}\nconst children = {children};\nconst late = \"p-1\";"));
    let selected = fixture.scan();
    assert!(selected.selected_complete());
    assert!(
        !selected
            .diagnostics()
            .iter()
            .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::TokenTooLong)
    );
    let rows = selected.selected_ordinary_rejections().collect::<Vec<_>>();
    assert!(rows.contains(&("tokenizer", "ControlCharacter", 2, 2)));
    assert_eq!(
        rows.iter().map(|row| row.2).sum::<usize>(),
        selected.selected_rejections().expect("rejections")
    );
    assert_eq!(rows.iter().map(|row| row.3).sum::<usize>(), 2);
    assert!(selected.candidates().iter().any(|candidate| candidate.source() == "p-1"));
}

#[test]
fn corrected_array_quotes_and_nested_templates_preserve_late_classes() {
    let cases = [
        r#"const keys = [{ keys: ["Ctrl+K P"] }]; const late = "p-1";"#,
        r#"const error = { received: ["reentrant model replacement did not converge"] }; const late = "p-1";"#,
        r#"const value = Object.freeze([`${text}${" ".repeat(column - currentColumn)}`, " ", ""]); const late = "p-1";"#,
        r#"const error = { expected: ["a non-throwing subscriber"] }; const late = "p-1";"#,
        r#"const keyboardRoutes = [{ keys: ["Enter"] }, { keys: [" "] }]; const late = "p-1";"#,
        r#"const value = { title: `select ${item.label}`, keyboardRoutes: [{ keys: [" "] }] }; const late = "p-1";"#,
    ];
    let fixture = Fixture::new("quotes").expect("fixture");
    for source in cases {
        fixture.write("source.tsx", source);
        let selected = fixture.scan();
        assert!(selected.selected_complete(), "{:?}", selected.diagnostics());
        assert!(
            !selected
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::IncompleteString)
        );
        let expected = source.rfind("p-1").expect("late");
        assert!(
            selected.candidates().iter().any(
                |candidate| candidate.span().start() == expected && candidate.source() == "p-1"
            )
        );
    }
}

#[test]
fn rejected_literal_interiors_unicode_spans_and_dynamic_slots_are_preserved() {
    let fixture = Fixture::new("exclusions").expect("fixture");
    let source = "const prose = \"ordinary p-9\"; const title = \"é\"; const style = \"p-1\"; const dynamic = `w-${width}`;";
    fixture.write("source.tsx", source);
    let selected = fixture.scan();
    assert!(selected.selected_complete());
    assert!(!selected.candidates().iter().any(|candidate| candidate.source() == "p-9"));
    assert!(selected.candidates().iter().any(|candidate| candidate.source() == "p-1"
        && candidate.span().start() == source.find("p-1").expect("style")));
    assert_eq!(selected.dynamic_slots().len(), 1);
    assert_eq!(selected.dynamic_slots()[0].source(), "width");
    assert!(!selected.constructed_fragments().is_empty());
}

#[test]
fn genuine_incomplete_source_and_rejected_files_never_look_complete() {
    let fixture = Fixture::new("incomplete").expect("fixture");
    for source in [
        "const classes = \"p-1",
        "const value = `w-${broken",
        "const value = \"p-1\\\"",
        "const value = `${`broken${value}`",
    ] {
        fixture.write("source.ts", source);
        let scan = fixture.scan();
        assert!(!scan.selected_complete());
        assert!(
            scan.diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::IncompleteString)
        );
    }
    fixture.write("source.ts", [b'"', 0xff, b'"']);
    let scan = fixture.scan();
    assert!(!scan.selected_complete());
    assert!(scan.files().is_empty());
    assert_eq!(
        scan.rejected_files().collect::<Vec<_>>(),
        vec![("source.ts", 3, 3, "invalid-utf8")]
    );
    assert_eq!(scan.diagnostics()[0].span().expect("invalid byte").as_range(), 1..2);
    fixture.write("source.ts", vec![b'a'; 1_048_577]);
    let scan = fixture.scan();
    assert_eq!(
        scan.rejected_files().collect::<Vec<_>>(),
        vec![("source.ts", 1_048_577, 0, "file-too-large")]
    );
    assert!(scan.diagnostics()[0].span().is_none());
}

#[test]
fn resource_failures_and_original_downstream_raw_guard_still_fail_closed() {
    let fixture = Fixture::new("resource").expect("fixture");
    for value in ["x".repeat(129), "p-1 ".repeat(5000)] {
        fixture.write("source.ts", format!("const style = {value:?};"));
        let error = StyleBundle::scan_sdk_sources(&fixture.0, SourceScannerOptions::default())
            .expect_err("resource failure");
        assert_eq!(error.kind(), StyleBundleErrorKind::LimitExceeded);
    }
    fixture.write("source.ts", "const style = \"p-1\";\n".repeat(1025));
    let scan = fixture.scan();
    assert!(scan.selected_complete());
    let error = StyleBundle::from_source_scan(
        canonical_style_catalog().expect("catalog"),
        &StyleTheme::new(),
        &scan,
    )
    .expect_err("original raw guard");
    assert_eq!(error.kind(), StyleBundleErrorKind::LimitExceeded);
    fixture.write("source.ts", "const style = \"p-1\";\n".repeat(16385));
    let scan = fixture.scan();
    assert!(!scan.selected_complete());
    assert_eq!(scan.candidates().len(), 16384);
    assert!(
        scan.diagnostics()
            .iter()
            .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::TooManyCandidates)
    );
}

#[test]
fn safelist_blocklist_and_full_source_identity_remain_binding() {
    let fixture = Fixture::new("identity").expect("fixture");
    fixture.write("source.ts", "const value = \"ordinary\";");
    let before = fixture.scan();
    let generic = SourceScanner::default().scan(&fixture.0).expect("generic");
    assert_ne!(before.input_identity(), generic.input_identity());
    fixture.write("source.ts", "const value = \"another\";");
    assert_ne!(fixture.scan().input_identity(), before.input_identity());
    fixture.write("source.ts", "const style = \"p-1 p-2\";");
    let options = SourceScannerOptions::default()
        .with_safelist(["p-3", "p-3", "p-2"])
        .with_blocklist(["p-2"]);
    let selected = StyleBundle::scan_sdk_sources(&fixture.0, options).expect("selected");
    assert!(selected.selected_complete());
    assert_eq!(
        selected.candidates().iter().filter(|candidate| candidate.source() == "p-3").count(),
        1
    );
    assert!(!selected.candidates().iter().any(|candidate| candidate.source() == "p-2"));
    assert!(selected.candidates().iter().any(|candidate| candidate.source() == "p-1"));
}

#[test]
fn selected_cli_keeps_stale_success_and_exclusively_creates_error_receipts() {
    let fixture = Fixture::new("error-manifest").expect("fixture");
    fixture.write("source.ts", [b'"', 0xff, b'"']);
    let manifest = fixture.0.join("scan.json");
    let error = fixture.0.join("scan.json.error.json");
    let output = fixture.0.join("bundle.bin");
    fixture.write("scan.json", "old success");
    fixture.write("bundle.bin", "old artifact");
    let run = || {
        Command::new(env!("CARGO_BIN_EXE_style-bundle"))
            .arg("--root")
            .arg(&fixture.0)
            .arg("--source-profile")
            .arg("sdk-style-v1")
            .arg("--scan-manifest")
            .arg(&manifest)
            .arg("--output")
            .arg(&output)
            .output()
            .expect("scanner process")
    };
    assert!(!run().status.success());
    assert_eq!(fs::read_to_string(&manifest).expect("old manifest"), "old success");
    assert_eq!(fs::read_to_string(&output).expect("old artifact"), "old artifact");
    let failure = fs::read_to_string(&error).expect("error receipt");
    assert!(failure.contains("\"complete\":false"));
    assert!(failure.contains("\"rejectedFiles\":[{\"path\":\"source.ts\""));
    assert!(!run().status.success());
    assert_eq!(fs::read_to_string(&error).expect("preserved error"), failure);
    #[cfg(unix)]
    {
        fs::remove_file(&error).expect("remove owned error receipt");
        std::os::unix::fs::symlink(&manifest, &error).expect("error path symlink");
        assert!(!run().status.success());
        assert!(fs::symlink_metadata(&error).expect("preserved symlink").file_type().is_symlink());
        assert_eq!(fs::read_to_string(&manifest).expect("preserved success"), "old success");
    }
}

#[test]
fn repository_only_ignores_do_not_change_generic_defaults() {
    let fixture = Fixture::new("repository-ignores").expect("fixture");
    for directory in ["src", ".worktrees/copy", "site/rendered"] {
        fs::create_dir_all(fixture.0.join(directory)).expect("fixture directory");
    }
    fixture.write("src/style.ts", "const style = \"p-1\";");
    fixture.write(".worktrees/copy/style.ts", "const style = \"p-9\";");
    fixture.write("site/rendered/style.ts", "const style = \"p-8\";");
    let options = SourceScannerOptions::default().with_ignore_globs([".worktrees/**", "site/**"]);
    let selected = StyleBundle::scan_sdk_sources(&fixture.0, options).expect("selected source");
    assert!(selected.selected_complete());
    assert_eq!(
        selected.files().iter().map(sytui_engine::SourceFile::identity).collect::<Vec<_>>(),
        vec!["src/style.ts"]
    );
    let generic = SourceScanner::default().scan(&fixture.0).expect("generic");
    assert_eq!(
        generic.files().iter().map(sytui_engine::SourceFile::identity).collect::<Vec<_>>(),
        vec![".worktrees/copy/style.ts", "site/rendered/style.ts", "src/style.ts"]
    );
}

#[test]
fn failed_selected_bundle_does_not_replace_a_complete_scan_manifest() {
    let fixture = Fixture::new("bundle-failure").expect("fixture");
    fixture.write("source.ts", "const style = \"p-1\";\n".repeat(1025));
    fixture.write("scan.json", "old success");
    fixture.write("bundle.bin", "old artifact");
    let result = Command::new(env!("CARGO_BIN_EXE_style-bundle"))
        .arg("--root")
        .arg(&fixture.0)
        .arg("--source-profile")
        .arg("sdk-style-v1")
        .arg("--scan-manifest")
        .arg(fixture.0.join("scan.json"))
        .arg("--output")
        .arg(fixture.0.join("bundle.bin"))
        .output()
        .expect("scanner process");
    assert!(!result.status.success());
    assert_eq!(
        fs::read_to_string(fixture.0.join("scan.json")).expect("preserved scan"),
        "old success"
    );
    assert_eq!(
        fs::read_to_string(fixture.0.join("bundle.bin")).expect("preserved artifact"),
        "old artifact"
    );
}

#[test]
fn unmatched_unquoted_class_attributes_are_incomplete_only_in_selected_mode() {
    let fixture = Fixture::new("unquoted-incomplete").expect("fixture");
    for source in [
        "<Text className={styles",
        "<Text class={styles",
        "<Text className={{ nested: styles }",
        "<Text class={select({ nested: \"p-1\" })",
    ] {
        fixture.write("source.tsx", source);
        let selected = fixture.scan();
        assert!(!selected.selected_complete());
        let diagnostic = selected
            .diagnostics()
            .iter()
            .find(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::IncompleteString)
            .expect("unclosed attribute diagnostic");
        assert_eq!(diagnostic.file(), Some("source.tsx"));
        assert_eq!(
            diagnostic.span().expect("attribute span").as_range(),
            source.find('{').expect("opening brace")..source.len()
        );
        let generic = SourceScanner::default().scan(&fixture.0).expect("generic scan");
        assert!(
            !generic
                .diagnostics()
                .iter()
                .any(|diagnostic| diagnostic.kind() == SourceDiagnosticKind::IncompleteString)
        );
    }
}

#[test]
fn invalid_selected_publication_destinations_preserve_the_prior_success_set() {
    for rejected in ["bundle.json", "scan.json"] {
        let fixture = Fixture::new("publication-destination").expect("fixture");
        fixture.write("source.ts", "const style = \"p-1\";");
        fixture.write("bundle.bin", "old bundle");
        let preserved = if rejected == "bundle.json" { "scan.json" } else { "bundle.json" };
        fixture.write(preserved, "old sidecar");
        fs::create_dir(fixture.0.join(rejected)).expect("invalid destination directory");
        let result = Command::new(env!("CARGO_BIN_EXE_style-bundle"))
            .arg("--root")
            .arg(&fixture.0)
            .arg("--source-profile")
            .arg("sdk-style-v1")
            .arg("--output")
            .arg(fixture.0.join("bundle.bin"))
            .arg("--metadata")
            .arg(fixture.0.join("bundle.json"))
            .arg("--scan-manifest")
            .arg(fixture.0.join("scan.json"))
            .output()
            .expect("scanner process");
        assert!(!result.status.success());
        assert_eq!(
            fs::read_to_string(fixture.0.join("bundle.bin")).expect("prior bundle"),
            "old bundle"
        );
        assert_eq!(
            fs::read_to_string(fixture.0.join(preserved)).expect("prior sidecar"),
            "old sidecar"
        );
        assert!(fixture.0.join(rejected).is_dir());
    }
}

#[test]
fn closed_regex_islands_are_excluded_at_every_lexical_nesting_level() {
    let fixture = Fixture::new("regex-islands").expect("fixture");
    let regex = "/^(?:gap|p|px|py|pt|pr|pb|pl|pbs|pbe|w|h|min-w|min-h|max-w|max-h|overflow|scrollbar|justify|items|content|self|place|space|divide|flex|basis|grow|shrink|order|grid|auto-cols|auto-rows|col|row)-/u";
    let forms = [
        format!("{regex}.test(\n      name,\n    )"),
        format!("call({regex})"),
        format!("({regex})"),
        format!("`outer ${{call({regex})}}`"),
        format!("`outer ${{`inner ${{call({regex})}}`}}`"),
        format!("<Text className={{call({regex})}} />"),
    ];
    for expression in forms {
        let source = format!("const value = {expression}; const late = \"p-1\";");
        fixture.write("source.tsx", &source);
        let scan = fixture.scan();
        assert!(scan.selected_complete(), "{:?}", scan.diagnostics());
        let start = source.find(regex).expect("regex start");
        let end = start + regex.len();
        assert!(scan.candidates().iter().all(|candidate| {
            candidate.span().end() <= start || candidate.span().start() >= end
        }));
        let late = source.rfind("p-1").expect("late class");
        assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
            && candidate.span().start() == late
            && candidate.span().end() == late + 3));
    }
}

#[test]
fn closed_regex_edges_and_division_preserve_late_styles() {
    let fixture = Fixture::new("regex-edges").expect("fixture");
    let expressions =
        [r"/a\/b/giu", "/[/]/u", r#"/["']p-9["']/u"#, "/;x/u", "count / divisor / other"];
    for expression in expressions {
        let source = format!("const value = {expression}; const late = \"p-1\";");
        fixture.write("source.ts", &source);
        let scan = fixture.scan();
        assert!(scan.selected_complete(), "{:?}", scan.diagnostics());
        assert!(!scan.candidates().iter().any(|candidate| candidate.source() == "p-9"));
        let late = source.rfind("p-1").expect("late");
        assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
            && candidate.span().start() == late
            && candidate.span().end() == late + 3));
    }
    fixture.write("source.ts", "const late = \"p-1\"; const pattern = /x/u");
    assert!(fixture.scan().selected_complete());
}

#[test]
fn malformed_recognized_regexes_are_incomplete_including_nested_cases() {
    let fixture = Fixture::new("regex-incomplete").expect("fixture");
    for regex in ["/x", "/x\n", "/x\r", "/x\\", "/x\\\n", "/[x/", "/x;"] {
        for source in [
            format!("const value = {regex}"),
            format!("const value = `outer ${{call({regex})}}`;"),
            format!("const value = `outer ${{`inner ${{call({regex})}}`}}`;"),
            format!("<Text className={{call({regex})}}>"),
        ] {
            fixture.write("source.tsx", &source);
            let scan = fixture.scan();
            assert!(!scan.selected_complete(), "{source}");
            let start = source.find('/').expect("regex start");
            assert!(
                scan.diagnostics().iter().any(|diagnostic| {
                    diagnostic.kind() == SourceDiagnosticKind::IncompleteString
                        && diagnostic.file() == Some("source.tsx")
                        && diagnostic
                            .span()
                            .is_some_and(|span| span.start() == start && span.end() <= source.len())
                }),
                "{source}: {:?}",
                scan.diagnostics()
            );
        }
    }
}

#[test]
fn postfix_update_division_preserves_late_styles_at_every_nesting_level() {
    let fixture = Fixture::new("postfix-division").expect("fixture");
    for expression in ["count++ / divisor", "count-- / divisor"] {
        for expression in [
            expression.to_owned(),
            format!("call({expression})"),
            format!("`width ${{{expression}}}`"),
            format!("`outer ${{`width ${{{expression}}}`}}`"),
            format!("<Text className={{{expression}}} />"),
        ] {
            let source = format!("const width = {expression}; const late = \"p-1\";");
            fixture.write("source.tsx", &source);
            let scan = fixture.scan();
            assert!(scan.selected_complete(), "{source}: {:?}", scan.diagnostics());
            let late = source.rfind("p-1").expect("late class");
            assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
                && candidate.span().start() == late
                && candidate.span().end() == late + 3));
        }
    }
}

#[test]
fn unary_and_binary_operators_still_admit_closed_and_reject_malformed_regex_islands() {
    let fixture = Fixture::new("operator-regex").expect("fixture");
    let regex = format!("/{}p-9/u", "x".repeat(160));
    for operator in [
        "+",
        "-",
        "count +",
        "count -",
        "count + +",
        "count - -",
        "count++ +",
        "count-- -",
        "count+++",
        "count---",
    ] {
        for expression in
            [format!("{operator} {regex}"), format!("`value ${{{operator} {regex}}}`")]
        {
            let source = format!("const width = {expression}; const late = \"p-1\";");
            fixture.write("source.tsx", &source);
            let scan = fixture.scan();
            assert!(scan.selected_complete(), "{source}: {:?}", scan.diagnostics());
            let start = source.find(&regex).expect("regex start");
            let end = start + regex.len();
            assert!(scan.candidates().iter().all(|candidate| {
                candidate.span().end() <= start || candidate.span().start() >= end
            }));
            let late = source.rfind("p-1").expect("late class");
            assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
                && candidate.span().start() == late
                && candidate.span().end() == late + 3));
        }
        for expression in
            [format!("{operator} /unfinished;"), format!("`value ${{{operator} /unfinished}}`")]
        {
            fixture.write("source.tsx", format!("const width = {expression}"));
            let scan = fixture.scan();
            assert!(!scan.selected_complete());
            assert!(
                scan.diagnostics().iter().any(|diagnostic| {
                    diagnostic.kind() == SourceDiagnosticKind::IncompleteString
                })
            );
        }
    }
}

fn assert_js_context_fixture(fixture: &Fixture, body: &str, regexes: &[&str]) {
    let source = format!("const marker = \"é\"; {body}\nconst late = \"p-1\";");
    fixture.write("source.tsx", &source);
    let scan = fixture.scan();
    assert!(scan.selected_complete(), "{body}: {:?}", scan.diagnostics());
    let late = source.rfind("p-1").expect("late class");
    assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
        && candidate.span().start() == late
        && candidate.span().end() == late + 3));
    for &regex in regexes {
        for (start, _) in source.match_indices(regex) {
            let end = start + regex.len();
            assert!(
                scan.candidates().iter().all(|candidate| {
                    candidate.span().end() <= start || candidate.span().start() >= end
                }),
                "retained regex interior in {body}"
            );
        }
    }
}

#[test]
fn forward_context_distinguishes_keywords_members_and_maximal_update_operators() {
    let fixture = Fixture::new("js-token-roles").expect("fixture");
    let long = format!("/{}p-9/u", "x".repeat(160));
    for regex in [r#"/["']p-9["']/u"#, long.as_str()] {
        for body in [
            format!("function f(){{return ++ {regex}.lastIndex;}}"),
            format!("function f(){{return /*note.*/ -- {regex}.lastIndex;}}"),
            format!("function f(){{throw ++ {regex}.lastIndex;}}"),
            format!("function* f(){{yield ++ {regex}.lastIndex;}}"),
            format!("async function f(){{await -- {regex}.lastIndex;}}"),
            format!("switch(value){{case {regex}: break;}}"),
            format!("const result = delete {regex}.lastIndex;"),
            format!("const result = void {regex};"),
            format!("const result = typeof {regex};"),
            format!("const result = key in {regex};"),
            format!("const result = value instanceof {regex};"),
            format!("for (const item of {regex}) {{ use(item); }}"),
        ] {
            assert_js_context_fixture(&fixture, &body, &[regex]);
        }
        for operator in [
            "+",
            "-",
            "count +",
            "count -",
            "count + +",
            "count - -",
            "count++ +",
            "count-- -",
            "count+++",
            "count---",
            "++",
            "--",
        ] {
            assert_js_context_fixture(
                &fixture,
                &format!("const value = {operator} {regex}.lastIndex;"),
                &[regex],
            );
        }
    }
    for operand in [
        "object.return++",
        "object.throw--",
        "object[\"return\"]++",
        "object /*c*/ . /*c*/ return++",
        "returnValue++",
        "$return++",
        "é++",
        "items[index]++",
        "(count)--",
        "object.return",
        "object?.return",
        "of++",
        "object.yield++",
        "object.await--",
    ] {
        assert_js_context_fixture(&fixture, &format!("const value = {operand} / divisor;"), &[]);
    }
}

#[test]
fn comments_preserve_significant_tokens_and_line_terminators_control_updates() {
    let fixture = Fixture::new("js-comment-goals").expect("fixture");
    let long = format!("/{}p-9+/u", "x".repeat(160));
    for regex in [r#"/["']p-9["']/u"#, long.as_str()] {
        for comments in [
            "// note.\n",
            "// one.\n// two.\n// three+\n",
            "/* note. */",
            "/* note+\nmore. */",
            "// note.\r\n",
            "// note.\u{2028}",
        ] {
            assert_js_context_fixture(
                &fixture,
                &format!("const patterns = [{regex}, {comments} {regex}];"),
                &[regex],
            );
        }
        for trivia in ["\n", "\r\n", "\u{2028}", "\u{2029}", "/*note\n*/", "/*note\u{2029}*/"] {
            assert_js_context_fixture(
                &fixture,
                &format!("count {trivia} ++ {regex}.lastIndex;"),
                &[regex],
            );
            assert_js_context_fixture(&fixture, &format!("count++ {trivia} / divisor;"), &[]);
        }
        assert_js_context_fixture(
            &fixture,
            &format!("function f(){{return /*note*/ ++ {regex}.lastIndex;}}"),
            &[regex],
        );
    }
    for body in [
        "count /*note*/ ++ / divisor;",
        "count++ /*note*/ / divisor;",
        "count++ // note.\n / divisor;",
    ] {
        assert_js_context_fixture(&fixture, body, &[]);
    }
}

#[test]
fn token_context_and_function_scope_are_local_to_nested_walks() {
    let fixture = Fixture::new("js-nested-context").expect("fixture");
    let regex = r#"/["']p-9["']/u"#;
    for expression in [
        format!("(()=>{{return ++ {regex}.lastIndex;}})()"),
        format!("(function*(){{yield ++ {regex}.lastIndex;}})"),
        format!("(async function(){{await ++ {regex}.lastIndex;}})()"),
        format!("[{regex}, // note.\n {regex}]"),
        "object.return++ / divisor".to_owned(),
        "count /*note*/ ++ / divisor".to_owned(),
    ] {
        for wrapped in [
            expression.clone(),
            format!("call({expression})"),
            format!("`value ${{{expression}}}`"),
            format!("`outer ${{`inner ${{{expression}}}`}}`"),
            format!("<Text className={{{expression}}} />"),
        ] {
            assert_js_context_fixture(&fixture, &format!("const value = {wrapped};"), &[regex]);
        }
    }
    assert_js_context_fixture(
        &fixture,
        &format!("async function f(){{const value = `outer ${{await ++ {regex}.lastIndex}}`;}}"),
        &[regex],
    );
}

#[test]
fn jsx_elements_children_and_expressions_resolve_slash_context() {
    let fixture = Fixture::new("jsx-slash").expect("fixture");
    for (body, regexes) in [
        ("const a = <Stack><Text text=\"x\" /></Stack>;", &[][..]),
        ("const a = <Stack><Box><Text text=\"p-2\" /></Box><Text /></Stack>;", &[]),
        ("const a = <Text>and/or http://x.test don't \"p-3\" /* c */ a / b</Text>;", &[]),
        ("const a = <Text>{a / b} / {c / d}</Text>;", &[]),
        ("const a = <><Text>{a / b}</Text></>;", &[]),
        ("const a = <A b={/p-4/.test(c)} d=\"p-2\"><B>{x ? <C /> : null}</B></A>;", &["/p-4/"]),
        ("const a = <A b={{ re: /p-5/u }} />; const d = e / f / g;", &["/p-5/u"]),
        ("const [s] = useState<null>(); const a = <A x={s} />; const q = s / 2;", &[]),
        ("const f = (x: Array<number>) => <A>{x.length / 2}</A>;", &[]),
        ("const a = cond ? <A /> : <B>text / text</B>; const q = a / 2;", &[]),
    ] {
        assert_js_context_fixture(&fixture, body, regexes);
    }
}

#[test]
fn unresolved_context_is_not_mislabeled_as_malformed_regex_or_non_style() {
    let fixture = Fixture::new("js-unresolved-context").expect("fixture");
    for body in [
        "const value = yield++ / divisor;",
        "const value = await ++ /x/.lastIndex;",
        "const value = `outer ${yield ++ /x/.lastIndex}`;",
        r"const \u0061++ / divisor;",
    ] {
        fixture.write("source.tsx", body);
        let result = StyleBundle::scan_sdk_sources(&fixture.0, SourceScannerOptions::default());
        assert!(
            result.as_ref().is_err_and(|error| {
                error.kind() == StyleBundleErrorKind::InvalidProgram
                    && error.message().contains("unresolved lexical context")
                    && error.message().contains("source.tsx")
                    && !error.message().contains("malformed")
            }),
            "{body}"
        );
    }
}

#[test]
fn definite_contexts_preserve_malformed_regex_diagnostics() {
    let fixture = Fixture::new("js-context-malformed").expect("fixture");
    for regex in
        ["/x", "/x\n", "/x\u{2028}", "/x\u{2029}", "/x\\", "/x\\\n", "/x\\\u{2028}", "/[x/", "/x;"]
    {
        for body in [
            format!("function f(){{return ++ {regex}}}"),
            format!("const patterns = [0, // note.\n {regex}"),
            format!("const value = `outer ${{(()=>{{return ++ {regex}}})()}}`;"),
        ] {
            fixture.write("source.tsx", &body);
            let scan = fixture.scan();
            assert!(!scan.selected_complete(), "{body}");
            assert!(
                scan.diagnostics().iter().any(|diagnostic| {
                    diagnostic.kind() == SourceDiagnosticKind::IncompleteString
                        && diagnostic.file() == Some("source.tsx")
                        && diagnostic.span().is_some_and(|span| span.end() <= body.len())
                }),
                "{body}: {:?}",
                scan.diagnostics()
            );
        }
    }
}

#[test]
fn selected_js_comments_end_at_first_terminator_for_literals_text_and_dynamic_slots() {
    let fixture = Fixture::new("js-comment-terminator").expect("fixture");
    let source = "const marker = \"é\"; /* documenting token /* */\np-2;\nconst utilityMap = {\"p-3\": true};\nconst node = <Text className={styles} />;\nconst late = \"p-1\";";
    fixture.write("source.tsx", source);
    let scan = fixture.scan();
    assert!(scan.selected_complete(), "{:?}", scan.diagnostics());
    for (spelling, kind) in [
        ("p-1", sytui_engine::SourceCandidateKind::String),
        ("p-2", sytui_engine::SourceCandidateKind::Text),
        ("p-3", sytui_engine::SourceCandidateKind::String),
    ] {
        let start = source.find(spelling).expect("style witness");
        assert!(scan.candidates().iter().any(|candidate| candidate.source() == spelling
            && candidate.kind() == kind
            && candidate.span().start() == start
            && candidate.span().end() == start + spelling.len()));
    }
    let start = source.find("styles").expect("dynamic witness");
    assert!(scan.dynamic_slots().iter().any(|slot| slot.source() == "styles"
        && slot.span().start() == start
        && slot.span().end() == start + 6));
}

#[test]
fn keyword_properties_and_expired_prefixes_cannot_mask_following_division_or_styles() {
    let fixture = Fixture::new("js-pending-lifetimes").expect("fixture");
    for prefix in [
        "const obj={for:1};",
        "const obj={function:1};",
        "const obj={async:1};",
        "const obj={if:1,while:1,switch:1,catch:1,with:1,export:1,return:1};",
        "const obj={for:1}; object.for;",
        "const obj={function:1}; object.function;",
        "const obj={async:1}; object.async;",
        "const async=1; async();",
        "async;",
        "function f({for: alias, function: other}) {}",
    ] {
        let source = format!(
            "const marker=\"é\"; {prefix} fn() / divisor; const style=\"p-1\"; const ratio=a/b;"
        );
        fixture.write("source.tsx", &source);
        let scan = fixture.scan();
        assert!(scan.selected_complete(), "{prefix}: {:?}", scan.diagnostics());
        let start = source.find("p-1").expect("style witness");
        assert!(
            scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
                && candidate.span().start() == start
                && candidate.span().end() == start + 3),
            "{prefix}"
        );
    }
}

#[test]
fn exported_declarations_are_not_function_expression_division() {
    let fixture = Fixture::new("js-export-goals").expect("fixture");
    let regex = r#"/["']p-9["']/u"#;
    for declaration in [
        "export function f() {}",
        "export default function f() {}",
        "export default function() {}",
        "export async function f() {}",
        "export default async function f() {}",
        "async function f() {}",
    ] {
        assert_js_context_fixture(&fixture, &format!("{declaration} {regex}.test(v);"), &[regex]);
    }
    for expression in [
        "function() {}",
        "async function() {}",
        "(function named() {})",
        "(async function named() {})",
    ] {
        let source = format!(
            "const marker=\"é\"; const value={expression} / divisor; const style=\"p-1\"; const ratio=a/b;"
        );
        fixture.write("source.tsx", &source);
        let scan = fixture.scan();
        assert!(scan.selected_complete(), "{expression}: {:?}", scan.diagnostics());
        let start = source.find("p-1").expect("style witness");
        assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
            && candidate.span().start() == start
            && candidate.span().end() == start + 3));
    }
}

#[test]
fn ordinary_short_and_long_list_outcomes_use_the_same_whole_event_accounting() {
    let fixture = Fixture::new("ordinary-length-subsets").expect("fixture");
    fixture.write("source.ts", "\"ordinary\"");
    let short = fixture.scan();
    assert!(short.selected_complete());
    assert!(short.diagnostics().is_empty());
    assert_eq!(
        short.selected_ordinary_rejections().collect::<Vec<_>>(),
        vec![("value", "SYTUI_STYLE_UNKNOWN_UTILITY", 1, 0)]
    );
    let list = "ordinary ".repeat(30);
    assert!(list.len() > 128);
    fixture.write("source.ts", format!("{list:?}"));
    let long_list = fixture.scan();
    assert!(long_list.selected_complete());
    assert!(long_list.diagnostics().is_empty());
    let rows = long_list.selected_ordinary_rejections().collect::<Vec<_>>();
    assert_eq!(rows.iter().map(|row| row.2).sum::<usize>(), 1);
    assert_eq!(rows.iter().map(|row| row.3).sum::<usize>(), 0);
}

#[test]
fn more_than_1024_ordinary_long_events_do_not_consume_detailed_diagnostic_capacity() {
    let fixture = Fixture::new("ordinary-diagnostic-capacity").expect("fixture");
    let condition = "(\n      count < completedLines.length &&\n      count < MAX_STREAM_BATCH_ENTRIES &&\n      completedLines[count]?.role === role\n    )";
    let mut source = format!("while {condition} {{ count += 1; }}\n").repeat(1025);
    source.push_str("const late = \"p-1\";");
    fixture.write("source.tsx", &source);
    let scan = fixture.scan();
    assert!(scan.selected_complete());
    assert!(scan.diagnostics().is_empty());
    assert!(
        scan.selected_ordinary_rejections()
            .any(|row| row == ("tokenizer", "ControlCharacter", 1025, 1025))
    );
    let late = source.rfind("p-1").expect("late spelling");
    assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
        && candidate.span().start() == late
        && candidate.span().end() == late + 3));
}

#[test]
fn constructed_fragments_use_lossless_source_trace_not_bundle_diagnostics() {
    let fixture = Fixture::new("constructed-trace").expect("fixture");
    fixture.write("source.ts", "const value = `w-${width}`;\n".repeat(1025));
    let scan = fixture.scan();
    assert!(scan.selected_complete());
    assert_eq!(scan.constructed_fragments().len(), 1025);
    assert_eq!(scan.dynamic_slots().len(), 1025);
    assert!(scan.diagnostics().is_empty());
    assert!(!scan.is_empty());
    assert_eq!(scan, scan.clone());
    let catalog = canonical_style_catalog().expect("catalog");
    let bundle = StyleBundle::from_source_scan(catalog, &StyleTheme::new(), &scan).expect("bundle");
    assert!(bundle.diagnostics().is_empty());
    let generic = SourceScanner::default().scan(&fixture.0).expect("generic");
    assert!(generic.constructed_fragments().is_empty());
    assert!(!generic.diagnostics().is_empty());
}

#[test]
fn selected_trace_reconstructs_legacy_constructor_multiset_and_utf8_spans() {
    let fixture = Fixture::new("trace-multiset").expect("fixture");
    let source = "const marker = \"é\"; const a = `w-${width}`; const b = \"p-\" + size; const late = \"p-1\";";
    fixture.write("source.ts", source);
    let old = SourceScanner::default().scan(&fixture.0).expect("generic");
    let selected = fixture.scan();
    assert!(selected.selected_complete());
    let legacy = old
        .diagnostics()
        .iter()
        .filter(|row| row.kind() == SourceDiagnosticKind::ConstructedFragment)
        .map(|row| (row.file().expect("file"), row.span().expect("span")))
        .collect::<Vec<_>>();
    let trace = selected
        .constructed_fragments()
        .iter()
        .map(|row| {
            assert!(source.is_char_boundary(row.span().start()));
            assert!(source.is_char_boundary(row.span().end()));
            (row.file(), row.span())
        })
        .collect::<Vec<_>>();
    assert_eq!(trace, legacy);
    assert_eq!(selected.dynamic_slots(), old.dynamic_slots());
}

#[test]
fn selected_incomplete_admission_is_rejected_monotonically_without_copying() {
    let fixture = Fixture::new("incomplete-admission").expect("fixture");
    fixture.write("source.ts", "const late = \"p-1\"; const broken = \"unterminated;");
    let incomplete = fixture.scan();
    assert!(!incomplete.selected_complete());
    let catalog = canonical_style_catalog().expect("catalog");
    let theme = StyleTheme::new();
    assert_eq!(
        StyleBundle::from_source_scan(catalog, &theme, &incomplete).expect_err("reject").kind(),
        StyleBundleErrorKind::SourceScanFailed
    );
    let extensions = sytui_engine::StyleExtensionRegistry::new(
        "test.trace",
        sytui_engine::CURRENT_STYLE_EXTENSION_REVISION,
    )
    .expect("extensions");
    assert!(
        StyleBundle::from_source_scan_with_extensions(catalog, &extensions, &theme, &incomplete)
            .is_err()
    );
    let mut builder = sytui_engine::StyleBundleBuilder::new(catalog, &theme);
    assert!(builder.add_source_scan(&incomplete).is_err());
    fixture.write("source.ts", "const late = \"p-2\";");
    assert!(builder.add_source_scan(&fixture.scan()).is_err());
    assert!(builder.finish().is_err());
    let generic = SourceScanner::default().scan(&fixture.0).expect("generic");
    assert!(StyleBundle::from_source_scan(catalog, &theme, &generic).is_ok());
}

#[test]
fn operator_prefix_groups_preserve_candidates_dynamic_slots_and_diagnostic_spans() {
    let fixture = Fixture::new("operator-prefix-groups").expect("fixture");
    let mut source = "const marker = \"é\";\n".to_owned();
    for operator in [
        ">>>=", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "=>", "**", "&&",
        "||", "??", "==", "!=", "<=", ">=", "<<", ">>", "+=", "-=", "*=", "%=", "&=", "|=", "^=",
    ] {
        source.push_str(&format!("const value = left {operator} right;\n"));
    }
    source.push_str(
        "const values = [...right]; left++; left--; left?.right;\nconst pattern = /[\"']p-9[\"']/u;\nconst width = `w-${size}`;\nconst node = <Text className={styles} />;\nconst late = \"p-1\";",
    );
    fixture.write("source.tsx", &source);
    let scan = fixture.scan();
    assert!(scan.selected_complete(), "{:?}", scan.diagnostics());
    let start = source.rfind("p-1").expect("late style");
    assert!(scan.candidates().iter().any(|candidate| candidate.source() == "p-1"
        && candidate.span().start() == start
        && candidate.span().end() == start + 3));
    assert!(!scan.candidates().iter().any(|candidate| candidate.source() == "p-9"));
    for spelling in ["size", "styles"] {
        let start = source.find(spelling).expect("dynamic expression");
        assert!(scan.dynamic_slots().iter().any(|slot| slot.source() == spelling
            && slot.span().start() == start
            && slot.span().end() == start + spelling.len()));
    }
    let template = "`w-${size}`";
    let start = source.find(template).expect("constructed fragment");
    assert!(scan.constructed_fragments().iter().any(|fragment| {
        fragment.span().start() == start && fragment.span().end() == start + template.len()
    }));
    assert!(scan.diagnostics().is_empty());
}

#[test]
fn raw_text_facts_preserve_mixed_source_exclusions_and_late_styles() {
    let fixture = Fixture::new("raw-text-facts").expect("fixture");
    let source = r#"const names = ["ordinary", "p-2", ["p-3"]];
const pattern = /["']p-9["']/u;
// p-8
/* p-7 */
const width = `w-${size}`;
const node = <Text className={styles} />;
const ordinary = ordinary;
const escaped = "escaped\\{brace";
const nested = [ordinary, (other)];
const unicode = "é字";
const late = "p-1";
"#;
    fixture.write("source.tsx", source);
    let scan = fixture.scan();
    assert!(scan.selected_complete(), "{:?}", scan.diagnostics());
    for spelling in ["p-2", "p-3", "p-1"] {
        let start = source.find(spelling).expect("style spelling");
        assert!(scan.candidates().iter().any(|candidate| candidate.source() == spelling
            && candidate.kind() == sytui_engine::SourceCandidateKind::String
            && candidate.span().start() == start
            && candidate.span().end() == start + spelling.len()));
    }
    for excluded in ["p-9", "p-8", "p-7"] {
        assert!(!scan.candidates().iter().any(|candidate| candidate.source() == excluded));
    }
    for spelling in ["size", "styles"] {
        let start = source.find(spelling).expect("dynamic spelling");
        assert!(scan.dynamic_slots().iter().any(|slot| slot.source() == spelling
            && slot.span().start() == start
            && slot.span().end() == start + spelling.len()));
    }
    assert!(!scan.constructed_fragments().is_empty());
}

#[test]
fn selected_cli_requires_companion_before_reading_root_and_generic_does_not() {
    let fixture = Fixture::new("required-companion").expect("fixture");
    fixture.write("source.ts", "const fixed = \"p-1\";");
    let output = fixture.0.join("bundle.bin");
    let metadata = fixture.0.join("metadata.json");
    let result = Command::new(env!("CARGO_BIN_EXE_style-bundle"))
        .arg("--root")
        .arg(fixture.0.join("missing-root"))
        .args(["--source-profile", "sdk-style-v1", "--output"])
        .arg(&output)
        .arg("--metadata")
        .arg(&metadata)
        .output()
        .expect("process");
    assert!(!result.status.success());
    assert!(String::from_utf8_lossy(&result.stderr).contains("--output requires --scan-manifest"));
    assert!(!output.exists());
    assert!(!metadata.exists());
    let result = Command::new(env!("CARGO_BIN_EXE_style-bundle"))
        .arg("--root")
        .arg(&fixture.0)
        .arg("--output")
        .arg(&output)
        .output()
        .expect("generic process");
    assert!(result.status.success(), "{:?}", result.stderr);
    let result = Command::new(env!("CARGO_BIN_EXE_style-bundle"))
        .arg("--validate")
        .arg(&output)
        .arg("--output")
        .arg(&metadata)
        .output()
        .expect("validate process");
    assert!(result.status.success(), "{:?}", result.stderr);
    assert!(!metadata.exists());
}

#[test]
fn selected_cli_paired_output_retains_full_trace_even_when_bundle_has_no_diagnostics() {
    let fixture = Fixture::new("paired-trace").expect("fixture");
    fixture.write("source.ts", "const value = `w-${width}`;\n".repeat(1025));
    let output = fixture.0.join("bundle.bin");
    let manifest = fixture.0.join("scan.json");
    let result = Command::new(env!("CARGO_BIN_EXE_style-bundle"))
        .arg("--root")
        .arg(&fixture.0)
        .args(["--source-profile", "sdk-style-v1"])
        .arg("--output")
        .arg(&output)
        .arg("--scan-manifest")
        .arg(&manifest)
        .output()
        .expect("paired process");
    assert!(result.status.success(), "{:?}", result.stderr);
    let report = fs::read_to_string(manifest).expect("report");
    assert!(report.contains("\"version\":3"));
    assert!(report.contains("\"contractRevision\":\"0.3\""));
    let trace = report
        .split("\"constructedRecords\":[")
        .nth(1)
        .expect("trace")
        .split("],\"diagnosticRecords\":")
        .next()
        .expect("trace end");
    assert_eq!(trace.matches("\"file\":").count(), 1025);
    let bundle = StyleBundle::from_bytes(&fs::read(output).expect("bundle bytes")).expect("bundle");
    assert!(bundle.diagnostics().is_empty());
}

#[test]
fn selected_public_nondefault_guards_still_reject_lower_and_higher_trace_limits() {
    let fixture = Fixture::new("nondefault-trace").expect("fixture");
    fixture.write("source.ts", "const fixed = \"p-1\";");
    for options in [
        SourceScannerOptions::default().with_dynamic_limits(0, 1_048_576),
        SourceScannerOptions::default().with_dynamic_limits(1, 1_048_576),
        SourceScannerOptions::default().with_dynamic_limits(16_385, 1_048_576),
        SourceScannerOptions::default().with_dynamic_limits(16_384, 1_048_575),
    ] {
        let error = StyleBundle::scan_sdk_sources(&fixture.0, options).expect_err("nondefault");
        assert_eq!(error.kind(), StyleBundleErrorKind::LimitExceeded);
        assert!(error.message().contains("default resource guards"));
    }
}
