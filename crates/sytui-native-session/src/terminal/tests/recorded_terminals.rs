//! Fake terminals that answer the way real ones were recorded to answer, with the date of the run.
//!
//! The behaviour is taken from the recordings under
//! `crates/sytui-terminal/tests/fixtures/terminals/` and from the lab runs they belong to.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::AtomicBool;

use sytui_terminal::ProbeGeneration;

use super::super::NativeTerminal;

#[derive(Clone, Copy, PartialEq)]
enum Answer {
    Ok,
    Silent,
    Refused(&'static str),
}

#[derive(Clone, Copy)]
struct Profile {
    device_attributes: &'static str,
    /// Reply to the version question (XTVERSION), when the recording has one.
    version: &'static str,
    /// Replies to `a=q`: uncompressed RGB, compressed RGBA, temporary file.
    rgb_query: Answer,
    zlib_query: Answer,
    temporary_file: Answer,
    frame_edit: Answer,
    /// Reply to uploads and placements.
    puts: Answer,
    /// `d=I` really drops the image data.
    frees: bool,
    /// Every `d=I` also drops each image without a placement (Kitty before 0.38.1).
    drops_unplaced: bool,
    /// A placement reply names its placement (`p=`), and not only the image.
    names_placement: bool,
}

/// Kitty 0.32.2 on Linux, 2026-12-23.
const KITTY_0_32_2: Profile = Profile {
    device_attributes: "\x1b[?62;c",
    version: "",
    rgb_query: Answer::Ok,
    zlib_query: Answer::Ok,
    temporary_file: Answer::Ok,
    frame_edit: Answer::Ok,
    puts: Answer::Ok,
    frees: true,
    drops_unplaced: true,
    names_placement: true,
};

/// Konsole 23.08.5, 2026-12-23: never frees, leaves `a=f` unanswered, direct transmission only.
const KONSOLE_23_08_5: Profile = Profile {
    device_attributes: "\x1b[?62;1;4c",
    temporary_file: Answer::Refused("ENOTSUPPORTED:"),
    frame_edit: Answer::Silent,
    frees: false,
    drops_unplaced: false,
    ..KITTY_0_32_2
};

/// `WezTerm` core and nightly 20261223, 2026-12-23: answers queries, no upload and no placement.
const WEZTERM: Profile = Profile {
    device_attributes: "\x1b[?65;4;6;18;22;52c",
    frame_edit: Answer::Silent,
    puts: Answer::Silent,
    drops_unplaced: false,
    ..KITTY_0_32_2
};

/// The same nightly through the Windows console, seen from WSL (`nightly-wsl.in`): it looks for the
/// temporary file on the Windows side.
const WEZTERM_WINDOWS: Profile = Profile {
    temporary_file: Answer::Refused(
        "ERROR:The system cannot find the file specified. (os error 2)",
    ),
    ..WEZTERM
};

/// Rex on Windows, seen from WSL (`rex-wsl.in`), where its variables do not arrive.
const REX_WINDOWS: Profile = Profile {
    device_attributes: "\x1b[?62;22c",
    temporary_file: Answer::Refused("EINVAL: invalid data"),
    drops_unplaced: false,
    ..KITTY_0_32_2
};

/// Ghostty 1.4.1-dev, 2026-12-24 (`probe-ghostty.json`): behaves as a current Kitty.
const GHOSTTY: Profile =
    Profile { device_attributes: "\x1b[?62;22;52c", drops_unplaced: false, ..KITTY_0_32_2 };

/// VS Code 1.143 with terminal images off, 2026-12-24: no graphics reply at all.
const VSCODE_DEFAULT: Profile = Profile {
    device_attributes: "\x1b[?1;2c",
    rgb_query: Answer::Silent,
    zlib_query: Answer::Silent,
    temporary_file: Answer::Silent,
    frame_edit: Answer::Silent,
    puts: Answer::Silent,
    drops_unplaced: false,
    ..KITTY_0_32_2
};

/// VS Code 1.143 with terminal images on, 2026-12-24 (`proof-vscodium-images.json`).
const VSCODE_IMAGES: Profile = Profile {
    device_attributes: "\x1b[?62;4;9;22c",
    version: "\x1bP>|xterm.js(6.1.0-beta.304)\x1b\\",
    rgb_query: Answer::Silent,
    temporary_file: Answer::Refused("EINVAL:unsupported transmission medium"),
    frame_edit: Answer::Refused("EINVAL:unsupported action"),
    drops_unplaced: false,
    ..KITTY_0_32_2
};

impl Profile {
    fn put_key(self, image: u32, placement: u32) -> String {
        if self.names_placement { format!("i={image},p={placement}") } else { format!("i={image}") }
    }
}

struct FakeTerminal {
    profile: Profile,
    /// Live images and their placements.
    images: BTreeMap<u32, BTreeSet<u32>>,
    /// Placements of images missing from the terminal, the probe's own test put included.
    missing: Vec<u32>,
}

impl FakeTerminal {
    fn new(profile: Profile) -> Self {
        Self { profile, images: BTreeMap::new(), missing: Vec::new() }
    }

