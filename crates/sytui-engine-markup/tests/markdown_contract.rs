use sytui_engine_markup::{Kind, Node, parse};

/// A compact s-expression of a node: `kind(attrs children)`.
fn show(node: &Node) -> String {
    let name = node.kind.name();
    let mut parts: Vec<String> = Vec::new();
    match node.kind {
        Kind::Text if node.info.is_empty() => return format!("{:?}", node.text),
        Kind::Text => return format!("mark({})", node.info),
        Kind::InlineCode => return format!("code{:?}", node.text),
        Kind::SoftBreak => return "soft".to_owned(),
        Kind::HardBreak => return "hard".to_owned(),
        Kind::ThematicBreak => return "hr".to_owned(),
        Kind::Heading => parts.push(format!("h{}", node.level)),
        Kind::CodeBlock => {
            return format!("codeBlock[{}]{:?}", node.info, node.text);
        }
        Kind::Link => parts.push(format!("->{}", node.text)),
        Kind::List => {
            parts.push(if node.flag { format!("ol@{}", node.level) } else { "ul".into() });
        }
        Kind::Item if !node.info.is_empty() => parts.push(node.info.clone()),
        Kind::Paragraph if node.flag => parts.push("tight".into()),
        Kind::BlockQuote if !node.info.is_empty() => parts.push(format!("alert:{}", node.info)),
        Kind::Table => parts.push(format!("align:{}", node.info)),
        Kind::Footnote => parts.push(node.info.clone()),
        Kind::TableRow if node.flag => parts.push("head".into()),
        _ => {}
    }
    parts.extend(node.children.iter().map(show));
    format!("{name}({})", parts.join(" "))
}

fn doc(source: &str) -> String {
    parse(source).iter().map(show).collect::<Vec<_>>().join(" ")
}

#[test]
fn atx_headings_have_six_levels_and_seven_hashes_are_text() {
    assert_eq!(doc("# a"), "heading(h1 \"a\")");
    assert_eq!(doc("###### f"), "heading(h6 \"f\")");
    assert_eq!(doc("####### g"), "paragraph(\"####### g\")");
    assert_eq!(doc("#5"), "paragraph(\"#5\")");
    assert_eq!(doc("## a ##"), "heading(h2 \"a\")");
}

#[test]
fn setext_headings_and_thematic_breaks() {
    assert_eq!(doc("Foo\n---"), "heading(h2 \"Foo\")");
    assert_eq!(doc("Foo\n==="), "heading(h1 \"Foo\")");
    assert_eq!(doc("***"), "hr");
    assert_eq!(doc("a\n\n___\n\nb"), "paragraph(\"a\") hr paragraph(\"b\")");
}

#[test]
fn paragraphs_split_on_blank_lines_and_keep_breaks() {
    assert_eq!(doc("aaa\n\nbbb"), "paragraph(\"aaa\") paragraph(\"bbb\")");
    assert_eq!(doc("aaa\nbbb"), "paragraph(\"aaa\" soft \"bbb\")");
    assert_eq!(doc("foo  \nbar"), "paragraph(\"foo\" hard \"bar\")");
    assert_eq!(doc("foo\\\nbar"), "paragraph(\"foo\" hard \"bar\")");
}

#[test]
fn emphasis_strong_and_strikethrough_nest() {
    assert_eq!(doc("*a*"), "paragraph(emphasis(\"a\"))");
    assert_eq!(doc("_a_"), "paragraph(emphasis(\"a\"))");
    assert_eq!(doc("**a**"), "paragraph(strong(\"a\"))");
    assert_eq!(doc("***a***"), "paragraph(emphasis(strong(\"a\")))");
    assert_eq!(doc("foo_bar_baz"), "paragraph(\"foo_bar_baz\")");
    assert_eq!(doc("~~gone~~"), "paragraph(strikethrough(\"gone\"))");
    assert_eq!(doc("**a *b* c**"), "paragraph(strong(\"a \" emphasis(\"b\") \" c\"))");
}

#[test]
fn an_unterminated_emphasis_stays_literal_text() {
    assert_eq!(doc("**bol"), "paragraph(\"**bol\")");
    assert_eq!(doc("a `co"), "paragraph(\"a `co\")");
}

#[test]
fn code_spans_and_entities() {
    assert_eq!(doc("`a  b`"), "paragraph(code\"a  b\")");
    assert_eq!(doc("`` a`b ``"), "paragraph(code\"a`b\")");
    assert_eq!(doc("a &amp; b"), "paragraph(\"a & b\")");
}

