//! Terminal-side commit: graphics resources, glyph writes and placeholder backdrops.

use std::sync::{Arc, atomic::AtomicBool};

use sytui_terminal::{
    KittyFrameBridge, KittyFrameEnvelope, KittyFrameGeometry, KittyFramePlacement, KittyFramePlan,
    KittyFrameResource, KittyPreparedUploads, WriteReceipt,
};

use super::split_footer::{FooterChange, FrameCells};
use super::{CommittedFrameError, KittyGraphicsCleanup, NativeTerminal};
use crate::{BindingError, BindingResult};

mod pace;
mod waiting;

pub(super) use pace::Pace;
pub(super) use waiting::WaitingFrame;

#[derive(Clone, Copy)]
struct FrameLimits {
    output_bytes: usize,
    writes: usize,
    encoded_bytes: usize,
}

/// The Kitty bridge defers uploads past its per-frame budget; the engine then
/// paints those surfaces as cells so no region stays blank until they land.
impl sytui_engine::GraphicsDeferral for NativeTerminal {
    fn deferred_source_orders(
        &self,
        plan: &sytui_engine::GraphicsFramePlan,
    ) -> std::collections::BTreeSet<usize> {
        if plan.is_cell_only_fallback() {
            return std::collections::BTreeSet::new();
        }
        self.lower_committed_graphics(plan)
            .map(|lowered| self.graphics.deferred_source_orders(&lowered))
            .into_iter()
            .flatten()
            .filter_map(|order| usize::try_from(order).ok())
            .collect()
    }
}
impl NativeTerminal {
    /// Whether the last graphics frame left a picture for a later one.
    pub(crate) const fn pictures_pending(&self) -> bool {
        self.pictures_pending
    }

    /// Visible placements of `graphics` the per-frame upload budget defers if the plan is
    /// composed now: the surfaces a frame would paint with cells. The bands of one surface
    /// count apiece, so the count falls as they land.
    pub(crate) fn deferred_upload_count(
        &self,
        graphics: &sytui_engine::GraphicsFramePlan,
    ) -> usize {
        if graphics.is_cell_only_fallback() {
            return 0;
        }
        self.lower_committed_graphics(graphics)
            .map_or(0, |lowered| self.graphics.deferred_placement_count(&lowered))
    }

    fn plan_lowered_before(
        &self,
        graphics: &sytui_engine::GraphicsFramePlan,
        row_offset: u16,
    ) -> Option<Arc<KittyFramePlan>> {
        crate::lock::lock(&self.lowered_graphics)
            .as_ref()
            .filter(|(source, row, _)| source == graphics && *row == row_offset)
            .map(|(_, _, plan)| Arc::clone(plan))
    }

