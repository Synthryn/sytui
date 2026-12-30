//! A kept footer is left whole and in cells: what erased it may be followed by the end of the
//! session before the next frame, and its pictures leave the terminal with the app.

use std::sync::{Arc, Mutex, atomic::AtomicBool};

use sytui_engine::{EngineResult, RichStyleBudget};

use super::super::types::SessionState;
use super::deferred_uploads::compose_committed_scene;
use super::runtime::WorkerRuntime;
use crate::terminal::split_footer::FooterDrawing;

/// A disposed session takes no more charges, and this scene is drawn once and dropped.
struct Uncharged;

impl RichStyleBudget for Uncharged {
    fn reserve(&mut self, _additional: usize) -> EngineResult<()> {
        Ok(())
    }

    fn release_after_drop(&mut self, _bytes: usize) -> EngineResult<()> {
        Ok(())
    }
}

/// Draw the committed scene with cells before the footer is left on screen, when it was erased or
/// shows pictures. A terminal that cannot be drawn on any more is left as it is.
pub(super) fn redraw_kept_footer(
    state: &Arc<Mutex<SessionState>>,
    runtime: &mut WorkerRuntime,
    suspending: bool,
) {
    if !runtime.terminal.kept_footer_needs_redraw(suspending)
        || crate::lock::lock(state).output_desynchronized
    {
        return;
    }
    let Some(viewport) = runtime.committed_viewport else { return };
    let Some(mut context) = runtime.detached_context.clone() else { return };
    context.full_frame = true;
    let Ok(mut candidate) = runtime.engine.try_fork_rich_for_commit(&mut Uncharged) else {
        return;
    };
    runtime.terminal.draw_footer_with(FooterDrawing::CellsOnly);
    let frame =
        compose_committed_scene(&mut candidate, runtime, &context, viewport, &mut Uncharged);
    runtime.terminal.draw_footer_with(FooterDrawing::Pictures);
    if let Some(frame) = frame
        && let Err(error) =
            runtime.terminal.redraw_split_footer(frame.ansi().bytes(), &AtomicBool::new(false))
    {
        tracing::debug!(event = "sytui.terminal.footer-not-redrawn", reason = error.message());
    }
    runtime.engine.reclaim_layout(candidate);
}

#[cfg(test)]
mod tests {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation,
        MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    use super::*;
    use crate::session::types::{CommitContext, ParsedTerminalModes, ViewportSnapshot};
    use crate::terminal::split_footer::tests::screen::Screen;
    use crate::terminal::{NativeTerminal, NativeTerminalMode, SplitFooterSettings};

    const VIEWPORT: ViewportSnapshot = ViewportSnapshot { columns: 10, rows: 2 };

    fn scene() -> MutationBatch {
        let handle = |node: u64| {
            HostHandle::new(
                SessionId::new(1).expect("session"),
                NodeId::new(node).expect("node"),
                NodeGeneration::new(1).expect("generation"),
            )
        };
        let text = |value: &str| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text");
        let line = |node: u64, content: &str| {
            [
                Mutation::CreateText {
                    handle: handle(node),
                    parent: handle(1),
                    text: text(content),
                },
                Mutation::Append { parent: handle(1), child: handle(node) },
            ]
        };
        let style = |name: &str, value: &str| Mutation::SetStyle {
            handle: handle(1),
            name: text(name),
            value: PropertyValue::Text(text(value)),
        };
        // A font of its own is what makes the terminal's pictures draw the text.
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            style("flexDirection", "column"),
            style("fontFamily", "sans"),
            style("foreground", "truecolor:ffffff"),
        ];
        operations.extend(line(2, "first"));
        operations.extend(line(3, "second"));
        operations
            .push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
    }

    /// A footer of two lines whose text a terminal of 10x6 cells shows as pictures.
    fn shown_with_pictures(clear_on_exit: bool) -> (WorkerRuntime, Screen) {
        let mut runtime = WorkerRuntime::new(
            NativeTerminalMode::Headless,
            Arc::new(Mutex::new(None)),
            &Arc::new(AtomicBool::new(false)),
            None,
            None,
            None,
            None,
            None,
            false,
        )
        .expect("runtime");
        let mut terminal = NativeTerminal::new_injected(10, 6, 4 * 1024 * 1024).expect("terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 6, 8, 16, 80, 96)
            .expect("trusted evidence");
        terminal.enable_split_footer(SplitFooterSettings {
            rows: VIEWPORT.rows,
            clear_on_exit,
            ..SplitFooterSettings::default()
        });
        runtime.terminal = terminal;
        runtime.engine.apply_batch(&scene()).expect("scene");
        let context = CommitContext {
            full_frame: true,
            color_depth: Some(sytui_engine::AnsiColorDepth::TrueColor),
            modes: Some(ParsedTerminalModes { cursor: true, mouse: false }),
            ..CommitContext::default()
        };
        let mut drawn = runtime.engine.try_fork_rich_for_commit(&mut Uncharged).expect("fork");
        let frame =
            compose_committed_scene(&mut drawn, &runtime, &context, VIEWPORT, &mut Uncharged)
                .expect("frame");
        runtime
            .terminal
            .write_committed_graphics_frame(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                64,
                &AtomicBool::new(false),
            )
            .expect("written");
        runtime.detached_context = Some(context);
        runtime.committed_viewport = Some(VIEWPORT);
        let mut screen = Screen::new(10, 6);
        screen.apply(&runtime.terminal.take_output(usize::MAX).expect("output"));
        assert!(!screen.picture_rows().is_empty(), "the text is drawn with pictures");
        assert!(!screen.visible().contains(&"first".to_owned()), "{:?}", screen.visible());
        (runtime, screen)
    }

    #[test]
    fn a_kept_footer_is_left_as_text_without_its_pictures() {
        for suspending in [false, true] {
            let (mut runtime, mut screen) = shown_with_pictures(false);
            redraw_kept_footer(&Arc::default(), &mut runtime, suspending);
            screen.apply(&runtime.terminal.take_output(usize::MAX).expect("output"));
            assert_eq!(screen.visible()[4..], ["first", "second"], "suspending: {suspending}");
            assert_eq!(screen.picture_rows(), [0_isize; 0], "suspending: {suspending}");
            assert!(runtime.terminal.draws_pixel_text(), "the next frame has pictures again");
        }
    }

    #[test]
    fn a_footer_that_exit_erases_is_not_drawn_again() {
        let (mut runtime, _) = shown_with_pictures(true);
        redraw_kept_footer(&Arc::default(), &mut runtime, false);
        assert_eq!(runtime.terminal.take_output(usize::MAX).expect("output"), b"");
    }
}
