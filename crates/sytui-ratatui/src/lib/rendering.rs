use std::io;

use ratatui::{
    backend::{Backend, ClearType, WindowSize},
    buffer::{Buffer, Cell},
    layout::{Position, Rect, Size},
};
use sytui_protocol::CellSurfaceErrorKind;
use unicode_width::UnicodeWidthStr;

use crate::{
    conversion::RatatuiCellFrameAdapter,
    model::{CellFrame, CursorIntent, CursorShape, MAX_CELL_FRAME_CELLS, RatatuiAdapterError},
};

fn io_error(error: RatatuiAdapterError) -> io::Error {
    io::Error::new(io::ErrorKind::Other, error)
}
/// A Ratatui backend that retains complete cell state for later `CellFrame`
/// capture. It intentionally has no terminal writer or pixel/backend command
/// channel.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RatatuiBackend {
    buffer: Buffer,
    adapter: RatatuiCellFrameAdapter,
    cursor_position: Option<Position>,
    cursor_visible: bool,
}

impl RatatuiBackend {
    /// Allocate a bounded capture backend.
    ///
    /// # Errors
    ///
    /// Returns a limit or arithmetic error when the requested viewport cannot
    /// be represented by the bounded `CellFrame` contract.
    pub fn new(columns: u16, rows: u16) -> Result<Self, RatatuiAdapterError> {
        let area = Rect::new(0, 0, columns, rows);
        let cell_count = usize::from(columns).checked_mul(usize::from(rows)).ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "backend cell count overflowed",
            )
        })?;
        if cell_count > MAX_CELL_FRAME_CELLS {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::LimitExceeded,
                "backend exceeds the CellFrame cell limit",
            ));
        }
        Ok(Self {
            buffer: Buffer::empty(area),
            adapter: RatatuiCellFrameAdapter::default(),
            cursor_position: None,
            cursor_visible: false,
        })
    }

    /// Return the retained complete buffer.
    #[must_use]
    pub const fn buffer(&self) -> &Buffer {
        &self.buffer
    }

    /// Return the metadata and fallback cursor configuration.
    #[must_use]
    pub const fn adapter(&self) -> &RatatuiCellFrameAdapter {
        &self.adapter
    }

    /// Set the frame identity used by the next capture.
    ///
    /// This is a caller-owned baseline. Successful backend state mutations
    /// allocate the next identity with checked arithmetic.
    pub fn set_frame_id(&mut self, frame_id: u64) {
        self.adapter.set_frame_id(frame_id);
    }

    /// Set the scene revision used by the next capture.
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the revision remains unchanged in that case.
    pub fn set_scene_revision(&mut self, scene_revision: u64) -> Result<(), RatatuiAdapterError> {
        self.adapter.set_scene_revision(scene_revision)
    }

    /// Set Unicode and theme profile digests used by the next capture.
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the profile digests remain unchanged in that case.
    pub fn set_profile_hashes(
        &mut self,
        unicode_profile_hash: [u8; 32],
        theme_profile_hash: [u8; 32],
    ) -> Result<(), RatatuiAdapterError> {
        self.adapter.set_profile_hashes(unicode_profile_hash, theme_profile_hash)
    }

    /// Set the fallback cursor shape (Ratatui exposes position/visibility but
    /// no shape in its backend contract).
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the shape remains unchanged in that case.
    pub fn set_cursor_shape(&mut self, shape: CursorShape) -> Result<(), RatatuiAdapterError> {
        self.adapter.set_cursor_shape(shape)
    }

    /// Resize and clear the retained frame before a subsequent draw.
    ///
    /// # Errors
    ///
    /// Returns a limit or arithmetic error when the requested viewport cannot
    /// be represented by the bounded `CellFrame` contract. The existing buffer
    /// and cursor remain unchanged on error.
    pub fn resize(&mut self, columns: u16, rows: u16) -> Result<(), RatatuiAdapterError> {
        let cell_count = usize::from(columns).checked_mul(usize::from(rows)).ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "backend cell count overflowed",
            )
        })?;
        if cell_count > MAX_CELL_FRAME_CELLS {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::LimitExceeded,
                "backend exceeds the CellFrame cell limit",
            ));
        }
        self.advance_frame_id()?;
        self.buffer.resize(Rect::new(0, 0, columns, rows));
        self.buffer.reset();
        self.cursor_position = None;
        self.cursor_visible = false;
        Ok(())
    }

    /// Capture the complete retained frame after a draw or clear.
    ///
    /// # Errors
    ///
    /// Returns a structured error when the retained buffer contains content
    /// that cannot be represented by the `CellFrame` contract.
    pub fn frame(&self) -> Result<CellFrame, RatatuiAdapterError> {
        let cursor = self.cursor_position.map(|position| {
            CursorIntent::new(
                position.x,
                position.y,
                self.cursor_visible,
                self.adapter.cursor_shape(),
            )
        });
        self.adapter.translate(&self.buffer, cursor)
    }

    fn advance_frame_id(&mut self) -> Result<(), RatatuiAdapterError> {
        self.adapter.advance_frame_id()
    }
}

