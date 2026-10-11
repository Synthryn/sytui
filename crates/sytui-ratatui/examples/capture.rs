use ratatui::{
    buffer::Buffer,
    layout::Rect,
    style::{Color, Modifier, Style},
    widgets::{Block, Borders, Paragraph, Widget},
};
use sytui_ratatui::{CellFrameMetadata, RatatuiCellFrameAdapter};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let area = Rect::new(0, 0, 20, 3);
    let mut buffer = Buffer::empty(area);
    Block::default().borders(Borders::ALL).title("Ratatui").render(area, &mut buffer);
    Paragraph::new("SyTUI")
        .style(Style::new().fg(Color::Cyan).add_modifier(Modifier::BOLD))
        .render(Rect::new(1, 1, 18, 1), &mut buffer);

    let metadata = CellFrameMetadata::new(
        1,
        1,
        CellFrameMetadata::default().unicode_profile_hash(),
        [0xbb; 32],
    );
    let frame = RatatuiCellFrameAdapter::new(metadata).translate(&buffer, None)?;
    assert_eq!((frame.columns(), frame.rows()), (20, 3));
    assert!(frame.spans().iter().any(|span| span.text() == "S"));
    frame.validate()?;
    Ok(())
}
