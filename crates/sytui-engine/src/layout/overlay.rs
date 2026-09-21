use super::context::SolveContext;
use super::helpers::{intersect, is_visible};
use super::limits::LayoutError;
use super::model::{
    LayoutOverlay, LayoutPlacement, LayoutRect, LayoutScroll, LayoutScrollAxes, LayoutSize,
};
impl SolveContext<'_, '_> {
    pub(crate) fn place_overlays(
        &mut self,
        overlays: &[LayoutOverlay],
        viewport_clip: Option<LayoutRect>,
    ) -> Result<(), LayoutError> {
        for overlay in overlays {
            let rect = LayoutRect {
                x: overlay.x,
                y: overlay.y,
                width: overlay.width,
                height: overlay.height,
            };
            let owner = self
                .placements
                .iter()
                .find(|placement| placement.id == overlay.owner_id && !placement.is_overlay)
                .ok_or_else(|| {
                    LayoutError::invalid_owned(format!(
                        "overlay owner {} does not exist",
                        overlay.owner_id
                    ))
                })?;
            let owner_clip = if overlay.clip_to_owner {
                owner.clipped_rect.and_then(|rect| intersect(viewport_clip, rect))
            } else {
                viewport_clip
            };
            let clipped_rect = intersect(owner_clip, rect);
            let source_order = self.placements.len();
            self.placements.push(LayoutPlacement {
                id: overlay.id,
                generation: 1,
                owner_id: Some(overlay.owner_id),
                rect,
                content_rect: rect,
                clipped_rect,
                scroll_extent: LayoutSize { width: rect.width, height: rect.height },
                scroll_offset: LayoutScroll::default(),
                scroll_axes: LayoutScrollAxes::default(),
                visible: is_visible(clipped_rect),
                is_overlay: true,
                z_index: overlay.z_index,
                source_order,
            });
        }
        Ok(())
    }
}
