//! Bounded Kitty image residency over immutable application resources.
//!
//! The ledger owns no image bytes.  It retains only generation-safe resource
//! keys and terminal-owned image identifiers, so one application resource can
//! have independent Kitty RGB, RGBA, and PNG residencies without copying its
//! payload.

use std::{collections::BTreeMap, fmt, hash::Hash};

use crate::kitty_probe::{
    kitty_runtime_image_id_available, release_kitty_runtime_image_id,
    reserve_kitty_runtime_image_id, retain_kitty_runtime_image_id,
};
use crate::{
    GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceKey, KittyFormat,
    KittyImageId,
};

/// Maximum number of terminal image residencies retained by one ledger.
pub const MAX_TERMINAL_IMAGE_RESIDENCIES: usize = 65_536;
/// First image identifier allocated by a default ledger.
pub const DEFAULT_TERMINAL_IMAGE_ID: u32 = 1;
/// Maximum Kitty image identifier represented by this ledger.
pub const MAX_TERMINAL_IMAGE_ID: u32 = u32::MAX;

/// Compatibility spelling for the terminal residency bound.
pub const MAX_TERMINAL_RESIDENCIES: usize = MAX_TERMINAL_IMAGE_RESIDENCIES;
/// Compatibility spelling for the terminal image identifier type.
pub type TerminalImageId = KittyImageId;
/// Compatibility spelling for the terminal format type.
pub type TerminalImageFormat = KittyFormat;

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

/// The stable key for one app-resource generation and terminal format.
///
/// The application key contains the immutable content identity and its
/// generation.  The terminal format is deliberately part of this key because
/// one app resource can have several independently uploaded representations.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct TerminalImageResidencyKey {
    resource: GraphicsResourceKey,
    format: KittyFormat,
}

impl Hash for TerminalImageResidencyKey {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        Hash::hash(&self.resource, state);
        self.format.wire().hash(state);
    }
}

impl TerminalImageResidencyKey {
    /// Construct a residency key without taking ownership of application data.
    #[must_use]
    pub const fn new(resource: GraphicsResourceKey, format: KittyFormat) -> Self {
        Self { resource, format }
    }

    /// Return the immutable application resource key.
    #[must_use]
    pub const fn resource(self) -> GraphicsResourceKey {
        self.resource
    }

    /// Compatibility spelling for [`Self::resource`].
    #[must_use]
    pub const fn resource_key(self) -> GraphicsResourceKey {
        self.resource()
    }

    /// Return the stable application identity.
    #[must_use]
    pub const fn resource_id(self) -> GraphicsResourceId {
        self.resource.id()
    }

    /// Return the application resource generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.resource.generation()
    }

    /// Return the terminal image format.
    #[must_use]
    pub const fn format(self) -> KittyFormat {
        self.format
    }

    /// Return the immutable resource dimensions.
    #[must_use]
    pub const fn dimensions(self) -> GraphicsDimensions {
        self.resource.dimensions()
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
    key: TerminalImageResidencyKey,
    image_id: KittyImageId,
    state: TerminalImageResidencyState,
    session_generation: u64,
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

/// The bound that rejected a residency configuration.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalImageResidencyLimit {
    /// Maximum active residency count.
    Residencies,
    /// First allocatable image id.
    FirstId,
    /// Last allocatable image id.
    MaxId,
}

/// Bounds for one terminal image residency ledger.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalImageResidencyLimits {
    /// Maximum active app-resource/format residencies.
    pub max_residencies: usize,
    /// First image id allocated by this ledger.
    pub first_id: u32,
    /// Last image id allocated by this ledger.
    pub max_id: u32,
}

impl TerminalImageResidencyLimits {
    /// Construct limits with the default image-id range.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] for a zero or
    /// overlarge residency bound.
    pub const fn new(max_residencies: usize) -> Result<Self, TerminalImageResidencyError> {
        Self::with_bounds(max_residencies, DEFAULT_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_ID)
    }

    /// Construct limits with an explicit inclusive image-id range.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] when a bound is
    /// zero, outside the hard bound, or ordered incorrectly.
    pub const fn with_bounds(
        max_residencies: usize,
        first_id: u32,
        max_id: u32,
    ) -> Result<Self, TerminalImageResidencyError> {
        let limits = Self { max_residencies, first_id, max_id };
        match limits.validate() {
            Ok(()) => Ok(limits),
            Err(error) => Err(error),
        }
    }

    /// Validate these limits against the hard bounds.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] for invalid
    /// values.
    pub const fn validate(self) -> Result<(), TerminalImageResidencyError> {
        if self.max_residencies == 0 || self.max_residencies > MAX_TERMINAL_IMAGE_RESIDENCIES {
            return Err(TerminalImageResidencyError::InvalidLimit {
                limit: TerminalImageResidencyLimit::Residencies,
            });
        }
        if self.first_id == 0 {
            return Err(TerminalImageResidencyError::InvalidLimit {
                limit: TerminalImageResidencyLimit::FirstId,
            });
        }
        if self.max_id == 0 || self.max_id < self.first_id {
            return Err(TerminalImageResidencyError::InvalidLimit {
                limit: TerminalImageResidencyLimit::MaxId,
            });
        }
        Ok(())
    }
}