    /// The Kitty plan of `graphics` under the current terminal evidence. A plan lowered from
    /// the same graphics for the same geometry is shared until a write consumes it.
    pub(crate) fn lower_committed_graphics(
        &self,
        graphics: &sytui_engine::GraphicsFramePlan,
    ) -> Option<Arc<KittyFramePlan>> {
        let evidence = self.trusted_graphics_evidence()?;
        let identity = graphics.geometry()?;
        let pixel_geometry = graphics.pixel_geometry()?;
        let generation = self.probe_generation();
        let size = self.session_size();
        let region = self.layout_graphics_geometry()?;
        let row_offset = self.top_row()?;
        let cell = evidence.geometry.observed.cell_dimensions?;
        let window = evidence.geometry.observed.window_pixels?;
        if identity.generation().session() != generation.session()
            || identity.generation().route() != generation.route()
            || identity.generation().resize() != evidence.resize_generation
            || identity.viewport().columns != u32::from(region.columns)
            || identity.viewport().rows != u32::from(region.rows)
            || identity.cell_dimensions().width() != cell.width
            || identity.cell_dimensions().height() != cell.height
            || identity.window_pixels().width() != region.window_width
            || identity.window_pixels().height() != region.window_height
            || pixel_geometry.identity() != identity.clone()
        {
            return None;
        }
        let file_uploads =
            evidence.graphics.transfer.supports(sytui_terminal::TransferMedia::TemporaryFile);
        let may_wait = !file_uploads && self.may_keep_earlier_frame();
        let overdue = self.pace.overdue();
        // The checks above pin the other inputs of the lowering to the identity of `graphics`.
        if let Some(plan) = self.plan_lowered_before(graphics, row_offset).filter(|plan| {
            (plan.file_uploads, plan.may_wait, plan.overdue) == (file_uploads, may_wait, overdue)
        }) {
            return Some(plan);
        }
        let mut plan = KittyFramePlan {
            geometry: KittyFrameGeometry {
                session_generation: generation.session(),
                route_generation: generation.route().to_owned(),
                resize_generation: identity.generation().resize(),
                columns: size.columns,
                rows: size.rows,
                cell_width: cell.width,
                cell_height: cell.height,
                window_width: window.width,
                window_height: window.height,
            },
            resources: Vec::new(),
            placements: Vec::with_capacity(graphics.placements().len()),
            file_uploads,
            may_wait,
            overdue,
        };
        // A footer's placements are laid out from its own top; the terminal places them below
        // the rows it scrolls into history.
        let lift = i32::try_from(u32::from(row_offset) * cell.height).ok()?;
        for placement in graphics.placements() {
            let above_text = graphics.is_above_text(placement.source_order());
            let destination = placement.destination();
            let visible_destination =
                if graphics.admits_placement_source_order(placement.source_order()) {
                    placement.visible_destination()
                } else {
                    None
                };
            plan.placements.push(KittyFramePlacement {
                id: placement.id(),
                resource_id: placement.resource().get(),
                resource_generation: placement.resource().generation(),
                destination: sytui_protocol::ClipRect::new(
                    destination.x,
                    destination.y.checked_add(lift)?,
                    destination.width,
                    destination.height,
                ),
                visible_destination: match visible_destination {
                    Some(visible) => Some(sytui_protocol::ClipRect::new(
                        visible.x,
                        visible.y.checked_add(lift)?,
                        visible.width,
                        visible.height,
                    )),
                    None => None,
                },
                crop: placement.crop().map(|crop| {
                    sytui_terminal::CropRect::new(crop.x, crop.y, crop.width, crop.height)
                }),
                // Above the text only what a picture covers counts, which the bridge works out: a
                // rank among all pictures would place it again whenever another one comes or goes.
                z_index: if above_text { 0 } else { placement.z_index() },
                source_order: u64::try_from(placement.source_order()).ok()?,
                alpha: 255,
                text_layer: if above_text {
                    sytui_terminal::PlacementTextLayer::AboveText
                } else {
                    sytui_terminal::PlacementTextLayer::BelowText
                },
            });
        }
        // The bridge measures the exact compressed upload against the output
        // limit; resident images are not re-sent, so no estimate is made here.
        plan.resources = resident_graphics_resources(graphics, &plan);
        plan.split_oversized_resources(&mut crate::lock::lock(&self.picture_facts));
        let plan = Arc::new(plan);
        *crate::lock::lock(&self.lowered_graphics) =
            Some((graphics.clone(), row_offset, Arc::clone(&plan)));
        Some(plan)
    }

    /// The plan a write of `graphics` hands to the Kitty bridge, when it hands one.
    fn committed_graphics_plan(
        &self,
        graphics: &sytui_engine::GraphicsFramePlan,
    ) -> Option<Arc<KittyFramePlan>> {
        if graphics.is_cell_only_fallback() {
            return None;
        }
        // A plan with only near-visible resources has no immediate
        // placement output but still needs the bridge to warm its
        // bounded image residency for the next virtualized scroll.
        if graphics.is_noop() && graphics.resources().is_empty() && !self.graphics.retains_images()
        {
            None
        } else {
            self.lower_committed_graphics(graphics)
        }
    }

    /// Hash and encode the images a write of `graphics` would upload, ahead of that write.
    /// Nothing reaches the terminal and the bridge records nothing, so a frame that is never
    /// written costs only [`Self::discard_prepared_uploads`]. `stop` is asked before each image
    /// and every 16 KiB within one; once it answers yes the rest is left to the write.
    pub(crate) fn prepare_graphics_uploads(
        &mut self,
        graphics: &sytui_engine::GraphicsFramePlan,
        stop: &mut dyn FnMut() -> bool,
    ) {
        self.prepared_uploads = self.committed_graphics_plan(graphics).and_then(|plan| {
            let evidence = self.trusted_graphics_evidence()?;
            Some(self.graphics.prepare_uploads(plan, &evidence.graphics, stop))
        });
    }

    pub(crate) fn discard_prepared_uploads(&mut self) {
        self.prepared_uploads = None;
    }