    /// The bytes the terminal sends back for `output`, in request order.
    fn answer(&mut self, output: &[u8]) -> Vec<u8> {
        let output = String::from_utf8_lossy(output);
        let mut replies = String::new();
        for sequence in output.split('\x1b') {
            if let Some(command) = sequence.strip_prefix("_G") {
                self.graphics(command.split(';').next().unwrap_or(command), &mut replies);
            } else if sequence.starts_with("[>q") {
                replies += self.profile.version;
            } else if sequence.starts_with("[c") {
                replies += self.profile.device_attributes;
            } else if sequence.starts_with("[?2026$p") {
                replies += "\x1b[?2026;2$y";
            } else if sequence.starts_with("[14t") {
                replies += "\x1b[4;384;640t";
            } else if sequence.starts_with("[16t") {
                replies += "\x1b[6;16;8t";
            } else if sequence.starts_with("[6n") {
                replies += "\x1b[3;4R";
            } else if sequence.starts_with("[5n") {
                replies += "\x1b[0n";
            }
        }
        replies.into_bytes()
    }

    fn graphics(&mut self, controls: &str, replies: &mut String) {
        let keys: BTreeMap<&str, &str> =
            controls.split(',').filter_map(|field| field.split_once('=')).collect();
        let number = |key| keys.get(key).and_then(|value| value.parse::<u32>().ok());
        let (Some(action), Some(image)) = (keys.get("a").copied(), number("i")) else {
            return; // a continuation chunk
        };
        let quiet = number("q").unwrap_or(0);
        let mut reply = |key: String, answer: Answer| {
            let text = match answer {
                Answer::Ok if quiet == 0 => "OK",
                Answer::Refused(error) if quiet < 2 => error,
                _ => return,
            };
            replies.extend(["\x1b_G", &key, ";", text, "\x1b\\"]);
        };
        let put_answer = self.profile.puts;
        match action {
            "q" => {
                let answer = if keys.get("t") == Some(&"t") {
                    self.profile.temporary_file
                } else if keys.get("o") == Some(&"z") {
                    self.profile.zlib_query
                } else {
                    self.profile.rgb_query
                };
                reply(format!("i={image}"), answer);
            }
            "t" | "T" => {
                let placements = self.images.entry(image).or_default();
                placements.clear();
                match number("p").filter(|_| action == "T") {
                    Some(placement) => {
                        placements.insert(placement);
                        reply(self.profile.put_key(image, placement), put_answer);
                    }
                    None => reply(format!("i={image}"), put_answer),
                }
            }
            "p" => {
                let placement = number("p").unwrap_or(0);
                let key = self.profile.put_key(image, placement);
                if let Some(placements) = self.images.get_mut(&image) {
                    placements.insert(placement);
                    reply(key, put_answer);
                } else {
                    self.missing.push(image);
                    if self.profile.puts == Answer::Ok {
                        reply(key, Answer::Refused("ENOENT:image not found"));
                    }
                }
            }
            "f" => {
                let frame = number("r").map_or_else(String::new, |frame| format!(",r={frame}"));
                reply(format!("i={image}{frame}"), self.profile.frame_edit);
            }
            "d" => {
                if let Some(placements) = self.images.get_mut(&image) {
                    match number("p") {
                        Some(placement) => {
                            placements.remove(&placement);
                        }
                        None => placements.clear(),
                    }
                }
                if keys.get("d") == Some(&"I") && self.profile.frees {
                    self.images.remove(&image);
                    if self.profile.drops_unplaced {
                        self.images.retain(|_, placements| !placements.is_empty());
                    }
                }
            }
            _ => {}
        }
    }
}

/// Feeds the fake terminal's answer to `output` through the input parser into the session.
fn deliver(terminal: &mut NativeTerminal, fake: &mut FakeTerminal, output: &[u8]) {
    deliver_replies(terminal, &fake.answer(output)).expect("reply");
}

fn deliver_replies(terminal: &mut NativeTerminal, replies: &[u8]) -> crate::BindingResult<()> {
    let generation = terminal.probe_generation();
    let fed =
        sytui_terminal::InputParser::with_generation(generation.session(), generation.route())
            .expect("parser")
            .feed(replies, 0);
    assert!(fed.remainder.is_empty(), "the parser takes every reply");
    fed.events.iter().try_for_each(|event| terminal.observe_probe_record(event).map(drop))
}

/// Runs the startup proof to its end; a stage the terminal leaves unanswered expires.
fn start(profile: Profile) -> (NativeTerminal, FakeTerminal) {
    let mut terminal = NativeTerminal::new_probing_for_test();
    let mut fake = FakeTerminal::new(profile);
    let _unasked = terminal.take_output(1 << 20).expect("startup output");
    // An injected session starts at generation 0, which never holds a proof.
    let generation =
        sytui_terminal::ProbeGeneration::new(1, "recorded".to_owned()).expect("generation");
    terminal.bind_host_route_witness(None, &generation).expect("new generation");
    terminal.identity_asked = false;
    terminal.ask_terminal_identity().expect("identity questions");
    terminal.start_real_graphics_probes().expect("probes restarted");
    finish_proof(&mut terminal, &mut fake);
    (terminal, fake)
}

fn finish_proof(terminal: &mut NativeTerminal, fake: &mut FakeTerminal) {
    for _ in 0..32 {
        let output = terminal.take_output(1 << 20).expect("startup output");
        if !output.is_empty() {
            deliver(terminal, fake, &output);
        } else if let Some(wait) = terminal.next_probe_deadline() {
            let now = terminal.runtime_kitty_clock.now_ms();
            let wait = u64::try_from(wait.as_millis()).expect("ms");
            terminal.set_runtime_kitty_time_for_test(now + wait);
            terminal.poll_overdue_probe_deadline();
        } else {
            return;
        }
    }
    panic!("the startup proof did not end");
}

#[test]
fn recorded_terminals_take_their_route() {
    for (name, profile, pixels) in [
        ("kitty 0.32.2", KITTY_0_32_2, true),
        ("konsole 23.08.5", KONSOLE_23_08_5, false),
        ("wezterm", WEZTERM, false),
        ("wezterm through the Windows console", WEZTERM_WINDOWS, false),
        ("rex through the Windows console", REX_WINDOWS, true),
        ("ghostty", GHOSTTY, true),
        ("vscode, images off", VSCODE_DEFAULT, false),
        // xterm.js passes the proof but draws images over the labels: its version reply refuses it.
        ("vscode, images on", VSCODE_IMAGES, false),
    ] {
        let (terminal, _) = start(profile);
        assert_eq!(terminal.renders_kitty_graphics(), pixels, "{name}");
    }
}

/// `WezTerm` names only the image in its replies. A terminal that did so for placements too would
/// prove nothing: the reply check is exact.
#[test]
fn a_reply_that_names_only_the_image_proves_no_placement() {
    let (terminal, _) = start(Profile { names_placement: false, ..KITTY_0_32_2 });
    assert!(!terminal.renders_kitty_graphics());
}

/// One image scrolls out as another scrolls in: the frame frees one and places an image it has only
/// just uploaded.
#[test]
fn kitty_0_32_2_keeps_the_images_a_frame_still_shows() {
    let (mut terminal, mut fake) = start(KITTY_0_32_2);
    fake.missing.clear();
    for placements in [&[(1, 0), (2, 16)][..], &[(1, 32), (3, 16)]] {
        let plan = plan(&terminal.probe_generation(), terminal.resize_generation, placements);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        let output = terminal.take_output(1 << 20).expect("frame output");
        deliver(&mut terminal, &mut fake, &output);
    }
    assert_eq!(fake.missing, Vec::<u32>::new(), "a put named an image the terminal had dropped");
    assert_eq!(fake.images.len(), 2, "the image that left the screen was freed");
    assert!(terminal.renders_kitty_graphics());
}

/// The proof at the start is over by then, so the questions of the retry repeat answered ones.
#[test]
fn a_terminal_that_works_again_after_a_silence_gets_its_pictures_back() {
    let (mut terminal, mut fake) = start(KITTY_0_32_2);
    let show = |terminal: &mut NativeTerminal| {
        let plan = plan(&terminal.probe_generation(), terminal.resize_generation, &[(1, 0)]);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        terminal.take_output(1 << 20).expect("frame output")
    };
    let advance = |terminal: &mut NativeTerminal| {
        let wait = terminal.next_runtime_kitty_reply_deadline().expect("a deadline");
        let now = terminal.runtime_kitty_clock.now_ms();
        terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).unwrap());
        terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    };
    let _unanswered = show(&mut terminal);
    while terminal.renders_kitty_graphics() {
        advance(&mut terminal);
    }
    let reason = terminal.graphics_loss_field().expect("the host is told why");
    assert!(reason.contains("upload reply timed out"), "{reason}");

    advance(&mut terminal);
    finish_proof(&mut terminal, &mut fake);
    assert!(terminal.renders_kitty_graphics(), "one new question is enough");
    assert_eq!(terminal.graphics_loss_field(), None);
    let output = show(&mut terminal);
    assert!(output.windows(4).any(|bytes| bytes == b"a=t,"), "the picture is sent again");
}

