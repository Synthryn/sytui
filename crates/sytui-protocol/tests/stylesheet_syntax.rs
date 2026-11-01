use sytui_protocol::{
    StylesheetSyntaxErrorKind as Kind, SyntaxAtRule, SyntaxNode, SyntaxSpan, SyntaxTokenKind,
    decode_stylesheet_syntax,
};

type Vector = (String, Vec<u8>);
fn vectors() -> Result<Vec<Vector>, Box<dyn std::error::Error>> {
    let values: serde_json::Value =
        serde_json::from_str(include_str!("../../../spec/sytui/stylesheet-syntax-vectors.json"))?;
    values
        .as_array()
        .ok_or("vector array")?
        .iter()
        .map(|value| {
            let source = value["source"].as_str().ok_or("source")?.to_owned();
            let hex = value["hex"].as_str().ok_or("hex")?;
            let bytes = (0..hex.len())
                .step_by(2)
                .map(|index| {
                    Ok(u8::from_str_radix(hex.get(index..index + 2).ok_or("hex pair")?, 16)?)
                })
                .collect::<Result<Vec<_>, Box<dyn std::error::Error>>>()?;
            Ok((source, bytes))
        })
        .collect()
}

#[test]
fn independent_vectors_preserve_trimmed_spans_and_untrimmed_trivia() {
    let cases = vectors().expect("valid fixtures");
    assert_eq!(cases.len(), 4);
    for (source, bytes) in &cases {
        let sheet = decode_stylesheet_syntax(bytes).expect("independent packet");
        assert_eq!(sheet.source(), source);
    }
    let sheet = decode_stylesheet_syntax(&cases[1].1).expect("selectors");
    let SyntaxNode::StyleRule { mut selectors, block, .. } =
        sheet.nodes().next().expect("rule").expect("node")
    else {
        panic!("style rule")
    };
    let first = selectors.next().expect("first").expect("selector");
    assert_eq!(first.span, SyntaxSpan { start: 0, end: 2 });
    let second = selectors.next().expect("second").expect("selector");
    assert_eq!(second.span, SyntaxSpan { start: 4, end: 6 });
    let tokens = second.tokens.collect::<Result<Vec<_>, _>>().expect("tokens");
    assert_eq!(tokens[0].span, SyntaxSpan { start: 3, end: 4 });
    assert_eq!(tokens[3].span, SyntaxSpan { start: 6, end: 7 });
    assert_eq!(block.items.count(), 0);
    assert_eq!(sheet.stats().selectors, 2);
    assert_eq!(sheet.stats().nodes, 2);

    let sheet = decode_stylesheet_syntax(&cases[2].1).expect("media");
    let SyntaxNode::AtRule { kind, prelude_span, tokens, .. } =
        sheet.nodes().next().expect("rule").expect("node")
    else {
        panic!("at rule")
    };
    assert_eq!(kind, SyntaxAtRule::Media);
    assert_eq!(prelude_span, SyntaxSpan { start: 7, end: 13 });
    assert_eq!(tokens.count(), 3);
}

#[test]
fn decoded_prefixes_are_not_stripped_or_reinterpreted() {
    let cases = vectors().expect("valid fixtures");
    let sheet = decode_stylesheet_syntax(&cases[3].1).expect("prefixes");
    let SyntaxNode::StyleRule { mut selectors, mut block, .. } =
        sheet.nodes().next().expect("rule").expect("node")
    else {
        panic!("style rule")
    };
    let hash = selectors
        .next()
        .expect("arm")
        .expect("selector")
        .tokens
        .next()
        .expect("hash")
        .expect("token");
    assert_eq!(hash.kind, SyntaxTokenKind::Hash);
    assert_eq!(hash.text, Some("#card"));
    let SyntaxNode::Declaration { property, value_span, important, mut tokens, .. } =
        block.items.next().expect("declaration").expect("node")
    else {
        panic!("declaration")
    };
    assert_eq!(property, "--x");
    assert_eq!(value_span, SyntaxSpan { start: 13, end: 17 });
    assert!(!important);
    let token = tokens.next().expect("value").expect("token");
    assert_eq!(token.kind, SyntaxTokenKind::AtKeyword);
    assert_eq!(token.text, Some("@foo"));
}