    #[cfg(test)]
    pub(crate) fn write_committed_graphics_frame(
        &mut self,
        cell_bytes: &[u8],
        graphics: Option<&sytui_engine::GraphicsFramePlan>,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        self.write_committed_graphics_frame_checked(
            cell_bytes,
            graphics,
            None,
            maximum_writes,
            cancel,
            false,
        )
    }

    /// Settle the terminal before a frame write: pending replies, interrupted graphics cleanup and
    /// the cursor proof. Returns the output limit of the frame.
    ///
    /// A cleanup of the current route stays pending: its deletes go out inside the frame that
    /// replaces the images, so they are never seen as a step of their own.
    fn begin_graphics_frame(
        &mut self,
        maximum_writes: usize,
        cancel: &AtomicBool,
        cursor_requires_physical_proof: bool,
    ) -> Result<usize, CommittedFrameError> {
        // Only the idle worker gives up on a missing reply. Checked here, a frame that was queued
        // ahead of the replies would fail for them.
        self.forget_settled_kitty_replies();
        let route = self.probe_generation();
        match self
            .graphics_cleanup
            .as_ref()
            .filter(|cleanup| cleanup.source_route_generation == route.route())
            .map(|cleanup| cleanup.candidate.clone())
        {
            Some(candidate) => {
                self.clear_output_fence_after_cleanup().map_err(CommittedFrameError::Output)?;
                self.graphics = candidate;
            }
            None => self
                .recover_graphics_cleanup(maximum_writes, cancel)
                .map_err(CommittedFrameError::Output)?,
        }
        if cursor_requires_physical_proof && !self.has_current_physical_cursor_proof() {
            return Err(CommittedFrameError::Preparation(BindingError::invalid_state(
                "physical cursor proof changed before the frame write",
            )));
        }
        let maximum_output = self.maximum_output().map_err(CommittedFrameError::Preparation)?;
        let carried = self.graphics_cleanup.as_ref().map_or(0, |cleanup| cleanup.envelope.len());
        Ok(maximum_output.saturating_sub(carried))
    }

    /// Write a frame, led by the deletes of a pending cleanup.
    fn write_frame_after_cleanup(
        &mut self,
        envelope: &mut KittyFrameEnvelope,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        if let Some(cleanup) = self.graphics_cleanup.as_ref() {
            envelope.prepend_graphics(cleanup.envelope.as_bytes());
        }
        let synchronized = self.synchronized_output_capability();
        let receipt = self.write_envelope(envelope, synchronized, maximum_writes, cancel)?;
        self.graphics_cleanup = None;
        Ok(receipt)
    }

    /// Keep the deletes a failed frame owes, along with those it was already carrying.
    fn retain_failed_frame_cleanup(&mut self, mut cleanup: KittyGraphicsCleanup) {
        // Deleting twice is harmless, so the two lists are simply joined.
        if let Some(pending) = self.graphics_cleanup.take() {
            cleanup.envelope.prepend_graphics(pending.envelope.as_bytes());
        }
        self.graphics_cleanup = Some(cleanup);
    }

    /// Whether a screen cell shows one image, as [`Self::select_placement_route`] places them.
    pub(crate) const fn shows_one_image_per_cell(&self) -> bool {
        self.behind_tmux
    }

    /// Choose how this frame's images are placed and align the encoder with it.
    fn select_placement_route(&mut self, screen: Option<&sytui_engine::ScreenBuffer>) {
        let placement_mode = if self.behind_tmux {
            sytui_terminal::KittyPlacementMode::Placeholder
        } else {
            sytui_terminal::KittyPlacementMode::Direct
        };
        if self.graphics.placement_mode() != placement_mode
            || self.graphics.behind_tmux() != self.behind_tmux
        {
            self.graphics = std::mem::take(&mut self.graphics)
                .with_placement_route(placement_mode, self.behind_tmux);
        }
        self.graphics.set_placeholder_backdrop(
            screen
                .filter(|_| placement_mode.is_placeholder())
                .map(|screen| placeholder_backdrop(screen, self.own_background_to_avoid())),
        );
    }

    pub(crate) fn write_committed_graphics_frame_checked(
        &mut self,
        cell_bytes: &[u8],
        graphics: Option<&sytui_engine::GraphicsFramePlan>,
        screen: Option<&sytui_engine::ScreenBuffer>,
        maximum_writes: usize,
        cancel: &AtomicBool,
        cursor_requires_physical_proof: bool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        self.write_footer_frame(|terminal| {
            terminal.write_graphics_frame(
                FrameCells { bytes: cell_bytes, change: None },
                graphics,
                screen,
                maximum_writes,
                cancel,
                cursor_requires_physical_proof,
            )
        })
    }

