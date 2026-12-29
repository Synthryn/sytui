//! Keeping the pixel proof over a window resize: the terminal is the same, only its size moved.

use sytui_terminal::{
    CapabilityEvidenceRecord, CellDimensions, KittyStaticFeature, TerminalSize, TransferMedia,
};

use super::{NativeGraphicsRoute, NativeTerminal, NativeTerminalBackend};
use crate::BindingResult;

/// What a complete Kitty proof says about the terminal, apart from the viewport and the
/// generation it was asked under.
#[derive(Clone, Copy, Debug)]
pub(super) struct ProvenKitty {
    cell: CellDimensions,
    frame_edit: CapabilityEvidenceRecord,
    temp_file: CapabilityEvidenceRecord,
}

/// The terminal's own size report: the grid, and the pixels it covers.
#[derive(Clone, Copy, Debug)]
pub(super) struct WindowReport {
    pub(super) columns: u16,
    pub(super) rows: u16,
    pub(super) width: u16,
    pub(super) height: u16,
}

/// Whether the report is for exactly this grid of cells of the known size. Less than one cell may
/// be left over on each axis, for a terminal that counts its padding. Anything else is another
/// grid (a newer resize is on its way) or another cell size (the text was zoomed).
fn keeps_cell_size(report: WindowReport, size: TerminalSize, cell: CellDimensions) -> bool {
    let fits = |pixels: u16, cells: u16, cell: u32| {
        u32::from(pixels)
            .checked_sub(u32::from(cells).saturating_mul(cell))
            .is_some_and(|left| pixels > 0 && left < cell)
    };
    (report.columns, report.rows) == (size.columns, size.rows)
        && fits(report.width, report.columns, cell.width)
        && fits(report.height, report.rows, cell.height)
}

impl NativeTerminal {
    /// How to read pixel mouse reports; `None` while the terminal cannot report pixels or the
    /// size of its cells is unknown.
    pub(crate) fn mouse_pixels(&self) -> Option<sytui_terminal::MousePixels> {
        if !self.identity.pixel_mouse() {
            return None;
        }
        let report = self.window_report()?;
        let size = self.session_size();
        let cell_width = u32::from(report.width).checked_div(u32::from(size.columns))?;
        let cell_height = u32::from(report.height).checked_div(u32::from(size.rows))?;
        let kitty = self.identity.version().is_some_and(|version| version.starts_with("kitty"));
        (cell_width > 0 && cell_height > 0).then_some(sytui_terminal::MousePixels {
            cell_width,
            cell_height,
            origin: u32::from(!kitty),
        })
    }

    /// The cell size the kernel's window size gives; `None` where it states no pixels.
    pub(crate) fn reported_cell_pixels(&self) -> Option<sytui_engine::PixelDimensions> {
        let report = self.window_report()?;
        let width = report.width.checked_div(report.columns)?;
        let height = report.height.checked_div(report.rows)?;
        sytui_engine::PixelDimensions::try_new(width.into(), height.into()).ok()
    }

    pub(super) fn window_report(&self) -> Option<WindowReport> {
        match &self.backend {
            #[cfg(unix)]
            NativeTerminalBackend::Physical { .. } => {
                let report = rustix::termios::tcgetwinsize(rustix::stdio::stdout()).ok()?;
                Some(WindowReport {
                    columns: report.ws_col,
                    rows: report.ws_row,
                    width: report.ws_xpixel,
                    height: report.ws_ypixel,
                })
            }
            #[cfg(not(unix))]
            NativeTerminalBackend::Physical { .. } => None,
            NativeTerminalBackend::Injected { .. } => {
                #[cfg(test)]
                return self.test_window_report;
                #[cfg(not(test))]
                None
            }
        }
    }

    /// `None` until every stage is settled and proven.
    pub(super) fn proven_kitty(&self) -> Option<ProvenKitty> {
        if self.graphics_route == NativeGraphicsRoute::TmuxKitty || !self.renders_kitty_graphics() {
            return None;
        }
        let evidence = self.trusted_graphics_evidence()?;
        let graphics = &evidence.graphics;
        let settled = self
            .kitty_static_probe
            .as_ref()
            .is_none_or(sytui_terminal::KittyStaticProbe::is_finished);
        let complete = KittyStaticFeature::ALL
            .into_iter()
            .all(|feature| graphics.static_profile.supports(feature, &graphics.generation));
        if !(settled && complete) {
            return None;
        }
        Some(ProvenKitty {
            cell: evidence.geometry.observed.cell_dimensions?,
            frame_edit: graphics.frame_edit,
            temp_file: graphics.transfer.get(TransferMedia::TemporaryFile).evidence,
        })
    }

    /// Trust an earlier proof again for the new size. Returns false when the size report does not
    /// match the known cell size; the caller then asks the terminal again.
    pub(super) fn carry_kitty_proof(&mut self, proven: ProvenKitty) -> bool {
        let size = self.session_size();
        if !self.window_report().is_some_and(|report| keeps_cell_size(report, size, proven.cell)) {
            return false;
        }
        self.install_graphics_evidence(
            proven.cell,
            sytui_terminal::CapabilityEvidenceSource::ProbeReply,
        );
        let session = self.probe_generation().session();
        let again = |record: CapabilityEvidenceRecord| {
            CapabilityEvidenceRecord::new(
                record.state,
                record.source,
                record.confidence,
                session,
                record.revision,
            )
        };
        if let Some(evidence) = self.trusted_graphics.as_mut() {
            let transfer = evidence.graphics.transfer;
            evidence.graphics.transfer = transfer.with_temp_file(again(proven.temp_file));
            evidence.graphics.frame_edit = again(proven.frame_edit);
        }
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.release_static_probe();
        true
    }

    /// Whether the current evidence was carried over a resize, with no probe left to replace it.
    pub(super) fn trusts_carried_proof(&self) -> bool {
        self.geometry_probe.is_none()
            && self.kitty_probe.is_none()
            && self.trusted_graphics_evidence().is_some()
    }

    /// Cursor addressing and synchronized output are still asked about after a resize that kept
    /// the Kitty proof.
    pub(super) fn ask_open_questions_after_resize(&mut self) -> BindingResult<()> {
        self.positioned_output_committed = None;
        let generation = self.probe_generation();
        self.arm_cursor_probe(&generation);
        self.arm_sync_probe(&generation);
        self.start_next_graphics_probe()
    }
}
