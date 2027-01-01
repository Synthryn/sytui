//! The committed-frame vocabulary and the cell frame's diff and ANSI output stage.

use std::fmt;

use crate::{
    AnsiEncodeError, AnsiEncodeOptions, AnsiFrame, CompositeFrame, CompositorError, EngineError,
    FrameDiff, FrameDiffError, GraphicsFramePlan, GraphicsFramePlanError, ScreenBuffer,
    ScreenSelection, TextRunError, UnicodeProfile, diff_frames,
};

/// A non-fatal notice that a frame rendered a styling choice approximately.
///
/// The frame still commits; the notice says what was approximated and why.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FrameWarning {
    code: &'static str,
    source_order: u64,
    message: &'static str,
}

impl FrameWarning {
    /// Create a warning from a stable code, source order and message.
    #[must_use]
    pub const fn new(code: &'static str, source_order: u64, message: &'static str) -> Self {
        Self { code, source_order, message }
    }

    /// Return the stable machine-readable diagnostic code.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.code
    }

    /// Return the paint source order the warning concerns.
    #[must_use]
    pub const fn source_order(&self) -> u64 {
        self.source_order
    }

    /// Return the human-readable explanation, including the remedy.
    #[must_use]
    pub const fn message(&self) -> &'static str {
        self.message
    }
}

/// Inputs selected for one coherent retained frame build.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FramePipelineOptions {
    /// Target terminal width in cells.
    pub columns: u16,
    /// Unicode profile used by text materialization.
    pub profile: UnicodeProfile,
    /// ANSI capabilities and output budget.
    pub ansi: AnsiEncodeOptions,
    /// Optional renderer-wide cell selection applied after composition.
    pub selection: Option<ScreenSelection>,
    /// The terminal may still prove graphics: a cell frame leaves the space of the cell
    /// fallbacks blank instead of drawing them, so the proof does not swap the layout under
    /// the first frame.
    pub graphics_pending: bool,
    /// A screen cell shows one image, not a stack of them (Kitty's placeholder cells, behind
    /// tmux): every image then holds what the images beneath it show.
    pub one_image_per_cell: bool,
    /// The terminal continues the colour of the first and last column into its window margin.
    pub edge_cells_fill_margin: bool,
    /// What a frame draws that changes some cells or takes the caret to another row.
    pub redraw: Redraw,
    /// How the text of the cells is sent.
    pub sent_text: SentText,
}

/// What a frame draws that differs from the one before.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Redraw {
    /// The cells that differ, and the caret.
    #[default]
    ChangedCells,
    /// Everything, as with [`AnsiEncodeOptions::full_frame`]: the last frame may stand on other rows
    /// of the screen by now.
    AllRows,
}

/// How the text of the cells reaches the terminal.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum SentText {
    /// In the order it is read, with blanks where a picture draws it.
    #[default]
    AsRead,
    /// In the order it is seen, for a terminal that turns no right-to-left text.
    AsSeen,
    /// In the order it is read, with the words of pictures of text hidden beneath them, for the
    /// terminal's own selection and links.
    UnderPictures,
}

impl FramePipelineOptions {
    /// Construct options using the default Unicode and ANSI profiles.
    #[must_use]
    pub fn new(columns: u16) -> Self {
        Self {
            columns,
            profile: crate::default_unicode_profile(),
            ansi: AnsiEncodeOptions::default(),
            selection: None,
            graphics_pending: false,
            one_image_per_cell: false,
            edge_cells_fill_margin: false,
            redraw: Redraw::ChangedCells,
            sent_text: SentText::AsRead,
        }
    }

    /// Replace the Unicode profile used by this build.
    #[must_use]
    pub const fn with_profile(mut self, profile: UnicodeProfile) -> Self {
        self.profile = profile;
        self
    }

    /// Replace ANSI encoding options.
    #[must_use]
    pub fn with_ansi(mut self, ansi: AnsiEncodeOptions) -> Self {
        self.ansi = ansi;
        self
    }

    /// Replace the renderer-wide selection applied to the composed screen.
    #[must_use]
    pub const fn with_selection(mut self, selection: Option<ScreenSelection>) -> Self {
        self.selection = selection;
        self
    }
}

/// All products of one accepted retained revision.
///
/// Paint is retained even when graphics are unavailable or exceed their budget.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FramePaintSnapshot {
    /// Paint list shared with the retained frame.
    pub paint: std::sync::Arc<crate::PaintIR>,
    /// Scratch bytes used while validating the paint list.
    pub validation_scratch: usize,
    geometry: Option<crate::PixelGeometryIdentity>,
    canvas: Option<crate::AnsiColor>,
}