    /// Write the complete `frame` in one update with `change`, which the footer [`Self::draws_with`].
    pub(crate) fn write_frame_with_change(
        &mut self,
        frame: &sytui_engine::CommittedFrame,
        change: &FooterChange<'_>,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        self.write_footer_frame(|terminal| {
            terminal.write_graphics_frame(
                FrameCells { bytes: frame.ansi().bytes(), change: Some(change) },
                Some(frame.graphics()),
                Some(frame.screen()),
                maximum_writes,
                cancel,
                false,
            )
        })
    }

    fn write_graphics_frame(
        &mut self,
        cells: FrameCells<'_>,
        graphics: Option<&sytui_engine::GraphicsFramePlan>,
        screen: Option<&sytui_engine::ScreenBuffer>,
        maximum_writes: usize,
        cancel: &AtomicBool,
        cursor_requires_physical_proof: bool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        let uploads = self.prepared_uploads.take();
        let owed_cells = self.with_waiting_cells(cells.bytes);
        let maximum_output =
            self.begin_graphics_frame(maximum_writes, cancel, cursor_requires_physical_proof)?;
        // The footer's cells go out confined to its region; its images are placed absolutely. They
        // are laid out once nothing else goes ahead of them.
        let rewritten_cells =
            self.cells_to_write(FrameCells { bytes: &owed_cells, change: cells.change });
        let cell_bytes = rewritten_cells.as_deref().unwrap_or(&owed_cells);
        let maximum_encoded_bytes = graphics
            .map_or(sytui_terminal::MAX_KITTY_ENCODED_BYTES, |graphics| {
                graphics.budget().max_encoded_bytes
            });
        let plan = graphics.and_then(|graphics| self.committed_graphics_plan(graphics));
        // This write is the last reader of the commit's plan, so its hold on the pixels goes with
        // it instead of keeping them resident until the next commit.
        if let Ok(lowered) = self.lowered_graphics.get_mut() {
            *lowered = None;
        }
        let Some(plan) = plan else {
            return self.write_graphics_cleanup_frame(
                cell_bytes,
                maximum_output,
                maximum_writes,
                cancel,
            );
        };
        self.select_placement_route(screen);
        // Uploads prepared for another plan belong to a frame that was not written.
        let uploads = uploads.filter(|uploads| Arc::ptr_eq(uploads.plan(), &plan));
        let limits = FrameLimits {
            output_bytes: maximum_output,
            writes: maximum_writes,
            encoded_bytes: maximum_encoded_bytes,
        };
        self.write_planned_frame(cell_bytes, &plan, uploads.as_ref(), limits, cancel)
    }

    /// Write `cell_bytes` with the pictures of `plan`, or ahead of both some of its pictures.
    fn write_planned_frame(
        &mut self,
        cell_bytes: &[u8],
        plan: &Arc<KittyFramePlan>,
        uploads: Option<&KittyPreparedUploads>,
        limits: FrameLimits,
        cancel: &AtomicBool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        let FrameLimits {
            output_bytes: maximum_output,
            writes: maximum_writes,
            encoded_bytes: maximum_encoded_bytes,
        } = limits;
        let Some(trusted) = self.trusted_graphics_evidence() else {
            return Err(CommittedFrameError::Preparation(BindingError::invalid_state(
                "native terminal graphics evidence is unavailable",
            )));
        };
        let trusted_geometry = trusted.geometry.clone();
        let trusted_graphics = trusted.graphics.clone();
        let source = self.graphics.clone();
        let deferred = source.deferred_placement_count(plan) > 0;
        let moves = plan.may_wait && source.moves_page(plan);
        self.reserve_graphics_upload().map_err(CommittedFrameError::Preparation)?;
        let prepared = match uploads {
            Some(uploads) => self.graphics.prepare_with_uploads(
                cell_bytes,
                uploads,
                Some(&trusted_geometry),
                Some(&trusted_graphics),
                maximum_output,
                maximum_encoded_bytes,
            ),
            None => self.graphics.prepare_with_graphics_budget(
                cell_bytes,
                plan,
                Some(&trusted_geometry),
                Some(&trusted_graphics),
                maximum_output,
                maximum_encoded_bytes,
            ),
        };
        let (candidate, mut envelope) = match prepared {
            Ok(prepared) => prepared,
            // A frame whose uploads exceed the output limit retires earlier
            // graphics instead of failing the commit. Its cells were composed to
            // sit under graphics, so the terminal also stops rendering Kitty: the
            // backend change makes the host repaint a complete cell frame.
            Err(error)
                if error.kind() == sytui_terminal::KittyFramePlanErrorKind::LimitExceeded =>
            {
                self.release_graphics_upload();
                self.leave_pictures_for_page("native Kitty frame exceeded the output limit");
                return self.write_graphics_cleanup_frame(
                    cell_bytes,
                    maximum_output,
                    maximum_writes,
                    cancel,
                );
            }
            Err(error) => {
                self.release_graphics_upload();
                return Err(CommittedFrameError::Preparation(BindingError::invalid_input(
                    format!("native graphics frame assembly failed: {error}"),
                )));
            }
        };
        let result = (|| -> Result<WriteReceipt, CommittedFrameError> {
            let failure_cleanup = self
                .prepare_graphics_failure_cleanup(&candidate, maximum_output)
                .map_err(CommittedFrameError::Preparation)?;
            let receipt =
                match self.write_frame_after_cleanup(&mut envelope, maximum_writes, cancel) {
                    Ok(receipt) => receipt,
                    Err(error) => {
                        // A one-chunk transfer can fail without setting the session
                        // fence even though the terminal may retain its image id.
                        // Retain a bounded delete candidate for every failed frame;
                        // the next write clears it only after cleanup succeeds.
                        if let Some(cleanup) = failure_cleanup {
                            self.retain_failed_frame_cleanup(cleanup);
                        }
                        return Err(CommittedFrameError::Output(error));
                    }
                };
            self.graphics = candidate;
            self.waiting_frame = self
                .graphics
                .keeps_earlier_frame()
                .then(|| WaitingFrame::new(plan, cell_bytes, maximum_encoded_bytes));
            self.pace.wrote(self.runtime_now_ms(), moves, self.waiting_frame.is_some());
            if self.waiting_frame.is_none() {
                self.note_placed_pictures();
            }
            self.pictures_pending = deferred || self.graphics.owed_images() > 0;
            self.retain_runtime_kitty_frame(&envelope, source, self.graphics.clone())
                .map_err(CommittedFrameError::Output)?;
            Ok(receipt)
        })();
        self.release_graphics_upload();
        result
    }

    /// The deletes of every Kitty placement, for a write that takes the screen away from under them, and
    /// what there is after that.
    pub(super) fn images_to_take_along(
        &mut self,
    ) -> BindingResult<Option<(KittyFrameBridge, KittyFrameEnvelope)>> {
        if !self.has_graphics_state() {
            return Ok(None);
        }
        let generation = self.probe_generation();
        let (bare, mut envelope) = self
            .graphics
            .prepare_cleanup_for_generation(&[], self.maximum_output()?, &generation)
            .map_err(|error| {
                BindingError::invalid_input(format!("native graphics cleanup failed: {error}"))
            })?;
        if let Some(cleanup) = &self.graphics_cleanup {
            envelope.prepend_graphics(cleanup.envelope.as_bytes());
        }
        Ok(Some((bare, envelope)))
    }

    /// The deletes in `envelope` were written, and `bare` is what is left.
    pub(super) fn took_images_along(
        &mut self,
        bare: KittyFrameBridge,
        envelope: &KittyFrameEnvelope,
    ) -> BindingResult<()> {
        self.pictures_pending = false;
        self.graphics_cleanup = None;
        let source = std::mem::replace(&mut self.graphics, bare);
        self.retain_runtime_kitty_frame(envelope, source, self.graphics.clone())
    }

    /// Write the frame's cells and retire every Kitty placement.
    pub(super) fn write_graphics_cleanup_frame(
        &mut self,
        cell_bytes: &[u8],
        maximum_output: usize,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        self.pictures_pending = false;
        let source = self.graphics.clone();
        let generation = self.probe_generation();
        let (candidate, mut envelope) = self
            .graphics
            .prepare_cleanup_for_generation(cell_bytes, maximum_output, &generation)
            .map_err(|error| {
                CommittedFrameError::Preparation(BindingError::invalid_input(format!(
                    "native graphics cleanup failed: {error}"
                )))
            })?;
        // A failed cell write cannot be repaired by replaying the same
        // bytes before a full recovery frame. Retain only graphics
        // cleanup; the next attempted frame supplies its own cells.
        let (failure_candidate, failure_envelope) = self
            .graphics
            .prepare_cleanup_for_generation(&[], maximum_output, &generation)
            .map_err(|error| {
                CommittedFrameError::Preparation(BindingError::invalid_input(format!(
                    "native graphics failure cleanup failed: {error}"
                )))
            })?;
        let receipt = match self.write_frame_after_cleanup(&mut envelope, maximum_writes, cancel) {
            Ok(receipt) => receipt,
            Err(error) => {
                let generation = self.probe_generation();
                self.retain_failed_frame_cleanup(KittyGraphicsCleanup {
                    source_route_generation: generation.route().to_owned(),
                    candidate: failure_candidate,
                    envelope: failure_envelope,
                });
                return Err(CommittedFrameError::Output(error));
            }
        };
        self.graphics = candidate;
        self.waiting_frame = None;
        self.retain_runtime_kitty_frame(&envelope, source, self.graphics.clone())
            .map_err(CommittedFrameError::Output)?;
        Ok(receipt)
    }
}

