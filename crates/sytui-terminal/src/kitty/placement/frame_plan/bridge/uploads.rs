use std::{collections::BTreeMap, sync::Arc};

use super::super::model::{KittyFramePlan, KittyFrameResource};
use super::KittyFrameBridge;
use crate::{
    GraphicsCapabilityProfile, GraphicsContentHash, KittyGraphicsCapabilities,
    KittyImageColorSpace, KittyPayloadError, KittyTransferPayload, TransferMedia,
};

/// The digests and transfer payloads of a plan's new images, computed before its frame is
/// prepared.
///
/// Every value is a function of the plan's pixels and of the evidence named here, never of the
/// bridge, so preparing them records nothing and a frame prepared with them is the same bytes as
/// one prepared without. They are only ever applied to the plan they hold.
#[derive(Debug)]
pub struct KittyPreparedUploads {
    plan: Arc<KittyFramePlan>,
    color_space: KittyImageColorSpace,
    encoding: GraphicsCapabilityProfile,
    uploads: BTreeMap<(u64, u64), PreparedUpload>,
}

#[derive(Debug)]
struct PreparedUpload {
    hash: GraphicsContentHash,
    /// Absent when the image goes by temporary file or its payload cannot be built; preparing
    /// the frame then builds it and reports the failure.
    payload: Option<KittyTransferPayload>,
}

impl KittyPreparedUploads {
    /// The plan these uploads were computed from.
    #[must_use]
    pub const fn plan(&self) -> &Arc<KittyFramePlan> {
        &self.plan
    }

    pub(super) fn hash(&self, resource: (u64, u64)) -> Option<GraphicsContentHash> {
        self.uploads.get(&resource).map(|upload| upload.hash)
    }

    /// The payload of `resource`, unless the evidence it was encoded under has changed.
    pub(super) fn payload(
        &self,
        color_space: KittyImageColorSpace,
        encoding: &GraphicsCapabilityProfile,
        resource: (u64, u64),
    ) -> Option<&KittyTransferPayload> {
        if self.color_space != color_space || self.encoding != *encoding {
            return None;
        }
        self.uploads.get(&resource)?.payload.as_ref()
    }
}

#[cfg(test)]
thread_local! {
    /// Payloads built on this thread, so a test can tell a prepared payload from a rebuilt one.
    pub(in super::super) static PAYLOADS_BUILT: std::cell::Cell<usize> =
        const { std::cell::Cell::new(0) };
}

/// The in-band payload of one image: its samples as the terminal reads them, compressed when
/// that is proven and smaller.
pub(super) fn transfer_payload(
    color_space: KittyImageColorSpace,
    encoding: &GraphicsCapabilityProfile,
    resource: &KittyFrameResource,
) -> Result<KittyTransferPayload, KittyPayloadError> {
    #[cfg(test)]
    PAYLOADS_BUILT.with(|built| built.set(built.get() + 1));
    let samples = color_space.encode(&resource.rgba);
    KittyTransferPayload::rgba(resource.width, resource.height, &samples)
        .and_then(|payload| payload.choose_compression(encoding))
}

impl KittyFrameBridge {
    /// Hash and encode the images a frame of `plan` would upload if it were prepared now.
    ///
    /// This reads the bridge and records nothing: dropping the result leaves no trace, and an
    /// image it did not foresee is hashed and encoded when the frame is prepared.
    #[must_use]
    pub fn prepare_uploads(
        &self,
        plan: Arc<KittyFramePlan>,
        graphics: &KittyGraphicsCapabilities,
    ) -> KittyPreparedUploads {
        let admitted = self.select_frame_resources(&plan);
        // A temporary file holds raw pixels and is created by the write, so no payload is needed.
        let in_band = !graphics.transfer.supports(TransferMedia::TemporaryFile);
        let uploads = plan
            .resources
            .iter()
            .filter_map(|resource| {
                let key = (resource.id, resource.generation);
                if !admitted.contains(&key) || self.resource_keys.contains_key(&key) {
                    return None;
                }
                let payload = in_band
                    .then(|| {
                        transfer_payload(self.image_color_space, &graphics.encoding, resource).ok()
                    })
                    .flatten();
                Some((
                    key,
                    PreparedUpload {
                        hash: GraphicsContentHash::from_bytes(&resource.rgba),
                        payload,
                    },
                ))
            })
            .collect();
        KittyPreparedUploads {
            plan,
            color_space: self.image_color_space,
            encoding: graphics.encoding,
            uploads,
        }
    }
}