impl FramePaintSnapshot {
    /// Create a snapshot from paint, validation scratch and optional geometry identity.
    #[must_use]
    pub fn new(
        paint: crate::PaintIR,
        validation_scratch: usize,
        geometry: Option<crate::PixelGeometryIdentity>,
    ) -> Self {
        Self { paint: std::sync::Arc::new(paint), validation_scratch, geometry, canvas: None }
    }

    /// Set the page's own background; see [`AnsiEncodeOptions::canvas`].
    #[must_use]
    pub const fn with_canvas(mut self, canvas: Option<crate::AnsiColor>) -> Self {
        self.canvas = canvas;
        self
    }

    /// Return the immutable post-layout paint list.
    #[must_use]
    pub fn paint(&self) -> &crate::PaintIR {
        &self.paint
    }

    /// Pixel witness for device-coordinate paint; absent for cell-coordinate paint.
    #[must_use]
    pub const fn geometry(&self) -> Option<&crate::PixelGeometryIdentity> {
        self.geometry.as_ref()
    }

    /// Return the bytes of rich style storage the paint retains, or `None` on overflow.
    #[must_use]
    pub fn rich_style_bytes(&self) -> Option<usize> {
        self.paint.rich_style_bytes(crate::RichStyleMeasure::Resident)
    }
}

/// All products of one accepted retained revision.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommittedFrame {
    revision: u64,
    composite: CompositeFrame,
    diff: FrameDiff,
    ansi: AnsiFrame,
    graphics: GraphicsFramePlan,
    paint_snapshot: FramePaintSnapshot,
}

impl CommittedFrame {
    /// Return this frame's paint, including on cell-only and graphics-fallback routes.
    #[must_use]
    pub const fn paint_snapshot(&self) -> &FramePaintSnapshot {
        &self.paint_snapshot
    }

    /// Return the retained revision represented by this frame.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the non-fatal warnings raised while composing this frame.
    #[must_use]
    pub fn warnings(&self) -> &[FrameWarning] {
        self.composite.warnings()
    }

    /// Return the composed cell frame.
    #[must_use]
    pub const fn composite(&self) -> &CompositeFrame {
        &self.composite
    }

    /// Return the screen diff from the previous committed frame.
    #[must_use]
    pub const fn diff(&self) -> &FrameDiff {
        &self.diff
    }

    /// Return encoded terminal bytes for this frame outcome.
    #[must_use]
    pub const fn ansi(&self) -> &AnsiFrame {
        &self.ansi
    }

    /// Return renderer-neutral graphics work retained for this frame.
    #[must_use]
    pub const fn graphics(&self) -> &GraphicsFramePlan {
        &self.graphics
    }

    /// Attach a validated graphics plan without changing the cell artifact.
    #[must_use]
    pub fn with_graphics(mut self, graphics: GraphicsFramePlan) -> Self {
        self.graphics = graphics;
        self
    }

    /// Return the composed screen.
    #[must_use]
    pub const fn screen(&self) -> &ScreenBuffer {
        self.composite.screen()
    }

    /// Return whether this revision produced no terminal operations.
    #[must_use]
    pub fn is_noop(&self) -> bool {
        self.diff.is_noop()
    }
}

/// Errors returned before a committed frame outcome can be published.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum FramePipelineError {
    /// The retained tree could not be traversed consistently.
    Engine(EngineError),
    /// Text materialization rejected the bounded input.
    Text(TextRunError),
    /// Surface composition rejected a frame or clip.
    Composition(CompositorError),
    /// Screen diffing rejected a bounded operation.
    Diff(FrameDiffError),
    /// ANSI encoding rejected capabilities or output size.
    Ansi(AnsiEncodeError),
    /// Renderer-neutral graphics planning rejected a bounded frame artifact.
    Graphics(GraphicsFramePlanError),
}

