#![expect(
    clippy::expect_used,
    reason = "The migration proof uses immediate-failure assertions for its hermetic fixture."
)]

use ratatui::{
    Terminal,
    layout::{Constraint, Layout, Rect},
    style::{Color, Modifier, Style},
    widgets::{Block, Borders, Paragraph, Widget},
};
use sytui_engine::{CommittedFrame, Engine, FramePipelineOptions, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};
use sytui_ratatui::{CellFrame, RatatuiBackend};

const VIEWPORT: Rect = Rect { x: 0, y: 0, width: 24, height: 4 };

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Focus {
    Native,
    Ratatui,
}

enum Input {
    Tab,
    Text(char),
    Resize { columns: u16, rows: u16 },
}

struct PanelLayout {
    native: Rect,
    ratatui: Rect,
}

impl PanelLayout {
    fn split(viewport: Rect) -> Self {
        let native_width = viewport.width / 2;
        let [native, ratatui] =
            Layout::horizontal([Constraint::Length(native_width), Constraint::Min(0)])
                .areas(viewport);
        Self { native, ratatui }
    }
}

struct MigrationProof {
    viewport: Rect,
    focus: Focus,
    native_text: String,
    ratatui_text: String,
    terminal: Terminal<RatatuiBackend>,
}

impl MigrationProof {
    fn new(viewport: Rect) -> Self {
        let layout = PanelLayout::split(viewport);
        Self {
            viewport,
            focus: Focus::Native,
            native_text: String::from("native"),
            ratatui_text: String::from("ratatui"),
            terminal: Terminal::new(
                RatatuiBackend::new(layout.ratatui.width, layout.ratatui.height)
                    .expect("Ratatui panel backend"),
            )
            .expect("Ratatui terminal"),
        }
    }

    fn dispatch(&mut self, input: &Input) {
        match input {
            Input::Tab => {
                self.focus = match self.focus {
                    Focus::Native => Focus::Ratatui,
                    Focus::Ratatui => Focus::Native,
                };
            }
            Input::Text(character) => match self.focus {
                Focus::Native => self.native_text.push(*character),
                Focus::Ratatui => self.ratatui_text.push(*character),
            },
            Input::Resize { columns, rows } => {
                self.viewport = Rect::new(0, 0, *columns, *rows);
                let layout = PanelLayout::split(self.viewport);
                self.terminal
                    .backend_mut()
                    .resize(layout.ratatui.width, layout.ratatui.height)
                    .expect("Ratatui panel resize");
            }
        }
    }

    fn capture(&mut self) -> (PanelLayout, CommittedFrame, CellFrame) {
        let layout = PanelLayout::split(self.viewport);
        let native =
            native_panel(layout.native.width, layout.native.height, &self.native_text, self.focus);
        self.terminal
            .draw(|frame| {
                let area = frame.area();
                let border = if self.focus == Focus::Ratatui { Color::Yellow } else { Color::Cyan };
                Block::default()
                    .borders(Borders::ALL)
                    .border_style(Style::default().fg(border))
                    .title("Ratatui panel")
                    .render(area, frame.buffer_mut());
                let inner =
                    Rect::new(1, 1, area.width.saturating_sub(2), area.height.saturating_sub(2));
                Paragraph::new(self.ratatui_text.as_str())
                    .style(Style::default().add_modifier(Modifier::BOLD))
                    .render(inner, frame.buffer_mut());
                if self.focus == Focus::Ratatui && inner.width > 0 && inner.height > 0 {
                    frame.set_cursor_position((inner.x, inner.y));
                }
            })
            .expect("Ratatui panel draw");
        let ratatui = self.terminal.backend().frame().expect("forced cell capture");
        ratatui.validate().expect("captured CellFrame");
        (layout, native, ratatui)
    }
}

fn native_panel(width: u16, height: u16, value: &str, focus: Focus) -> CommittedFrame {
    let root = handle(1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetText { handle: root, text: text(value) },
            Mutation::SetStyleClasses {
                handle: root,
                source: text(match focus {
                    Focus::Native => "fg-yellow bold",
                    Focus::Ratatui => "fg-cyan",
                }),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("width"),
                value: PropertyValue::Text(text(&format!("cells:{width}"))),
            },
            Mutation::SetStyle {
                handle: root,
                name: text("height"),
                value: PropertyValue::Text(text(&format!("cells:{height}"))),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("native panel batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("native panel mutation");
    engine
        .layout(LayoutViewport { columns: u32::from(width), rows: u32::from(height) })
        .expect("native panel layout");
    engine.commit_frame_with_options(FramePipelineOptions::new(width)).expect("native panel frame")
}

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

#[test]
fn incremental_panel_migration_keeps_native_and_ratatui_on_shared_host_routes() {
    let mut proof = MigrationProof::new(VIEWPORT);
    proof.dispatch(&Input::Text('#'));
    let (layout, native, ratatui) = proof.capture();

    assert_eq!(layout.native.width + layout.ratatui.width, VIEWPORT.width);
    assert_eq!((layout.native.x, layout.ratatui.x), (0, 12));
    assert_eq!(native.screen().columns(), usize::from(layout.native.width));
    assert_eq!(native.screen().rows(), usize::from(layout.native.height));
    assert_eq!(native.screen().text_at(0, 0), Some("n"));
    assert_eq!(native.screen().text_at(0, 6), Some("#"));
    let native_style = native.screen().cell(0, 0).expect("native cell").style().id();
    assert!(native_style > 0);
    assert_eq!((ratatui.columns(), ratatui.rows()), (12, 4));
    assert!(ratatui.spans().iter().any(|span| span.text() == "R"));
    assert!(ratatui.spans().iter().all(|span| span.semantic_owner() == "0"));
    assert!(ratatui.spans().iter().all(|span| span.hit_owner().is_none()));
    assert_eq!(ratatui.cursor(), None);

    proof.dispatch(&Input::Tab);
    proof.dispatch(&Input::Text('!'));
    let (_, focused_native, focused_ratatui) = proof.capture();
    assert_eq!(proof.focus, Focus::Ratatui);
    assert_eq!(focused_native.screen().text_at(0, 0), Some("n"));
    assert_ne!(
        focused_native.screen().cell(0, 0).expect("focused native cell").style().id(),
        native_style
    );
    assert!(focused_ratatui.spans().iter().any(|span| span.text() == "!"));
    assert!(focused_ratatui.cursor().is_some());

    proof.dispatch(&Input::Resize { columns: 30, rows: 5 });
    let (resized_layout, resized_native, resized_ratatui) = proof.capture();
    assert_eq!(resized_layout.native.width + resized_layout.ratatui.width, 30);
    assert_eq!(resized_ratatui.columns(), usize::from(resized_layout.ratatui.width));
    assert_eq!(resized_ratatui.rows(), usize::from(resized_layout.ratatui.height));
    assert_eq!(resized_native.screen().columns(), usize::from(resized_layout.native.width));
    assert_eq!(resized_native.screen().rows(), usize::from(resized_layout.native.height));
    assert!(resized_ratatui.validate().is_ok());
}
