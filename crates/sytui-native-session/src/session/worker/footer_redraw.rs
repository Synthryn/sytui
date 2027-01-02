//! A kept footer is left whole and in cells: what erased it may be followed by the end of the
//! session before the next frame, and its pictures leave the terminal with the app.

use std::sync::{Arc, Mutex, atomic::AtomicBool};

use sytui_engine::{EngineResult, RichStyleBudget};

use super::super::types::{SessionState, ViewportSnapshot};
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
    let Some(committed) = runtime.committed_viewport else { return };
    let Some(mut context) = runtime.detached_context.clone() else { return };
    context.full_frame = true;
    let Ok(mut candidate) = runtime.engine.try_fork_rich_for_commit(&mut Uncharged) else {
        return;
    };
    let (columns, rows) = runtime.terminal.kept_footer_viewport(committed.rows);
    let viewport = ViewportSnapshot { columns, rows };
    runtime.terminal.draw_footer_with(FooterDrawing::CellsOnly);
    let frame =
        compose_committed_scene(&mut candidate, runtime, &context, viewport, &mut Uncharged);
    runtime.terminal.draw_footer_with(FooterDrawing::Pictures);
    if let Some(frame) = frame {
        // An app that comes back goes on with the height it asked for.
        let needed = u16::try_from(frame.screen().rows()).unwrap_or(rows).max(1);
        let drawn = runtime.terminal.redraw_split_footer(
            frame.ansi().bytes(),
            (!suspending).then_some(needed),
            &AtomicBool::new(false),
        );
        if let Err(error) = drawn {
            tracing::debug!(event = "sytui.terminal.footer-not-redrawn", reason = error.message());
        }
    }
    runtime.engine.reclaim_layout(candidate);
}

#[cfg(test)]
mod tests {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation,
        MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    use sytui_terminal::InputParser;

    use super::super::dispatch::WakeNotifier;
    use super::super::hand_over::change_footer;
    use super::*;
    use crate::session::types::{CommitContext, ParsedTerminalModes};
    use crate::terminal::split_footer::tests::screen::{Emulated, Screen};
    use crate::terminal::split_footer::tests::{answer, leave, tell_device};
    use crate::terminal::{FooterChange, NativeTerminal, NativeTerminalMode, SplitFooterSettings};

    const ROWS: [&str; 2] = ["first", "second"];
    const VIEWPORT: ViewportSnapshot = ViewportSnapshot { columns: 10, rows: 2 };

    /// Two lines; with `fits` the footer has as many rows as they take.
    fn scene([first, second]: [&str; 2], fits: bool) -> MutationBatch {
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
        operations.push(Mutation::SetProperty {
            handle: handle(1),
            name: text("fitHeight"),
            value: PropertyValue::Bool(fits),
        });
        operations.extend(line(2, first));
        operations.extend(line(3, second));
        operations
            .push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
    }

    /// A session with a footer of two rows on a terminal of `columns` and `rows` that shows pictures.
    fn worker(
        (columns, rows): (u16, u16),
        clear_on_exit: bool,
        scene: &MutationBatch,
    ) -> (WorkerRuntime, CommitContext) {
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
        let mut terminal =
            NativeTerminal::new_injected(columns, rows, 4 * 1024 * 1024).expect("terminal");
        let pixels = (u32::from(columns) * 8, u32::from(rows) * 16);
        terminal
            .install_trusted_graphics_for_test(7, "kitty", columns, rows, 8, 16, pixels.0, pixels.1)
            .expect("trusted evidence");
        terminal.enable_split_footer(SplitFooterSettings {
            rows: VIEWPORT.rows,
            clear_on_exit,
            ..SplitFooterSettings::default()
        });
        runtime.terminal = terminal;
        runtime.engine.apply_batch(scene).expect("scene");
        let context = CommitContext {
            full_frame: true,
            color_depth: Some(sytui_engine::AnsiColorDepth::TrueColor),
            modes: Some(ParsedTerminalModes { cursor: true, mouse: false }),
            ..CommitContext::default()
        };
        (runtime, context)
    }

    /// Commit the scene in `viewport`.
    fn draw(runtime: &mut WorkerRuntime, context: &CommitContext, viewport: ViewportSnapshot) {
        let mut drawn = runtime.engine.try_fork_rich_for_commit(&mut Uncharged).expect("fork");
        let frame = compose_committed_scene(&mut drawn, runtime, context, viewport, &mut Uncharged)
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
        runtime.detached_context = Some(context.clone());
        runtime.committed_viewport = Some(viewport);
    }