fn resident_graphics_resources(
    graphics: &sytui_engine::GraphicsFramePlan,
    plan: &KittyFramePlan,
) -> Vec<KittyFrameResource> {
    let resident_resource_keys = plan.resident_resource_keys();
    let shown = graphics
        .placements()
        .iter()
        .filter(|source| graphics.admits_placement_source_order(source.source_order()))
        .map(|source| source.id())
        .collect::<std::collections::BTreeSet<_>>();
    let resident_resources = plan
        .placements
        .iter()
        .filter(|placement| {
            resident_resource_keys.contains(&(placement.resource_id, placement.resource_generation))
                && shown.contains(&placement.id)
        })
        .map(|placement| (placement.resource_id, placement.resource_generation))
        .collect::<std::collections::BTreeSet<_>>();
    let mut resources = Vec::new();
    for resource in graphics.resources() {
        if !resident_resources
            .contains(&(resource.resource().get(), resource.resource().generation()))
        {
            continue;
        }
        resources.push(KittyFrameResource {
            id: resource.resource().get(),
            generation: resource.resource().generation(),
            width: resource.width(),
            height: resource.height(),
            rgba: resource.pixels().clone(),
        });
    }
    resources
}

/// Append the bytes that write `cell`'s glyph again in its own attributes and foreground, when
/// those bytes reproduce the cell: nothing is appended for a wide glyph, or for reverse video
/// or a selection, where the background is not the colour behind the glyph.
fn push_glyph_write(
    writes: &mut String,
    screen: &sytui_engine::ScreenBuffer,
    cell: sytui_engine::ScreenCell,
    style: sytui_engine::AnsiStyle,
) {
    use core::fmt::Write as _;
    use sytui_engine::UnderlineStyle;

    let single = cell.glyph_id().and_then(|id| screen.glyph(id)).is_some_and(|glyph| {
        glyph.width() == 1 && matches!(cell.role(), sytui_engine::CellRole::Head)
    });
    let Some(text) = screen
        .cell_text(cell)
        .filter(|_| single && !style.reverse && !cell.selected() && !cell.renderer_selected())
    else {
        return;
    };
    let start = writes.len();
    writes.push_str("\x1b[");
    for (on, code) in [
        (style.bold, "1;"),
        (style.dim, "2;"),
        (style.italic, "3;"),
        (style.underline.is_some(), "4;"),
        (style.strikethrough, "9;"),
    ] {
        if on {
            writes.push_str(code);
        }
    }
    // Only terminals that draw every underline style show placeholders, and tmux draws a straight
    // line where the terminal around it has no other.
    if let Some(underline) = style.underline.filter(|line| *line != UnderlineStyle::Solid) {
        writes.push_str("4:");
        writes.push(char::from(b'0' + underline.sgr()));
        writes.push(';');
    }
    #[expect(
        clippy::let_underscore_must_use,
        reason = "formatting into an in-memory buffer cannot fail"
    )]
    let _ = match style.foreground {
        sytui_engine::AnsiColor::Default => Ok(()),
        sytui_engine::AnsiColor::Ansi16(index) | sytui_engine::AnsiColor::Ansi256(index) => {
            write!(writes, "38;5;{index};")
        }
        sytui_engine::AnsiColor::TrueColor { red, green, blue } => {
            write!(writes, "38;2;{red};{green};{blue};")
        }
    };
    if writes.len() == start + 2 {
        writes.truncate(start);
    } else {
        writes.pop();
        writes.push('m');
    }
    writes.push_str(text);
}

