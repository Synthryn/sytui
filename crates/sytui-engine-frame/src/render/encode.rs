//! Turns a frame diff into ANSI bytes.

use crate::scroll::ScrollShift;

use super::{
    AnsiColorDepth, AnsiEncodeError, AnsiEncodeOptions, AnsiEncoder, AnsiFrame, AnsiFrameSpan,
    AnsiStyle, BEGIN_SYNCHRONIZED_OUTPUT, CARET_SHAPE_BAR, CARET_SHAPE_DEFAULT, CLEAR_AND_HOME,
    DiffOperation, END_LINK, END_SYNCHRONIZED_OUTPUT, FrameDiff, HIDE_CURSOR, RESET_STYLE,
    SHOW_CURSOR, SpanPatch, SpanReplacement, StyleSpanReplacement, ansi_patch_style, color_code,
    fmt, push_underline_style, readable_pair, sgr, style_sequence, text_scale,
};

/// Encode a frame diff with default ANSI capabilities.
///
/// # Errors
///
/// Returns an error when the diff dimensions or output exceed encoder limits.
pub fn encode_frame_diff(diff: &FrameDiff) -> Result<AnsiFrame, AnsiEncodeError> {
    AnsiEncoder::default().encode(diff)
}

/// Encode a frame diff with explicit options.
///
/// # Errors
///
/// Returns an error when the diff dimensions or output exceed `options` limits.
pub fn encode_frame_diff_with_options(
    diff: &FrameDiff,
    options: &AnsiEncodeOptions,
) -> Result<AnsiFrame, AnsiEncodeError> {
    let (columns, rows) = diff.dimensions();
    let columns_u16 =
        u16::try_from(columns).map_err(|_| AnsiEncodeError::InvalidDimensions { columns, rows })?;
    let rows_u16 =
        u16::try_from(rows).map_err(|_| AnsiEncodeError::InvalidDimensions { columns, rows })?;
    if options.maximum_bytes == 0 && !diff.is_noop() {
        return Err(AnsiEncodeError::OutputLimitExceeded { actual: 1, maximum: 0 });
    }

    let mut output = String::new();
    let mut spans = Vec::new();
    let mut plain_cursor = PlainCursor::default();
    let mut carry = TerminalCarry::default();
    let mut replacement_context = ReplacementContext {
        output: ReplacementOutput {
            output: &mut output,
            spans: &mut spans,
            plain_cursor: &mut plain_cursor,
            carry: &mut carry,
        },
        options,
        columns,
        rows,
    };
    let resized = diff
        .operations()
        .first()
        .is_some_and(|operation| matches!(operation, DiffOperation::Resize { .. }));
    let full_frame = options.full_frame || resized;
    // A frame whose cells did not change still re-parks the cursor when the caret moved: on a
    // graphics route focus changes are images, so the caret can leave with an empty cell diff.
    let reparks_cursor =
        diff.caret_changed() && options.capabilities.cursor && !options.plain_output;
    // Text drawn as pixels can change colour without changing a cell.
    let recolors_caret = options.caret_color
        && diff.cursor_color() != diff.previous_cursor_color()
        && options.capabilities.cursor
        && !options.plain_output;
    let writes = !diff.is_noop() || options.full_frame || reparks_cursor || recolors_caret;
    // The clear belongs inside the synchronized block so the blank frame is never shown.
    let cleared = writes && full_frame && !options.plain_output && options.capabilities.cursor;
    if writes {
        if options.capabilities.synchronized_output && !options.plain_output {
            replacement_context.output.output.push_str(BEGIN_SYNCHRONIZED_OUTPUT);
        }
        if cleared {
            replacement_context.output.output.push_str(CLEAR_AND_HOME);
        }
        if let Some(shift) = diff.scroll().filter(|_| !options.plain_output) {
            push_scroll(&mut replacement_context.output, shift, (columns, rows));
        }
        for operation in diff.operations() {
            match operation {
                DiffOperation::Resize { .. } => {}
                // The clear already left the blanks a concealed span would write.
                DiffOperation::ReplaceSpan(replacement)
                    if cleared && replacement.new.as_ref().is_some_and(clear_shows) => {}
                DiffOperation::ReplaceSpan(replacement) => {
                    encode_replacement(&mut replacement_context, replacement)?;
                }
                DiffOperation::ReplaceStyle(replacement) => {
                    encode_style_replacement(&mut replacement_context, replacement)?;
                }
            }
            check_output_limit(replacement_context.output.output.len(), options.maximum_bytes)?;
        }
        if !options.plain_output {
            close_link(
                replacement_context.output.output,
                &mut replacement_context.output.carry.link,
            );
            replacement_context.output.output.push_str(RESET_STYLE);
        }
        // The terminal cursor is the text caret: park it after every frame because the
        // patches above leave it wherever the last write ended.
        if options.capabilities.cursor && !options.plain_output {
            match diff.cursor() {
                Some((row, column)) => {
                    replacement_context.output.output.push_str(CARET_SHAPE_BAR);
                    replacement_context.output.output.push_str(&cursor_position(row, column));
                    replacement_context.output.output.push_str(SHOW_CURSOR);
                    // Restated while unchanged: a terminal's own theme change replaces the
                    // cursor colour without telling the application.
                    if options.caret_color && (diff.cursor_color().is_some() || recolors_caret) {
                        push_cursor_color(replacement_context.output.output, diff.cursor_color());
                    }
                }
                None if diff.cursor_was_visible() => {
                    replacement_context.output.output.push_str(HIDE_CURSOR);
                    replacement_context.output.output.push_str(CARET_SHAPE_DEFAULT);
                    if options.caret_color && diff.previous_cursor_color().is_some() {
                        push_cursor_color(replacement_context.output.output, None);
                    }
                }
                None => {}
            }
        }
        if options.capabilities.synchronized_output && !options.plain_output {
            replacement_context.output.output.push_str(END_SYNCHRONIZED_OUTPUT);
        }
        check_output_limit(replacement_context.output.output.len(), options.maximum_bytes)?;
    }
    Ok(AnsiFrame {
        ansi: output,
        columns: columns_u16,
        rows: rows_u16,
        spans,
        clears_screen: cleared,
    })
}

