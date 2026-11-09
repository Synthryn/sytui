use serde_json::{Value, json};
use std::{error::Error, fs, path::Path};
use sytui_engine::style_css::contract::{
    Condition, ContractError, MAX_PACKET_BYTES, ProgramRecord, decode_program_record,
};

fn condition_json(c: &Condition<'_>) -> Value {
    match c {
        Condition::And(children) => {
            json!({"kind":"and", "children":children.iter().map(condition_json).collect::<Vec<_>>()})
        }
        Condition::Or(children) => {
            json!({"kind":"or", "children":children.iter().map(condition_json).collect::<Vec<_>>()})
        }
        Condition::Not(inner) => json!({"kind":"not", "inner":condition_json(inner)}),
        Condition::State(name) => json!({"kind":"state", "name":name}),
        Condition::Attr { namespace, name, op, value } => {
            json!({"kind":"attr", "namespace":namespace, "name":name, "op":op, "value":value})
        }
        Condition::Relation { relation, name, inner } => {
            json!({"kind":"relation", "relation":relation, "name":name, "inner":condition_json(inner)})
        }
        Condition::Media { feature, value } => {
            json!({"kind":"media", "feature":feature, "value":value})
        }
        Condition::Container { name, min_columns, max_columns } => {
            json!({"kind":"container", "name":name, "minColumns":min_columns, "maxColumns":max_columns})
        }
        Condition::Supports { query } => json!({"kind":"supports", "query":query}),
    }
}
fn record_json(r: &ProgramRecord<'_>) -> Value {
    json!({
        "programId":r.program_id, "candidate":r.candidate,
        "declarations":r.declarations.iter().map(|d| json!({"property":d.property,"value":d.value,"important":d.important,"cssLayer":d.css_layer,"specificity":d.specificity,"ruleOrder":d.rule_order})).collect::<Vec<_>>(),
        "conditions":condition_json(&r.conditions),
        "customPropertyDefaults":r.custom_property_defaults.iter().map(|d| json!({"name":d.name,"value":d.value,"inherits":d.inherits})).collect::<Vec<_>>(),
        "source":{"compiler":r.source.compiler,"stylesheet":r.source.stylesheet,"selector":r.source.selector},
    })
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
        let fixture: Value = serde_json::from_slice(&fs::read(path)?)?;
        let programs = fixture["programs"].as_array().ok_or("programs array")?;
        assert!(!programs.is_empty());
        for program in programs {
            let bytes = unhex(program["wireHex"].as_str().ok_or("wireHex")?)?;
            let decoded = decode_program_record(&bytes)?;
            assert_eq!(record_json(&decoded), program["record"]);
            for end in 0..bytes.len() {
                assert_eq!(decode_program_record(&bytes[..end]), Err(ContractError::Truncated));
            }
            let mut trailing = bytes;
            trailing.push(0);
            assert_eq!(decode_program_record(&trailing), Err(ContractError::Trailing));
        }
        count += 1;
    }
    assert_eq!(count, 31);
    Ok(())
}
fn prefix() -> Vec<u8> {
    let mut bytes = b"SYTP\0\0\x01\0".to_vec();
    bytes.extend(1u32.to_le_bytes());
    bytes.extend(0u32.to_le_bytes()); // candidate
    bytes.extend(0u32.to_le_bytes()); // declarations
    bytes
}
#[test]
fn resource_limits_are_checked_before_reading_or_allocating() {
    assert_eq!(decode_program_record(&vec![0; MAX_PACKET_BYTES + 1]), Err(ContractError::Limit));
    let mut text = prefix();
    text[12..16].copy_from_slice(&8193u32.to_le_bytes());
    assert_eq!(decode_program_record(&text), Err(ContractError::Limit));
    let mut declarations = prefix();
    declarations[16..20].copy_from_slice(&257u32.to_le_bytes());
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
    bytes[6] = 1;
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
