use super::model::{
    GRAPHICS_RESOURCE_DIGEST_BYTES, GraphicsEvictionError, GraphicsEvictionManager,
    GraphicsResourceContentHash,
};
use crate::{GraphicsFramePlan, PaintResourceRef};

impl GraphicsEvictionManager {
    pub(super) fn ensure_no_pending(&self) -> Result<(), GraphicsEvictionError> {
        self.pending.as_ref().map_or(Ok(()), |_| Err(GraphicsEvictionError::PendingCleanup))
    }

    pub(super) fn state_fingerprint(&self) -> u64 {
        let mut fingerprint = FNV_OFFSET;
        feed_u64(&mut fingerprint, self.epoch);
        feed_u64(&mut fingerprint, u64::try_from(self.resources.len()).unwrap_or(u64::MAX));
        for (identity, entry) in &self.resources {
            feed_resource(&mut fingerprint, *identity);
            feed_bytes(&mut fingerprint, &entry.content_hash.as_bytes());
            feed_u64(&mut fingerprint, u64::try_from(entry.bytes).unwrap_or(u64::MAX));
            feed_u64(&mut fingerprint, u64::from(entry.width));
            feed_u64(&mut fingerprint, u64::from(entry.height));
            feed_u64(&mut fingerprint, u64::try_from(entry.references).unwrap_or(u64::MAX));
            feed_u64(&mut fingerprint, u64::from(entry.explicit_visible));
            feed_u64(&mut fingerprint, entry.last_used);
            feed_option_u64(&mut fingerprint, entry.hidden_since);
        }
        feed_u64(&mut fingerprint, u64::try_from(self.placements.len()).unwrap_or(u64::MAX));
        for (id, entry) in &self.placements {
            feed_u64(&mut fingerprint, *id);
            feed_placement(&mut fingerprint, entry.placement);
        }
        fingerprint
    }
}

const FNV_OFFSET: u64 = 14_695_981_039_346_656_037;
const FNV_PRIME: u64 = 1_099_511_628_211;

pub(super) fn plan_fingerprint(plan: &GraphicsFramePlan) -> u64 {
    let mut fingerprint = FNV_OFFSET;
    feed_u64(&mut fingerprint, plan.revision());
    feed_u64(&mut fingerprint, u64::try_from(plan.resources().len()).unwrap_or(u64::MAX));
    for resource in plan.resources() {
        feed_resource(&mut fingerprint, resource.resource());
        feed_u64(&mut fingerprint, u64::from(resource.width()));
        feed_u64(&mut fingerprint, u64::from(resource.height()));
        let content_hash = GraphicsResourceContentHash::from_bytes(resource.rgba());
        feed_bytes(&mut fingerprint, &content_hash.as_bytes());
    }
    feed_u64(&mut fingerprint, u64::try_from(plan.placements().len()).unwrap_or(u64::MAX));
    for placement in plan.placements() {
        feed_placement(&mut fingerprint, *placement);
    }
    feed_u64(&mut fingerprint, u64::try_from(plan.damage().len()).unwrap_or(u64::MAX));
    for damage in plan.damage() {
        feed_rect(&mut fingerprint, *damage);
    }
    fingerprint
}

fn feed_placement(fingerprint: &mut u64, placement: crate::GraphicsFramePlacement) {
    feed_u64(fingerprint, placement.id());
    feed_resource(fingerprint, placement.resource());
    feed_rect(fingerprint, placement.destination());
    feed_option_rect(fingerprint, placement.visible_destination());
    feed_option_crop(fingerprint, placement.crop());
    feed_u64(fingerprint, u64::from_ne_bytes(i64::from(placement.z_index()).to_ne_bytes()));
    feed_u64(fingerprint, u64::try_from(placement.source_order()).unwrap_or(u64::MAX));
}

fn feed_resource(fingerprint: &mut u64, resource: PaintResourceRef) {
    feed_u64(
        fingerprint,
        match resource.kind() {
            crate::PaintResourceKind::Any => 0,
            crate::PaintResourceKind::NativeText => 1,
            crate::PaintResourceKind::CellSurface => 2,
            crate::PaintResourceKind::Image => 3,
        },
    );
    feed_u64(fingerprint, resource.get());
    feed_u64(fingerprint, resource.generation());
}

fn feed_rect(fingerprint: &mut u64, rect: crate::PaintRect) {
    feed_u64(fingerprint, u64::from_ne_bytes(i64::from(rect.x).to_ne_bytes()));
    feed_u64(fingerprint, u64::from_ne_bytes(i64::from(rect.y).to_ne_bytes()));
    feed_u64(fingerprint, u64::from(rect.width));
    feed_u64(fingerprint, u64::from(rect.height));
}

fn feed_option_rect(fingerprint: &mut u64, rect: Option<crate::PaintRect>) {
    match rect {
        Some(rect) => {
            feed_u64(fingerprint, 1);
            feed_rect(fingerprint, rect);
        }
        None => feed_u64(fingerprint, 0),
    }
}

fn feed_option_crop(fingerprint: &mut u64, crop: Option<crate::GraphicsFrameCrop>) {
    match crop {
        Some(crop) => {
            feed_u64(fingerprint, 1);
            feed_u64(fingerprint, u64::from(crop.x));
            feed_u64(fingerprint, u64::from(crop.y));
            feed_u64(fingerprint, u64::from(crop.width));
            feed_u64(fingerprint, u64::from(crop.height));
        }
        None => feed_u64(fingerprint, 0),
    }
}

fn feed_option_u64(fingerprint: &mut u64, value: Option<u64>) {
    feed_u64(fingerprint, value.is_some().into());
    if let Some(value) = value {
        feed_u64(fingerprint, value);
    }
}

fn feed_bytes(fingerprint: &mut u64, bytes: &[u8]) {
    let length = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    for byte in length.to_le_bytes() {
        *fingerprint = (*fingerprint ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
    for byte in bytes {
        *fingerprint = (*fingerprint ^ u64::from(*byte)).wrapping_mul(FNV_PRIME);
    }
}

fn feed_u64(fingerprint: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *fingerprint = (*fingerprint ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
}

pub(super) fn stable_digest(bytes: &[u8]) -> [u8; GRAPHICS_RESOURCE_DIGEST_BYTES] {
    let mut lanes = [
        0xcbf2_9ce4_8422_2325_u64,
        0x8422_2325_cbf2_9ce4_u64,
        0x9e37_79b1_85eb_ca87_u64,
        0xd6e8_feb8_6659_fd93_u64,
    ];
    for byte in bytes {
        for lane in &mut lanes {
            *lane = (*lane ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    let mut digest = [0_u8; GRAPHICS_RESOURCE_DIGEST_BYTES];
    for (index, lane) in lanes.into_iter().enumerate() {
        digest[index * 8..(index + 1) * 8].copy_from_slice(&lane.to_le_bytes());
    }
    digest
}
