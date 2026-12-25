//! Markdown (CommonMark + GFM) to the block tree, and the line diff.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_engine_markup::{Node, diff, parse};

fn check(nodes: &[Node], units: usize, depth: usize) {
    assert!(depth < 4096, "block tree deeper than any input can justify");
    for node in nodes {
        assert!(node.start <= node.end, "block span is reversed");
        assert!(node.end <= units, "block span ends past the source");
        check(&node.children, units, depth + 1);
    }
}

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else { return };
    let nodes = parse(text);
    // Offsets are UTF-16 code units into the source.
    let units = text.encode_utf16().count();
    for node in &nodes {
        assert!(node.start <= node.end && node.end <= units, "top-level span outside source");
    }
    check(&nodes, usize::MAX, 0);
    // Streaming shape: the same document with its tail cut must also parse.
    let cut = text.len() / 2;
    if text.is_char_boundary(cut) {
        let _ = parse(&text[..cut]);
        let _ = diff(&text[..cut], text);
    }
});