/// Lets time pass up to the next question about pictures, and the terminal answer it.
fn ask_again(terminal: &mut NativeTerminal, fake: &mut FakeTerminal) {
    let wait = terminal.next_runtime_kitty_reply_deadline().expect("a new question is due");
    let now = terminal.runtime_kitty_clock.now_ms();
    terminal.set_runtime_kitty_time_for_test(now + u64::try_from(wait.as_millis()).unwrap());
    terminal.poll_runtime_kitty_replies_now().expect("deadline poll");
    finish_proof(terminal, fake);
}

/// A page over a limit says nothing about the terminal: its proof stays, and it is not asked.
#[test]
fn a_page_over_a_limit_is_told_and_no_question_goes_out() {
    let (terminal, _) = start(KITTY_0_32_2);
    let asked = terminal.next_runtime_kitty_reply_deadline();
    terminal.leave_pictures_for_page("over a limit");
    assert_eq!(terminal.observation().render_backend, "cell");
    assert_eq!(terminal.observation().graphics_proof, "cells");
    assert_eq!(terminal.graphics_loss_field().as_deref(), Some("over a limit"));
    assert_eq!(terminal.next_runtime_kitty_reply_deadline(), asked, "no question is due");

    let page = |pictures| sytui_engine::PictureDemand::new(1, pictures, 1, 1);
    for pictures in [1_000, 1_000, 950] {
        assert!(!terminal.resume_pictures_for_page(page(pictures)), "{pictures} pictures");
        assert_eq!(terminal.observation().render_backend, "cell");
    }
    assert!(terminal.resume_pictures_for_page(page(500)));
    assert_eq!(terminal.observation().render_backend, "kitty");
    assert_eq!(terminal.graphics_loss_field(), None);
}