    /// A footer of two lines whose text a terminal of 10x6 cells shows as pictures.
    fn shown_with_pictures(clear_on_exit: bool) -> (WorkerRuntime, Screen) {
        let (mut runtime, context) = worker((10, 6), clear_on_exit, &scene(ROWS, false));
        draw(&mut runtime, &context, VIEWPORT);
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

    /// What the terminal answers to such a write cannot be told. The app would send the lines again.
    #[test]
    fn lines_with_half_a_picture_command_count_as_printed_with_their_frame() {
        let (mut runtime, _) = shown_with_pictures(false);
        let state = Arc::<Mutex<SessionState>>::default();
        let notifier =
            WakeNotifier { handler: Arc::default(), dispatch: Arc::default(), hook: None };
        let change = FooterChange { rows: Some(3), lines: &["printed \x1b_Gi=1".to_owned()] };
        let cancel = AtomicBool::new(false);
        change_footer(&state, &Arc::default(), &notifier, &mut runtime, &cancel, change, None)
            .expect("they are on the terminal");
        let output: Vec<u8> = crate::lock::lock(&state)
            .output
            .iter()
            .flat_map(|record| record.bytes.clone())
            .collect();
        assert_eq!(String::from_utf8_lossy(&output).matches("printed").count(), 1);
    }

    /// What goes on around a resize, one piece of the worker's work or the terminal's at a time.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Step {
        /// The terminal gets another size, and the app has not heard of it.
        Resize(u16, u16),
        /// The app hears of it.
        Hear,
        Print,
        Frame,
        /// What the terminal was asked comes in.
        Answers,
    }

    struct App {
        runtime: WorkerRuntime,
        screen: Screen,
        printed: Vec<String>,
        context: CommitContext,
        /// The size the app lays out for.
        size: (u16, u16),
        /// The rows its footer may take.
        most: u16,
    }

    const SCREEN: (u16, u16) = (20, 12);

    impl App {
        /// Below `lines` lines of the shell.
        fn started(
            terminal: Emulated,
            clear_on_exit: bool,
            lines: u16,
            scene: &MutationBatch,
        ) -> Self {
            let (columns, rows) = SCREEN;
            let (mut runtime, context) = worker(SCREEN, clear_on_exit, scene);
            answer(&mut runtime.terminal, terminal.version());
            let mut screen = Screen::new(columns, rows);
            screen.terminal = terminal;
            let printed: Vec<String> = (0..lines).map(|line| format!("line {line}")).collect();
            for line in &printed {
                screen.apply(format!("{line}\r\n").as_bytes());
            }
            Self { runtime, screen, printed, context, size: SCREEN, most: VIEWPORT.rows }
        }

        fn drain(&mut self) {
            let output = self.runtime.terminal.take_output(usize::MAX).expect("output");
            self.screen.apply(&output);
        }

        fn run(&mut self, step: Step) {
            let cancel = AtomicBool::new(false);
            match step {
                Step::Resize(columns, rows) => {
                    tell_device(&self.runtime.terminal, columns, rows);
                    self.screen.resize(columns, rows);
                }
                Step::Hear => {
                    self.size = self.screen.size();
                    self.runtime.terminal.resize(self.size.0, self.size.1).expect("resize");
                    self.runtime.reset_frame_baselines();
                }
                Step::Print => {
                    let line = format!("line {}", self.printed.len());
                    let lines = std::slice::from_ref(&line);
                    self.runtime.terminal.write_above(lines, &cancel).expect("print");
                    self.printed.push(line);
                }
                Step::Frame => {
                    let viewport =
                        ViewportSnapshot { columns: self.size.0, rows: self.most.min(self.size.1) };
                    self.runtime.terminal.retire_moved_footer_graphics(&cancel);
                    draw(&mut self.runtime, &self.context, viewport);
                }
                Step::Answers => {
                    for answer in std::mem::take(&mut self.screen.answers) {
                        for record in InputParser::new().feed(answer.as_bytes(), 1).events {
                            self.runtime.terminal.observe_probe_record(&record).expect("answer");
                        }
                    }
                }
            }
            self.drain();
        }

        /// The app leaves, and the shell goes on.
        fn exit(mut self) -> Screen {
            redraw_kept_footer(&Arc::default(), &mut self.runtime, false);
            self.drain();
            leave(&mut self.runtime.terminal);
            self.drain();
            self.screen.apply(b"after\r\n");
            self.screen
        }
    }