/// The background of every screen cell, whether the terminal shows a glyph there and how to
/// write that glyph again, for the placeholder cells that replace the blank ones under an image
/// and the text cells written over the image's colour.
// shortcut: glyph writes carry 24-bit and palette foregrounds as the styles hold them, which is
// what the cell stream writes at the colour depth a Kitty terminal has; lower them here if a
// placeholder route ever runs at a lower depth.
fn placeholder_backdrop(
    screen: &sytui_engine::ScreenBuffer,
    avoided: Option<[u8; 3]>,
) -> sytui_terminal::KittyPlaceholderBackdrop {
    let mut cells = Vec::with_capacity(screen.rows().saturating_mul(screen.columns()));
    let mut glyphs = Vec::with_capacity(cells.capacity());
    let mut writes = String::new();
    let mut write_ends = Vec::with_capacity(cells.capacity());
    // Only decodes the attributes a cell style carries in its own bits.
    let styles = sytui_engine::AnsiStyleTable::new();
    for row in 0..screen.rows() {
        for column in 0..screen.columns() {
            let cell = screen.cell(row, column);
            let style = cell.map(|cell| styles.get(cell.style()));
            // A wide glyph's continuation cell resolves to the same text, so it is kept too.
            // A concealed cell holds text an image draws: it is written as a blank and must
            // show the image.
            let glyph = cell.zip(style).filter(|(cell, style)| {
                !style.conceal
                    && screen.cell_text(*cell).is_some_and(|text| !text.trim().is_empty())
            });
            // An image would hide the fill of a selected blank.
            let selected = cell.zip(style).is_some_and(|(cell, style)| {
                !style.conceal && (cell.selected() || cell.renderer_selected())
            });
            glyphs.push(glyph.is_some() || selected);
            if let Some((cell, style)) = glyph {
                push_glyph_write(&mut writes, screen, cell, style);
            }
            write_ends.push(u32::try_from(writes.len()).unwrap_or(u32::MAX));
            let background = cell.map_or(sytui_engine::CellBackground::Default, |cell| {
                sytui_engine::cell_background(cell.style())
            });
            cells.push(placeholder_background(background, avoided));
        }
    }
    sytui_terminal::KittyPlaceholderBackdrop::new(
        u32::try_from(screen.columns()).unwrap_or(u32::MAX),
        cells,
    )
    .with_glyphs(glyphs)
    .with_glyph_writes(writes, write_ends)
}