impl Backend for RatatuiBackend {
    fn draw<'a, I>(&mut self, content: I) -> io::Result<()>
    where
        I: Iterator<Item = (u16, u16, &'a Cell)>,
    {
        let profile = self.adapter.unicode_profile().map_err(io_error)?;
        let mut candidate = self.clone();
        let next = &mut candidate.buffer;
        let columns = usize::from(self.buffer.area.width);
        let content = content.collect::<Vec<_>>();
        let mut continuation_clear_updates = vec![false; next.content().len()];
        for (column, row, cell) in &content {
            if cell.skip {
                continue;
            }
            if *column >= self.buffer.area.width || *row >= self.buffer.area.height {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Ratatui draw coordinate is outside the capture buffer",
                ));
            }
            if cell.symbol() == " " {
                let index = usize::from(*row) * columns + usize::from(*column);
                continuation_clear_updates[index] = true;
            }
        }
        let mut continuations = vec![false; next.content().len()];
        for (column, row, cell) in content {
            if cell.skip {
                continue;
            }
            let index = usize::from(row) * columns + usize::from(column);
            if continuations[index] {
                if cell.symbol() == " " {
                    continue;
                }
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Ratatui draw overlaps a profile continuation",
                ));
            }
            let profile_width = profile.cell_width(cell.symbol()).max(1);
            let ratatui_width = cell.symbol().width();
            let draw_width = profile_width.max(ratatui_width);
            if draw_width > 2
                || draw_width
                    > usize::from(self.buffer.area.width).saturating_sub(usize::from(column))
            {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Ratatui wide cell exceeds the capture buffer",
                ));
            }
            if draw_width > 1 {
                for offset in 1..draw_width {
                    let target_column = usize::from(column)
                        .checked_add(offset)
                        .and_then(|value| u16::try_from(value).ok());
                    let Some(target_column) = target_column else {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidInput,
                            "Ratatui wide cell exceeds the capture buffer",
                        ));
                    };
                    let target_index = usize::from(row) * columns + usize::from(target_column);
                    if continuations[target_index] {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidInput,
                            "Ratatui draw overlaps a profile continuation",
                        ));
                    }
                    let Some(target) = next.cell_mut((target_column, row)) else {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidInput,
                            "Ratatui wide cell exceeds the capture buffer",
                        ));
                    };
                    if target.symbol() != " "
                        && !continuation_clear_updates[target_index]
                        && profile_width != ratatui_width
                    {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidInput,
                            "Ratatui wide cell conflicts with retained content",
                        ));
                    }
                    continuations[target_index] = true;
                    target.reset();
                }
            }
            let target = next.cell_mut((column, row)).ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Ratatui draw coordinate is outside the capture buffer",
                )
            })?;
            *target = cell.clone();
        }
        candidate.advance_frame_id().map_err(io_error)?;
        candidate.frame().map_err(io_error)?;
        *self = candidate;
        Ok(())
    }

    fn append_lines(&mut self, _n: u16) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "append_lines is not representable by CellFrame",
        ))
    }

    fn hide_cursor(&mut self) -> io::Result<()> {
        self.advance_frame_id().map_err(io_error)?;
        self.cursor_visible = false;
        Ok(())
    }

    fn show_cursor(&mut self) -> io::Result<()> {
        self.advance_frame_id().map_err(io_error)?;
        self.cursor_visible = true;
        Ok(())
    }

    fn get_cursor_position(&mut self) -> io::Result<Position> {
        Ok(self.cursor_position.unwrap_or(Position { x: 0, y: 0 }))
    }

    fn set_cursor_position<P: Into<Position>>(&mut self, position: P) -> io::Result<()> {
        let position = position.into();
        if self.buffer.cell(position).is_none() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "cursor coordinate is outside the capture buffer",
            ));
        }
        self.advance_frame_id().map_err(io_error)?;
        self.cursor_position = Some(position);
        Ok(())
    }

    fn clear(&mut self) -> io::Result<()> {
        self.advance_frame_id().map_err(io_error)?;
        self.buffer.reset();
        Ok(())
    }

    fn clear_region(&mut self, clear_type: ClearType) -> io::Result<()> {
        match clear_type {
            ClearType::All => self.clear(),
            _ => Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "partial clear is not representable by CellFrame",
            )),
        }
    }

    fn size(&self) -> io::Result<Size> {
        Ok(Size::new(self.buffer.area.width, self.buffer.area.height))
    }

    fn window_size(&mut self) -> io::Result<WindowSize> {
        Ok(WindowSize {
            columns_rows: Size::new(self.buffer.area.width, self.buffer.area.height),
            pixels: Size::new(0, 0),
        })
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
