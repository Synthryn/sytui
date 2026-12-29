//! The TypeScript fixture test proves each JSON record matches its wire bytes; re-encoding the
//! native decode from the spec layout proves that decode is lossless.
use std::{error::Error, fs, path::Path};
use sytui_engine::style_css::contract::{
    Condition, ContractError, MAX_PACKET_BYTES, ProgramRecord, Source, Subject,
    decode_program_record,
};

fn put_u32(out: &mut Vec<u8>, value: u32) {
    out.extend(value.to_le_bytes());
}
fn put_text(out: &mut Vec<u8>, text: &str) {
    put_u32(out, u32::try_from(text.len()).unwrap_or(u32::MAX));
    out.extend(text.as_bytes());
}
fn put_count(out: &mut Vec<u8>, count: usize) {
    put_u32(out, u32::try_from(count).unwrap_or(u32::MAX));
}
fn encode_condition(out: &mut Vec<u8>, condition: &Condition<'_>) {
    match condition {
        Condition::And(children) | Condition::Or(children) => {
            out.push(u8::from(matches!(condition, Condition::Or(_))));
            put_count(out, children.len());
            for child in children {
                encode_condition(out, child);
            }
        }
        Condition::Not(inner) => {
            out.push(2);
            encode_condition(out, inner);
        }
        Condition::State(name) => {
            out.push(3);
            put_text(out, name);
        }
        Condition::Attr { namespace, name, op, value } => {
            out.push(4);
            for text in [namespace, name, op, value] {
                put_text(out, text);
            }
        }
        Condition::Relation { relation, name, inner } => {
            out.push(5);
            put_text(out, relation);
            put_text(out, name);
            encode_condition(out, inner);
        }
        Condition::Media { feature, value } => {
            out.push(6);
            put_text(out, feature);
            put_u32(out, *value);
        }
        Condition::Container { name, min_columns, max_columns } => {
            out.push(7);
            put_text(out, name);
            put_u32(out, *min_columns);
            put_u32(out, *max_columns);
        }
        Condition::Supports { query } => {
            out.push(8);
            put_text(out, query);
        }
    }
}
fn encode_record(record: &ProgramRecord<'_>) -> Vec<u8> {
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    put_u32(&mut out, record.program_id);
    put_text(&mut out, record.origin);
    put_text(&mut out, record.candidate);
    put_count(&mut out, record.declarations.len());
    for declaration in &record.declarations {
        put_text(&mut out, declaration.property);
        put_text(&mut out, declaration.value);
        out.push(u8::from(declaration.important));
        put_text(&mut out, declaration.css_layer);
        for part in declaration.specificity {
            put_u32(&mut out, part);
        }
        put_u32(&mut out, declaration.rule_order);
    }
    encode_condition(&mut out, &record.conditions);
    put_text(
        &mut out,
        match record.subject {
            Subject::Own => "self",
            Subject::Child => "child",
            Subject::Descendant => "descendant",
        },
    );
    encode_condition(&mut out, &record.filter);
    put_count(&mut out, record.custom_property_defaults.len());
    for default in &record.custom_property_defaults {
        put_text(&mut out, default.name);
        put_text(&mut out, default.value);
        out.push(u8::from(default.inherits));
    }
    put_text(&mut out, record.source.compiler);
    put_text(&mut out, record.source.stylesheet);
    put_text(&mut out, record.source.selector);
    out
}
fn wire_hexes(fixture: &str) -> Vec<&str> {
    fixture.split("\"wireHex\"").skip(1).filter_map(|rest| rest.split('"').nth(1)).collect()
}
fn unhex(text: &str) -> std::result::Result<Vec<u8>, Box<dyn Error>> {
    Ok((0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16))
        .collect::<std::result::Result<Vec<_>, _>>()?)
}
#[test]
fn every_official_fixture_round_trips_through_native_decode()
-> std::result::Result<(), Box<dyn Error>> {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/sytui/test/fixtures/tailwind-records");
    let mut count = 0;
    for path in fs::read_dir(directory)? {
        let path = path?.path();
        if path.extension().is_none_or(|ext| ext != "json") {
            continue;
        }
        let fixture = fs::read_to_string(&path)?;
        let hexes = wire_hexes(&fixture);
        assert!(!hexes.is_empty(), "{} has no wire packets", path.display());
        for hex in hexes {
            let bytes = unhex(hex)?;
            let decoded = decode_program_record(&bytes)?;
            assert!(fixture.contains(&format!("\"programId\": {}", decoded.program_id)));
            assert_eq!(encode_record(&decoded), bytes);
            for end in 0..bytes.len() {
                assert_eq!(decode_program_record(&bytes[..end]), Err(ContractError::Truncated));
            }
            let mut trailing = bytes;
            trailing.push(0);
            assert_eq!(decode_program_record(&trailing), Err(ContractError::Trailing));
        }
        count += 1;
    }
    assert_eq!(count, 41);
    Ok(())
}
fn prefix() -> Vec<u8> {
    let mut bytes = b"SYTP\0\0\x04\0".to_vec();
    bytes.extend(1u32.to_le_bytes());
    put_text(&mut bytes, "class");
    bytes.extend(0u32.to_le_bytes()); // candidate
    bytes.extend(0u32.to_le_bytes()); // declarations
    bytes
}
#[test]
fn resource_limits_are_checked_before_reading_or_allocating() {
    assert_eq!(decode_program_record(&vec![0; MAX_PACKET_BYTES + 1]), Err(ContractError::Limit));
    let mut text = prefix();
    text[21..25].copy_from_slice(&8193u32.to_le_bytes());
    assert_eq!(decode_program_record(&text), Err(ContractError::Limit));
    let mut declarations = prefix();
    declarations[25..29].copy_from_slice(&257u32.to_le_bytes());
    assert_eq!(decode_program_record(&declarations), Err(ContractError::Limit));
    let mut children = prefix();
    children.push(0);
    children.extend(33u32.to_le_bytes());
    assert_eq!(decode_program_record(&children), Err(ContractError::Limit));
    let mut deep = prefix();
    deep.extend([2; 16]);
    assert_eq!(decode_program_record(&deep), Err(ContractError::Limit));
    let mut defaults = prefix();
    defaults.push(0);
    defaults.extend(0u32.to_le_bytes());
    put_text(&mut defaults, "self");
    defaults.push(0);
    defaults.extend(0u32.to_le_bytes());
    defaults.extend(257u32.to_le_bytes());
    assert_eq!(decode_program_record(&defaults), Err(ContractError::Limit));
    let mut nodes = prefix();
    nodes.push(0);
    nodes.extend(32u32.to_le_bytes());
    for _ in 0..32 {
        nodes.push(0);
        nodes.extend(4u32.to_le_bytes());
        for _ in 0..4 {
            nodes.push(0);
            nodes.extend(0u32.to_le_bytes());
        }
    }
    assert_eq!(decode_program_record(&nodes), Err(ContractError::Limit));
}
#[test]
fn incompatible_and_invalid_values_have_stable_errors() {
    let mut bytes = prefix();
    bytes[6] = 2;
    assert_eq!(
        decode_program_record(&bytes).map_err(ContractError::code),
        Err("tailwind_record.revision")
    );
    bytes[6] = 4;
    bytes[8..12].copy_from_slice(&0u32.to_le_bytes());
    assert_eq!(
        decode_program_record(&bytes).map_err(ContractError::code),
        Err("tailwind_record.value")
    );
    bytes[8] = 1;
    bytes.push(255);
    assert_eq!(
        decode_program_record(&bytes).map_err(ContractError::code),
        Err("tailwind_record.value")
    );
}

