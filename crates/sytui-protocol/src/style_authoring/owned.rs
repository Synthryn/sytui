use alloc::sync::Arc;
use core::fmt;

use super::reader::Reader;
use super::{
    Result, StyleAuthoring, StyleAuthoringError, StyleAuthoringErrorKind, StyleAuthoringKind,
    StyleAuthoringRecord, decode_style_authoring,
};

/// Immutable original authoring storage, shared without duplicating its data tree.
///
/// Native owners must admit `allocation_bytes_for` before construction and charge
/// each retained or queued logical owner until it drops, including shared clones.
#[derive(Clone, Eq, PartialEq)]
pub struct OwnedStyleAuthoring {
    bytes: Arc<[u8]>,
    kind: StyleAuthoringKind,
    root_offset: usize,
    root_entries: usize,
    values: usize,
}

impl OwnedStyleAuthoring {
    /// Validate the entire packet before allocating its immutable backing.
    ///
    /// # Errors
    /// Refuses malformed, incompatible or over-limit authoring data.
    pub fn try_from_bytes(bytes: &[u8]) -> Result<Self> {
        let source = decode_style_authoring(bytes)?;
        Ok(Self {
            bytes: Arc::from(bytes),
            kind: source.kind,
            root_offset: source.root.reader.base(),
            root_entries: source.root.remaining,
            values: source.values,
        })
    }

    /// Borrow the already-validated root without rescanning its nested values.
    ///
    /// # Errors
    /// Refuses an invalid stored range rather than indexing unchecked storage.
    pub fn view(&self) -> Result<StyleAuthoring<'_>> {
        let bytes = self.bytes.get(self.root_offset..).ok_or(StyleAuthoringError {
            kind: StyleAuthoringErrorKind::Truncated,
            offset: self.root_offset,
        })?;
        Ok(StyleAuthoring {
            kind: self.kind,
            root: StyleAuthoringRecord {
                reader: Reader::at(bytes, self.root_offset),
                remaining: self.root_entries,
            },
            values: self.values,
        })
    }

    /// Return the original immutable packet, including its contract identity.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Return the admitted root kind without decoding again.
    #[must_use]
    pub const fn kind(&self) -> StyleAuthoringKind {
        self.kind
    }

    /// Conservative backing charge, excluding this inline record's storage.
    ///
    /// The pinned Rust Arc allocation contains two reference counters and the
    /// slice, rounded to counter alignment. Sharing does not retire a logical
    /// owner's charge while that owner can still keep the backing alive.
    #[must_use]
    pub const fn allocation_bytes_for(packet_bytes: usize) -> Option<usize> {
        match packet_bytes.checked_add(2 * core::mem::size_of::<core::sync::atomic::AtomicUsize>())
        {
            Some(bytes) => {
                bytes.checked_add(core::mem::align_of::<core::sync::atomic::AtomicUsize>() - 1)
            }
            None => None,
        }
    }

    /// Return this logical owner's conservative backing charge.
    #[must_use]
    pub fn allocation_bytes(&self) -> Option<usize> {
        Self::allocation_bytes_for(self.bytes.len())
    }
}

impl fmt::Debug for OwnedStyleAuthoring {
    fn fmt(&self, output: &mut fmt::Formatter<'_>) -> fmt::Result {
        output
            .debug_struct("OwnedStyleAuthoring")
            .field("kind", &self.kind)
            .field("bytes", &self.bytes.len())
            .field("values", &self.values)
            .finish_non_exhaustive()
    }
}