/// Whether a cleared screen already shows what writing `patch` would.
fn clear_shows(patch: &SpanPatch) -> bool {
    !patch.selected
        && !patch.cursor
        && super::blank_look(patch.style) == Some((crate::AnsiColor::Default, true))
}

fn encode_style_replacement(
    context: &mut ReplacementContext<'_>,
    replacement: &StyleSpanReplacement,
) -> Result<(), AnsiEncodeError> {
    // Fill cells are never part of a link.
    close_link(context.output.output, &mut context.output.carry.link);
    let carried = if context.options.capabilities.cursor {
        TerminalCarry::default()
    } else {
        std::mem::take(context.output.carry)
    };
    if replacement.width == 0
        || replacement.row >= context.rows
        || replacement.column >= context.columns
        || replacement.width > context.columns.saturating_sub(replacement.column)
    {
        return Err(AnsiEncodeError::InvalidOperation {
            row: replacement.row,
            column: replacement.column,
        });
    }
    let depth = context.options.capabilities.color_depth;
    if context.options.plain_output {
        plain_position(
            context.output.output,
            context.output.plain_cursor,
            replacement.row,
            replacement.column,
        );
    } else if context.options.capabilities.cursor {
        let cursor = context.output.carry.cursor.take();
        write_cursor(context.output.output, cursor, replacement.row, replacement.column);
        write_style(
            context.output.output,
            &mut context.output.carry.pen,
            context.options.styles.get(replacement.style),
            depth,
        );
    } else {
        if carried.style.is_some() {
            context.output.output.push_str(RESET_STYLE);
        }
        plain_position(
            context.output.output,
            context.output.plain_cursor,
            replacement.row,
            replacement.column,
        );
        context
            .output
            .output
            .push_str(&style_sequence(context.options.styles.get(replacement.style), depth));
    }
    push_blanks(context.output.output, replacement.width);
    context.output.plain_cursor.column = replacement.column.saturating_add(replacement.width);
    if context.options.capabilities.cursor && !context.options.plain_output {
        context.output.carry.cursor =
            Some((replacement.row, replacement.column.saturating_add(replacement.width)));
    } else if !context.options.plain_output {
        context.output.output.push_str(RESET_STYLE);
    }
    Ok(())
}