#[test]
fn every_truncated_prefix_refuses_before_exposing_a_view() {
    for (_, bytes) in vectors().expect("valid fixtures") {
        for length in 0..bytes.len() {
            assert!(
                decode_stylesheet_syntax(&bytes[..length]).is_err(),
                "accepted prefix {length}"
            );
        }
    }
}

#[test]
fn incompatible_and_malformed_envelopes_fail_closed() {
    let cases = vectors().expect("valid fixtures");
    for (offset, value, expected) in [
        (0, 0, Kind::Magic),
        (6, 2, Kind::Revision),
        (8, 0, Kind::Digest),
        (44, 255, Kind::Utf8),
        (61, 255, Kind::Tag),
        (62, 255, Kind::Span),
    ] {
        let mut packet = cases[1].1.clone();
        packet[offset] = value;
        assert_eq!(decode_stylesheet_syntax(&packet).expect_err("malformed packet").kind, expected);
    }
    let mut packet = cases[0].1.clone();
    packet.push(0);
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("trailing byte").kind, Kind::Trailing);
    let mut packet = cases[1].1.clone();
    packet[57..61].copy_from_slice(&0_u32.to_le_bytes());
    assert_eq!(
        decode_stylesheet_syntax(&packet).expect_err("unclaimed list payload").kind,
        Kind::Trailing
    );
    let mut packet = cases[0].1.clone();
    packet[40..44].copy_from_slice(&65_537_u32.to_le_bytes());
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("source limit").kind, Kind::Limit);
    let packet = vec![0; 262_145];
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("packet limit").kind, Kind::Limit);
}

fn list_bytes(items: &[Vec<u8>]) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let payload: Vec<u8> = items.iter().flatten().copied().collect();
    let mut bytes = u32::try_from(payload.len())?.to_le_bytes().to_vec();
    bytes.extend_from_slice(&u32::try_from(items.len())?.to_le_bytes());
    bytes.extend(payload);
    Ok(bytes)
}
fn span_bytes(start: u32, end: u32) -> Vec<u8> {
    [start.to_le_bytes(), end.to_le_bytes()].concat()
}
fn nested_packet(depth: u32, header: &[u8]) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let source =
        format!("{}{}", "a{".repeat(usize::try_from(depth)?), "}".repeat(usize::try_from(depth)?));
    let mut items = Vec::new();
    for level in (0..depth).rev() {
        let start = level * 2;
        let end = depth * 3 - level;
        let mut token = vec![3];
        token.extend(span_bytes(start, start + 1));
        token.extend_from_slice(&1_u32.to_le_bytes());
        token.push(b'a');
        let mut arm = span_bytes(start, start + 1);
        arm.extend(list_bytes(&[token])?);
        let mut node = vec![2];
        node.extend(span_bytes(start, end));
        node.extend(list_bytes(&[arm])?);
        node.extend(span_bytes(start + 1, end));
        node.extend(span_bytes(start + 2, end - 1));
        node.extend(list_bytes(&items)?);
        items = vec![node];
    }
    let mut packet = header.to_vec();
    packet.extend_from_slice(&u32::try_from(source.len())?.to_le_bytes());
    packet.extend(source.as_bytes());
    packet.extend(list_bytes(&items)?);
    Ok(packet)
}

#[test]
fn structural_depth_and_boolean_limits_are_enforced() {
    let cases = vectors().expect("fixtures");
    let packet = nested_packet(32, &cases[0].1[..40]).expect("depth fixture");
    let sheet = decode_stylesheet_syntax(&packet).expect("depth boundary");
    assert_eq!(sheet.stats().rules, 32);
    assert_eq!(sheet.stats().nodes, 64);
    let packet = nested_packet(33, &cases[0].1[..40]).expect("depth fixture");
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("excess depth").kind, Kind::Limit);
    let mut packet = cases[2].1.clone();
    packet[131] = 2;
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("block boolean").kind, Kind::Value);
    let mut packet = cases[3].1.clone();
    packet[180] = 2;
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("important boolean").kind, Kind::Value);
    let mut packet = cases[1].1.clone();
    packet[57..61].copy_from_slice(&8193_u32.to_le_bytes());
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("node count").kind, Kind::Limit);
    let mut packet = cases[1].1.clone();
    packet[94] = 255;
    assert_eq!(decode_stylesheet_syntax(&packet).expect_err("unknown token").kind, Kind::Tag);
}
