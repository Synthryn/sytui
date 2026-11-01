use sytui_protocol::{
    StyleAuthoringErrorKind as Kind, StyleAuthoringKind, StyleAuthoringValue,
    decode_style_authoring,
};

type TestResult<T, E = Box<dyn std::error::Error>> = Result<T, E>;
type Vector = (String, Vec<u8>);
fn vectors() -> TestResult<Vec<Vector>> {
    let values: serde_json::Value =
        serde_json::from_str(include_str!("../../../spec/sytui/style-authoring-vectors.json"))?;
    values
        .as_array()
        .ok_or("vectors")?
        .iter()
        .map(|entry| {
            let kind = entry["kind"].as_str().ok_or("kind")?.to_owned();
            let hex = entry["hex"].as_str().ok_or("hex")?;
            let bytes = (0..hex.len())
                .step_by(2)
                .map(|index| {
                    Ok(u8::from_str_radix(hex.get(index..index + 2).ok_or("hex pair")?, 16)?)
                })
                .collect::<TestResult<Vec<_>>>()?;
            Ok((kind, bytes))
        })
        .collect()
}
fn text(value: &str) -> TestResult<Vec<u8>> {
    let mut bytes = u32::try_from(value.len())?.to_le_bytes().to_vec();
    bytes.extend(value.as_bytes());
    Ok(bytes)
}
fn string(value: &str) -> TestResult<Vec<u8>> {
    let mut bytes = vec![4];
    bytes.extend(text(value)?);
    Ok(bytes)
}
fn frame(tag: u8, values: &[Vec<u8>]) -> TestResult<Vec<u8>> {
    let payload: Vec<u8> = values.iter().flatten().copied().collect();
    let mut bytes = vec![tag];
    bytes.extend(u32::try_from(payload.len())?.to_le_bytes());
    bytes.extend(u32::try_from(values.len())?.to_le_bytes());
    bytes.extend(payload);
    Ok(bytes)
}
fn record(entries: &[(&str, Vec<u8>)]) -> TestResult<Vec<u8>> {
    let entries = entries
        .iter()
        .map(|(key, value)| {
            let mut bytes = text(key)?;
            bytes.extend(value);
            Ok(bytes)
        })
        .collect::<TestResult<Vec<_>>>()?;
    frame(6, &entries)
}
fn packet(header: &[u8], root: &[u8]) -> Vec<u8> {
    let mut bytes = header.to_vec();
    bytes.push(1);
    bytes.extend(root);
    bytes
}
fn numeric(value: f64) -> Vec<u8> {
    let mut bytes = vec![3];
    bytes.extend(value.to_le_bytes());
    bytes
}

#[test]
fn independent_packets_retain_raw_channels_and_utf16_key_order() {
    let cases = vectors().expect("fixtures");
    assert_eq!(cases.len(), 3);
    let empty = decode_style_authoring(&cases[0].1).expect("empty node");
    assert_eq!(empty.kind(), StyleAuthoringKind::Node);
    assert_eq!(empty.value_count(), 1);
    assert_eq!(empty.root().count(), 0);
    let node = decode_style_authoring(&cases[1].1).expect("node");
    let fields = node.root().collect::<Result<Vec<_>, _>>().expect("fields");
    assert_eq!(
        fields.iter().map(|entry| entry.key).collect::<Vec<_>>(),
        ["classUtilities", "componentVariant", "conditions", "recipe", "style", "utilities"]
    );
    assert!(matches!(&fields[0].value, StyleAuthoringValue::Text("w-8")));
    let StyleAuthoringValue::List(conditions) = &fields[2].value else { panic!("conditions") };
    let values = conditions.clone().collect::<Result<Vec<_>, _>>().expect("conditions");
    assert!(matches!(&values[0], StyleAuthoringValue::Text("active")));
    assert!(matches!(&values[1], StyleAuthoringValue::Text("wide")));
    let theme = decode_style_authoring(&cases[2].1).expect("theme");
    assert_eq!(theme.kind(), StyleAuthoringKind::Theme);
    let fields = theme.root().collect::<Result<Vec<_>, _>>().expect("theme fields");
    let recipes = fields.iter().find(|field| field.key == "recipes").expect("recipes");
    let StyleAuthoringValue::Record(recipes) = &recipes.value else { panic!("recipe record") };
    let names = recipes
        .clone()
        .map(|entry| entry.map(|entry| entry.key))
        .collect::<Result<Vec<_>, _>>()
        .expect("names");
    assert_eq!(names, ["panel", "\u{10000}", "\u{e000}"]);
}

#[test]
fn truncations_and_incompatible_headers_refuse() {
    let cases = vectors().expect("fixtures");
    for (_, bytes) in &cases {
        for end in 0..bytes.len() {
            assert!(decode_style_authoring(&bytes[..end]).is_err(), "accepted prefix {end}");
        }
    }
    for (offset, byte, expected) in [
        (0, 0, Kind::Magic),
        (6, 2, Kind::Revision),
        (8, 0, Kind::Digest),
        (40, 3, Kind::Tag),
        (41, 255, Kind::Tag),
    ] {
        let mut bytes = cases[0].1.clone();
        bytes[offset] = byte;
        assert_eq!(decode_style_authoring(&bytes).expect_err("bad header").kind, expected);
    }
    let mut bytes = cases[0].1.clone();
    bytes.push(0);
    assert_eq!(decode_style_authoring(&bytes).expect_err("trailing").kind, Kind::Trailing);
    let mut bytes = cases[0].1.clone();
    bytes[40] = 2;
    assert_eq!(
        decode_style_authoring(&bytes).expect_err("missing theme fields").kind,
        Kind::RootField
    );
}