impl Default for TerminalImageResidencyLimits {
    fn default() -> Self {
        Self {
            max_residencies: MAX_TERMINAL_IMAGE_RESIDENCIES,
            first_id: DEFAULT_TERMINAL_IMAGE_ID,
            max_id: MAX_TERMINAL_IMAGE_ID,
        }
    }
}

/// A stable classification for residency failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalImageResidencyErrorKind {
    /// A configured bound is invalid.
    InvalidLimit,
    /// No image identifier remains in the configured namespace.
    IdExhausted,
    /// The active residency bound would be exceeded.
    ResidencyLimitExceeded,
    /// The requested residency is not retained.
    Missing,
    /// The supplied application resource generation is stale.
    StaleGeneration,
    /// The supplied terminal session generation is stale.
    StaleSession,
    /// A reset attempted to reuse or roll back a terminal session generation.
    SessionGenerationRollback,
    /// An identifier does not match the retained residency.
    IdentityCollision,
    /// A requested state transition is not valid.
    InvalidTransition,
    /// The requested graphics encoding has no Kitty format.
    UnsupportedFormat,
}

/// Error returned by bounded terminal image residency operations.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalImageResidencyError {
    /// A configured bound is invalid.
    InvalidLimit {
        /// Bound that failed validation.
        limit: TerminalImageResidencyLimit,
    },
    /// The finite image-id namespace is exhausted.
    IdExhausted,
    /// The active residency bound would be exceeded.
    ResidencyLimitExceeded {
        /// Projected active residency count.
        actual: usize,
        /// Configured maximum.
        maximum: usize,
    },
    /// No residency exists for this key.
    Missing {
        /// Requested residency key.
        key: TerminalImageResidencyKey,
    },
    /// No residency currently owns this terminal image id.
    MissingId {
        /// Requested terminal image id.
        image_id: KittyImageId,
    },
    /// The application resource generation is not current.
    StaleGeneration {
        /// Stable application identity.
        id: GraphicsResourceId,
        /// Current generation retained by the ledger.
        expected: u64,
        /// Supplied generation.
        actual: u64,
    },
    /// The token belongs to an earlier or later terminal session.
    StaleSession {
        /// Current terminal session generation.
        expected: u64,
        /// Supplied token generation.
        actual: u64,
    },
    /// A reset attempted to reuse or roll back a terminal session generation.
    SessionGenerationRollback {
        /// Current terminal session generation.
        current: u64,
        /// Requested reset generation.
        requested: u64,
    },
    /// A token id does not match the current key's terminal id.
    IdentityCollision {
        /// Stable application identity involved in the collision.
        id: GraphicsResourceId,
    },
    /// A newly allocated id is already owned by another residency.
    IdCollision {
        /// Colliding terminal image id.
        image_id: KittyImageId,
    },
    /// A state transition is not valid for the current state.
    InvalidTransition {
        /// Current state.
        from: TerminalImageResidencyState,
        /// Requested state.
        to: TerminalImageResidencyState,
    },
    /// A graphics encoding cannot be represented by Kitty.
    UnsupportedFormat {
        /// Encoding that was requested.
        encoding: GraphicsEncoding,
    },
}

impl TerminalImageResidencyError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(self) -> TerminalImageResidencyErrorKind {
        match self {
            Self::InvalidLimit { .. } => TerminalImageResidencyErrorKind::InvalidLimit,
            Self::IdExhausted => TerminalImageResidencyErrorKind::IdExhausted,
            Self::ResidencyLimitExceeded { .. } => {
                TerminalImageResidencyErrorKind::ResidencyLimitExceeded
            }
            Self::Missing { .. } | Self::MissingId { .. } => {
                TerminalImageResidencyErrorKind::Missing
            }
            Self::StaleGeneration { .. } => TerminalImageResidencyErrorKind::StaleGeneration,
            Self::StaleSession { .. } => TerminalImageResidencyErrorKind::StaleSession,
            Self::SessionGenerationRollback { .. } => {
                TerminalImageResidencyErrorKind::SessionGenerationRollback
            }
            Self::IdentityCollision { .. } | Self::IdCollision { .. } => {
                TerminalImageResidencyErrorKind::IdentityCollision
            }
            Self::InvalidTransition { .. } => TerminalImageResidencyErrorKind::InvalidTransition,
            Self::UnsupportedFormat { .. } => TerminalImageResidencyErrorKind::UnsupportedFormat,
        }
    }
}

impl fmt::Display for TerminalImageResidencyError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimit { limit } => {
                write!(formatter, "invalid terminal image residency {limit:?} limit")
            }
            Self::IdExhausted => formatter.write_str("terminal image id namespace is exhausted"),
            Self::ResidencyLimitExceeded { actual, maximum } => {
                write!(formatter, "terminal image residencies {actual} exceed maximum {maximum}")
            }
            Self::Missing { key } => {
                write!(formatter, "terminal image residency {key:?} is missing")
            }
            Self::MissingId { image_id } => {
                write!(formatter, "terminal image id {image_id:?} is missing")
            }
            Self::StaleGeneration { id, expected, actual } => write!(
                formatter,
                "terminal image resource {id:?} generation {actual} is stale; expected {expected}"
            ),
            Self::StaleSession { expected, actual } => write!(
                formatter,
                "terminal image session generation {actual} is stale; expected {expected}"
            ),
            Self::SessionGenerationRollback { current, requested } => write!(
                formatter,
                "terminal image reset generation {requested} must be greater than current {current}"
            ),
            Self::IdentityCollision { id } => {
                write!(formatter, "terminal image identity for resource {id:?} collides")
            }
            Self::IdCollision { image_id } => {
                write!(formatter, "terminal image id {image_id:?} collides")
            }
            Self::InvalidTransition { from, to } => {
                write!(formatter, "terminal image residency cannot transition {from} -> {to}")
            }
            Self::UnsupportedFormat { encoding } => {
                write!(formatter, "graphics encoding {encoding:?} has no Kitty format")
            }
        }
    }
}