impl fmt::Display for FramePipelineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Engine(error) => error.fmt(f),
            Self::Text(error) => error.fmt(f),
            Self::Composition(error) => error.fmt(f),
            Self::Diff(error) => error.fmt(f),
            Self::Ansi(error) => error.fmt(f),
            Self::Graphics(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for FramePipelineError {}

impl From<EngineError> for FramePipelineError {
    fn from(error: EngineError) -> Self {
        Self::Engine(error)
    }
}

impl From<TextRunError> for FramePipelineError {
    fn from(error: TextRunError) -> Self {
        Self::Text(error)
    }
}

impl From<CompositorError> for FramePipelineError {
    fn from(error: CompositorError) -> Self {
        Self::Composition(error)
    }
}

impl From<FrameDiffError> for FramePipelineError {
    fn from(error: FrameDiffError) -> Self {
        Self::Diff(error)
    }
}

impl From<AnsiEncodeError> for FramePipelineError {
    fn from(error: AnsiEncodeError) -> Self {
        Self::Ansi(error)
    }
}

impl From<GraphicsFramePlanError> for FramePipelineError {
    fn from(error: GraphicsFramePlanError) -> Self {
        Self::Graphics(error)
    }
}

/// # Errors
///
/// Returns [`FramePipelineError`] when the input or the current state is rejected.
pub fn finish_frame(
    previous: Option<&crate::CompositeFrame>,
    revision: u64,
    mut composite: CompositeFrame,
    options: &FramePipelineOptions,
    paint_snapshot: FramePaintSnapshot,
    diagnostics: &mut crate::frame_trace::FrameDiagnostics,
) -> Result<CommittedFrame, FramePipelineError> {
    diagnostics.enter(crate::FramePhase::Damage);
    if options.selection.is_some() {
        composite.apply_selection(options.selection);
    }
    let recolored = composite.restyles_selection(options.ansi.selection_colors, previous);
    composite.arrange_for(options.sent_text, previous);
    let same_screen = previous.is_some_and(|frame| frame.sends_the_cells_of(&composite));
    let previous_screen = previous.map(CompositeFrame::sent_screen);
    let screen = composite.sent_screen();
    // Control-free output cannot seek back to a changed cell. Rebuild the
    // complete screen for plain or cursor-less routes so the stream remains a
    // usable snapshot instead of a sparse patch.
    let diff = {
        let _span = crate::Span::start(crate::Stage::Diff);
        if options.ansi.full_frame || options.ansi.plain_output || !options.ansi.capabilities.cursor
        {
            diff_frames(None, screen)?
        } else if !recolored && same_screen {
            crate::FrameDiff::no_op(screen.columns(), screen.rows())
        } else if let Some(grid) = options.ansi.scroll_grid.filter(|grid| {
            (usize::from(grid.columns), usize::from(grid.rows)) == (screen.columns(), screen.rows())
        }) {
            crate::frame_diff::diff_frames_scrolling(
                previous_screen,
                screen,
                grid.side_margins,
                recolored,
            )?
        } else {
            crate::frame_diff::diff_screens(previous_screen, screen, recolored)?
        }
    };
    let caret_row = |frame: &CompositeFrame| {
        frame.sent_caret(true).or_else(|| frame.sent_caret(false)).map(|(row, _)| row)
    };
    // The way to another row counts rows as well.
    let redraws = options.redraw == Redraw::AllRows
        && !options.ansi.plain_output
        && previous
            .is_some_and(|frame| !diff.is_noop() || caret_row(frame) != caret_row(&composite));
    let diff = if redraws { diff_frames(None, screen)? } else { diff };
    let full_frame = options.ansi.full_frame || redraws;
    let was = |visible| previous.and_then(|frame| frame.sent_caret(visible));
    let diff = diff
        .with_caret(composite.sent_caret(true), was(true))
        .with_hidden_caret(composite.sent_caret(false), was(false));
    let repaints_blind =
        previous.is_none() && !options.ansi.plain_output && options.ansi.capabilities.cursor;
    let diff = if full_frame || repaints_blind { diff.with_unknown_cursor() } else { diff };
    let shape_of = |frame: &CompositeFrame| {
        frame
            .cursor()
            .filter(|cursor| cursor.visible())
            .map(sytui_engine_text::CursorLocation::shape)
    };
    let diff = diff.with_cursor_shapes(shape_of(&composite), previous.and_then(shape_of));
    // A hidden cursor's colour was reset, so showing it again says the colour anew.
    let color_of = |frame: &CompositeFrame| {
        frame
            .cursor()
            .filter(|cursor| cursor.visible())
            .and_then(sytui_engine_text::CursorLocation::color)
    };
    let diff = diff.with_cursor_colors(color_of(&composite), previous.and_then(color_of));
    diagnostics.enter(crate::FramePhase::Output);
    let _ansi_span = crate::Span::start(crate::Stage::Ansi);
    // A blank frame clears too: after a resize the terminal still shows the rows it kept.
    let opens = previous.is_none()
        && !full_frame
        && !options.ansi.plain_output
        && options.ansi.capabilities.cursor;
    let resized = previous_screen
        .is_some_and(|old| (old.columns(), old.rows()) != (screen.columns(), screen.rows()));
    let clears = opens || resized || full_frame;
    let canvas = paint_snapshot.canvas.filter(|_| clears);
    let ansi = if opens || full_frame || canvas.is_some() {
        let mut ansi_options = options.ansi.clone();
        ansi_options.full_frame |= opens || full_frame;
        ansi_options.canvas = canvas;
        crate::encode_frame_diff_with_options(&diff, &ansi_options)?
    } else {
        crate::encode_frame_diff_with_options(&diff, &options.ansi)?
    };
    Ok(CommittedFrame {
        revision,
        composite,
        diff,
        ansi,
        graphics: GraphicsFramePlan::empty().with_revision(revision),
        paint_snapshot,
    })
}
