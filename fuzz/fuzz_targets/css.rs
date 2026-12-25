//! The style path that takes text: compiled program records, CSS value lowering, `@supports`
//! queries, filter chains and the class-list tokenizer.
//!
//! Byte 0 selects the entry point.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_engine_css::style_css::{
    apply_chain, chain_text,
    contract::{Condition, Declaration, ProgramRecord, Source, Subject, decode_program_record},
    declared_custom_properties, lower_programs, parse_chain, supports_query,
};
use sytui_engine_style::{parse_utility_token, tokenize_utility_list};

fn lower(record: &ProgramRecord<'_>) {
    let programs = [record];
    let _ = declared_custom_properties(&programs);
    let set = lower_programs(&programs, None);
    let _ = format!("{set:?}").len();
    let theme = |name: &str| (name.len() % 2 == 0).then(|| String::from("calc(1px + 2rem)"));
    let _ = lower_programs(&programs, Some(&theme));
}

fuzz_target!(|data: &[u8]| {
    let Some((&mode, rest)) = data.split_first() else { return };
    match mode % 5 {
        // The binary packet the JS side sends for one compiled Tailwind candidate.
        0 => {
            if let Ok(record) = decode_program_record(rest) {
                lower(&record);
            }
        }
        // "property\nvalue\nproperty\nvalue...": declarations of one program.
        1 => {
            let Ok(text) = std::str::from_utf8(rest) else { return };
            let mut lines = text.split('\n');
            let mut declarations = Vec::new();
            while let (Some(property), Some(value)) = (lines.next(), lines.next()) {
                if declarations.len() == 32 {
                    break;
                }
                declarations.push(Declaration {
                    property,
                    value,
                    important: false,
                    css_layer: "utilities",
                    specificity: [0, 1, 0],
                    rule_order: 0,
                });
            }
            let record = ProgramRecord {
                program_id: 1,
                origin: "class",
                candidate: "fuzz",
                declarations,
                conditions: Condition::And(Vec::new()),
                subject: Subject::Own,
                filter: Condition::And(Vec::new()),
                custom_property_defaults: Vec::new(),
                source: Source { compiler: "tailwindcss@4.3.5", stylesheet: "", selector: "" },
            };
            lower(&record);
        }
        2 => {
            if let Ok(text) = std::str::from_utf8(rest) {
                let _ = supports_query(text);
            }
        }
        3 => {
            if let Ok(text) = std::str::from_utf8(rest) {
                let chain = parse_chain(text);
                let _ = apply_chain(&chain, [10, 128, 250, 200]);
                // The retained text of a parsed chain must parse to the same chain.
                let again = parse_chain(&chain_text(&chain));
                assert_eq!(format!("{chain:?}"), format!("{again:?}"));
            }
        }
        // A `className` string.
        _ => {
            if let Ok(text) = std::str::from_utf8(rest) {
                if let Ok(list) = tokenize_utility_list(text) {
                    let _ = format!("{list:?}").len();
                }
                let _ = parse_utility_token(text);
            }
        }
    }
});
