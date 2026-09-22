use super::*;
use std::io;

use ratatui::{
    Terminal,
    backend::{Backend, ClearType},
    buffer::{Buffer, Cell},
    layout::{Position, Rect},
    style::{Color, Modifier, Style},
    widgets::{Block, Borders, Paragraph, Widget},
};
use sytui_protocol::CellSurfaceErrorKind;

fn adapter() -> RatatuiCellFrameAdapter {
    RatatuiCellFrameAdapter::new(CellFrameMetadata::new(7, 9, [0xaa; 32], [0xbb; 32]))
}

#[test]
fn adapter_metadata_mutations_get_fresh_checked_frame_ids() {
    let mut adapter = adapter();
    adapter.set_scene_revision(10).expect("scene revision");
    assert_eq!(adapter.metadata().frame_id(), 8);
    assert_eq!(adapter.metadata().scene_revision(), 10);
    adapter.set_profile_hashes([0xcc; 32], [0xdd; 32]).expect("profile hashes");
    assert_eq!(adapter.metadata().frame_id(), 9);
    assert_eq!(adapter.metadata().unicode_profile_hash(), [0xcc; 32]);
    assert_eq!(adapter.metadata().theme_profile_hash(), [0xdd; 32]);
    adapter.set_cursor_shape(CursorShape::Bar).expect("cursor shape");
    assert_eq!(adapter.metadata().frame_id(), 10);
    assert_eq!(adapter.cursor_shape(), CursorShape::Bar);
}

#[test]
fn representative_widget_buffer_matches_cell_golden() {
    let area = Rect::new(0, 0, 12, 3);
    let mut buffer = Buffer::empty(area);
    Block::default().borders(Borders::ALL).title("Go").render(area, &mut buffer);
    Paragraph::new("hi")
        .style(Style::new().fg(Color::Red).add_modifier(Modifier::BOLD))
        .render(Rect::new(1, 1, 10, 1), &mut buffer);

    let frame = adapter().translate(&buffer, None).expect("frame");
    assert_eq!((frame.columns(), frame.rows()), (12, 3));
    assert_eq!(frame.frame_id(), "7");
    assert_eq!(frame.scene_revision(), "9");
    assert_eq!(frame.unicode_profile_hash(), &"aa".repeat(32));
    assert_eq!(
        frame
            .styles()
            .iter()
            .find(|style| style.foreground() == "red")
            .map(CellStyleRecord::attributes),
        Some(&[CellAttribute::Bold][..])
    );
    assert_eq!(
        frame.spans().iter().find(|span| span.text() == "h").map(OwnerSpan::semantic_owner),
        Some("0")
    );
    assert_eq!(frame.cells().len(), 36);
    assert!(frame.validate().is_ok());
}

#[test]
fn wide_grapheme_has_one_head_and_continuation_cells() {
    let mut buffer = Buffer::empty(Rect::new(0, 0, 4, 1));
    buffer.set_string(0, 0, "界", Style::default());
    let frame = adapter().translate(&buffer, None).expect("wide frame");
    assert_eq!(frame.spans()[0].text(), "界");
    assert_eq!(frame.spans()[0].width(), 2);
    assert_eq!(frame.cells()[0], FrameCell::Head { span_id: String::from("1") });
    assert_eq!(
        frame.cells()[1],
        FrameCell::Continuation { span_id: String::from("1"), head_offset: 1 }
    );
}

#[test]
fn terminal_draw_captures_one_complete_frame() {
    let backend = RatatuiBackend::new(12, 2).expect("backend");
    let mut terminal = Terminal::new(backend).expect("terminal");
    terminal
        .draw(|frame| {
            frame.render_widget(Paragraph::new("hello"), frame.area());
            frame.set_cursor_position((4, 0));
        })
        .expect("draw");
    let frame = terminal.backend().frame().expect("captured frame");
    assert_eq!(frame.frame_id(), "3");
    assert_eq!(
        frame.spans().iter().map(OwnerSpan::text).collect::<Vec<_>>()[..5],
        ["h", "e", "l", "l", "o"]
    );
    assert_eq!(frame.cursor().map(CursorIntent::column), Some(4));
}

