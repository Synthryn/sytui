use std::sync::atomic::AtomicBool;

use sytui_engine::{CommittedFrame, Engine};
use sytui_protocol::{HostHandle, Mutation, PropertyValue, StylePaintColor, StyleShadowValue};

use super::super::NativeTerminal;
use super::graphics::commit_title_frame;
use super::support::*;

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

fn write_behind_tmux(terminal: &mut NativeTerminal, frame: &CommittedFrame) -> String {
    terminal
        .write_committed_graphics_frame_checked(
            frame.ansi().bytes(),
            Some(frame.graphics()),
            Some(frame.screen()),
            8,
            &AtomicBool::new(false),
            false,
        )
        .expect("placeholder output");
    String::from_utf8(terminal.take_output(usize::MAX).expect("output")).expect("utf8")
}

#[test]
fn text_over_a_focus_ring_is_written_over_the_ring_colour_and_put_back_when_the_ring_leaves() {
    let (root, halo, row, label) = (handle(1), handle(2), handle(3), handle(4));
    let mut engine = Engine::new();
    // A ring is a shadow with spread and no blur: an opaque band around its own box, one row
    // wide here, which paints behind the text of the row below. The row's cells do not repeat
    // it as their background, and the halo box itself draws no cells.
    let ring = StyleShadowValue::new(0, 0, 0, 16, StylePaintColor::Ansi16(4)).expect("ring");
    let focused = commit_title_frame(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: halo, parent: root },
            Mutation::CreateView { handle: row, parent: root },
            Mutation::CreateText { handle: label, parent: row, text: text("ab") },
            style(root, "width", PropertyValue::Integer(6)),
            style(root, "height", PropertyValue::Integer(2)),
            style(halo, "width", PropertyValue::Integer(4)),
            style(halo, "height", PropertyValue::Integer(1)),
            style(halo, "shadow", PropertyValue::Shadow(Some(ring))),
            style(row, "width", PropertyValue::Integer(4)),
            style(row, "height", PropertyValue::Integer(1)),
            style(row, "foreground", PropertyValue::Text(text("truecolor:ffffff"))),
            style(label, "fontFamily", PropertyValue::Text(text("mono"))),
            Mutation::Append { parent: root, child: halo },
            Mutation::Append { parent: root, child: row },
            Mutation::Append { parent: row, child: label },
        ],
    );
    let blurred = commit_title_frame(
        &mut engine,
        2,
        vec![style(halo, "shadow", PropertyValue::Shadow(None))],
    );
    let ring_pixel = focused.graphics().resources()[0]
        .rgba()
        .as_chunks::<4>()
        .0
        .iter()
        .find(|pixel| pixel[3] == 255)
        .expect("an opaque ring pixel");
    let &[red, green, blue, _] = ring_pixel;

    let mut terminal = NativeTerminal::new_injected(6, 2, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 6, 2, 8, 16, 48, 32)
        .expect("graphics evidence");
    terminal.behind_tmux = true;

    let output = write_behind_tmux(&mut terminal, &focused);
    let glyph = |character: char| format!("\x1b[38;2;255;255;255m{character}");
    let tinted = format!(
        "\x1b[2;1H\x1b[0m\x1b[48;2;{red};{green};{blue}m{}\x1b[2;2H\x1b[0m\x1b[48;2;{red};{green};{blue}m{}\x1b[0m\x1b8",
        glyph('a'),
        glyph('b'),
    );
    assert!(output.ends_with(&tinted), "{output:?}");

    // The text did not change, so the cell diff is empty: only the bridge can put the cells back.
    assert!(blurred.ansi().bytes().is_empty(), "an unchanged frame diffs to no bytes");
    let output = write_behind_tmux(&mut terminal, &blurred);
    let restored =
        format!("\x1b7\x1b[2;1H\x1b[0m{}\x1b[2;2H\x1b[0m{}\x1b[0m\x1b8", glyph('a'), glyph('b'));
    assert!(output.contains(&restored), "{output:?}");
}
