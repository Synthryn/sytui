//! Images whose resource left the frame, kept in the terminal for a while so that opening the
//! same overlay again only places them.

use super::super::validation::{KittyFramePlanError, KittyFramePlanErrorKind};
use super::KittyFrameBridge;
use crate::{
    GraphicsResourceKey, KittyCommand, KittyFormat, TerminalImageResidency,
    TerminalImageResidencyKey,
};

/// Most images kept, so that a run of tiny ones cannot make every cleanup long.
const MAX_KEPT_IMAGES: usize = 64;

/// One image the terminal holds without a resource or placement, under the application identity
/// that last showed it.
#[derive(Clone, Copy, Debug)]
pub(super) struct KeptImage {
    id: u64,
    generation: u64,
    image: TerminalImageResidency,
}

impl KittyFrameBridge {
    /// Whether images are held that a frame without any image should keep: one is resident and
    /// uploads get the virtual placement that lets an image outlive its placements.
    #[must_use]
    pub fn retains_images(&self) -> bool {
        self.virtual_placements_on_upload && !self.images.is_empty()
    }

    /// Whether `image` is one of the kept ones.
    pub(super) fn is_kept_image(&self, image: TerminalImageResidency) -> bool {
        self.kept.iter().any(|kept| kept.image.key() == image.key())
    }

    /// Whether the terminal still holds the image of the application resource `key`.
    pub(super) fn keeps(&self, key: (u64, u64)) -> bool {
        self.kept.iter().any(|kept| (kept.id, kept.generation) == key)
    }

    /// Keep the image of `resource`, last shown as `key`, instead of freeing it. Only an image the
    /// terminal confirmed is kept; `false` leaves it to the caller to free.
    pub(super) fn keep_image(&mut self, key: (u64, u64), resource: GraphicsResourceKey) -> bool {
        let Ok(image) =
            self.images.lookup(TerminalImageResidencyKey::new(resource, KittyFormat::Rgba))
        else {
            return false;
        };
        if !image.is_confirmed() {
            return false;
        }
        self.kept.push(KeptImage { id: key.0, generation: key.1, image });
        true
    }

    /// Give the kept image of application id `id` to `resource` when it shows the same pixels.
    /// A kept image of that id with other pixels is freed, its command added to `frees`.
    pub(super) fn revive_image(
        &mut self,
        id: (u64, u64),
        resource: GraphicsResourceKey,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<Option<TerminalImageResidency>, KittyFramePlanError> {
        let Some(at) = self.kept.iter().position(|kept| kept.id == id.0) else { return Ok(None) };
        let kept = self.kept.remove(at);
        let old = kept.image.resource();
        if kept.generation != id.1
            || old.hash() != resource.hash()
            || old.dimensions() != resource.dimensions()
        {
            frees.extend(self.forget_image(kept.image)?);
            return Ok(None);
        }
        self.images.adopt(kept.image, resource).map(Some).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::StaleGeneration, error.to_string())
        })
    }

    /// Free the oldest kept images until the rest fit beside `live_bytes` of shown images.
    pub(super) fn trim_kept_images(
        &mut self,
        live_bytes: usize,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<(), KittyFramePlanError> {
        let allowance = self.resource_budget.quota.saturating_sub(live_bytes);
        let mut bytes = 0_usize;
        let fitting = self
            .kept
            .iter()
            .rev()
            .take(MAX_KEPT_IMAGES)
            .take_while(|kept| {
                bytes = bytes.saturating_add(decoded_bytes(kept.image));
                bytes <= allowance
            })
            .count();
        let evicted = self.kept.len() - fitting;
        self.free_oldest_kept(evicted, frees)
    }

    /// Free every kept image.
    pub(super) fn drop_kept_images(
        &mut self,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<(), KittyFramePlanError> {
        self.free_oldest_kept(self.kept.len(), frees)
    }

    fn free_oldest_kept(
        &mut self,
        count: usize,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<(), KittyFramePlanError> {
        let rest = self.kept.split_off(count);
        for kept in std::mem::replace(&mut self.kept, rest) {
            frees.extend(self.forget_image(kept.image)?);
        }
        Ok(())
    }
}

pub(super) fn decoded_bytes(image: TerminalImageResidency) -> usize {
    let dimensions = image.dimensions();
    let bytes = u64::from(dimensions.width) * u64::from(dimensions.height) * 4;
    usize::try_from(bytes).unwrap_or(usize::MAX)
}