impl std::error::Error for TerminalImageResidencyError {}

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
struct ResidencyEntry {
    image_id: KittyImageId,
    state: TerminalImageResidencyState,
}

/// Bounded terminal-side image residency for one Kitty session.
#[derive(Debug)]
pub struct TerminalImageResidencyLedger {
    limits: TerminalImageResidencyLimits,
    entries: BTreeMap<TerminalImageResidencyKey, ResidencyEntry>,
    by_id: BTreeMap<KittyImageId, TerminalImageResidencyKey>,
    active_resources: BTreeMap<GraphicsResourceId, GraphicsResourceKey>,
    session_generation: u64,
    next_id: u32,
    id_exhausted: bool,
}

/// Compatibility spelling for the terminal graphics residency ledger.
pub type GraphicsResidencyLedger = TerminalImageResidencyLedger;

impl Clone for TerminalImageResidencyLedger {
    fn clone(&self) -> Self {
        for entry in self.entries.values() {
            retain_kitty_runtime_image_id(entry.image_id);
        }
        Self {
            limits: self.limits,
            entries: self.entries.clone(),
            by_id: self.by_id.clone(),
            active_resources: self.active_resources.clone(),
            session_generation: self.session_generation,
            next_id: self.next_id,
            id_exhausted: self.id_exhausted,
        }
    }
}

impl Drop for TerminalImageResidencyLedger {
    fn drop(&mut self) {
        for entry in self.entries.values() {
            release_kitty_runtime_image_id(entry.image_id);
        }
    }
}