#[test]
fn terminal_diff_replaces_a_wide_grapheme_without_stale_continuation() {
    let backend = RatatuiBackend::new(4, 1).expect("backend");
    let mut terminal = Terminal::new(backend).expect("terminal");
    terminal
        .draw(|frame| frame.render_widget(Paragraph::new("界"), frame.area()))
        .expect("wide draw");
    terminal
        .draw(|frame| frame.render_widget(Paragraph::new("x"), frame.area()))
        .expect("narrow draw");
    let frame = terminal.backend().frame().expect("captured frame");
    assert_eq!(frame.spans()[0].text(), "x");
    assert!(matches!(frame.cells()[1], FrameCell::Empty { .. }));
}

#[test]
fn terminal_diff_replaces_narrow_cells_before_installing_a_wide_grapheme() {
    let backend = RatatuiBackend::new(4, 1).expect("backend");
    let mut terminal = Terminal::new(backend).expect("terminal");
    terminal
        .draw(|frame| frame.render_widget(Paragraph::new("ab"), frame.area()))
        .expect("narrow draw");
    terminal
        .draw(|frame| frame.render_widget(Paragraph::new("界"), frame.area()))
        .expect("wide draw");
    let frame = terminal.backend().frame().expect("captured frame");
    assert_eq!(frame.spans()[0].text(), "界");
    assert_eq!(frame.spans()[0].width(), 2);
    assert!(matches!(frame.cells()[1], FrameCell::Continuation { .. }));
    assert!(frame.validate().is_ok());
}

#[test]
fn resize_replaces_buffer_and_preserves_complete_shape() {
    let mut backend = RatatuiBackend::new(4, 2).expect("backend");
    let cell = Cell::new("o");
    backend.draw(std::iter::once((0, 0, &cell))).expect("draw");
    backend.resize(2, 1).expect("resize");
    let frame = backend.frame().expect("resized frame");
    assert_eq!((frame.columns(), frame.rows()), (2, 1));
    assert!(frame.spans().is_empty());
    assert!(frame.cells().iter().all(|cell| matches!(cell, FrameCell::Empty { .. })));
}

#[test]
fn cursor_visibility_position_and_shape_round_trip() {
    let mut backend = RatatuiBackend::new(4, 2).expect("backend");
    backend.set_cursor_shape(CursorShape::Underline).expect("shape");
    backend.show_cursor().expect("show");
    backend.set_cursor_position(Position { x: 3, y: 1 }).expect("position");
    let frame = backend.frame().expect("cursor frame");
    assert_eq!(frame.cursor(), Some(CursorIntent::new(3, 1, true, CursorShape::Underline)));
    backend.hide_cursor().expect("hide");
    assert_eq!(
        backend.frame().expect("hidden cursor frame").cursor().map(CursorIntent::visible),
        Some(false)
    );
}

#[test]
fn every_successful_backend_state_mutation_gets_a_fresh_frame_id() {
    let mut backend = RatatuiBackend::new(4, 2).expect("backend");
    assert_eq!(backend.frame().expect("initial frame").frame_id(), "0");
    backend.draw(std::iter::empty()).expect("draw");
    assert_eq!(backend.frame().expect("draw frame").frame_id(), "1");
    backend.clear().expect("clear");
    assert_eq!(backend.frame().expect("clear frame").frame_id(), "2");
    backend.show_cursor().expect("show");
    assert_eq!(backend.frame().expect("show frame").frame_id(), "3");
    backend.set_cursor_position(Position { x: 1, y: 1 }).expect("position");
    assert_eq!(backend.frame().expect("position frame").frame_id(), "4");
    backend.hide_cursor().expect("hide");
    assert_eq!(backend.frame().expect("hide frame").frame_id(), "5");
    backend.resize(2, 1).expect("resize");
    assert_eq!(backend.frame().expect("resize frame").frame_id(), "6");
}

