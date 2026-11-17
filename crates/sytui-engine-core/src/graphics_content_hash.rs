//! Deterministic content digest used as a cache identity for decoded media.

/// Number of bytes in the canonical graphics-resource content digest.
pub const GRAPHICS_RESOURCE_DIGEST_BYTES: usize = 32;

/// Stable digest retained as a content witness without retaining payload bytes.
///
/// The digest is a cache identity, not an authentication primitive.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct GraphicsResourceContentHash([u8; GRAPHICS_RESOURCE_DIGEST_BYTES]);

impl GraphicsResourceContentHash {
    /// Hash exact bytes with the engine's deterministic digest.
    #[must_use]
    pub fn from_bytes(bytes: &[u8]) -> Self {
        Self(stable_digest(bytes))
    }

    /// Return the digest bytes.
    #[must_use]
    pub const fn as_bytes(self) -> [u8; GRAPHICS_RESOURCE_DIGEST_BYTES] {
        self.0
    }
}

fn stable_digest(bytes: &[u8]) -> [u8; GRAPHICS_RESOURCE_DIGEST_BYTES] {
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