#[test]
fn fenced_and_indented_code_blocks() {
    assert_eq!(doc("```rust\nfn x() {}\n```"), "codeBlock[rust]\"fn x() {}\\n\"");
    assert_eq!(doc("~~~\nraw\n~~~"), "codeBlock[]\"raw\\n\"");
    assert_eq!(doc("```ts title=x\na\n```"), "codeBlock[ts title=x]\"a\\n\"");
    assert_eq!(doc("    indented\n    more"), "codeBlock[]\"indented\\nmore\"");
    // A fence the stream has not closed yet holds everything after it.
    assert_eq!(doc("```py\nprint(1)\nprint(2)"), "codeBlock[py]\"print(1)\\nprint(2)\"");
}

#[test]
fn block_quotes_nest_and_continue_lazily() {
    assert_eq!(doc("> a"), "blockQuote(paragraph(\"a\"))");
    assert_eq!(doc("> a\nb"), "blockQuote(paragraph(\"a\" soft \"b\"))");
    assert_eq!(doc("> > a"), "blockQuote(blockQuote(paragraph(\"a\")))");
}

#[test]
fn gfm_alerts_name_their_kind() {
    assert_eq!(doc("> [!NOTE]\n> hi"), "blockQuote(alert:note paragraph(\"hi\"))");
    assert_eq!(doc("> [!WARNING]\n> x"), "blockQuote(alert:warning paragraph(\"x\"))");
}

#[test]
fn lists_keep_order_start_tightness_and_nesting() {
    assert_eq!(
        doc("- a\n- b"),
        "list(ul item(paragraph(tight \"a\")) item(paragraph(tight \"b\")))"
    );
    assert_eq!(
        doc("3. a\n4. b"),
        "list(ol@3 item(paragraph(tight \"a\")) item(paragraph(tight \"b\")))"
    );
    assert_eq!(doc("- a\n\n- b"), "list(ul item(paragraph(\"a\")) item(paragraph(\"b\")))");
    assert_eq!(
        doc("- a\n  - b"),
        "list(ul item(paragraph(tight \"a\") list(ul item(paragraph(tight \"b\")))))"
    );
    assert_eq!(
        doc("1. a\n   ```\n   x\n   ```"),
        "list(ol@1 item(paragraph(tight \"a\") codeBlock[]\"x\\n\"))"
    );
}

#[test]
fn task_lists_mark_items_checked_or_unchecked() {
    assert_eq!(
        doc("- [x] done\n- [ ] todo"),
        "list(ul item(checked paragraph(tight \"done\")) item(unchecked paragraph(tight \"todo\")))"
    );
}

#[test]
fn links_images_and_autolinks() {
    assert_eq!(doc("[a](https://x.y \"t\")"), "paragraph(link(->https://x.y \"a\"))");
    assert_eq!(doc("<https://x.y>"), "paragraph(link(->https://x.y \"https://x.y\"))");
    assert_eq!(doc("<a@x.io>"), "paragraph(link(->mailto:a@x.io \"a@x.io\"))");
    assert_eq!(doc("[a][r]\n\n[r]: https://x.y"), "paragraph(link(->https://x.y \"a\"))");
    assert_eq!(doc("![alt](p.png)"), "paragraph(image(\"alt\"))");
    assert_eq!(doc("[**b**](u)"), "paragraph(link(->u strong(\"b\")))");
}

#[test]
fn bare_addresses_become_links_without_their_trailing_punctuation() {
    assert_eq!(
        doc("see https://x.y/a, ok"),
        "paragraph(\"see \" link(->https://x.y/a \"https://x.y/a\") \", ok\")"
    );
    assert_eq!(
        doc("www.example.com."),
        "paragraph(link(->http://www.example.com \"www.example.com\") \".\")"
    );
    assert_eq!(
        doc("(https://x.y/a_(b))"),
        "paragraph(\"(\" link(->https://x.y/a_(b) \"https://x.y/a_(b)\") \")\")"
    );
    assert_eq!(doc("a.b and http://intranet"), "paragraph(\"a.b and http://intranet\")");
    assert_eq!(doc("`https://x.y`"), "paragraph(code\"https://x.y\")");
    assert_eq!(doc("[https://x.y](u)"), "paragraph(link(->u \"https://x.y\"))");
}

#[test]
fn tables_carry_alignment_and_a_header_row() {
    let table = parse("| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |");
    assert_eq!(table.len(), 1);
    assert_eq!(table[0].kind, Kind::Table);
    assert_eq!(table[0].info, "left,center,right");
    assert_eq!(
        show(&table[0]),
        "table(align:left,center,right tableRow(head tableCell(\"a\") tableCell(\"b\") tableCell(\"c\")) \
         tableRow(tableCell(\"1\") tableCell(\"2\") tableCell(\"3\")))"
    );
}

#[test]
fn raw_html_is_text_never_markup() {
    assert_eq!(doc("a <b>x</b> c"), "paragraph(\"a <b>x</b> c\")");
    assert_eq!(doc("<div>\nhi\n</div>"), "codeBlock[html]\"<div>\\nhi\\n</div>\"");
}

