use serde_json::{Value, json};
use sytui_terminal::{
    GraphicsContentHash, TerminalCapabilities, TerminalColorDepth, TerminalRouteCapabilities,
    TerminalRouteHop, TerminalRouteStack,
};

const PHYSICAL_MOSH_FIXTURE: &str = include_str!("fixtures/mosh-cell-physical.json");
const OUTPUT_DIGEST: &str = "7daf37f945af720a4ca9da4f0adcca087717aef0ffedeaa23bc9ee7b799862d5";

#[test]
fn physical_mosh_fixture_binds_route_and_cell_transport() {
    let fixture: Value = serde_json::from_str(PHYSICAL_MOSH_FIXTURE).expect("fixture JSON");
    assert_eq!(fixture["schema"], "sytui.mosh-cell-physical.v1");
    assert_eq!(
        fixture["route"],
        json!({
            "terminal": "kitty",
            "terminal_version": "0.48.1",
            "transport": "mosh",
            "client_version": "1.4.0",
            "server_version": "1.4.0",
            "session": "local-loopback-pty",
            "ssh_endpoint": "loopback",
            "ssh_port": 22222,
            "platform": "macos-arm64",
            "pty": "posix",
            "generation": 7,
        })
    );
    assert_eq!(
        fixture["events"],
        json!([
            { "kind": "frame", "content": "sytui pty smoke", "viewport": "80x24" },
            { "kind": "focus", "state": "in" },
            { "kind": "resize", "viewport": "40x12" },
            { "kind": "focus", "state": "out" },
            { "kind": "input", "key": "Enter" },
            { "kind": "cleanup", "outcome": "restored", "transport": "mosh-exited" },
        ])
    );

    let generation = fixture["route"]["generation"].as_u64().expect("route generation");
    let mut physical_capabilities = TerminalCapabilities::supported();
    physical_capabilities.color_depth = TerminalColorDepth::Ansi16;
    let capabilities =
        TerminalRouteCapabilities::from_terminal_for(generation, physical_capabilities);
    let route = TerminalRouteStack::new(
        generation,
        vec![
            TerminalRouteHop::terminal("kitty", capabilities.clone()),
            TerminalRouteHop::mosh(Some(String::from("1.4.0")), capabilities.clone()),
            TerminalRouteHop::local_pty(capabilities),
        ],
    )
    .expect("physical Mosh route");
    assert_eq!(route.hops()[1].version.as_deref(), Some("1.4.0"));
    assert_eq!(
        route.effective_terminal_capabilities().color_depth,
        sytui_terminal::TerminalColorDepth::Ansi16
    );
    assert!(!route.effective_graphics_capabilities().supports_kitty(generation));
    assert!(!route.effective_graphics_capabilities().supports_sixel(generation));

    let output = decode_hex(fixture["output_hex"].as_str().expect("output hex"))
        .expect("valid fixture output hex");
    assert_eq!(output.len(), 924);
    assert_eq!(hex(&GraphicsContentHash::from_bytes(&output).as_bytes()), OUTPUT_DIGEST);
    for marker in [b"\x1b_G".as_slice(), b"\x1bPq".as_slice(), b"\x1b]1337;File=".as_slice()] {
        assert!(!output.windows(marker.len()).any(|window| window == marker));
    }
    assert_contains(&output, b"sytui pty smoke");
    assert_contains(&output, b"[ press enter ]");
    assert_contains(&output, b"focus in");
    assert_contains(&output, b"out");
    assert_contains(&output, b"enter");
    assert_contains(&output, b"40");
    assert_contains(&output, b"12");
    assert_contains(&output, b"mosh is exiting.");
    assert_order(
        &output,
        &[
            b"\x1b[?1049h",
            b"\x1b[2J",
            b"\x1b[?25l",
            b"sytui pty smoke",
            b"\x1b[?1049l",
            b"mosh is exiting.",
        ],
    );
}

fn decode_hex(input: &str) -> Result<Vec<u8>, &'static str> {
    let bytes = input.as_bytes();
    if bytes.len() % 2 != 0 {
        return Err("hex fixture has complete bytes");
    }

    bytes.chunks_exact(2).map(|pair| Ok((nibble(pair[0])? << 4) | nibble(pair[1])?)).collect()
}

fn nibble(byte: u8) -> Result<u8, &'static str> {
    match byte {
        b'0'..=b'9' => Ok(byte - b'0'),
        b'a'..=b'f' => Ok(byte - b'a' + 10),
        b'A'..=b'F' => Ok(byte - b'A' + 10),
        _ => Err("hex fixture contains a non-hex digit"),
    }
}

#[test]
fn hex_decoder_accepts_zero_bytes_and_mixed_case() {
    assert_eq!(decode_hex("00aF"), Ok(vec![0, 0xaf]));
}

#[test]
fn hex_decoder_rejects_malformed_input() {
    assert_eq!(decode_hex("g0"), Err("hex fixture contains a non-hex digit"));
    assert_eq!(decode_hex("0g"), Err("hex fixture contains a non-hex digit"));
    assert_eq!(decode_hex("0"), Err("hex fixture has complete bytes"));
    assert_eq!(decode_hex("é"), Err("hex fixture contains a non-hex digit"));
}

fn hex(bytes: &[u8; 32]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(char::from(DIGITS[usize::from(byte >> 4)]));
        output.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    output
}

fn assert_contains(output: &[u8], needle: &[u8]) {
    assert!(output.windows(needle.len()).any(|window| window == needle));
}

fn assert_order(output: &[u8], needles: &[&[u8]]) {
    let mut offset = 0;
    for needle in needles {
        let relative = output[offset..].windows(needle.len()).position(|window| window == *needle);
        assert!(relative.is_some(), "ordered output control or cell is missing");
        offset += relative.unwrap_or(0) + needle.len();
    }
}
