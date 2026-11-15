use super::*;

#[test]
fn plain_ssh_physical_evidence_fixture_is_sanitized_and_exactly_framed() {
    let metadata_text = include_str!("../fixtures/plain_ssh_physical.json");
    let stream = include_str!("../fixtures/plain_ssh_physical_stream.hex").trim();
    let metadata: serde_json::Value =
        serde_json::from_str(metadata_text).expect("physical metadata");
    assert!(metadata_text.contains("\"route\": \"ssh\""));
    assert!(metadata_text.contains("\"route_generation\": \"ssh\""));
    assert!(metadata_text.contains("\"terminal\": \"kitty\""));
    assert!(metadata_text.contains("\"terminal_version\": \"0.48.1\""));
    assert!(metadata_text.contains("\"session_generations\": [1, 2]"));
    assert!(metadata_text.contains("\"native_output_bytes\": 17501"));
    assert!(metadata_text.contains("\"bytes_per_write\": 256"));
    assert!(metadata_text.contains("\"delay_ms\": 1"));
    assert!(metadata_text.contains("\"decorative_output_bytes\": 4096"));
    assert!(metadata_text.contains("\"function_output_bytes\": 16384"));
    assert!(metadata_text.contains("\"function_deadline_ms\": 100"));
    assert!(!metadata_text.contains("/tmp"));
    assert!(!metadata_text.contains("user_key"));
    assert!(!metadata_text.contains("GH_") && !metadata_text.contains("TOKEN"));
    let decoded = decode_hex(stream).expect("physical stream hex");
    assert_eq!(decoded.len(), metadata_usize(&metadata, "native_output_bytes"));
    let expected_payload_sha256 = metadata
        .get("payload_sha256")
        .and_then(serde_json::Value::as_str)
        .expect("physical payload digest");
    let counts = parse_physical_capture(
        &decoded,
        metadata_usize(&metadata, "payload_bytes"),
        expected_payload_sha256,
    )
    .expect("physical Kitty capture");
    assert_eq!(counts.direct_frames, metadata_usize(&metadata, "direct_frames"));
    assert_eq!(counts.chunked_frames, metadata_usize(&metadata, "chunked_frames"));
    assert_eq!(counts.placements, metadata_usize(&metadata, "placements"));
    assert_eq!(counts.deletes, metadata_usize(&metadata, "cleanup_commands"));
    assert_eq!(counts.probes, metadata_usize(&metadata, "probes"));
    assert!(ordered_markers(
        &decoded,
        &[
            b"physical-ssh\n",
            b"resized-ssh\n",
            b"probe-fallback\n",
            b"after-probe-reupload\n",
            b"bandwidth-fallback\n",
            b"after-bandwidth-reupload\n",
        ],
    ));
    assert!(!decoded.windows(4).any(|window| window == b"t=f,"));
    assert!(!decoded.windows(4).any(|window| window == b"t=t,"));
    assert!(!decoded.windows(4).any(|window| window == b"t=s,"));
    assert!(!decoded.windows(4).any(|window| window == b"/tmp"));
}

#[test]
fn plain_ssh_physical_capture_rejects_a_valid_base64_mutation() {
    let metadata: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/plain_ssh_physical.json"))
            .expect("physical metadata");
    let original = decode_hex(include_str!("../fixtures/plain_ssh_physical_stream.hex").trim())
        .expect("physical stream hex");
    let commands = parse_kitty_apc_commands(&original).expect("physical Kitty commands");
    let transfer = commands
        .iter()
        .find(|command| command.field(b"a").ok().flatten() == Some(b"t".as_slice()))
        .expect("physical transfer command");
    let mutation_offset = transfer.payload_range.as_ref().expect("physical transfer payload").start;
    let mut mutated = original;
    let replacement = if mutated[mutation_offset] == b'A' { b'B' } else { b'A' };
    assert!(base64_value(replacement).is_some());
    mutated[mutation_offset] = replacement;
    let mutated_commands = parse_kitty_apc_commands(&mutated).expect("mutated Kitty commands");
    let mutated_transfer = mutated_commands
        .iter()
        .find(|command| command.field(b"a").ok().flatten() == Some(b"t".as_slice()))
        .expect("mutated transfer command");
    assert!(decode_base64(&mutated_transfer.payload).is_ok());
    let expected_payload_sha256 = metadata
        .get("payload_sha256")
        .and_then(serde_json::Value::as_str)
        .expect("physical payload digest");
    assert!(
        parse_physical_capture(
            &mutated,
            metadata_usize(&metadata, "payload_bytes"),
            expected_payload_sha256,
        )
        .is_err()
    );
}