#[test]
fn top_level_offsets_are_utf16_units_of_the_source() {
    let source = "\u{1f600} a\n\nsecond";
    let blocks = parse(source);
    assert_eq!(blocks.len(), 2);
    let units: Vec<u16> = source.encode_utf16().collect();
    let slice = |node: &Node| String::from_utf16(&units[node.start..node.end]).unwrap();
    assert_eq!(slice(&blocks[0]).trim_end(), "\u{1f600} a");
    assert_eq!(slice(&blocks[1]), "second");
    assert_eq!(blocks[0].start, 0);
    // The emoji is two UTF-16 units and four UTF-8 bytes: offsets count units, not bytes.
    assert_eq!(blocks[1].start, "\u{1f600} a\n\n".encode_utf16().count());
}

#[test]
fn parsing_the_tail_from_the_last_block_start_matches_parsing_the_whole() {
    let source = "# t\n\npara one\n\n- a\n- b\n\n```rs\nlet x = 1;";
    let whole = parse(source);
    let last = whole.last().expect("blocks");
    let units: Vec<u16> = source.encode_utf16().collect();
    let tail = String::from_utf16(&units[last.start..]).unwrap();
    let again = parse(&tail);
    assert_eq!(again.len(), 1);
    assert_eq!(show(&again[0]), show(last));
}

#[test]
fn empty_and_blank_sources_have_no_blocks() {
    assert_eq!(parse("").len(), 0);
    assert_eq!(parse("\n\n  \n").len(), 0);
}

fn depth(node: &Node) -> usize {
    1 + node.children.iter().map(depth).max().unwrap_or(0)
}

fn words(node: &Node, out: &mut String) {
    out.push_str(&node.text);
    if node.kind != Kind::Text {
        out.push(' ');
    }
    for child in &node.children {
        words(child, out);
    }
}

#[test]
fn nesting_past_the_limit_keeps_all_text_in_order() {
    let lines: Vec<String> =
        (0..100).map(|at| format!("{}- [x] w{at}\n", "  ".repeat(at))).collect();
    let list = lines.concat();
    let sources = [
        (format!("{} w0\n\nw1", ">".repeat(1000)), vec!["w0".to_owned(), "w1".to_owned()]),
        (list, (0..100).map(|at| format!("w{at}")).collect()),
        (format!("{}w0{}", "*a ".repeat(1000), " c*".repeat(1000)), vec!["w0".to_owned()]),
    ];
    for (source, expected) in sources {
        let blocks = parse(&source);
        assert!(blocks.iter().all(|block| depth(block) <= 70), "{}", &source[..20]);
        let mut text = String::new();
        for block in &blocks {
            words(block, &mut text);
        }
        let found: Vec<&str> = text.split_whitespace().filter(|w| w.starts_with('w')).collect();
        assert_eq!(found, expected);
    }
}

#[test]
fn a_link_past_the_nesting_limit_does_not_swallow_later_addresses() {
    let source =
        format!("> {}[deep](https://deep.example)\n\nhttps://example.com", "- ".repeat(32));
    let last = parse(&source).pop().expect("a paragraph after the quote");
    assert_eq!(last.children.first().map(|node| node.kind), Some(Kind::Link));
}

#[test]
fn footnotes_stand_where_they_are_defined_and_references_name_them() {
    assert_eq!(
        doc("[^b]: second\n\none[^a] https://a.io[^B] x[^c]\n\n[^a]: first"),
        "footnote(b paragraph(\"second\")) \
         paragraph(\"one\" mark(a) \" \" link(->https://a.io \"https://a.io\") mark(B) \" x[^c]\") \
         footnote(a paragraph(\"first\"))"
    );
}

#[test]
fn bare_addresses_are_links_where_commonmark_alone_reads_text() {
    assert_eq!(
        doc("go < https://a.io > there"),
        "paragraph(\"go < \" link(->https://a.io \"https://a.io\") \" > there\")"
    );
    assert_eq!(doc("https://a.io"), "paragraph(link(->https://a.io \"https://a.io\"))");
    assert_eq!(doc("me@a.io"), "paragraph(link(->mailto:me@a.io \"me@a.io\"))");
}

#[test]
fn the_extensions_differ_from_github_in_four_places() {
    // GitHub ends the address before a tail that looks like an entity.
    assert_eq!(
        doc("www.a.io/b?c&d;"),
        "paragraph(link(->http://www.a.io/b?c&d; \"www.a.io/b?c&d;\"))"
    );
    // GitHub links an email address whose domain ends in one letter.
    assert_eq!(doc("me@a.b"), "paragraph(\"me@a.b\")");
    // GitHub links an address right behind a colon.
    assert_eq!(doc("see:https://a.io"), "paragraph(\"see:https://a.io\")");
    // GitHub shows the brackets of a task without text.
    assert_eq!(
        doc("- [ ]\n- [x] b"),
        "list(ul item(unchecked) item(checked paragraph(tight \"b\")))"
    );
}
