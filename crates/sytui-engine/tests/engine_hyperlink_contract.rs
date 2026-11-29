#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A host `href` becomes an OSC 8 hyperlink around the text beneath the node, and only a safe
//! address does.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
use frame_pipeline_common::*;

use sytui_engine::{
    AnsiCapabilities, AnsiEncodeOptions, Engine, FramePipelineOptions, default_unicode_profile,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

fn frame_ansi(href: Option<&str>, osc8: bool) -> String {
    let (root, view, label, after) = (handle(1), handle(2), handle(3), handle(4));
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: view, parent: root },
        Mutation::CreateText { handle: label, parent: view, text: text("docs") },
        Mutation::Append { parent: view, child: label },
        Mutation::CreateText { handle: after, parent: root, text: text("tail") },
        Mutation::Append { parent: root, child: after },
    ];
    if let Some(href) = href {
        operations.push(property(view, "href", PropertyValue::Text(text(href))));
    }
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    lay_out(&mut engine, 12, 2);
    let options = FramePipelineOptions {
        columns: 12,
        profile: default_unicode_profile(),
        ansi: AnsiEncodeOptions {
            capabilities: AnsiCapabilities { osc8, ..AnsiCapabilities::supported() },
            ..AnsiEncodeOptions::default()
        },
        selection: None,
        graphics_pending: false,
    };
    engine.commit_frame_with_options(options).expect("frame").ansi().as_str().to_owned()
}

#[test]
fn href_wraps_the_text_beneath_the_node() {
    let output = frame_ansi(Some("https://a.test/x"), true);
    assert!(output.contains("\x1b]8;;https://a.test/x\x1b\\docs\x1b]8;;\x1b\\"), "{output:?}");
    assert!(output.contains("\x1b]8;;\x1b\\\x1b[2;1Htail"), "{output:?}");
}

#[test]
fn unsafe_addresses_and_a_disabled_capability_write_no_link() {
    for output in [
        frame_ansi(Some("javascript:alert(1)"), true),
        frame_ansi(Some("https://a.test/\u{1b}[31m"), true),
        frame_ansi(Some("https://a.test/x"), false),
        frame_ansi(None, true),
    ] {
        assert!(!output.contains("\x1b]8"), "{output:?}");
    }
}