/// The background of a placeholder cell, one level off where it would be the `avoided` one.
fn placeholder_background(
    background: sytui_engine::CellBackground,
    avoided: Option<[u8; 3]>,
) -> sytui_terminal::KittyPlaceholderBackground {
    use sytui_engine::CellBackground;
    use sytui_terminal::KittyPlaceholderBackground;

    if let Some(own) = avoided.filter(|own| background.rgb() == Some(*own)) {
        let [red, green, blue] = sytui_engine::one_level_off(own);
        return KittyPlaceholderBackground::Rgb(red, green, blue);
    }
    match background {
        CellBackground::Default => KittyPlaceholderBackground::Default,
        CellBackground::Indexed(index) => KittyPlaceholderBackground::Indexed(index),
        CellBackground::Rgb(red, green, blue) => KittyPlaceholderBackground::Rgb(red, green, blue),
    }
}

#[cfg(test)]
mod tests {
    use sytui_engine::CellBackground;
    use sytui_terminal::KittyPlaceholderBackground;

    use super::placeholder_background;

    #[test]
    fn no_placeholder_cell_has_the_terminals_own_background() {
        let black = Some([0, 0, 0]);
        for background in [CellBackground::Indexed(0), CellBackground::Rgb(0, 0, 0)] {
            assert_eq!(
                placeholder_background(background, black),
                KittyPlaceholderBackground::Rgb(0, 0, 1)
            );
        }
        assert_eq!(
            placeholder_background(CellBackground::Indexed(1), black),
            KittyPlaceholderBackground::Indexed(1)
        );
    }
}