impl Default for TerminalImageResidencyLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalImageResidencyLedger {
    /// Construct an empty ledger with default hard bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits_and_session(TerminalImageResidencyLimits::default(), 0)
    }

    /// Construct an empty ledger for an explicit terminal session generation.
    #[must_use]
    pub fn for_session(session_generation: u64) -> Self {
        Self::with_limits_and_session(TerminalImageResidencyLimits::default(), session_generation)
    }

    /// Construct an empty ledger with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits(
        limits: TerminalImageResidencyLimits,
    ) -> Result<Self, TerminalImageResidencyError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, 0))
    }

    /// Construct an empty ledger with explicit bounds and session generation.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::InvalidLimit`] when `limits` is
    /// invalid.
    pub fn with_limits_for_session(
        limits: TerminalImageResidencyLimits,
        session_generation: u64,
    ) -> Result<Self, TerminalImageResidencyError> {
        limits.validate()?;
        Ok(Self::with_limits_and_session(limits, session_generation))
    }

    fn with_limits_and_session(
        limits: TerminalImageResidencyLimits,
        session_generation: u64,
    ) -> Self {
        Self {
            next_id: limits.first_id,
            limits,
            entries: BTreeMap::new(),
            by_id: BTreeMap::new(),
            active_resources: BTreeMap::new(),
            session_generation,
            id_exhausted: false,
        }
    }

    /// Return the configured residency and id bounds.
    #[must_use]
    pub const fn limits(&self) -> TerminalImageResidencyLimits {
        self.limits
    }

    /// Return the current terminal session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Admit or reuse one terminal image residency.
    ///
    /// A new or replaced residency starts as [`TerminalImageResidencyState::Unknown`].
    /// Repeated calls for a current non-lost key return the same terminal id
    /// and preserve its state.  A newer application generation invalidates all
    /// older formats for that application identity before admitting the new
    /// key.  No application payload bytes are copied.
    ///
    /// # Errors
    ///
    /// Returns an error for a stale generation, exhausted id namespace, or
    /// configured residency bound.
    pub fn upload(
        &mut self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        let key = TerminalImageResidencyKey::new(resource, format);
        self.check_upload_generation(resource)?;

        if let Some(entry) = self.entries.get(&key).copied() {
            if !entry.state.is_lost() {
                return Ok(self.snapshot(key, entry));
            }
        }

        let stale_count = self.stale_key_count(resource);
        let replaces_lost = self.entries.get(&key).is_some_and(|entry| entry.state.is_lost());
        let retained_after = self
            .entries
            .len()
            .saturating_sub(stale_count)
            .saturating_sub(usize::from(replaces_lost));
        let projected = retained_after.saturating_add(1);
        if projected > self.limits.max_residencies {
            return Err(TerminalImageResidencyError::ResidencyLimitExceeded {
                actual: projected,
                maximum: self.limits.max_residencies,
            });
        }

        // Reserve the id before evicting stale records so a failed allocation
        // leaves the existing ledger contents intact.
        let image_id = self.allocate_id()?;
        for stale_key in self.stale_keys(resource) {
            self.remove_entry(stale_key);
        }
        if replaces_lost {
            self.remove_entry(key);
        }
        self.active_resources.insert(resource.id(), resource);
        let entry = ResidencyEntry { image_id, state: TerminalImageResidencyState::Unknown };
        self.entries.insert(key, entry);
        self.by_id.insert(image_id, key);
        Ok(self.snapshot(key, entry))
    }

    pub(crate) fn validate_upload(
        &self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<(), TerminalImageResidencyError> {
        let key = TerminalImageResidencyKey::new(resource, format);
        self.check_upload_generation(resource)?;
        if self.entries.get(&key).is_some_and(|entry| !entry.state.is_lost()) {
            return Ok(());
        }
        let stale_count = self.stale_key_count(resource);
        let replaces_lost = self.entries.get(&key).is_some_and(|entry| entry.state.is_lost());
        let retained_after = self
            .entries
            .len()
            .saturating_sub(stale_count)
            .saturating_sub(usize::from(replaces_lost));
        let projected = retained_after.saturating_add(1);
        if projected > self.limits.max_residencies {
            return Err(TerminalImageResidencyError::ResidencyLimitExceeded {
                actual: projected,
                maximum: self.limits.max_residencies,
            });
        }
        let mut next_id = self.next_id;
        loop {
            if self.id_exhausted {
                return Err(TerminalImageResidencyError::IdExhausted);
            }
            let image_id =
                KittyImageId::new(next_id).map_err(|_| TerminalImageResidencyError::IdExhausted)?;
            if self.by_id.contains_key(&image_id) {
                return Err(TerminalImageResidencyError::IdCollision { image_id });
            }
            if kitty_runtime_image_id_available(image_id) {
                return Ok(());
            }
            if next_id == self.limits.max_id {
                return Err(TerminalImageResidencyError::IdExhausted);
            }
            next_id += 1;
        }
    }

    /// Admit or reuse a residency from an application graphics encoding.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::UnsupportedFormat`] for Sixel,
    /// iTerm2, or unknown encodings, or the errors from [`Self::upload`].
    pub fn upload_encoding(
        &mut self,
        resource: GraphicsResourceKey,
        encoding: GraphicsEncoding,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        let format = match encoding {
            GraphicsEncoding::RawRgb => KittyFormat::Rgb,
            GraphicsEncoding::RawRgba => KittyFormat::Rgba,
            GraphicsEncoding::Png => KittyFormat::Png,
            GraphicsEncoding::Sixel | GraphicsEncoding::Iterm2Image | GraphicsEncoding::Unknown => {
                return Err(TerminalImageResidencyError::UnsupportedFormat { encoding });
            }
        };
        self.upload(resource, format)
    }

    /// Compatibility spelling for [`Self::upload`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::upload`].
    pub fn ensure(
        &mut self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.upload(resource, format)
    }

    /// Confirm a matching current-generation terminal upload.
    ///
    /// A duplicate confirmation is idempotent.  A token from an older app or
    /// terminal generation can never confirm a current residency.
    ///
    /// # Errors
    ///
    /// Returns a stale-generation, stale-session, identity, missing, or
    /// invalid-transition error when the token is not current.
    pub fn confirm(
        &mut self,
        token: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.transition(token, TerminalImageResidencyState::Confirmed)
    }

    /// Confirm a residency by key, terminal id, and correlated session
    /// generation.
    ///
    /// A reply parser must pass the generation captured when the request was
    /// sent. Reading the ledger's current generation here would allow a
    /// delayed reply from before reset to confirm a reused image id.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::confirm`].
    pub fn confirm_id(
        &mut self,
        key: TerminalImageResidencyKey,
        image_id: KittyImageId,
        session_generation: u64,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.confirm(Self::token(
            key,
            image_id,
            TerminalImageResidencyState::Unknown,
            session_generation,
        ))
    }

    /// Mark a matching current-generation terminal upload as lost.
    ///
    /// Repeated loss notifications are idempotent.  A lost entry is removed
    /// by the next [`Self::upload`] for that key, which allocates a fresh image
    /// id instead of risking acknowledgement aliasing.
    ///
    /// # Errors
    ///
    /// Returns a stale-generation, stale-session, identity, or missing error
    /// when the token is not current.
    pub fn mark_lost(
        &mut self,
        token: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.transition(token, TerminalImageResidencyState::Lost)
    }

    /// Remove a lost residency after its terminal cleanup has completed.
    ///
    /// Unlike [`Self::mark_lost`], this drops the local tombstone and permits
    /// the bounded ledger to reclaim the residency slot. The complete token
    /// is still required so an older session cannot remove a reused image id.
    ///
    /// # Errors
    ///
    /// Returns a stale-session, stale-generation, identity, or missing error
    /// when `token` is not current.
    pub(crate) fn remove(
        &mut self,
        token: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        if token.session_generation != self.session_generation {
            return Err(TerminalImageResidencyError::StaleSession {
                expected: self.session_generation,
                actual: token.session_generation,
            });
        }
        self.check_lookup_generation(token.resource())?;
        let current = self
            .entries
            .get(&token.key)
            .copied()
            .ok_or(TerminalImageResidencyError::Missing { key: token.key })?;
        if current.image_id != token.image_id {
            return Err(TerminalImageResidencyError::IdentityCollision { id: token.resource_id() });
        }
        if current.state != TerminalImageResidencyState::Lost || !token.is_lost() {
            return Err(TerminalImageResidencyError::InvalidTransition {
                from: current.state,
                to: TerminalImageResidencyState::Lost,
            });
        }
        self.remove_entry(token.key);
        Ok(self.snapshot(token.key, current))
    }

    /// Compatibility spelling for [`Self::mark_lost`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::mark_lost`].
    pub fn lose(
        &mut self,
        token: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.mark_lost(token)
    }

    /// Mark a residency lost by key, terminal id, and correlated session
    /// generation.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::mark_lost`].
    pub fn mark_lost_id(
        &mut self,
        key: TerminalImageResidencyKey,
        image_id: KittyImageId,
        session_generation: u64,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.mark_lost(Self::token(
            key,
            image_id,
            TerminalImageResidencyState::Unknown,
            session_generation,
        ))
    }

    /// Return a current residency by its complete key.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::StaleGeneration`] when an older
    /// generation for the same app identity is queried, or `Missing` when no
    /// matching format has been admitted.
    pub fn lookup(
        &self,
        key: TerminalImageResidencyKey,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        self.check_lookup_generation(key.resource())?;
        let entry =
            self.entries.get(&key).copied().ok_or(TerminalImageResidencyError::Missing { key })?;
        Ok(self.snapshot(key, entry))
    }

    /// Return a residency by its terminal image id.
    ///
    /// # Errors
    ///
    /// Returns `Missing` when the id is not currently retained.
    pub fn lookup_id(
        &self,
        image_id: KittyImageId,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        let key = self
            .by_id
            .get(&image_id)
            .copied()
            .ok_or(TerminalImageResidencyError::MissingId { image_id })?;
        self.lookup(key)
    }

    /// Return whether a complete residency key is currently retained.
    #[must_use]
    pub fn contains(&self, key: TerminalImageResidencyKey) -> bool {
        self.entries.contains_key(&key)
    }

    /// Iterate current residencies in stable resource/format order.
    pub fn residencies(&self) -> impl Iterator<Item = TerminalImageResidency> + '_ {
        self.entries.iter().map(move |(key, entry)| self.snapshot(*key, *entry))
    }

    /// Return bounded residency accounting.
    #[must_use]
    pub fn stats(&self) -> TerminalImageResidencyLedgerStats {
        let mut stats = TerminalImageResidencyLedgerStats {
            residencies: self.entries.len(),
            ..TerminalImageResidencyLedgerStats::default()
        };
        for entry in self.entries.values() {
            match entry.state {
                TerminalImageResidencyState::Unknown => stats.unknown += 1,
                TerminalImageResidencyState::Confirmed => stats.confirmed += 1,
                TerminalImageResidencyState::Lost => stats.lost += 1,
            }
        }
        stats
    }

    /// Return the number of current residencies.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no current residencies exist.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Reset terminal residency and advance the session generation.
    ///
    /// All prior tokens become stale.  The bounded id allocator starts again
    /// only when the session generation can advance; at `u64::MAX` it keeps
    /// its monotonic namespace rather than creating an aliasing generation.
    pub fn reset(&mut self) {
        for entry in self.entries.values() {
            release_kitty_runtime_image_id(entry.image_id);
        }
        self.entries.clear();
        self.by_id.clear();
        self.active_resources.clear();
        if let Some(next_generation) = self.session_generation.checked_add(1) {
            self.session_generation = next_generation;
            self.next_id = self.limits.first_id;
            self.id_exhausted = false;
        }
    }

    /// Reset terminal residency for an explicitly supplied, strictly newer
    /// session generation.
    ///
    /// A changed session generation permits the image-id namespace to restart.
    /// Reusing or rolling back a generation is rejected so old tokens cannot
    /// become valid again after id reuse.
    ///
    /// # Errors
    ///
    /// Returns [`TerminalImageResidencyError::SessionGenerationRollback`] when
    /// `session_generation` is not greater than the current generation.
    pub fn reset_for(
        &mut self,
        session_generation: u64,
    ) -> Result<(), TerminalImageResidencyError> {
        if session_generation <= self.session_generation {
            return Err(TerminalImageResidencyError::SessionGenerationRollback {
                current: self.session_generation,
                requested: session_generation,
            });
        }
        for entry in self.entries.values() {
            release_kitty_runtime_image_id(entry.image_id);
        }
        self.entries.clear();
        self.by_id.clear();
        self.active_resources.clear();
        self.session_generation = session_generation;
        self.next_id = self.limits.first_id;
        self.id_exhausted = false;
        Ok(())
    }

    /// Compatibility spelling for [`Self::reset`].
    pub fn clear(&mut self) {
        self.reset();
    }

    fn snapshot(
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

    const fn token(
        key: TerminalImageResidencyKey,
        image_id: KittyImageId,
        state: TerminalImageResidencyState,
        session_generation: u64,
    ) -> TerminalImageResidency {
        TerminalImageResidency { key, image_id, state, session_generation }
    }

    fn transition(
        &mut self,
        token: TerminalImageResidency,
        target: TerminalImageResidencyState,
    ) -> Result<TerminalImageResidency, TerminalImageResidencyError> {
        if token.session_generation != self.session_generation {
            return Err(TerminalImageResidencyError::StaleSession {
                expected: self.session_generation,
                actual: token.session_generation,
            });
        }
        self.check_lookup_generation(token.resource())?;
        let updated = {
            let Some(entry) = self.entries.get_mut(&token.key) else {
                return Err(TerminalImageResidencyError::Missing { key: token.key });
            };
            if entry.image_id != token.image_id {
                return Err(TerminalImageResidencyError::IdentityCollision {
                    id: token.resource_id(),
                });
            }
            if target == TerminalImageResidencyState::Confirmed
                && entry.state == TerminalImageResidencyState::Lost
            {
                return Err(TerminalImageResidencyError::InvalidTransition {
                    from: entry.state,
                    to: target,
                });
            }
            entry.state = target;
            *entry
        };
        Ok(self.snapshot(token.key, updated))
    }

    fn check_upload_generation(
        &self,
        resource: GraphicsResourceKey,
    ) -> Result<(), TerminalImageResidencyError> {
        if let Some(expected) = self.active_resources.get(&resource.id()).copied() {
            if resource.generation() < expected.generation() {
                return Err(TerminalImageResidencyError::StaleGeneration {
                    id: resource.id(),
                    expected: expected.generation(),
                    actual: resource.generation(),
                });
            }
            if resource.generation() == expected.generation() && resource != expected {
                return Err(TerminalImageResidencyError::IdentityCollision { id: resource.id() });
            }
        }
        Ok(())
    }

    fn check_lookup_generation(
        &self,
        resource: GraphicsResourceKey,
    ) -> Result<(), TerminalImageResidencyError> {
        if let Some(expected) = self.active_resources.get(&resource.id()).copied() {
            if resource.generation() != expected.generation() {
                return Err(TerminalImageResidencyError::StaleGeneration {
                    id: resource.id(),
                    expected: expected.generation(),
                    actual: resource.generation(),
                });
            }
            if resource != expected {
                return Err(TerminalImageResidencyError::IdentityCollision { id: resource.id() });
            }
        }
        Ok(())
    }

    fn stale_keys(&self, resource: GraphicsResourceKey) -> Vec<TerminalImageResidencyKey> {
        self.entries
            .keys()
            .filter(|key| {
                key.resource_id() == resource.id() && key.generation() != resource.generation()
            })
            .copied()
            .collect()
    }

    fn stale_key_count(&self, resource: GraphicsResourceKey) -> usize {
        self.entries
            .keys()
            .filter(|key| {
                key.resource_id() == resource.id() && key.generation() != resource.generation()
            })
            .count()
    }

    fn allocate_id(&mut self) -> Result<KittyImageId, TerminalImageResidencyError> {
        loop {
            if self.id_exhausted {
                return Err(TerminalImageResidencyError::IdExhausted);
            }
            let image_id = KittyImageId::new(self.next_id).map_err(|_| {
                self.id_exhausted = true;
                TerminalImageResidencyError::IdExhausted
            })?;
            if self.by_id.contains_key(&image_id) {
                return Err(TerminalImageResidencyError::IdCollision { image_id });
            }
            // Probe ids are process-retained because delayed replies can outlive
            // this session. Skip them while preserving session-local image ids.
            if !reserve_kitty_runtime_image_id(image_id) {
                if self.next_id == self.limits.max_id {
                    self.id_exhausted = true;
                    return Err(TerminalImageResidencyError::IdExhausted);
                }
                self.next_id += 1;
                continue;
            }
            if self.next_id == self.limits.max_id {
                self.id_exhausted = true;
            } else {
                self.next_id += 1;
            }
            return Ok(image_id);
        }
    }

    fn remove_entry(&mut self, key: TerminalImageResidencyKey) {
        if let Some(entry) = self.entries.remove(&key) {
            self.by_id.remove(&entry.image_id);
            release_kitty_runtime_image_id(entry.image_id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{GraphicsResourceInput, GraphicsResourceKind, GraphicsResourceLedger};

    fn resource_ledger() -> GraphicsResourceLedger {
        GraphicsResourceLedger::new()
    }

    fn resource(ledger: &mut GraphicsResourceLedger, id: u64, bytes: &[u8]) -> GraphicsResourceKey {
        ledger
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(id).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                bytes,
            ))
            .expect("resource")
    }

    #[test]
    fn upload_reuses_one_id_and_tracks_exact_state_transitions() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();

        let unknown = ledger.upload(key, KittyFormat::Rgba).expect("upload");
        assert_eq!(unknown.id().get(), DEFAULT_TERMINAL_IMAGE_ID);
        assert_eq!(unknown.state(), TerminalImageResidencyState::Unknown);
        assert_eq!(ledger.upload(key, KittyFormat::Rgba), Ok(unknown));

        let confirmed = ledger.confirm(unknown).expect("confirm");
        assert_eq!(confirmed.state(), TerminalImageResidencyState::Confirmed);
        assert_eq!(ledger.confirm(unknown), Ok(confirmed));
        assert_eq!(ledger.stats().confirmed, 1);

        let lost = ledger.mark_lost(confirmed).expect("loss");
        assert_eq!(lost.state(), TerminalImageResidencyState::Lost);
        assert_eq!(ledger.mark_lost(confirmed), Ok(lost));
        assert!(matches!(
            ledger.confirm(lost),
            Err(TerminalImageResidencyError::InvalidTransition {
                from: TerminalImageResidencyState::Lost,
                to: TerminalImageResidencyState::Confirmed,
            })
        ));
    }

    #[test]
    fn one_resource_can_have_multiple_terminal_formats_without_payload_copy() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();

        let rgba = ledger.upload(key, KittyFormat::Rgba).expect("rgba");
        let png = ledger.upload(key, KittyFormat::Png).expect("png");
        assert_ne!(rgba.id(), png.id());
        assert_eq!(rgba.resource(), png.resource());
        assert_eq!(ledger.len(), 2);
        assert_eq!(resources.resident_bytes(), 4);
        assert_eq!(ledger.stats().residencies, 2);
    }

    #[test]
    fn newer_resource_generation_invalidates_old_id_before_confirmation() {
        let mut resources = resource_ledger();
        let old = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old_residency = ledger.upload(old, KittyFormat::Rgba).expect("old upload");

        let new = resources
            .replace(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[5, 6, 7, 8],
            ))
            .expect("new resource");
        let new_residency = ledger.upload(new, KittyFormat::Rgba).expect("new upload");
        assert_ne!(old_residency.id(), new_residency.id());
        assert!(matches!(
            ledger.confirm(old_residency),
            Err(TerminalImageResidencyError::StaleGeneration { .. })
        ));
        assert_eq!(
            ledger.confirm(new_residency).expect("new confirm").state(),
            TerminalImageResidencyState::Confirmed
        );
    }

    #[test]
    fn reset_fences_old_session_tokens_and_restarts_ids() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old = ledger.upload(key, KittyFormat::Rgba).expect("old upload");
        ledger.confirm(old).expect("old confirm");
        ledger.reset();
        let current = ledger.upload(key, KittyFormat::Rgba).expect("current upload");
        assert_eq!(current.id().get(), DEFAULT_TERMINAL_IMAGE_ID);
        assert_ne!(current.session_generation(), old.session_generation());
        assert!(matches!(
            ledger.confirm(old),
            Err(TerminalImageResidencyError::StaleSession { .. })
        ));
        assert_eq!(
            ledger.confirm(current).expect("current confirm").state(),
            TerminalImageResidencyState::Confirmed
        );
    }

    #[test]
    fn id_based_transitions_require_the_original_session_generation() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old = ledger.upload(key, KittyFormat::Rgba).expect("old upload");
        ledger.reset();
        let current = ledger.upload(key, KittyFormat::Rgba).expect("current upload");
        assert_eq!(old.id(), current.id());

        assert!(matches!(
            ledger.confirm_id(current.key(), current.id(), old.session_generation()),
            Err(TerminalImageResidencyError::StaleSession { .. })
        ));
        assert!(matches!(
            ledger.mark_lost_id(current.key(), current.id(), old.session_generation()),
            Err(TerminalImageResidencyError::StaleSession { .. })
        ));
        assert_eq!(
            ledger
                .confirm_id(current.key(), current.id(), current.session_generation())
                .expect("current confirmation")
                .state(),
            TerminalImageResidencyState::Confirmed
        );
    }

    #[test]
    fn remove_reclaims_lost_residency_without_accepting_stale_token() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let image = ledger.upload(key, KittyFormat::Rgba).expect("image");
        assert!(matches!(
            ledger.remove(image),
            Err(TerminalImageResidencyError::InvalidTransition { .. })
        ));
        let lost = ledger.mark_lost(image).expect("lost");
        ledger.remove(lost).expect("remove");
        assert!(ledger.is_empty());
        assert!(matches!(ledger.mark_lost(lost), Err(TerminalImageResidencyError::Missing { .. })));
    }

    #[test]
    fn removing_new_generation_keeps_resource_generation_high_water() {
        let mut resources = resource_ledger();
        let old = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let old_image = ledger.upload(old, KittyFormat::Rgba).expect("old image");
        let old_lost = ledger.mark_lost(old_image).expect("old lost");
        ledger.remove(old_lost).expect("old remove");
        let new = resources
            .replace(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).expect("resource id"),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[5, 6, 7, 8],
            ))
            .expect("replacement");
        let new_image = ledger.upload(new, KittyFormat::Rgba).expect("new image");
        let new_lost = ledger.mark_lost(new_image).expect("new lost");
        ledger.remove(new_lost).expect("new remove");
        assert!(matches!(
            ledger.upload(old, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::StaleGeneration { .. })
        ));
    }

    #[test]
    fn reset_for_rejects_generation_reuse_and_rollback_without_clearing() {
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::new();
        let current = ledger.upload(key, KittyFormat::Rgba).expect("upload");

        assert_eq!(
            ledger.reset_for(0),
            Err(TerminalImageResidencyError::SessionGenerationRollback {
                current: 0,
                requested: 0,
            })
        );
        assert_eq!(ledger.lookup(current.key()), Ok(current));
        ledger.reset_for(2).expect("advance generation");
        assert_eq!(ledger.session_generation(), 2);
        assert_eq!(
            ledger.reset_for(1),
            Err(TerminalImageResidencyError::SessionGenerationRollback {
                current: 2,
                requested: 1,
            })
        );
        assert_eq!(ledger.session_generation(), 2);
    }

    #[test]
    fn bounds_are_checked_before_residency_or_id_allocation() {
        let limits = TerminalImageResidencyLimits::with_bounds(1, 1, 2).expect("limits");
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let mut resources = resource_ledger();
        let first_key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let second_key = resource(&mut resources, 2, &[5, 6, 7, 8]);
        let first = ledger.upload(first_key, KittyFormat::Rgba).expect("first");
        assert_eq!(
            ledger.upload(second_key, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::ResidencyLimitExceeded { actual: 2, maximum: 1 })
        );
        assert_eq!(ledger.lookup(first.key()), Ok(first));
    }

    #[test]
    fn id_exhaustion_is_explicit_and_does_not_alias() {
        let limits = TerminalImageResidencyLimits::with_bounds(3, 1, 2).expect("limits");
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let mut resources = resource_ledger();
        let first_key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let second_key = resource(&mut resources, 2, &[5, 6, 7, 8]);
        let third_key = resource(&mut resources, 3, &[9, 10, 11, 12]);
        let first = ledger.upload(first_key, KittyFormat::Rgba).expect("first");
        let second = ledger.upload(second_key, KittyFormat::Rgba).expect("second");
        assert_ne!(first.id(), second.id());
        assert_eq!(
            ledger.upload(third_key, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::IdExhausted)
        );
        assert_eq!(ledger.len(), 2);
    }

    #[test]
    fn process_probe_id_is_not_reused_by_runtime_images_across_reset() {
        let route = crate::TransferRouteEvidence::new(
            crate::TransferRoute::Unknown,
            crate::CapabilityEvidenceRecord::unknown(0),
        );
        let mut probe = crate::KittyGraphicsProbe::with_process_unique_id_and_encoding(
            route,
            GraphicsEncoding::RawRgb,
        )
        .expect("process probe");
        probe.start(crate::ProbeGeneration::default()).expect("start probe");
        let probe_id = probe.id().get();
        assert!(probe_id < u32::MAX, "test requires a following wire id");

        let limits =
            TerminalImageResidencyLimits::with_bounds(1, probe_id, u32::MAX).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");

        let image = ledger.upload(key, KittyFormat::Rgba).expect("skip probe id");
        assert!(image.id().get() > probe_id);
        ledger.reset();
        let replacement = ledger.upload(key, KittyFormat::Rgba).expect("reuse safe image id");
        assert_eq!(replacement.id(), image.id());
        assert_ne!(replacement.id().get(), probe_id);
    }

    #[test]
    fn repeated_upload_delete_reset_releases_image_reservations() {
        let limits = TerminalImageResidencyLimits::with_bounds(1, 1, 1).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);

        for session in 0..512_u64 {
            let mut ledger = TerminalImageResidencyLedger::with_limits_for_session(limits, session)
                .expect("ledger");
            let image = ledger.upload(key, KittyFormat::Rgba).expect("upload");
            assert_eq!(image.id().get(), 1);
            let lost = ledger.mark_lost(image).expect("mark lost");
            ledger.remove(lost).expect("remove");
            ledger.reset();
        }
    }

    #[test]
    fn active_probe_reservation_survives_bounded_probe_history() {
        let route = crate::TransferRouteEvidence::new(
            crate::TransferRoute::Unknown,
            crate::CapabilityEvidenceRecord::unknown(0),
        );
        let mut probe = crate::KittyGraphicsProbe::with_process_unique_id_and_encoding(
            route,
            GraphicsEncoding::RawRgb,
        )
        .expect("process probe");
        let probe_id = probe.id().get();
        probe.start(crate::ProbeGeneration::default()).expect("start probe");
        for _ in 0..256 {
            crate::KittyGraphicsProbe::with_process_unique_id_and_encoding(
                route,
                GraphicsEncoding::RawRgb,
            )
            .expect("history probe");
        }

        let limits =
            TerminalImageResidencyLimits::with_bounds(1, probe_id, probe_id).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        assert_eq!(
            ledger.upload(key, KittyFormat::Rgba),
            Err(TerminalImageResidencyError::IdExhausted)
        );
    }

    #[test]
    fn remove_clone_and_drop_release_runtime_image_reservations() {
        let image_id = u32::MAX - 7;
        let limits =
            TerminalImageResidencyLimits::with_bounds(1, image_id, image_id).expect("limits");
        let mut resources = resource_ledger();
        let key = resource(&mut resources, 1, &[1, 2, 3, 4]);
        let mut ledger = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let image = ledger.upload(key, KittyFormat::Rgba).expect("upload");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.id()), 1);

        let mut clone = ledger.clone();
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.id()), 2);
        let clone_lost = clone.mark_lost(image).expect("clone loss");
        clone.remove(clone_lost).expect("clone remove");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.id()), 1);
        drop(clone);

        let lost = ledger.mark_lost(image).expect("loss");
        ledger.remove(lost).expect("remove");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(image.id()), 0);

        let mut dropped = TerminalImageResidencyLedger::with_limits(limits).expect("ledger");
        let replacement = dropped.upload(key, KittyFormat::Rgba).expect("replacement");
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(replacement.id()), 1);
        drop(dropped);
        assert_eq!(crate::kitty_probe::kitty_runtime_image_reservation_count(replacement.id()), 0);
    }
}