#[test]
fn backend_metadata_mutations_get_fresh_checked_frame_ids() {
    let mut backend = RatatuiBackend::new(2, 1).expect("backend");
    backend.set_scene_revision(4).expect("scene revision");
    let frame = backend.frame().expect("scene frame");
    assert_eq!(frame.frame_id(), "1");
    assert_eq!(frame.scene_revision(), "4");
    backend.set_profile_hashes([0xcc; 32], [0xdd; 32]).expect("profile hashes");
    let frame = backend.frame().expect("profile frame");
    assert_eq!(frame.frame_id(), "2");
    assert_eq!(frame.unicode_profile_hash(), &"cc".repeat(32));
    assert_eq!(frame.theme_profile_hash(), &"dd".repeat(32));
    backend.set_cursor_shape(CursorShape::Underline).expect("cursor shape");
    assert_eq!(backend.frame().expect("shape frame").frame_id(), "3");
}

#[test]
fn frame_id_exhaustion_rolls_back_the_requested_mutation() {
    let mut backend = RatatuiBackend::new(1, 1).expect("backend");
    backend.set_frame_id(u64::MAX);
    let before = backend.frame().expect("baseline");
    let cell = Cell::new("x");
    let error =
        backend.draw(std::iter::once((0, 0, &cell))).expect_err("exhausted frame IDs must fail");
    assert_eq!(error.kind(), io::ErrorKind::Other);
    assert_eq!(backend.frame().expect("rollback frame"), before);
}

#[test]
fn metadata_mutation_id_exhaustion_rolls_back_every_public_setter() {
    let mut backend = RatatuiBackend::new(1, 1).expect("backend");
    backend.set_frame_id(u64::MAX);
    let before = backend.frame().expect("baseline");
    assert!(backend.set_scene_revision(3).is_err());
    assert_eq!(backend.frame().expect("scene rollback"), before);
    assert!(backend.set_profile_hashes([0xcc; 32], [0xdd; 32]).is_err());
    assert_eq!(backend.frame().expect("profile rollback"), before);
    assert!(backend.set_cursor_shape(CursorShape::Bar).is_err());
    assert_eq!(backend.frame().expect("shape rollback"), before);
}

#[test]
fn rejected_wide_draw_rolls_back_covered_cells_and_frame_identity() {
    let mut backend = RatatuiBackend::new(2, 1).expect("backend");
    let narrow = Cell::new("a");
    backend.draw(std::iter::once((0, 0, &narrow))).expect("narrow draw");
    let before = backend.frame().expect("baseline");
    let wide = Cell::new("界");
    let error = backend
        .draw(std::iter::once((1, 0, &wide)))
        .expect_err("wide draw must fit before installation");
    assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
    assert_eq!(backend.frame().expect("rollback frame"), before);
}

#[test]
fn unsupported_style_and_backend_operations_fail_closed() {
    let mut buffer = Buffer::empty(Rect::new(0, 0, 1, 1));
    buffer[(0, 0)].set_style(Modifier::SLOW_BLINK);
    let error = adapter().translate(&buffer, None).expect_err("unsupported modifier");
    assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidStyle);

    let mut backend = RatatuiBackend::new(1, 1).expect("backend");
    assert_eq!(
        backend.append_lines(1).expect_err("unsupported append").kind(),
        io::ErrorKind::Unsupported
    );
    assert_eq!(
        backend.clear_region(ClearType::CurrentLine).expect_err("unsupported partial clear").kind(),
        io::ErrorKind::Unsupported
    );
}

#[test]
fn malformed_buffer_is_rejected_before_translation() {
    let mut buffer = Buffer::empty(Rect::new(0, 0, 1, 1));
    buffer.content.clear();
    let error = adapter().translate(&buffer, None).expect_err("shape");
    assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidShape);
}
