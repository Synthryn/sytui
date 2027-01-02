//! Which images of a frame go by temporary file or in band, and their payloads, worked out before
//! the frame is prepared.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use super::super::model::{KittyFramePlan, KittyFrameResource, MAX_FRAME_TRANSFER_BYTES};
use super::super::validation::{KittyFramePlanError, KittyFramePlanErrorKind};
use super::supported::keepalive_placement;
use super::{KittyFrameBridge, ahead::AHEAD_BYTES};
use crate::{
    GraphicsCapabilityProfile, GraphicsContentHash, KittyFrameEnvelope, KittyImageColorSpace,
    KittyPayloadError, KittyProbeCapabilities, KittyTransferFrame, KittyTransferPayload,
    TerminalImageResidency, TransferLimits, TransferMedia,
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

/// Images smaller than this go in band: compressing one costs less than a file does to create,
/// open and remove, and its command stays small.
const MIN_FILE_UPLOAD_BYTES: usize = 16 * 1024;

/// Which of `uploads`, the images of one frame with their pixel bytes, go by temporary file when
/// the terminal may be handed `room` more: the largest. Small images stay in band while they are
/// few enough for one frame to send.
fn largest_uploads(
    uploads: impl IntoIterator<Item = ((u64, u64), usize)>,
    room: usize,
) -> BTreeSet<(u64, u64)> {
    let mut uploads = uploads.into_iter().collect::<Vec<_>>();
    uploads.sort_unstable_by_key(|(key, bytes)| (*bytes, *key));
    let mut in_band = 0;
    let small = uploads
        .iter()
        .take_while(|(_, bytes)| {
            in_band += bytes;
            *bytes < MIN_FILE_UPLOAD_BYTES && in_band <= MAX_FRAME_TRANSFER_BYTES
        })
        .count();
    uploads.into_iter().skip(small).rev().take(room).map(|(key, _)| key).collect()
}

impl KittyFrameBridge {
    /// The images among `uploads` that a frame sends by temporary file, none where the terminal
    /// does not read them.
    pub(super) fn file_uploads(
        &self,
        graphics: &KittyProbeCapabilities,
        uploads: impl IntoIterator<Item = ((u64, u64), usize)>,
    ) -> BTreeSet<(u64, u64)> {
        if !graphics.transfer.supports(TransferMedia::TemporaryFile) {
            return BTreeSet::new();
        }
        let room = self.temp_files.lock().unwrap_or_else(std::sync::PoisonError::into_inner).room();
        largest_uploads(uploads, room)
    }

    /// The transfer of one image in the output stream, from `uploads` where it was encoded ahead.
    pub(super) fn in_band_transfer(
        &self,
        resource: &KittyFrameResource,
        image: TerminalImageResidency,
        uploads: Option<&KittyPreparedUploads>,
        graphics: &KittyProbeCapabilities,
    ) -> Result<KittyTransferFrame, KittyFramePlanError> {
        let key = (resource.id, resource.generation);
        let prepared = uploads
            .and_then(|uploads| uploads.payload(self.image_color_space, &graphics.encoding, key));
        let built;
        let payload = if let Some(payload) = prepared {
            payload
        } else {
            built = transfer_payload(self.image_color_space, &graphics.encoding, resource)
                .map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Framing, error.to_string())
                })?;
            &built
        };
        let limits = TransferLimits::default_for(TransferMedia::Chunked);
        KittyTransferFrame::new(payload, limits)?
            .with_image_id(image.image_id())
            .map_err(KittyFramePlanError::from)
    }

    /// Add the transfer of `image` to a frame and note that the terminal holds it.
    pub(super) fn push_upload(
        &mut self,
        image: TerminalImageResidency,
        transfer: &KittyTransferFrame,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        envelope.push_transfer(transfer);
        if self.virtual_placements_on_upload {
            envelope.push_command(&keepalive_placement(image.image_id())).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Framing, error.to_string())
            })?;
        }
        self.images.confirm(image).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::StaleGeneration, error.to_string())
        })?;
        Ok(())
    }

    /// Encode what the next write of a frame that may wait sends, and no more.
    fn prepare_ahead(
        &self,
        plan: &KittyFramePlan,
        graphics: &KittyProbeCapabilities,
        stop: &mut dyn FnMut() -> bool,
    ) -> BTreeMap<(u64, u64), PreparedUpload> {
        let mut uploads = BTreeMap::new();
        let late = self.late_photographs(plan);
        let ahead = self.plan_ahead(plan, late, graphics.supports_frame_edit());
        let mut encoded = 0;
        for resource in ahead.required.into_iter().chain(ahead.optional) {
            if encoded >= AHEAD_BYTES {
                break;
            }
            let Some(upload) = self.prepare_upload(resource, true, graphics, stop) else { break };
            encoded += upload.payload.as_ref().map_or(0, |payload| payload.bytes().len() / 3 * 4);
            uploads.insert((resource.id, resource.generation), upload);
        }
        uploads
    }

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
        let uploads = if stop() {
            BTreeMap::new()
        } else if self.waits_for(&plan) {
            self.prepare_ahead(&plan, graphics, stop)
        } else {
            self.prepare_admitted(&plan, graphics, stop)
        };
        KittyPreparedUploads {
            plan,
            color_space: self.image_color_space,
            encoding: graphics.encoding,
            uploads,
        }
    }

    /// Encode every image a frame of `plan` admits that the terminal lacks.
    fn prepare_admitted(
        &self,
        plan: &KittyFramePlan,
        graphics: &KittyProbeCapabilities,
        stop: &mut dyn FnMut() -> bool,
    ) -> BTreeMap<(u64, u64), PreparedUpload> {
        let mut uploads = BTreeMap::new();
        let admitted = self.select_frame_resources(plan);
        // An image the write will edit in place sends only its changed rectangles, so its
        // whole-image payload would be compressed and thrown away.
        let edited = if graphics.supports_frame_edit() && !self.placement_mode.is_placeholder() {
            let desired = plan
                .resources
                .iter()
                .filter(|resource| admitted.contains(&(resource.id, resource.generation)))
                .map(|resource| ((resource.id, resource.generation), resource))
                .collect();
            self.edited_resources(plan, &desired)
        } else {
            BTreeSet::new()
        };
        let fresh = plan
            .resources
            .iter()
            .map(|resource| ((resource.id, resource.generation), resource))
            .filter(|(key, _)| {
                admitted.contains(key) && !self.resource_keys.contains_key(key) && !self.keeps(*key)
            })
            .collect::<Vec<_>>();
        // A temporary file holds raw pixels and is created by the write: no payload needed.
        let by_file = self.file_uploads(
            graphics,
            fresh
                .iter()
                .filter(|(key, _)| !edited.contains(key))
                .map(|(key, resource)| (*key, resource.rgba.len())),
        );
        for (key, resource) in fresh {
            let payload_needed = !by_file.contains(&key) && !edited.contains(&key);
            let Some(upload) = self.prepare_upload(resource, payload_needed, graphics, stop) else {
                break;
            };
            let _ = uploads.insert(key, upload);
        }
        uploads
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
