use std::{collections::BTreeMap, fmt};

use crate::{
    GraphicsDimensions, GraphicsResourceId, GraphicsResourceKey, KittyFormat, KittyImageId,
};

use super::{ids::TerminalImageResidencyKey, validation::TerminalImageResidencyLimits};

/// A terminal-side residency state for one uploaded image.
///
/// `Unknown` means that an upload has been admitted locally but no matching
/// terminal acknowledgement has been observed.  `Confirmed` is the only
/// state that proves the terminal can display the image.  `Lost` is a local
/// tombstone used after a reset or failed terminal-side lookup.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum TerminalImageResidencyState {
    /// The image may be uploaded, but terminal residency is not confirmed.
    Unknown,
    /// The terminal acknowledged this image identifier.
    Confirmed,
    /// The terminal no longer has this image identifier.
    Lost,
}

impl TerminalImageResidencyState {
    /// Compatibility spelling for an upload awaiting acknowledgement.
    pub const UPLOADED: Self = Self::Unknown;

    /// Return whether this state has no terminal acknowledgement.
    #[must_use]
    pub const fn is_unknown(self) -> bool {
        matches!(self, Self::Unknown)
    }

    /// Return whether this state is terminal-confirmed.
    #[must_use]
    pub const fn is_confirmed(self) -> bool {
        matches!(self, Self::Confirmed)
    }

    /// Return whether this state is known to be absent from the terminal.
    #[must_use]
    pub const fn is_lost(self) -> bool {
        matches!(self, Self::Lost)
    }

    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Confirmed => "confirmed",
            Self::Lost => "lost",
        }
    }
}

impl fmt::Display for TerminalImageResidencyState {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// A generation-safe terminal image residency record.
///
/// This record is a small copyable token.  It contains no payload bytes and
/// can be passed back to [`TerminalImageResidencyLedger::confirm`] or
/// [`TerminalImageResidencyLedger::mark_lost`] without extending application
/// resource ownership.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct TerminalImageResidency {
    pub(super) key: TerminalImageResidencyKey,
    pub(super) image_id: KittyImageId,
    pub(super) state: TerminalImageResidencyState,
    pub(super) session_generation: u64,
}

impl TerminalImageResidency {
    /// Return the complete residency key.
    #[must_use]
    pub const fn key(self) -> TerminalImageResidencyKey {
        self.key
    }

    /// Return the immutable application resource key.
    #[must_use]
    pub const fn resource(self) -> GraphicsResourceKey {
        self.key.resource()
    }

    /// Compatibility spelling for [`Self::resource`].
    #[must_use]
    pub const fn resource_key(self) -> GraphicsResourceKey {
        self.resource()
    }

    /// Return the stable application identity.
    #[must_use]
    pub const fn resource_id(self) -> GraphicsResourceId {
        self.key.resource_id()
    }

    /// Return the application resource generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.key.generation()
    }

    /// Return the terminal session generation that allocated this record.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.session_generation
    }

    /// Return the Kitty image identifier.
    #[must_use]
    pub const fn image_id(self) -> KittyImageId {
        self.image_id
    }

    /// Compatibility spelling for [`Self::image_id`].
    #[must_use]
    pub const fn id(self) -> KittyImageId {
        self.image_id()
    }

    /// Return the terminal image format.
    #[must_use]
    pub const fn format(self) -> KittyFormat {
        self.key.format()
    }

    /// Return the immutable resource dimensions.
    #[must_use]
    pub const fn dimensions(self) -> GraphicsDimensions {
        self.key.dimensions()
    }

    /// Return the current residency state.
    #[must_use]
    pub const fn state(self) -> TerminalImageResidencyState {
        self.state
    }

    /// Return whether the terminal residency is not yet confirmed.
    #[must_use]
    pub const fn is_unknown(self) -> bool {
        self.state.is_unknown()
    }

    /// Return whether the terminal residency is confirmed.
    #[must_use]
    pub const fn is_confirmed(self) -> bool {
        self.state.is_confirmed()
    }

    /// Return whether the terminal residency is lost.
    #[must_use]
    pub const fn is_lost(self) -> bool {
        self.state.is_lost()
    }
}

/// Snapshot of bounded residency accounting.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TerminalImageResidencyLedgerStats {
    /// Number of active residencies.
    pub residencies: usize,
    /// Number of unknown residencies.
    pub unknown: usize,
    /// Number of confirmed residencies.
    pub confirmed: usize,
    /// Number of lost residencies retained in the ledger.
    pub lost: usize,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct ResidencyEntry {
    pub(super) image_id: KittyImageId,
    pub(super) state: TerminalImageResidencyState,
}

/// Bounded terminal-side image residency for one Kitty session.
#[derive(Debug)]
pub struct TerminalImageResidencyLedger {
    pub(super) limits: TerminalImageResidencyLimits,
    pub(super) entries: BTreeMap<TerminalImageResidencyKey, ResidencyEntry>,
    pub(super) by_id: BTreeMap<KittyImageId, TerminalImageResidencyKey>,
    pub(super) active_resources: BTreeMap<GraphicsResourceId, GraphicsResourceKey>,
    pub(super) session_generation: u64,
    pub(super) next_id: u32,
    pub(super) id_exhausted: bool,
}

/// Compatibility spelling for the terminal graphics residency ledger.
pub type GraphicsResidencyLedger = TerminalImageResidencyLedger;

impl TerminalImageResidencyLedger {
    pub(super) fn snapshot(
        &self,
        key: TerminalImageResidencyKey,
        entry: ResidencyEntry,
    ) -> TerminalImageResidency {
        TerminalImageResidency {
            key,
            image_id: entry.image_id,
            state: entry.state,
            session_generation: self.session_generation,
        }
    }

    pub(super) const fn token(
        key: TerminalImageResidencyKey,
        image_id: KittyImageId,
        state: TerminalImageResidencyState,
        session_generation: u64,
    ) -> TerminalImageResidency {
        TerminalImageResidency { key, image_id, state, session_generation }
    }
}
