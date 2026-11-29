//! A fake Kitty terminal answers the temporary-file query the way a real one does:
//! it reads the named file, deletes it and replies OK, or refuses with an error.
#![cfg(feature = "fake-io")]
#![expect(
    clippy::expect_used,
    reason = "Fixture setup over fixed probe contracts fails the calling test directly."
)]

use sytui_terminal::testing::FakeTerminalPeer;
use sytui_terminal::{
    AsyncProbeCoordinator, CapabilityEvidence, KittyStaticProbe, ProbeGeneration, ProbeLimits,
    TerminalIo, TransferCapabilities, TransferMedia, TransferRoute, TransferRouteEvidence,
};

#[derive(Clone, Copy)]
enum Terminal {
    /// Reads the file, deletes it and answers OK.
    Consumes,
    /// Rejects `t=t` without touching the file.
    Refuses,
    /// Never answers `t=t`.
    Silent,
}

fn base64_decode(input: &str) -> Vec<u8> {
    let value = |byte: u8| {
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
            .iter()
            .position(|candidate| *candidate == byte)
    };
    let mut output = Vec::new();
    let mut accumulator = 0_u32;
    let mut bits = 0;
    for byte in input.bytes().filter(|byte| *byte != b'=') {
        accumulator =
            (accumulator << 6) | u32::try_from(value(byte).expect("base64")).expect("six bits");
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push(u8::try_from((accumulator >> bits) & 0xff).expect("byte"));
        }
    }
    output
}

/// The reply bytes a fake terminal sends for one query, or `None` for silence.
fn respond(terminal: Terminal, image: u32, query: &str) -> Option<String> {
    let reply =
        |placement: u32, payload: &str| format!("\x1b_Gi={image},p={placement};{payload}\x1b\\");
    // Real Kitty and Ghostty answer a query under the image id alone, with no placement id.
    let query_reply = |payload: &str| format!("\x1b_Gi={image};{payload}\x1b\\");
    if query.contains("t=t") {
        let encoded = query.split_once(';')?.1.split('\x1b').next()?;
        let path = String::from_utf8(base64_decode(encoded)).expect("utf-8 path");
        return match terminal {
            Terminal::Consumes => {
                // Kitty accepts only temporary paths carrying its marker, reads the
                // declared s*v*4 bytes, and deletes the file.
                assert!(path.contains("tty-graphics-protocol"), "{path}");
                assert!(std::path::Path::new(&path).starts_with(std::env::temp_dir()), "{path}");
                assert_eq!(std::fs::read(&path).expect("file must exist when queried").len(), 4);
                std::fs::remove_file(&path).expect("terminal deletes after reading");
                Some(query_reply("OK"))
            }
            Terminal::Refuses => Some(query_reply("EINVAL:unsupported transmission medium")),
            Terminal::Silent => None,
        };
    }
    if query.contains("a=T") {
        return Some(reply(2, "OK"));
    }
    if query.contains("a=f") {
        // A frame edit echoes the edited frame number, not a placement.
        return Some(format!("\x1b_Gi={image},r=1;OK\x1b\\"));
    }
    Some(reply(3, "ENOENT:image not found"))
}

/// Run every stage against the fake terminal; returns the probe and the queries sent.
fn run(terminal: Terminal) -> (KittyStaticProbe, Vec<String>) {
    let mut peer = FakeTerminalPeer::default();
    let mut coordinator = AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator");
    let mut probe =
        KittyStaticProbe::new(ProbeGeneration::default()).expect("probe").with_temp_file();
    let image = probe.image_id().get();
    let mut queries = Vec::new();
    let mut now = 0;
    while let Some(request) = probe.next_request().expect("stage") {
        let start = coordinator.start(request.spec, &request.query, now).expect("admit");
        probe.bind(&start).expect("bind");
        peer.write(&request.query).expect("write query");
        let query = String::from_utf8(request.query).expect("ascii query");
        if let Some(reply) = respond(terminal, image, &query) {
            peer.schedule_bytes(reply.into_bytes(), 0, 0).expect("schedule reply");
            for record in peer.poll_events() {
                for event in coordinator.receive(record, now + 1).expect("dispatch") {
                    probe.apply_event(&event);
                }
            }
        } else {
            now += 5_001;
            for event in coordinator.poll(now).expect("deadline") {
                probe.apply_event(&event);
            }
        }
        queries.push(query);
        now += 10;
    }
    (probe, queries)
}

fn local_transfer(probe: &KittyStaticProbe, route: TransferRoute) -> TransferCapabilities {
    let evidence = probe.temp_file();
    TransferCapabilities::from_observations(TransferRouteEvidence::new(route, evidence), &[])
        .with_temp_file(evidence)
}

#[test]
fn ok_reply_proves_temp_file_only_on_a_local_route() {
    let (probe, queries) = run(Terminal::Consumes);
    assert_eq!(queries.len(), 4, "display, frame edit, cleanup, temp file: {queries:?}");
    assert!(queries[3].starts_with("\x1b_Ga=q,f=32,t=t,"), "{}", queries[3]);
    assert_eq!(probe.temp_file().state, CapabilityEvidence::Supported);
    assert!(probe.is_complete());
    assert!(local_transfer(&probe, TransferRoute::Local).supports(TransferMedia::TemporaryFile));
    // The same proof never enables the medium over SSH or a multiplexer.
    for route in [TransferRoute::Ssh, TransferRoute::Multiplexer] {
        assert!(!local_transfer(&probe, route).supports(TransferMedia::TemporaryFile), "{route:?}");
    }
}

#[test]
fn error_or_silent_replies_fall_back_and_leave_no_file_behind() {
    for (terminal, expected) in [
        (Terminal::Refuses, CapabilityEvidence::Unsupported),
        (Terminal::Silent, CapabilityEvidence::Unknown),
    ] {
        let (probe, queries) = run(terminal);
        assert_eq!(probe.temp_file().state, expected);
        assert!(probe.is_complete(), "the in-band static proof is unaffected");
        assert!(
            !local_transfer(&probe, TransferRoute::Local).supports(TransferMedia::TemporaryFile)
        );
        let encoded =
            queries[3].split_once(';').expect("payload").1.split('\x1b').next().expect("path");
        let path = String::from_utf8(base64_decode(encoded)).expect("path");
        assert!(
            !std::path::Path::new(&path).exists(),
            "the producer must delete a file the terminal never consumed"
        );
    }
}