struct ReplacementOutput<'a> {
    output: &'a mut String,
    spans: &'a mut Vec<AnsiFrameSpan>,
    plain_cursor: &'a mut PlainCursor,
    carry: &'a mut TerminalCarry,
}

/// Terminal state earlier patches deliberately left behind.
///
/// A patch of single-width ASCII or box-drawing text ends with the cursor
/// exactly one cell past its text, and omitting the trailing reset leaves its
/// style active. The next patch skips the cursor move (or uses a short relative
/// one on the same row) and writes only the SGR attributes that differ.
/// Anything else (wide or other non-ASCII text, cursor placement) leaves no
/// cursor to carry.
#[derive(Default)]
struct TerminalCarry {
    cursor: Option<(usize, usize)>,
    /// Cursorless output: the style sequence a previous patch left active.
    style: Option<String>,
    /// Positioned output: the SGR state the terminal is known to be in, so style
    /// changes are written as deltas. `None` until the frame writes its first style.
    pen: Option<AnsiStyle>,
    /// The OSC 8 link target id written text currently joins; zero when none is open.
    link: u32,
}

struct ReplacementContext<'a> {
    output: ReplacementOutput<'a>,
    options: &'a AnsiEncodeOptions,
    columns: usize,
    rows: usize,
}

fn encode_replacement(
    context: &mut ReplacementContext<'_>,
    replacement: &SpanReplacement,
) -> Result<(), AnsiEncodeError> {
    let row = replacement.row;
    let column = replacement.column;
    let old_width = replacement.old_width;
    let new = replacement.new.as_ref();
    let options = context.options;
    let columns = context.columns;
    let rows = context.rows;
    if row >= rows || column >= columns {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    if options.plain_output {
        return encode_plain_replacement(&mut context.output, row, column, old_width, new, columns);
    }
    if !options.capabilities.cursor {
        return encode_non_positioned_replacement(
            &mut context.output,
            row,
            column,
            old_width,
            new,
            options,
            columns,
        );
    }
    let carry = &mut *context.output.carry;
    let cursor = carry.cursor.take();
    let depth = options.capabilities.color_depth;
    if let Some(patch) = new {
        if patch.width == 0 || column.saturating_add(patch.width) > columns {
            return Err(AnsiEncodeError::InvalidOperation { row, column });
        }
        if old_width > columns.saturating_sub(column) {
            return Err(AnsiEncodeError::InvalidOperation { row, column });
        }
        if cursor != Some((row, column)) {
            close_link(context.output.output, &mut carry.link);
        }
        write_cursor(context.output.output, cursor, row, column);
        let style = patch_style(options, patch);
        write_style(context.output.output, &mut carry.pen, style, depth);
        // A terminal that draws it narrower would keep old cells beside it: blank them first.
        let blanked = may_draw_narrower(patch, style);
        if blanked {
            close_link(context.output.output, &mut carry.link);
            push_blanks(context.output.output, patch.width);
            if old_width > patch.width {
                reset_pen(context.output.output, &mut carry.pen);
                push_blanks(context.output.output, old_width - patch.width);
            }
            // Absolute: blanks that reach the last column leave the cursor on it, not past it.
            context.output.output.push_str(&cursor_position(row, column));
            write_style(context.output.output, &mut carry.pen, style, depth);
        }
        write_link(context.output.output, &mut carry.link, patch_link(options, patch, style));
        let byte_start = context.output.output.len();
        push_patch_text(context.output.output, patch, style);
        let byte_end = context.output.output.len();
        if byte_start < byte_end {
            context.output.spans.push(AnsiFrameSpan {
                row,
                column,
                width: patch.width,
                byte_start,
                byte_end,
            });
        }
        let clears_tail = !blanked && old_width > patch.width;
        if clears_tail {
            close_link(context.output.output, &mut carry.link);
            reset_pen(context.output.output, &mut carry.pen);
            push_blanks(context.output.output, old_width - patch.width);
        }
        // A concealed patch wrote exactly its width in blanks, whatever its text holds.
        if style.conceal
            || cursor_is_predictable(&patch.text, patch.width / text_scale(patch.style))
        {
            // Leave the style active; the next patch continues it, or the frame trailer resets.
            carry.cursor = Some((row, column.saturating_add(patch.width.max(old_width))));
        }
    } else {
        if old_width > columns.saturating_sub(column) {
            return Err(AnsiEncodeError::InvalidOperation { row, column });
        }
        close_link(context.output.output, &mut carry.link);
        write_cursor(context.output.output, cursor, row, column);
        reset_pen(context.output.output, &mut carry.pen);
        push_blanks(context.output.output, old_width);
        carry.cursor = Some((row, column.saturating_add(old_width)));
    }
    Ok(())
}

#[derive(Default)]
struct PlainCursor {
    row: usize,
    column: usize,
    initialized: bool,
}

fn encode_plain_replacement(
    context: &mut ReplacementOutput<'_>,
    row: usize,
    column: usize,
    old_width: usize,
    new: Option<&SpanPatch>,
    columns: usize,
) -> Result<(), AnsiEncodeError> {
    let width = new.map_or(old_width, |patch| patch.width);
    if width == 0 || column.saturating_add(width) > columns {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    if new.is_some() && old_width > columns.saturating_sub(column) {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    plain_position(context.output, context.plain_cursor, row, column);
    if let Some(patch) = new {
        let byte_start = context.output.len();
        if draws_nothing(&patch.text) {
            push_blanks(context.output, patch.width);
        } else {
            context.output.push_str(&patch.text);
        }
        let byte_end = context.output.len();
        if byte_start < byte_end {
            context.spans.push(AnsiFrameSpan {
                row,
                column,
                width: patch.width,
                byte_start,
                byte_end,
            });
        }
        push_blanks(context.output, old_width.saturating_sub(patch.width));
        context.plain_cursor.column = column.saturating_add(old_width.max(patch.width));
    } else {
        push_blanks(context.output, old_width);
        context.plain_cursor.column = column.saturating_add(old_width);
    }
    Ok(())
}

fn encode_non_positioned_replacement(
    context: &mut ReplacementOutput<'_>,
    row: usize,
    column: usize,
    old_width: usize,
    new: Option<&SpanPatch>,
    options: &AnsiEncodeOptions,
    columns: usize,
) -> Result<(), AnsiEncodeError> {
    let width = new.map_or(old_width, |patch| patch.width);
    if width == 0 || column.saturating_add(width) > columns {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    if new.is_some() && old_width > columns.saturating_sub(column) {
        return Err(AnsiEncodeError::InvalidOperation { row, column });
    }
    // Line breaks and gap fill are unstyled: close any style the previous patch left active
    // unless this patch starts exactly where that one ended.
    let adjacent = context.plain_cursor.initialized
        && context.plain_cursor.row == row
        && context.plain_cursor.column == column;
    let mut active = std::mem::take(&mut context.carry.style);
    if !adjacent {
        close_link(context.output, &mut context.carry.link);
        if active.take().is_some() {
            context.output.push_str(RESET_STYLE);
        }
    }
    plain_position(context.output, context.plain_cursor, row, column);
    if let Some(patch) = new {
        let patch_style = patch_style(options, patch);
        let style = style_sequence(patch_style, options.capabilities.color_depth);
        if active.as_deref() != Some(style.as_str()) {
            context.output.push_str(&style);
        }
        write_link(
            context.output,
            &mut context.carry.link,
            patch_link(options, patch, patch_style),
        );
        let byte_start = context.output.len();
        push_patch_text(context.output, patch, patch_style);
        let byte_end = context.output.len();
        if byte_start < byte_end {
            context.spans.push(AnsiFrameSpan {
                row,
                column,
                width: patch.width,
                byte_start,
                byte_end,
            });
        }
        let clears_tail = old_width > patch.width;
        if clears_tail {
            close_link(context.output, &mut context.carry.link);
            context.output.push_str(RESET_STYLE);
            push_blanks(context.output, old_width - patch.width);
        } else {
            // Leave the style active; the next patch continues it, resets it, or the frame
            // trailer does.
            context.carry.style = Some(style);
        }
        context.plain_cursor.column = column.saturating_add(old_width.max(patch.width));
    } else {
        close_link(context.output, &mut context.carry.link);
        if active.is_some() {
            context.output.push_str(RESET_STYLE);
        }
        push_blanks(context.output, old_width);
        context.plain_cursor.column = column.saturating_add(old_width);
    }
    Ok(())
}

/// The style a patch's cells are written in.
fn patch_style(options: &AnsiEncodeOptions, patch: &SpanPatch) -> AnsiStyle {
    let style = ansi_patch_style(options.styles.get(patch.style), patch.selected, options);
    readable_pair(style, &patch.text, options.capabilities.color_depth)
}

/// Whether a terminal's width table may give `patch` fewer columns than it owns. East Asian
/// ideographs, kana, Hangul and fullwidth forms are two columns in every table; emoji, sequences
/// with a variation selector and joined scripts are not.
fn may_draw_narrower(patch: &SpanPatch, style: AnsiStyle) -> bool {
    if patch.width < 2
        || style.conceal
        || text_scale(patch.style) > 1
        || patch.text.is_ascii()
        || draws_nothing(&patch.text)
    {
        return false;
    }
    let mut characters = patch.text.chars();
    let (first, more) = (characters.next(), characters.next());
    more.is_some()
        || !first.is_some_and(|character| {
            matches!(
                character,
                '\u{1100}'..='\u{115f}'
                    | '\u{2e80}'..='\u{a4cf}'
                    | '\u{ac00}'..='\u{d7a3}'
                    | '\u{f900}'..='\u{faff}'
                    | '\u{fe30}'..='\u{fe4f}'
                    | '\u{ff00}'..='\u{ff60}'
                    | '\u{ffe0}'..='\u{ffe6}'
                    | '\u{20000}'..='\u{3fffd}'
            )
        })
}

/// Return to the default style, unless the terminal is known to be in it.
fn reset_pen(output: &mut String, pen: &mut Option<AnsiStyle>) {
    if *pen != Some(AnsiStyle::plain()) {
        output.push_str(RESET_STYLE);
        *pen = Some(AnsiStyle::plain());
    }
}

/// Move a block of rows with delete or insert line at its top row, which leaves the rows below
/// the block alone inside a scroll region. The rows left behind take the default background. A
/// block between side margins scrolls as a whole (SU and SD).
fn push_scroll(
    context: &mut ReplacementOutput<'_>,
    shift: ScrollShift,
    (columns, rows): (usize, usize),
) {
    reset_pen(context.output, &mut context.carry.pen);
    let block = shift.right - shift.left < columns;
    // Delete and insert line start at the cursor, so only a whole block needs its upper margin.
    let margins = shift.bottom < rows || (block && shift.top > 0);
    if margins {
        let region = format!("\x1b[{};{}r", shift.top + 1, shift.bottom);
        context.output.push_str(&region);
    }
    let (up, lines) = (shift.lines > 0, shift.lines.unsigned_abs());
    let moved = if block {
        let final_byte = if up { 'S' } else { 'T' };
        let (left, right) = (shift.left + 1, shift.right);
        format!("\x1b[?69h\x1b[{left};{right}s\x1b[{lines}{final_byte}\x1b[?69l")
    } else {
        let final_byte = if up { 'M' } else { 'L' };
        format!("{}\x1b[{lines}{final_byte}", cursor_position(shift.top, 0))
    };
    context.output.push_str(&moved);
    if margins {
        context.output.push_str("\x1b[r");
    }
}

fn push_blanks(output: &mut String, count: usize) {
    output.extend(std::iter::repeat_n(' ', count));
}

fn plain_position(output: &mut String, cursor: &mut PlainCursor, row: usize, column: usize) {
    if !cursor.initialized {
        for _ in 0..row {
            output.push('\n');
        }
        for _ in 0..column {
            output.push(' ');
        }
        cursor.initialized = true;
        cursor.row = row;
        cursor.column = column;
        return;
    }
    if row > cursor.row {
        for _ in 0..row.saturating_sub(cursor.row) {
            output.push('\n');
        }
        cursor.row = row;
        cursor.column = 0;
    }
    if row == cursor.row && column > cursor.column {
        for _ in 0..column.saturating_sub(cursor.column) {
            output.push(' ');
        }
    }
}

fn check_output_limit(actual: usize, maximum: usize) -> Result<(), AnsiEncodeError> {
    if actual > maximum {
        return Err(AnsiEncodeError::OutputLimitExceeded { actual, maximum });
    }
    Ok(())
}

/// The link a patch's cells join: none unless the terminal takes OSC 8, and never on blanks
/// standing in for concealed glyphs.
fn patch_link(options: &AnsiEncodeOptions, patch: &SpanPatch, style: AnsiStyle) -> u32 {
    if options.capabilities.osc8 && !options.plain_output && !style.conceal {
        patch.style.link()
    } else {
        0
    }
}

/// Make `want` the open OSC 8 link: close the one open, open the new one. An id missing from
/// the table writes unlinked text. The id goes with the address, so a terminal takes the parts
/// of a link that is on several lines, or was repainted in part, for one link.
fn write_link(output: &mut String, open: &mut u32, want: u32) {
    if *open == want {
        return;
    }
    close_link(output, open);
    if let Some(target) = sytui_engine_text::link_target(want) {
        output.push_str("\x1b]8;id=");
        output.push_str(&want.to_string());
        output.push(';');
        output.push_str(&target);
        output.push_str("\x1b\\");
        *open = want;
    }
}

/// Close the open OSC 8 link, if any.
fn close_link(output: &mut String, open: &mut u32) {
    if std::mem::take(open) != 0 {
        output.push_str(END_LINK);
    }
}

/// Write a patch's cells. A concealed patch writes blanks rather than relying on SGR 8, which not
/// every terminal honours: the glyphs would show a second time over the surface that draws them.
///
/// Visible text is written as exactly `width` columns. A proportional layout seats several narrow
/// letters in one cell, gives a wide letter two, and gives a double-width character one when its
/// glyph is narrow; a terminal advances by its own widths, so written as it is the extra columns
/// spill into cells the screen model holds as empty (which a later diff never clears) and the
/// wide letter leaves its second cell as it was.
// shortcut: a patch keeps the leading characters that fit its cells and blanks the rest. Text
// drawn as cells is laid out at terminal widths upstream, so only a proportional layout reaches
// the truncation.
fn push_patch_text(output: &mut String, patch: &SpanPatch, style: AnsiStyle) {
    if text_scale(patch.style) > 1 && !style.conceal && !draws_nothing(&patch.text) {
        // Kitty text sizing: the terminal draws the text in a block twice as wide and tall.
        push_sized_text(output, &patch.text);
    } else if style.conceal || draws_nothing(&patch.text) {
        push_blanks(output, patch.width);
    } else if patch.text.len() != patch.width
        && patch.text.bytes().all(|byte| matches!(byte, 0x20..=0x7e))
    {
        output.extend(patch.text.chars().take(patch.width));
        push_blanks(output, patch.width.saturating_sub(patch.text.len()));
    } else if patch.text.is_ascii() || cursor_is_predictable(&patch.text, patch.width) {
        output.push_str(&patch.text);
    } else {
        push_fitting_clusters(output, &patch.text, patch.width);
    }
}

/// Kitty text sizing with the width of every cluster stated, so the terminal does not have to
/// agree with this library about how wide an emoji or a joined script is. `w=` is at most 7.
fn push_sized_text(output: &mut String, text: &str) {
    let profile = sytui_engine_text::default_unicode_profile();
    for cluster in sytui_engine_text::segment_utf8(text.as_bytes(), profile).clusters() {
        let width = cluster.width.clamp(1, 7);
        for part in ["\x1b]66;s=2:w=", &width.to_string(), ";", &cluster.text, "\x1b\\"] {
            output.push_str(part);
        }
    }
}

/// Write the leading clusters of `text` that fit in `width` columns, then blanks up to `width`.
fn push_fitting_clusters(output: &mut String, text: &str, width: usize) {
    let profile = sytui_engine_text::default_unicode_profile();
    let mut used = 0;
    for cluster in sytui_engine_text::segment_utf8(text.as_bytes(), profile).clusters() {
        let next = used + cluster.width;
        if next > width {
            break;
        }
        output.push_str(&cluster.text);
        used = next;
    }
    push_blanks(output, width - used);
}

/// Whether a terminal draws nothing for `text` and leaves its cursor where it is: a zero-width
/// space, a lone joiner, a soft hyphen. Layout still gives such a cluster a cell, which must then
/// be painted as a blank or it keeps whatever the terminal held there.
fn draws_nothing(text: &str) -> bool {
    !text.is_ascii() && sytui_engine_text::default_unicode_profile().cell_width(text) == 0
}

/// Whether printing `text` leaves the cursor exactly `width` cells to the right on every terminal.
///
/// Printable ASCII is unambiguous; box-drawing and block elements are the
/// borders and fills the engine paints, which terminals draw one cell wide.
/// Other non-ASCII text (wide, emoji, combining) is re-addressed instead.
fn cursor_is_predictable(text: &str, width: usize) -> bool {
    text.chars().count() == width
        && text.chars().all(|ch| matches!(ch, '\u{20}'..='\u{7e}' | '\u{2500}'..='\u{259f}'))
}

/// Move to `(row, column)`: nothing when the cursor is already there, a relative move
/// along the same row, otherwise an absolute address.
fn write_cursor(output: &mut String, cursor: Option<(usize, usize)>, row: usize, column: usize) {
    match cursor {
        Some((cursor_row, cursor_column)) if cursor_row == row && cursor_column == column => {}
        Some((cursor_row, cursor_column)) if cursor_row == row && cursor_column < column => {
            match column - cursor_column {
                1 => output.push_str("\x1b[C"),
                gap => {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "formatting into an in-memory buffer cannot fail"
                    )]
                    let _ = fmt::Write::write_fmt(output, format_args!("\x1b[{gap}C"));
                }
            }
        }
        _ => output.push_str(&cursor_position(row, column)),
    }
}

/// Make `target` the active SGR state, as the shorter of a delta from the
/// known state and a full reset-and-set sequence.
fn write_style(
    output: &mut String,
    pen: &mut Option<AnsiStyle>,
    target: AnsiStyle,
    depth: AnsiColorDepth,
) {
    match *pen {
        Some(active) if active == target => {}
        Some(active) => {
            let delta = style_delta(active, target, depth);
            let full = style_sequence(target, depth);
            if delta.len() < full.len() {
                output.push_str(&delta);
            } else {
                output.push_str(&full);
            }
        }
        None => output.push_str(&style_sequence(target, depth)),
    }
    *pen = Some(target);
}

fn style_delta(active: AnsiStyle, target: AnsiStyle, depth: AnsiColorDepth) -> String {
    let mut codes: Vec<String> = Vec::new();
    if (active.bold && !target.bold) || (active.dim && !target.dim) {
        // SGR 22 clears bold and dim together, so set back whichever is still wanted.
        codes.push(String::from("22"));
        if target.bold {
            codes.push(String::from("1"));
        }
        if target.dim {
            codes.push(String::from("2"));
        }
    } else {
        if target.bold && !active.bold {
            codes.push(String::from("1"));
        }
        if target.dim && !active.dim {
            codes.push(String::from("2"));
        }
    }
    for (was, now, on, off) in [
        (active.italic, target.italic, "3", "23"),
        (active.underline.is_some(), target.underline.is_some(), "4", "24"),
        (active.reverse, target.reverse, "7", "27"),
        (active.strikethrough, target.strikethrough, "9", "29"),
        (active.conceal, target.conceal, "8", "28"),
    ] {
        if was != now {
            codes.push(String::from(if now { on } else { off }));
        }
    }
    let mut delta = String::new();
    let restyled = target.underline.is_some_and(|style| active.underline != Some(style));
    if restyled {
        if active.underline.is_some() {
            codes.push(String::from("4"));
        }
        push_underline_style(&mut delta, &mut codes, target.underline);
    }
    // An underline style takes the colours with it.
    let recolored = !delta.is_empty();
    if depth != AnsiColorDepth::Monochrome {
        for (was, now, background) in [
            (active.foreground, target.foreground, false),
            (active.background, target.background, true),
        ] {
            let code = color_code(now, background, depth);
            if recolored || (was != now && code != color_code(was, background, depth)) {
                codes.push(code);
            }
        }
    }
    if !codes.is_empty() {
        delta.push_str(&sgr(&codes));
    }
    delta
}

/// OSC 12 sets the cursor colour; OSC 112 returns it to the terminal's configured one.
fn push_cursor_color(output: &mut String, color: Option<[u8; 3]>) {
    match color {
        Some([red, green, blue]) => {
            let sequence = format!("\x1b]12;#{red:02x}{green:02x}{blue:02x}\x1b\\");
            output.push_str(&sequence);
        }
        None => output.push_str("\x1b]112\x1b\\"),
    }
}

fn cursor_position(row: usize, column: usize) -> String {
    format!("\x1b[{};{}H", row.saturating_add(1), column.saturating_add(1))
}