#[test]
fn invalid_later_entries_and_noncanonical_keys_never_escape_validation() {
    let cases = vectors().expect("fixtures");
    let header = &cases[0].1[..40];
    let root = record(&[("classUtilities", string("w-8").expect("text")), ("style", vec![255])])
        .expect("record");
    assert_eq!(
        decode_style_authoring(&packet(header, &root)).expect_err("invalid second entry").kind,
        Kind::Tag
    );
    let roots = [
        record(&[
            ("recipe", string("one").expect("text")),
            ("recipe", string("two").expect("text")),
        ])
        .expect("duplicate record"),
        record(&[
            ("style", record(&[]).expect("record")),
            ("recipe", string("panel").expect("text")),
        ])
        .expect("unordered record"),
    ];
    for root in roots {
        assert_eq!(
            decode_style_authoring(&packet(header, &root)).expect_err("noncanonical keys").kind,
            Kind::Order
        );
    }
    let root = record(&[(
        "style",
        record(&[("\u{e000}", numeric(1.0)), ("\u{10000}", numeric(2.0))]).expect("record"),
    )])
    .expect("record");
    assert_eq!(
        decode_style_authoring(&packet(header, &root)).expect_err("UTF16 order").kind,
        Kind::Order
    );
    let root = record(&[("matches", frame(5, &[]).expect("list"))]).expect("record");
    assert_eq!(
        decode_style_authoring(&packet(header, &root)).expect_err("computed channel").kind,
        Kind::RootField
    );
}

#[test]
fn malformed_text_numbers_and_list_shapes_refuse() {
    let cases = vectors().expect("fixtures");
    let header = &cases[0].1[..40];
    for number in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.0] {
        let root = record(&[(
            "style",
            record(&[("paint", record(&[("opacity", numeric(number))]).expect("paint"))])
                .expect("style"),
        )])
        .expect("root");
        assert_eq!(
            decode_style_authoring(&packet(header, &root)).expect_err("invalid number").kind,
            Kind::Value
        );
    }
    let root = record(&[("recipe", vec![4, 1, 0, 0, 0, 255])]).expect("root");
    assert_eq!(
        decode_style_authoring(&packet(header, &root)).expect_err("invalid UTF8").kind,
        Kind::Utf8
    );
    let root = record(&[("conditions", frame(5, &[vec![2]]).expect("list"))]).expect("root");
    assert_eq!(
        decode_style_authoring(&packet(header, &root)).expect_err("nontext condition").kind,
        Kind::RootField
    );
    let mut bytes = cases[1].1.clone();
    bytes[46..50].copy_from_slice(&0_u32.to_le_bytes());
    assert_eq!(decode_style_authoring(&bytes).expect_err("unclaimed payload").kind, Kind::Trailing);
    let mut bytes = cases[0].1.clone();
    bytes[46..50].copy_from_slice(&8193_u32.to_le_bytes());
    assert_eq!(decode_style_authoring(&bytes).expect_err("entry limit").kind, Kind::Limit);
    assert_eq!(
        decode_style_authoring(&vec![0; 262_145]).expect_err("packet limit").kind,
        Kind::Limit
    );
}

#[test]
fn aggregate_values_and_mixed_container_depth_are_bounded() {
    let cases = vectors().expect("fixtures");
    let header = &cases[0].1[..40];
    for (extra, accepted) in [(0, true), (1, false)] {
        let conditions = frame(5, &vec![string("a").expect("text"); 4094]).expect("conditions");
        let data = frame(5, &vec![vec![1]; 4094 + extra]).expect("data");
        let root = record(&[
            ("conditions", conditions),
            ("style", record(&[("data", data)]).expect("style")),
        ])
        .expect("root");
        let bytes = packet(header, &root);
        let result = decode_style_authoring(&bytes);
        if accepted {
            assert_eq!(result.expect("exact value boundary").value_count(), 8192);
        } else {
            assert_eq!(result.expect_err("aggregate value limit").kind, Kind::Limit);
        }
    }
    for (depth, accepted) in [(30, true), (31, false)] {
        let mut nested = numeric(0.0);
        for _ in 0..depth {
            nested = frame(5, &[nested]).expect("nested list");
        }
        let root =
            record(&[("style", record(&[("nested", nested)]).expect("style"))]).expect("root");
        let bytes = packet(header, &root);
        let result = decode_style_authoring(&bytes);
        if accepted {
            assert_eq!(result.expect("depth boundary").value_count(), 33);
        } else {
            assert_eq!(result.expect_err("depth limit").kind, Kind::Limit);
        }
    }
}