/// The page fits again, but by now the terminal refuses each picture: it is asked as often as one
/// that never saw a page over a limit, then left alone.
#[test]
fn a_terminal_that_refuses_pictures_after_a_page_over_a_limit_is_left_alone() {
    let (mut terminal, mut fake) = start(KITTY_0_32_2);
    for pictures in [5, 4, 3, 2, 1] {
        let page = |pictures| sytui_engine::PictureDemand::new(1, pictures, 1, 1);
        terminal.leave_pictures_for_page("over a limit");
        assert!(!terminal.resume_pictures_for_page(page(pictures)));
        assert!(terminal.resume_pictures_for_page(page(pictures - 1)));
    }
    let mut refuse = |terminal: &mut NativeTerminal| {
        let plan = plan(&terminal.probe_generation(), terminal.resize_generation, &[(1, 0)]);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        let output = terminal.take_output(1 << 20).expect("frame output");
        let replies = String::from_utf8(fake.answer(&output)).expect("ASCII replies");
        deliver_replies(terminal, replies.replace(";OK", ";ENOSPC:full").as_bytes())
            .expect_err("the refusal is reported");
        assert!(!terminal.renders_kitty_graphics(), "a refused picture ends the route");
    };
    refuse(&mut terminal);
    for _ in 0..3 {
        ask_again(&mut terminal, &mut FakeTerminal::new(KITTY_0_32_2));
        assert!(terminal.renders_kitty_graphics());
        refuse(&mut terminal);
    }
    assert_eq!(terminal.next_runtime_kitty_reply_deadline(), None, "no question is left");
}

