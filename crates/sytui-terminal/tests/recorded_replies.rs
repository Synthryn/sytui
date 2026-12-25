//! Every reply a real terminal was recorded to send goes through the input parser as a reply,
//! never as typed text. The recordings are under `fixtures/terminals/`.

#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::path::Path;

use serde_json::Value;
use sytui_terminal::{InputEvent, InputParser, InputReplyKind};

/// The recordings made with `scripts/termprobe.py`, and whether the terminal answered its
/// one-pixel graphics query with `OK`.
const TERMINALS: &[(&str, bool)] = &[
    ("alacritty-0.13.2", false),
    ("foot-1.16.2", false),
    ("kitty-0.32.2", true),
    ("konsole-23.08.5", true),
    ("mlterm-3.9.3", false),
    ("sakura-3.8.7", false),
    ("screen-4.9.1-in-kitty", false),
    ("screen-4.9.1-in-kitty-passthrough", false),
    ("tmux-3.4-in-kitty", false),
    ("tmux-3.4-in-kitty-passthrough", true),
    ("xfce4-terminal-1.1.3", false),
    ("xterm-390", false),
    ("xterm-390-vt340", false),
];

fn recording(name: &str) -> Vec<u8> {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/terminals").join(name);
    std::fs::read(path).expect("recording")
}

/// The recording writes each byte of a reply as the character of the same number.
fn bytes(reply: &Value) -> Vec<u8> {
    reply.as_str().expect("reply").chars().map(|c| u8::try_from(c).expect("byte")).collect()
}

fn events(replies: &[u8]) -> Vec<InputEvent> {
    let mut parser = InputParser::with_generation(1, "direct".to_owned()).expect("parser");
    let fed = parser.feed(replies, 0);
    assert_eq!(String::from_utf8_lossy(&fed.remainder), "", "bytes the parser left");
    fed.events.into_iter().map(|record| record.event).collect()
}

fn typed(event: &InputEvent) -> bool {
    matches!(event, InputEvent::Text(_) | InputEvent::Key(_) | InputEvent::Paste(_))
}

fn graphics_ok(events: &[InputEvent]) -> bool {
    events.iter().any(|event| {
        matches!(event, InputEvent::Reply { kind: InputReplyKind::Apc, payload, .. } if payload == "OK")
    })
}

#[test]
fn recorded_replies_are_never_typed_text() {
    for &(terminal, graphics) in TERMINALS {
        let recorded: Value =
            serde_json::from_slice(&recording(&format!("{terminal}.json"))).expect("json");
        let mut answered_graphics = false;
        for query in recorded["queries"].as_array().expect("queries") {
            let name = query["name"].as_str().expect("name");
            let mut reply = bytes(&query["reply"]);
            reply.extend(bytes(&query["late_reply"]));
            let events = events(&reply);
            assert!(!events.iter().any(typed), "{terminal}, {name}: {events:?}");
            if name == "Kitty graphics a=q direct RGB 1x1" {
                answered_graphics = graphics_ok(&events);
            }
        }
        assert_eq!(answered_graphics, graphics, "{terminal}");
    }
}

#[test]
fn recorded_ghostty_and_vs_code_replies_are_never_typed_text() {
    for (terminal, graphics) in
        [("ghostty", true), ("vscodium-default", false), ("vscodium-images", true)]
    {
        let recorded: Value =
            serde_json::from_slice(&recording(&format!("probe-{terminal}.json"))).expect("json");
        let mut answered_graphics = false;
        for (name, query) in recorded.as_object().expect("queries") {
            if name == "_meta" {
                continue;
            }
            let events = events(&bytes(&query["reply"]));
            assert!(!events.iter().any(typed), "{terminal}, {name}: {events:?}");
            if name == "kitty_gfx_rgb24" {
                answered_graphics = graphics_ok(&events);
            }
        }
        assert_eq!(answered_graphics, graphics, "{terminal}");
    }
}

/// Whole startup exchanges through the Windows console, as one stream each.
#[test]
fn recorded_windows_streams_are_never_typed_text() {
    for terminal in ["nightly-wsl", "rex-wsl", "rex-wsl-unwatched"] {
        let events = events(&recording(&format!("{terminal}.in")));
        assert!(!events.iter().any(typed), "{terminal}: {events:?}");
        assert!(graphics_ok(&events), "{terminal}");
    }
}
