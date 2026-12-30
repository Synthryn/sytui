//! Property tests for the CSS paths that take text or packets from the JS side: `@supports`
//! queries, filter chains, declaration lowering and compiled program records.

use proptest::prelude::*;
use sytui_engine_css::style_css::{
    apply_chain, chain_text,
    contract::{Condition, Declaration, ProgramRecord, Source, Subject, decode_program_record},
    lower_programs, parse_chain, supports_query,
};

/// Strings built from the tokens the parsers care about, so that nesting, operators and units
/// meet each other; uniformly random text stops at the first byte.
fn css_text() -> impl Strategy<Value = String> {
    let token = prop::sample::select(vec![
        "(",
        ")",
        " and ",
        " or ",
        "not ",
        "and",
        "or",
        ":",
        ";",
        " ",
        "x",
        "color",
        "width",
        "red",
        "calc(",
        "var(--a",
        ",",
        "+",
        "*",
        "/",
        "%",
        "px",
        "rem",
        "0",
        "1",
        "1e999",
        "-",
        "#",
        "\"",
        "\u{e9}",
        "blur(",
        "brightness(",
        "hue-rotate(",
        "deg",
    ]);
    prop::collection::vec(token, 0..24).prop_map(|tokens| tokens.concat())
}

/// Words of a condition joined by single spaces, so that operators repeat and touch.
fn condition_text() -> impl Strategy<Value = String> {
    let word = prop::sample::select(vec!["x", "(color: red)", "and", "or", "not", "(", ")"]);
    prop::collection::vec(word, 0..10).prop_map(|words| words.join(" "))
}

fn lower(record: &ProgramRecord<'_>) {
    let _lowered = lower_programs(&[record], None, false);
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 2048,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    #[test]
    fn supports_queries_never_panic(query in prop_oneof![css_text(), condition_text()]) {
        let _decided = supports_query(&query);
        let _decided = supports_query(&format!("({query})"));
    }

    #[test]
    fn a_parsed_filter_chain_reads_back_the_same(text in css_text()) {
        let chain = parse_chain(&text);
        let _filtered = apply_chain(&chain, [10, 128, 250, 200]);
        prop_assert_eq!(format!("{:?}", parse_chain(&chain_text(&chain))), format!("{chain:?}"));
    }

    #[test]
    fn lowering_never_panics(property in css_text(), value in css_text()) {
        let record = ProgramRecord {
            program_id: 1,
            origin: "class",
            candidate: "property",
            declarations: vec![Declaration {
                property: &property,
                value: &value,
                important: false,
                css_layer: "utilities",
                specificity: [0, 1, 0],
                rule_order: 0,
            }],
            conditions: Condition::And(Vec::new()),
            subject: Subject::Own,
            filter: Condition::And(Vec::new()),
            custom_property_defaults: Vec::new(),
            source: Source { compiler: "tailwindcss@4.3.5", stylesheet: "", selector: "" },
        };
        lower(&record);
    }

    #[test]
    fn program_packets_never_panic(packet in prop::collection::vec(any::<u8>(), 0..512)) {
        if let Ok(record) = decode_program_record(&packet) {
            lower(&record);
        }
    }
}