/// A plan showing each `(resource, left pixel)` as one cell-sized image.
pub(super) fn plan(
    route: &ProbeGeneration,
    resize: u64,
    placements: &[(u32, i32)],
) -> sytui_engine::GraphicsFramePlan {
    let layout = sytui_engine::LayoutResult {
        viewport: sytui_engine::LayoutViewport { columns: 80, rows: 24 },
        placements: sytui_engine::LayoutPlacements::default(),
        active_conditions: Vec::new(),
    };
    let generation = || {
        sytui_engine::PixelGeometryGeneration::new(route.session(), route.route(), resize)
            .expect("generation")
    };
    let evidence = |width, height| {
        let size = sytui_engine::PixelDimensions::try_new(width, height).expect("dimensions");
        sytui_engine::PixelGeometryEvidence::observed(size, generation())
    };
    let witness = sytui_engine::PixelGeometryWitness::try_new(
        layout.viewport,
        generation(),
        evidence(8, 16),
        evidence(640, 384),
    )
    .expect("witness");
    let geometry =
        sytui_engine::PixelGeometry::from_observed(&layout, Some(&witness), witness.generation())
            .expect("geometry")
            .expect("geometry witness");
    let mut plan = sytui_engine::GraphicsFramePlan::for_geometry(&geometry);
    for (order, &(resource, left)) in placements.iter().enumerate() {
        let resource = sytui_engine::GraphicsFrameResource::new(
            sytui_engine::PaintResourceRef::image(u64::from(resource), 1).expect("resource"),
            8,
            16,
            vec![u8::try_from(resource).expect("shade"); 8 * 16 * 4],
        )
        .expect("frame resource");
        let reference = resource.resource();
        plan.push_resource(resource).expect("resource admission");
        let destination = sytui_engine::PaintRect::new(left, 0, 8, 16);
        let placement = sytui_engine::GraphicsFramePlacement::new(
            u64::try_from(order).expect("order") + 1,
            reference,
            destination,
        )
        .with_source_order(order)
        .with_visible_destination(Some(destination));
        plan.push_placement(placement).expect("placement admission");
    }
    plan
}