fn subject_packet(subject: &str, filter: &[u8]) -> Vec<u8> {
    let mut bytes = prefix();
    bytes.push(0);
    bytes.extend(0u32.to_le_bytes());
    put_text(&mut bytes, subject);
    bytes.extend(filter);
    bytes.extend(0u32.to_le_bytes()); // defaults
    put_text(&mut bytes, "tailwindcss@4.3.5");
    put_text(&mut bytes, "");
    put_text(&mut bytes, "");
    bytes
}
#[test]
fn subject_and_filter_are_validated() -> std::result::Result<(), Box<dyn Error>> {
    let empty = [0, 0, 0, 0, 0];
    let packet = subject_packet("child", &[3, 4, 0, 0, 0, b'l', b'a', b's', b't']);
    let child = decode_program_record(&packet)?;
    assert_eq!(child.subject, Subject::Child);
    assert_eq!(child.filter, Condition::State("last"));
    assert_eq!(
        decode_program_record(&subject_packet("descendant", &empty))?.subject,
        Subject::Descendant
    );
    assert_eq!(decode_program_record(&subject_packet("self", &empty))?.subject, Subject::Own);
    assert_eq!(
        decode_program_record(&subject_packet("sibling", &empty)),
        Err(ContractError::Value)
    );
    assert_eq!(
        decode_program_record(&subject_packet("self", &[3, 4, 0, 0, 0, b'l', b'a', b's', b't'])),
        Err(ContractError::Value)
    );
    let mut relation = vec![5];
    for text in ["ancestor", ""] {
        put_text(&mut relation, text);
    }
    relation.extend([3, 5, 0, 0, 0, b'f', b'o', b'c', b'u', b's']);
    let packet = subject_packet("child", &relation);
    let record = decode_program_record(&packet)?;
    assert!(matches!(record.filter, Condition::Relation { relation: "ancestor", .. }));
    Ok(())
}

#[test]
fn every_state_the_compiler_sends_is_decoded_and_malformed_ones_are_not() {
    let packet = |state: &'static str| {
        encode_record(&ProgramRecord {
            program_id: 1,
            origin: "class",
            candidate: "x",
            declarations: Vec::new(),
            conditions: Condition::State(state),
            subject: Subject::Own,
            filter: Condition::And(Vec::new()),
            custom_property_defaults: Vec::new(),
            source: Source { compiler: "tailwindcss@4.3.5", stylesheet: "s", selector: ".x" },
        })
    };
    let states = "hover focus focus-visible focus-within active disabled selected checked expanded \
                  visited required invalid valid optional user-invalid user-valid empty first last \
                  odd even nth(0,3) nth(2,1) nth-last(0,2) nth-last(-999999,999999)";
    for state in states.split_whitespace() {
        assert_eq!(
            decode_program_record(&packet(state)).map(|record| record.conditions),
            Ok(Condition::State(state)),
        );
    }
    for state in ["nth(1)", "nth(1234567,0)", "nth(1,+2)", "nth(,2)", "nth-of-type(1,0)", "open"] {
        assert_eq!(decode_program_record(&packet(state)), Err(ContractError::Value), "{state}");
    }
}
