use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use super::super::model::{KittyFramePlan, KittyFrameResource};
use super::KittyFrameBridge;
use crate::{
    GraphicsCapabilityProfile, GraphicsContentHash, KittyImageColorSpace, KittyPayloadError,
    KittyProbeCapabilities, KittyTransferPayload, TransferMedia,
    kitty::transfer::deflate::INTERRUPT_STRIDE_BYTES,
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
    /// Absent when the image goes by temporary file, will be edited in place, or its payload
    /// cannot be built; preparing the frame then builds it when it is needed and reports the
    /// failure.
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

/// `samples`, one image's pixels as the terminal reads them, packed and not yet compressed.
fn packed_samples(
    resource: &KittyFrameResource,
    samples: &[u8],
) -> Result<KittyTransferPayload, KittyPayloadError> {
    #[cfg(test)]
    PAYLOADS_BUILT.with(|built| built.set(built.get() + 1));
    KittyTransferPayload::rgba(resource.width, resource.height, samples)
}

/// The in-band payload of one image: its samples as the terminal reads them, compressed when
/// that is proven and smaller.
pub(super) fn transfer_payload(
    color_space: KittyImageColorSpace,
    encoding: &GraphicsCapabilityProfile,
    resource: &KittyFrameResource,
) -> Result<KittyTransferPayload, KittyPayloadError> {
    packed_samples(resource, &color_space.encode(&resource.rgba))?.choose_compression(encoding)
}

impl KittyFrameBridge {
    /// Hash and encode the images a frame of `plan` would upload if it were prepared now.
    ///
    /// This reads the bridge and records nothing: dropping the result leaves no trace, and an
    /// image it did not foresee is hashed and encoded when the frame is prepared.
    ///
    /// `stop` is asked before each image and before every 16 KiB hashed or compressed. Once it
    /// answers yes the images finished so far are returned and the rest are left to the frame.
    #[must_use]
    pub fn prepare_uploads(
        &self,
        plan: Arc<KittyFramePlan>,
        graphics: &KittyProbeCapabilities,
        stop: &mut dyn FnMut() -> bool,
    ) -> KittyPreparedUploads {
        let mut uploads = BTreeMap::new();
        if !stop() {
            let admitted = self.select_frame_resources(&plan);
            // A temporary file holds raw pixels and is created by the write: no payload needed.
            let in_band = !graphics.transfer.supports(TransferMedia::TemporaryFile);
            // An image the write will edit in place sends only its changed rectangles, so its
            // whole-image payload would be compressed and thrown away.
            let edited = if graphics.supports_frame_edit() && !self.placement_mode.is_placeholder()
            {
                let desired = plan
                    .resources
                    .iter()
                    .filter(|resource| admitted.contains(&(resource.id, resource.generation)))
                    .map(|resource| ((resource.id, resource.generation), resource))
                    .collect();
                self.edited_resources(&desired)
            } else {
                BTreeSet::new()
            };
            for resource in &plan.resources {
                let key = (resource.id, resource.generation);
                if !admitted.contains(&key)
                    || self.resource_keys.contains_key(&key)
                    || self.keeps(key)
                {
                    continue;
                }
                let payload_needed = in_band && !edited.contains(&key);
                let Some(upload) = self.prepare_upload(resource, payload_needed, graphics, stop)
                else {
                    break;
                };
                let _ = uploads.insert(key, upload);
            }
        }
        KittyPreparedUploads {
            plan,
            color_space: self.image_color_space,
            encoding: graphics.encoding,
            uploads,
        }
    }

    /// One image's digest and payload, or `None` once `stop` answers yes.
    fn prepare_upload(
        &self,
        resource: &KittyFrameResource,
        payload_needed: bool,
        graphics: &KittyProbeCapabilities,
        stop: &mut dyn FnMut() -> bool,
    ) -> Option<PreparedUpload> {
        let hash =
            GraphicsContentHash::from_bytes_until(&resource.rgba, INTERRUPT_STRIDE_BYTES, stop)?;
        if !payload_needed {
            return Some(PreparedUpload { hash, payload: None });
        }
        let samples =
            self.image_color_space.encode_until(&resource.rgba, INTERRUPT_STRIDE_BYTES, stop)?;
        if stop() {
            return None;
        }
        let payload = match packed_samples(resource, &samples) {
            Ok(packed) => match packed.choose_compression_until(&graphics.encoding, stop) {
                Ok(Some(payload)) => Some(payload),
                Ok(None) => return None,
                Err(_) => None,
            },
            Err(_) => None,
        };
        Some(PreparedUpload { hash, payload })
    }
}