    /// Two resizes, the second while the first is still being taken in.
    fn around(first: (u16, u16), second: (u16, u16)) -> Vec<Step> {
        use Step::{Answers, Frame, Hear, Print, Resize};
        let (first, second) = (Resize(first.0, first.1), Resize(second.0, second.1));
        vec![
            Frame, Answers, Frame, Print, Frame, Answers, //
            first, Print, Frame, Answers, Print, Hear, Print, Frame, Answers, Frame, Print, //
            second, Frame, Answers, Print, Hear, Answers, Frame, Answers, Frame, Answers,
        ]
    }

    /// What is wrong with the `screen` an app has left that printed `expected`.
    fn fault(screen: &Screen, mut expected: Vec<String>, clear: bool) -> Option<&'static str> {
        let text = screen.text();
        if !clear {
            expected.extend(["first".to_owned(), "second".to_owned()]);
        }
        expected.push("after".to_owned());
        let left: Vec<&String> = text.iter().filter(|row| !row.trim().is_empty()).collect();
        let last = text.iter().position(|row| row == "after").unwrap_or_default();
        if left != expected.iter().collect::<Vec<_>>() {
            Some("rows")
        } else if !clear && text[last - 2..last] != ["first", "second"] {
            Some("a blank row in or below the footer")
        } else if !screen.picture_rows().is_empty() {
            Some("pictures")
        } else {
            None
        }
    }

    /// Leave an app at each of the moments around a resize, and collect what is wrong then.
    fn leave_around_resizes(clear: bool) {
        let scene = scene(ROWS, false);
        let (mut pictures, mut faults) = (0, Vec::new());
        for (first, second, lines, prints) in [
            ((20, 6), SCREEN, 30, true),
            ((20, 16), (20, 6), 30, true),
            ((12, 12), (30, 9), 3, true),
            ((20, 6), SCREEN, 30, false),
        ] {
            let mut steps = around(first, second);
            // Without prints only the frames touch the footer.
            steps.retain(|step| prints || *step != Step::Print);
            let start = steps.iter().position(|step| matches!(step, Step::Resize(..)));
            for end in start.expect("a resize")..=steps.len() {
                for terminal in [Emulated::Ghostty, Emulated::Kitty] {
                    let steps = &steps[..end];
                    let mut app = App::started(terminal, clear, lines, &scene);
                    for step in steps {
                        app.run(*step);
                    }
                    pictures += usize::from(!app.screen.picture_rows().is_empty());
                    let printed = app.printed.clone();
                    let screen = app.exit();
                    if let Some(fault) = fault(&screen, printed, clear) {
                        let text = screen.text();
                        faults.push(format!(
                            "{fault}: {terminal:?}, {lines} lines, {steps:?}: {text:?}"
                        ));
                    }
                }
            }
        }
        assert!(
            faults.is_empty(),
            "{} faults: {:#?}",
            faults.len(),
            &faults[..faults.len().min(4)]
        );
        assert!(pictures >= 20, "the app left {pictures} times while pictures were shown");
    }

    #[test]
    fn a_kept_footer_is_whole_text_whenever_the_app_leaves_around_a_resize() {
        leave_around_resizes(false);
    }

    #[test]
    fn a_cleared_footer_is_gone_whenever_the_app_leaves_around_a_resize() {
        leave_around_resizes(true);
    }

    /// The footer has more rows at the width the terminal has by then.
    #[test]
    fn a_kept_footer_that_follows_its_content_is_whole_at_a_width_the_app_has_not_heard_of() {
        let scene = scene(["one two three", "four five six"], true);
        for terminal in [Emulated::Ghostty, Emulated::Kitty] {
            let mut app = App::started(terminal, false, 30, &scene);
            app.most = u16::MAX;
            for step in [Step::Frame, Step::Answers, Step::Frame, Step::Resize(8, 12)] {
                app.run(step);
            }
            let printed = app.printed.clone();
            let text = app.exit().text();
            assert_eq!(text[..printed.len()], printed, "{terminal:?}: {text:#?}");
            let end = text.iter().position(|row| row == "after").expect("the shell");
            let kept = ["one two", "three", "four", "five six"];
            assert_eq!(text[end - 4..end], kept, "{terminal:?}: {text:#?}");
        }
    }
}
