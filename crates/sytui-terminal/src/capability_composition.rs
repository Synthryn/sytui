//! Explicit evidence and retained data for terminal graphics composition.
//!
//! This module is a capability model, not a graphics protocol or renderer. A
//! media resource only says that media exists; composition, interaction, and
//! animation are separate features and are never inferred from an image being
//! displayed.

use std::{
    collections::BTreeMap,
    fmt,
    num::{NonZeroU32, NonZeroU64},
};

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, CapabilityState, GraphicsCapabilityProfile, GraphicsEncoding,
    TerminalRouteCapabilities, TransferCapabilities, TransferMedia, TransferRoute,
};

/// Maximum number of resources admitted by one composition model.
pub const MAX_COMPOSITION_RESOURCES: usize = 65_536;
/// Maximum number of placements admitted by one composition model.
pub const MAX_COMPOSITION_PLACEMENTS: usize = 65_536;
/// Maximum placeholder label length in bytes.
pub const MAX_COMPOSITION_PLACEHOLDER_BYTES: usize = 16_384;
/// Maximum animation frames represented by one placement.
pub const MAX_COMPOSITION_ANIMATION_FRAMES: u32 = 65_536;
/// Maximum bytes in one captured Kitty animation profile identity.
pub const MAX_KITTY_ANIMATION_PROFILE_BYTES: usize = 128;
const MAX_KITTY_ANIMATION_CONTROL_BYTES: usize = 1_024;
const MAX_KITTY_ANIMATION_REPLY_BYTES: usize = 256;
const KITTY_ANIMATION_SHA256_HEX_BYTES: usize = 64;

/// Ledger feature name for static media display.
pub const COMPOSITION_STATIC_MEDIA: &str = "graphics.composition.static-media";
/// Ledger feature name for static multi-resource composition.
pub const COMPOSITION_STATIC_COMPOSITION: &str = "graphics.composition.static-composition";
/// Ledger feature name for interactive placement updates.
pub const COMPOSITION_INTERACTIVE_PLACEMENT: &str = "graphics.composition.interactive-placement";
/// Ledger feature name for explicit animation-frame operations.
pub const COMPOSITION_ANIMATION_FRAMES: &str = "graphics.composition.animation-frames";

macro_rules! composition_id {
    ($name:ident, $docs:literal) => {
        #[doc = $docs]
        #[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
        pub struct $name(NonZeroU64);

        impl $name {
            /// Construct a non-zero identifier.
            ///
            /// # Errors
            ///
            /// Returns [`CompositionError::InvalidId`] when `value` is zero.
            pub const fn new(value: u64) -> Result<Self, CompositionError> {
                match NonZeroU64::new(value) {
                    Some(value) => Ok(Self(value)),
                    None => Err(CompositionError::InvalidId),
                }
            }

            /// Return the numeric identifier.
            #[must_use]
            pub const fn get(self) -> u64 {
                self.0.get()
            }
        }
    };
}

composition_id!(GraphicsResourceId, "Identity of one retained graphics resource.");
composition_id!(CompositionId, "Identity of one retained composition model.");
composition_id!(PlacementId, "Identity of one retained graphics placement.");
composition_id!(AnimationId, "Identity of one explicit graphics animation.");

/// Alias for callers that use the shorter resource spelling.
pub type ResourceId = GraphicsResourceId;

/// Independent graphics capabilities. A supported feature does not imply
/// support for any of the other features.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionFeature {
    /// A single static media resource can be displayed.
    StaticMedia,
    /// Multiple resources can coexist as an explicitly ordered composition.
    StaticComposition,
    /// A placement can be updated or interacted with independently.
    InteractivePlacement,
    /// Animation frames can be loaded and composed explicitly.
    AnimationFrames,
}

impl CompositionFeature {
    /// Every independently tracked composition feature in stable order.
    pub const ALL: [Self; 4] = [
        Self::StaticMedia,
        Self::StaticComposition,
        Self::InteractivePlacement,
        Self::AnimationFrames,
    ];

    /// Short alias for the static media tier.
    pub const MEDIA: Self = Self::StaticMedia;
    /// Short alias for the static composition tier.
    pub const COMPOSITION: Self = Self::StaticComposition;
    /// Short alias for the interactive placement tier.
    pub const INTERACTIVE: Self = Self::InteractivePlacement;
    /// Return the stable ledger feature name.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::StaticMedia => COMPOSITION_STATIC_MEDIA,
            Self::StaticComposition => COMPOSITION_STATIC_COMPOSITION,
            Self::InteractivePlacement => COMPOSITION_INTERACTIVE_PLACEMENT,
            Self::AnimationFrames => COMPOSITION_ANIMATION_FRAMES,
        }
    }
}

/// Alias used by callers that name the feature tiers explicitly.
pub type CompositionTier = CompositionFeature;

/// Stable reasons for rejecting a Kitty animation-frame capability decision.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum AnimationFrameCapabilityReason {
    /// No authentic physical frame-load and frame-compose capture exists.
    PhysicalEvidenceUnavailable,
    /// A frame-load operation was not captured.
    MissingFrameLoad,
    /// A frame-compose operation was not captured.
    MissingFrameCompose,
    /// A capture operation has the wrong kind.
    InvalidOperation,
    /// A capture operation uses a different full session and route generation.
    GenerationMismatch,
    /// A capture operation uses a different captured profile identity.
    ProfileMismatch,
    /// Frame-load and frame-compose use different capture identities.
    CaptureMismatch,
    /// The current graphics profile does not prove raw RGBA frames.
    ProfileUnavailable,
    /// The current route does not preserve Kitty graphics media.
    RouteUnavailable,
    /// The route is not the observed local Kitty reference route.
    UnsupportedRoute,
    /// No direct or chunked transfer is currently proven.
    TransferUnavailable,
    /// The captured raw stream does not contain the exact operation markers.
    RawMismatch,
    /// Static media is not currently proven by the same composition set.
    StaticMediaUnavailable,
    /// A profile identity is empty or exceeds its bound.
    InvalidProfile,
    /// A capture identity is zero.
    InvalidCaptureId,
}

impl AnimationFrameCapabilityReason {
    /// Return the stable diagnostic spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PhysicalEvidenceUnavailable => "physical-animation-evidence-unavailable",
            Self::MissingFrameLoad => "missing-frame-load",
            Self::MissingFrameCompose => "missing-frame-compose",
            Self::InvalidOperation => "invalid-operation",
            Self::GenerationMismatch => "generation-mismatch",
            Self::ProfileMismatch => "profile-mismatch",
            Self::CaptureMismatch => "capture-mismatch",
            Self::ProfileUnavailable => "profile-unavailable",
            Self::RouteUnavailable => "route-unavailable",
            Self::UnsupportedRoute => "unsupported-route",
            Self::TransferUnavailable => "transfer-unavailable",
            Self::RawMismatch => "raw-mismatch",
            Self::StaticMediaUnavailable => "static-media-unavailable",
            Self::InvalidProfile => "invalid-profile",
            Self::InvalidCaptureId => "invalid-capture-id",
        }
    }
}

impl fmt::Display for AnimationFrameCapabilityReason {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// Bounded identity captured alongside Kitty animation behavior.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct KittyAnimationProfileIdentity(String);

impl KittyAnimationProfileIdentity {
    /// Construct a bounded captured profile identity.
    ///
    /// # Errors
    ///
    /// Returns [`AnimationFrameCapabilityReason::InvalidProfile`] when the
    /// identity is empty or exceeds the profile bound.
    pub fn new(identity: impl Into<String>) -> Result<Self, AnimationFrameCapabilityReason> {
        let identity = identity.into();
        if identity.is_empty() || identity.len() > MAX_KITTY_ANIMATION_PROFILE_BYTES {
            return Err(AnimationFrameCapabilityReason::InvalidProfile);
        }
        Ok(Self(identity))
    }

    /// Return the exact captured profile identity.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// One typed operation in an animation capture.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
enum KittyAnimationOperation {
    /// Load one animation frame into the terminal.
    FrameLoad,
    /// Compose a loaded animation frame.
    FrameCompose,
}

/// Correlated operation data retained from one Kitty capture.
#[derive(Clone, Debug, Eq, PartialEq)]
struct KittyAnimationOperationCapture {
    operation: KittyAnimationOperation,
    generation: crate::ProbeGeneration,
    profile: KittyAnimationProfileIdentity,
    capture_id: NonZeroU64,
    image_id: NonZeroU32,
    wire: Option<KittyAnimationWireEvidence>,
}

/// Bounded wire evidence attached to one physical Kitty operation capture.
#[derive(Clone, Debug, Eq, PartialEq)]
struct KittyAnimationWireEvidence {
    control: String,
    payload_bytes: u32,
    payload_sha256: String,
    sent_bytes: usize,
    sent_sha256: String,
    reply: Vec<u8>,
}

impl KittyAnimationWireEvidence {
    /// Construct bounded operation controls, payload metadata, and reply bytes.
    ///
    /// # Errors
    ///
    /// Returns a stable reason when a control, digest, or reply exceeds its
    /// capture bound or contains malformed digest text.
    fn new(
        control: impl Into<String>,
        payload_bytes: u32,
        payload_sha256: impl Into<String>,
        sent_bytes: usize,
        sent_sha256: impl Into<String>,
        reply: impl Into<Vec<u8>>,
    ) -> Result<Self, AnimationFrameCapabilityReason> {
        let control = control.into();
        let payload_sha256 = payload_sha256.into();
        let sent_sha256 = sent_sha256.into();
        let reply = reply.into();
        if control.is_empty() || control.len() > MAX_KITTY_ANIMATION_CONTROL_BYTES {
            return Err(AnimationFrameCapabilityReason::InvalidOperation);
        }
        if !is_sha256_hex(&payload_sha256) || !is_sha256_hex(&sent_sha256) {
            return Err(AnimationFrameCapabilityReason::InvalidOperation);
        }
        if reply.len() > MAX_KITTY_ANIMATION_REPLY_BYTES {
            return Err(AnimationFrameCapabilityReason::InvalidOperation);
        }
        Ok(Self { control, payload_bytes, payload_sha256, sent_bytes, sent_sha256, reply })
    }
}

impl KittyAnimationOperationCapture {
    /// Construct one bounded operation capture.
    ///
    /// # Errors
    ///
    /// Returns [`AnimationFrameCapabilityReason::InvalidCaptureId`] for zero.
    fn new(
        operation: KittyAnimationOperation,
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        capture_id: u64,
        image_id: u32,
    ) -> Result<Self, AnimationFrameCapabilityReason> {
        let capture_id =
            NonZeroU64::new(capture_id).ok_or(AnimationFrameCapabilityReason::InvalidCaptureId)?;
        let image_id =
            NonZeroU32::new(image_id).ok_or(AnimationFrameCapabilityReason::InvalidCaptureId)?;
        Ok(Self { operation, generation, profile, capture_id, image_id, wire: None })
    }

    /// Attach bounded wire evidence to this typed operation capture.
    #[must_use]
    fn with_wire(mut self, wire: KittyAnimationWireEvidence) -> Self {
        self.wire = Some(wire);
        self
    }
}

/// A bounded, correlated frame-load plus frame-compose capture candidate.
///
/// This type validates correlation only. The public physical capture can only
/// be constructed by parsing the pinned transcript.
#[derive(Clone, Debug, Eq, PartialEq)]
struct KittyAnimationFrameCapture {
    generation: crate::ProbeGeneration,
    profile: KittyAnimationProfileIdentity,
    frame_load: KittyAnimationOperationCapture,
    frame_compose: KittyAnimationOperationCapture,
}

impl KittyAnimationFrameCapture {
    /// Correlate the required frame-load and frame-compose operations.
    ///
    /// # Errors
    ///
    /// Returns a stable reason when either operation is missing or the full
    /// generation, profile, operation kind, or capture identity differs.
    fn from_operations(
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        frame_load: Option<KittyAnimationOperationCapture>,
        frame_compose: Option<KittyAnimationOperationCapture>,
    ) -> Result<Self, AnimationFrameCapabilityReason> {
        let frame_load = frame_load.ok_or(AnimationFrameCapabilityReason::MissingFrameLoad)?;
        let frame_compose =
            frame_compose.ok_or(AnimationFrameCapabilityReason::MissingFrameCompose)?;
        if frame_load.operation != KittyAnimationOperation::FrameLoad
            || frame_compose.operation != KittyAnimationOperation::FrameCompose
        {
            return Err(AnimationFrameCapabilityReason::InvalidOperation);
        }
        if frame_load.generation != generation || frame_compose.generation != generation {
            return Err(AnimationFrameCapabilityReason::GenerationMismatch);
        }
        if frame_load.profile != profile || frame_compose.profile != profile {
            return Err(AnimationFrameCapabilityReason::ProfileMismatch);
        }
        if frame_load.capture_id != frame_compose.capture_id {
            return Err(AnimationFrameCapabilityReason::CaptureMismatch);
        }
        Ok(Self { generation, profile, frame_load, frame_compose })
    }

    /// Return the complete capture generation.
    #[must_use]
    const fn generation(&self) -> &crate::ProbeGeneration {
        &self.generation
    }

    /// Return the captured profile identity.
    #[must_use]
    fn profile(&self) -> &KittyAnimationProfileIdentity {
        &self.profile
    }

    /// Validate this capture against one complete capability context.
    ///
    /// # Errors
    ///
    /// Returns a stable generation or profile mismatch when the capture was
    /// swapped into another context.
    fn validate_for(
        &self,
        generation: &crate::ProbeGeneration,
        profile: &KittyAnimationProfileIdentity,
    ) -> Result<(), AnimationFrameCapabilityReason> {
        if &self.generation != generation
            || &self.frame_load.generation != generation
            || &self.frame_compose.generation != generation
        {
            return Err(AnimationFrameCapabilityReason::GenerationMismatch);
        }
        if &self.profile != profile
            || &self.frame_load.profile != profile
            || &self.frame_compose.profile != profile
        {
            return Err(AnimationFrameCapabilityReason::ProfileMismatch);
        }
        Ok(())
    }
}

const KITTY_ANIMATION_PHYSICAL_SESSION: u64 = 7;
const KITTY_ANIMATION_PHYSICAL_ROUTE: &str = "kitty-reference";
const KITTY_ANIMATION_PHYSICAL_PROFILE: &str = "kitty-0.48.1-macos-arm64";
const KITTY_ANIMATION_PHYSICAL_CAPTURE_ID: u64 = 1;
const KITTY_ANIMATION_PHYSICAL_IMAGE_ID: u32 = 257;
const KITTY_ANIMATION_PHYSICAL_RAW_SHA256: &str =
    "f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601";
const KITTY_ANIMATION_TRANSCRIPT_SHA256: &str =
    "8d71ab9f38bd809a4118709f63b56c36e02ebe1012039e0e066a0f45a9c4aac6";
const KITTY_ANIMATION_FRAME_LOAD_CONTROL: &str = "a=f,i=257,f=32,t=d,s=64,v=32,c=1,z=80,q=0";
const KITTY_ANIMATION_FRAME_LOAD_PAYLOAD_BYTES: u32 = 8_192;
const KITTY_ANIMATION_FRAME_LOAD_PAYLOAD_SHA256: &str =
    "83087662ed4b0780e04996e06b7032061a540dcef5e5ece4ce6ee741a700388e";
const KITTY_ANIMATION_FRAME_LOAD_SENT_BYTES: usize = 10_971;
const KITTY_ANIMATION_FRAME_LOAD_SENT_SHA256: &str =
    "b4b9feb20e92b33da05c8a9445ddeaca62343c38546b23457512d5764e4a9f5c";
const KITTY_ANIMATION_FRAME_LOAD_REPLY: &[u8] = b"\x1b_Gi=257,r=2;OK\x1b\\";
const KITTY_ANIMATION_FRAME_COMPOSE_CONTROL: &str =
    "a=c,i=257,r=2,c=1,x=0,y=0,w=16,h=16,X=32,Y=16,C=1,q=0";
const KITTY_ANIMATION_FRAME_COMPOSE_PAYLOAD_SHA256: &str =
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const KITTY_ANIMATION_FRAME_COMPOSE_SENT_BYTES: usize = 59;
const KITTY_ANIMATION_FRAME_COMPOSE_SENT_SHA256: &str =
    "68bb6611680f17dc9c0da57791e53ab379043e868a622a294cacaedb23ac0c1e";
const KITTY_ANIMATION_FRAME_COMPOSE_REPLY: &[u8] = b"\x1b_Gi=257;OK\x1b\\";
const MAX_KITTY_ANIMATION_TRANSCRIPT_BYTES: usize = 16_384;

const KITTY_ANIMATION_TRANSCRIPT_HEADERS: [&str; 24] = [
    "schema=sytui.kitty-animation-transcript.v1",
    "source=physical",
    "kitty_version=0.48.1",
    "platform=macos-arm64",
    "profile=kitty-0.48.1-macos-arm64",
    "route=kitty-reference",
    "session=7",
    "capture_id=1",
    "image_id=257",
    "physical_complete=true",
    "cleaned_up=true",
    "visual_capture=not_claimed",
    "official_release=https://github.com/kovidgoyal/kitty/releases/tag/v0.48.1",
    "official_dmg_sha256=6d4e683945815e9d5ca42eac9480a3692258cf6145c823b92623f54b5dfa4b36",
    "official_signature=https://github.com/kovidgoyal/kitty/releases/download/v0.48.1/kitty-0.48.1.dmg.sig",
    "gpg_key_fingerprint=3CE1780F78DD88DF45194FD706BC317B515ACE7C",
    "gpg_signature=good",
    "mounted_app_codesign=valid",
    "mounted_executable_sha256=cd7bbe79dcaa6b9e904b9c84006b5b2a01b34ed47c5c0b4a3fac677ac16f1f6a",
    "source_json_sha256=de5f05f63ed8609719a57e76e21120dddd21d6636ba6c1bb990952b8c94e506a",
    "source_raw_sha256=f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601",
    "profile_sidecar_sha256=a9eac16c97e4733c7bc54d30c19664a9f4eba83e0845682083a3daf240bf31df",
    "raw_bytes=22173",
    "raw_sha256=f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601",
];

const KITTY_ANIMATION_TRANSCRIPT_RECORDS: [&str; 9] = [
    "record order=1 direction=outbound kind=probe-query name=kgp-query session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 control=i=31,s=1,v=1,a=q,t=d,f=24,q=0 payload_bytes=4 payload_sha256=63c1dd951ffedf6f7fd968ad4efa39b8ed584f162f46e715114ee184f8de9201 sent_bytes=43 sent_sha256=8f58c877fd0a4c675a9d815e48c97a3a098d792ccd691d1fb3ed88f84f737563",
    "record order=2 direction=inbound kind=probe-query name=kgp-query session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 reply_hex=1b5f47693d33313b4f4b1b5c reply_received=true",
    "record order=3 direction=outbound kind=image-root name=root-image session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 control=a=T,f=32,t=d,s=64,v=32,i=257,C=1,q=0 payload_bytes=8192 payload_sha256=ad95e3a7f2b4ad46f2c3795efcdec783819db3a2d73e4effb0f77659cbdd7450 sent_bytes=10966 sent_sha256=71141ff986407eb32787406f57a23e0735ee2bb662bd242bda93ecd45a11df2f",
    "record order=4 direction=inbound kind=image-root name=root-image session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 reply_hex=1b5f47693d3235373b4f4b1b5c reply_received=true",
    "record order=5 direction=outbound kind=frame-load name=frame-load session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 control=a=f,i=257,f=32,t=d,s=64,v=32,c=1,z=80,q=0 payload_bytes=8192 payload_sha256=83087662ed4b0780e04996e06b7032061a540dcef5e5ece4ce6ee741a700388e sent_bytes=10971 sent_sha256=b4b9feb20e92b33da05c8a9445ddeaca62343c38546b23457512d5764e4a9f5c",
    "record order=6 direction=inbound kind=frame-load name=frame-load session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 reply_hex=1b5f47693d3235372c723d323b4f4b1b5c reply_received=true",
    "record order=7 direction=outbound kind=frame-compose name=frame-compose session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 control=a=c,i=257,r=2,c=1,x=0,y=0,w=16,h=16,X=32,Y=16,C=1,q=0 payload_bytes=0 payload_sha256=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 sent_bytes=59 sent_sha256=68bb6611680f17dc9c0da57791e53ab379043e868a622a294cacaedb23ac0c1e",
    "record order=8 direction=inbound kind=frame-compose name=frame-compose session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 reply_hex=1b5f47693d3235373b4f4b1b5c reply_received=true",
    "record order=9 direction=outbound kind=frame-control name=frame-select session=7 route=kitty-reference profile=kitty-0.48.1-macos-arm64 capture_id=1 image_id=257 control=a=a,i=257,c=2,q=0 payload_bytes=0 payload_sha256=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 sent_bytes=23 sent_sha256=d8ce31ded9283315f6ddbaf735287b7cb152a2ddb6b3a419771510552730b552",
];

const KITTY_ANIMATION_TRANSCRIPT_MARKERS: [&str; 4] = [
    "raw_marker name=frame-load-prefix hex=1b5f47613d662c693d3235372c663d33322c743d642c733d36342c763d33322c633d312c7a3d38302c713d303b49394a612f7950535776386a306c722f49394a",
    "raw_marker name=frame-load-suffix hex=502f33434d6a2f39776a492f2f634979502f33434d6a2f39776a492f2f634979502f33434d6a2f39776a492f2f634979502f33434d6a2f39776a492f383d1b5c",
    "raw_marker name=frame-compose hex=1b5f47613d632c693d3235372c723d322c633d312c783d302c793d302c773d31362c683d31362c583d33322c593d31362c433d312c713d303b1b5c",
    "raw_marker name=capture-marker hex=41555448454e544943204652414d45204c4f4144202b20434f4d504f534520434f4d504c455445",
];

const KITTY_ANIMATION_TRANSCRIPT_DIGESTS: &[&str] = &[
    "6d4e683945815e9d5ca42eac9480a3692258cf6145c823b92623f54b5dfa4b36",
    "3CE1780F78DD88DF45194FD706BC317B515ACE7C",
    "cd7bbe79dcaa6b9e904b9c84006b5b2a01b34ed47c5c0b4a3fac677ac16f1f6a",
    "de5f05f63ed8609719a57e76e21120dddd21d6636ba6c1bb990952b8c94e506a",
    "f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601",
    "a9eac16c97e4733c7bc54d30c19664a9f4eba83e0845682083a3daf240bf31df",
    "63c1dd951ffedf6f7fd968ad4efa39b8ed584f162f46e715114ee184f8de9201",
    "8f58c877fd0a4c675a9d815e48c97a3a098d792ccd691d1fb3ed88f84f737563",
    "1b5f47693d33313b4f4b1b5c",
    "ad95e3a7f2b4ad46f2c3795efcdec783819db3a2d73e4effb0f77659cbdd7450",
    "71141ff986407eb32787406f57a23e0735ee2bb662bd242bda93ecd45a11df2f",
    "1b5f47693d3235373b4f4b1b5c",
    "83087662ed4b0780e04996e06b7032061a540dcef5e5ece4ce6ee741a700388e",
    "b4b9feb20e92b33da05c8a9445ddeaca62343c38546b23457512d5764e4a9f5c",
    "1b5f47693d3235372c723d323b4f4b1b5c",
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    "68bb6611680f17dc9c0da57791e53ab379043e868a622a294cacaedb23ac0c1e",
    "1b5f47693d3235373b4f4b1b5c",
    "d8ce31ded9283315f6ddbaf735287b7cb152a2ddb6b3a419771510552730b552",
    "1b5f47613d662c693d3235372c663d33322c743d642c733d36342c763d33322c633d312c7a3d38302c713d303b49394a612f7950535776386a306c722f49394a",
    "502f33434d6a2f39776a492f2f634979502f33434d6a2f39776a492f2f634979502f33434d6a2f39776a492f2f634979502f33434d6a2f39776a492f2f634979502f33434d6a2f39776a492f383d1b5c",
    "1b5f47613d632c693d3235372c723d322c633d312c783d302c793d302c773d31362c683d31362c583d33322c593d31362c433d312c713d303b1b5c",
    "41555448454e544943204652414d45204c4f4144202b20434f4d504f534520434f4d504c455445",
];

fn expect_transcript_line(
    lines: &mut std::str::SplitTerminator<'_, char>,
    expected: &str,
) -> Result<(), AnimationFrameCapabilityReason> {
    if lines.next() == Some(expected) {
        Ok(())
    } else {
        Err(AnimationFrameCapabilityReason::RawMismatch)
    }
}

fn parse_hex(value: &str) -> Result<Vec<u8>, AnimationFrameCapabilityReason> {
    if value.is_empty() || value.len() % 2 != 0 {
        return Err(AnimationFrameCapabilityReason::InvalidOperation);
    }
    let mut bytes = Vec::with_capacity(value.len() / 2);
    for pair in value.as_bytes().chunks_exact(2) {
        let high = hex_nibble(pair[0]).ok_or(AnimationFrameCapabilityReason::InvalidOperation)?;
        let low = hex_nibble(pair[1]).ok_or(AnimationFrameCapabilityReason::InvalidOperation)?;
        bytes.push((high << 4) | low);
    }
    Ok(bytes)
}

const fn hex_nibble(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

/// A physical Kitty animation capture parsed from the pinned transcript.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationPhysicalCapture {
    capture: KittyAnimationFrameCapture,
    raw_sha256: String,
    transcript_sha256: String,
}

impl KittyAnimationPhysicalCapture {
    /// Parse and validate the bounded physical Kitty transcript.
    ///
    /// The transcript contains outbound command metadata, actual inbound
    /// replies, signed payload/command digests, operation ordering, and raw
    /// containment markers. The complete image payload is intentionally absent.
    ///
    /// # Errors
    ///
    /// Returns a stable reason for any missing, extra, malformed, tampered, or
    /// out-of-order field.
    pub fn from_transcript(transcript: &[u8]) -> Result<Self, AnimationFrameCapabilityReason> {
        if transcript.len() > MAX_KITTY_ANIMATION_TRANSCRIPT_BYTES
            || !transcript.ends_with(b"\n")
            || sha256_hex(transcript) != KITTY_ANIMATION_TRANSCRIPT_SHA256
        {
            return Err(AnimationFrameCapabilityReason::RawMismatch);
        }
        let transcript = std::str::from_utf8(transcript)
            .map_err(|_| AnimationFrameCapabilityReason::RawMismatch)?;
        let mut lines = transcript.split_terminator('\n');
        for line in KITTY_ANIMATION_TRANSCRIPT_HEADERS {
            expect_transcript_line(&mut lines, line)?;
        }
        for line in KITTY_ANIMATION_TRANSCRIPT_RECORDS {
            expect_transcript_line(&mut lines, line)?;
        }
        for line in KITTY_ANIMATION_TRANSCRIPT_MARKERS {
            expect_transcript_line(&mut lines, line)?;
        }
        if lines.next().is_some() {
            return Err(AnimationFrameCapabilityReason::RawMismatch);
        }
        for digest in KITTY_ANIMATION_TRANSCRIPT_DIGESTS {
            let _ = parse_hex(digest)?;
        }
        let generation = crate::ProbeGeneration::new(
            KITTY_ANIMATION_PHYSICAL_SESSION,
            KITTY_ANIMATION_PHYSICAL_ROUTE,
        )
        .map_err(|_| AnimationFrameCapabilityReason::GenerationMismatch)?;
        let profile = KittyAnimationProfileIdentity::new(KITTY_ANIMATION_PHYSICAL_PROFILE)?;
        let load = KittyAnimationOperationCapture::new(
            KittyAnimationOperation::FrameLoad,
            generation.clone(),
            profile.clone(),
            KITTY_ANIMATION_PHYSICAL_CAPTURE_ID,
            KITTY_ANIMATION_PHYSICAL_IMAGE_ID,
        )
        .map_err(|_| AnimationFrameCapabilityReason::InvalidCaptureId)?
        .with_wire(
            KittyAnimationWireEvidence::new(
                KITTY_ANIMATION_FRAME_LOAD_CONTROL,
                KITTY_ANIMATION_FRAME_LOAD_PAYLOAD_BYTES,
                KITTY_ANIMATION_FRAME_LOAD_PAYLOAD_SHA256,
                KITTY_ANIMATION_FRAME_LOAD_SENT_BYTES,
                KITTY_ANIMATION_FRAME_LOAD_SENT_SHA256,
                KITTY_ANIMATION_FRAME_LOAD_REPLY,
            )
            .map_err(|_| AnimationFrameCapabilityReason::InvalidOperation)?,
        );
        let compose = KittyAnimationOperationCapture::new(
            KittyAnimationOperation::FrameCompose,
            generation.clone(),
            profile.clone(),
            KITTY_ANIMATION_PHYSICAL_CAPTURE_ID,
            KITTY_ANIMATION_PHYSICAL_IMAGE_ID,
        )
        .map_err(|_| AnimationFrameCapabilityReason::InvalidCaptureId)?
        .with_wire(
            KittyAnimationWireEvidence::new(
                KITTY_ANIMATION_FRAME_COMPOSE_CONTROL,
                0,
                KITTY_ANIMATION_FRAME_COMPOSE_PAYLOAD_SHA256,
                KITTY_ANIMATION_FRAME_COMPOSE_SENT_BYTES,
                KITTY_ANIMATION_FRAME_COMPOSE_SENT_SHA256,
                KITTY_ANIMATION_FRAME_COMPOSE_REPLY,
            )
            .map_err(|_| AnimationFrameCapabilityReason::InvalidOperation)?,
        );
        let capture = KittyAnimationFrameCapture::from_operations(
            generation,
            profile,
            Some(load),
            Some(compose),
        )?;
        Ok(Self {
            capture,
            raw_sha256: String::from(KITTY_ANIMATION_PHYSICAL_RAW_SHA256),
            transcript_sha256: String::from(KITTY_ANIMATION_TRANSCRIPT_SHA256),
        })
    }

    /// Return the complete capture generation.
    #[must_use]
    pub const fn generation(&self) -> &crate::ProbeGeneration {
        self.capture.generation()
    }

    /// Return the captured profile identity.
    #[must_use]
    pub fn profile(&self) -> &KittyAnimationProfileIdentity {
        self.capture.profile()
    }

    /// Return the physical raw-stream SHA-256 provenance.
    #[must_use]
    pub fn raw_sha256(&self) -> &str {
        &self.raw_sha256
    }

    /// Return the canonical transcript SHA-256 digest.
    #[must_use]
    pub fn transcript_sha256(&self) -> &str {
        &self.transcript_sha256
    }

    /// Return the bounded physical capture identity.
    #[must_use]
    pub const fn capture_id(&self) -> u64 {
        KITTY_ANIMATION_PHYSICAL_CAPTURE_ID
    }

    /// Return the bounded Kitty protocol image identity.
    #[must_use]
    pub const fn image_id(&self) -> u32 {
        KITTY_ANIMATION_PHYSICAL_IMAGE_ID
    }

    /// Validate this capture against a complete generation/profile context.
    ///
    /// # Errors
    ///
    /// Returns a stable generation or profile mismatch when the capture is
    /// reused with a different context.
    pub fn validate_for(
        &self,
        generation: &crate::ProbeGeneration,
        profile: &KittyAnimationProfileIdentity,
    ) -> Result<(), AnimationFrameCapabilityReason> {
        self.capture.validate_for(generation, profile)
    }
}

/// Complete capability context required before Kitty animation can be chosen.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyAnimationCapabilityContext {
    generation: crate::ProbeGeneration,
    profile: KittyAnimationProfileIdentity,
    encoding: GraphicsCapabilityProfile,
    route: TerminalRouteCapabilities,
    transfer: TransferCapabilities,
    capture: Option<KittyAnimationPhysicalCapture>,
}

impl KittyAnimationCapabilityContext {
    /// Construct a complete generation-, route-, profile-, and capability-bound
    /// decision context.
    ///
    /// # Errors
    ///
    /// Returns a stable mismatch reason when any supplied capability or
    /// capture is not scoped to the full session and route generation.
    pub fn new(
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        encoding: GraphicsCapabilityProfile,
        route: TerminalRouteCapabilities,
        transfer: TransferCapabilities,
        capture: Option<KittyAnimationPhysicalCapture>,
    ) -> Result<Self, AnimationFrameCapabilityReason> {
        let session_generation = generation.session();
        if encoding.session_generation() != session_generation
            || route.session_generation() != session_generation
            || transfer.session_generation != session_generation
        {
            return Err(AnimationFrameCapabilityReason::GenerationMismatch);
        }
        if let Some(capture) = &capture {
            capture.validate_for(&generation, &profile)?;
        }
        Ok(Self { generation, profile, encoding, route, transfer, capture })
    }

    /// Return the complete session and route generation.
    #[must_use]
    pub const fn generation(&self) -> &crate::ProbeGeneration {
        &self.generation
    }

    /// Return the captured profile identity.
    #[must_use]
    pub fn profile(&self) -> &KittyAnimationProfileIdentity {
        &self.profile
    }

    /// Return the first proven in-band transfer bound usable by animation.
    ///
    /// Chunked transfer is preferred because Kitty requires animation-frame
    /// continuations to repeat `a=f`; direct transfer remains valid when only
    /// that medium was proven.
    #[must_use]
    pub fn animation_transfer_limits(&self) -> Option<crate::TransferLimits> {
        [TransferMedia::Chunked, TransferMedia::Direct]
            .into_iter()
            .map(|media| self.transfer.get(media))
            .find(|capability| capability.is_enabled())
            .map(|capability| capability.limits)
    }

    /// Return the route carrying the Kitty command stream.
    #[must_use]
    pub const fn transfer_route(&self) -> TransferRoute {
        self.transfer.route
    }
}

/// Capability evidence for the independently modelled composition features.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CompositionCapabilities {
    /// Evidence for one static media surface.
    pub static_media: CapabilityEvidenceRecord,
    /// Evidence for independently ordered media and text surfaces.
    pub static_composition: CapabilityEvidenceRecord,
    /// Evidence for updates, movement, and interaction on a placement.
    pub interactive_placement: CapabilityEvidenceRecord,
    session_generation: u64,
    revision: u64,
}

impl CompositionCapabilities {
    /// Return an all-unknown capability set.
    #[must_use]
    pub const fn unknown(session_generation: u64) -> Self {
        let unknown = CapabilityEvidenceRecord::unknown(session_generation);
        Self {
            static_media: unknown,
            static_composition: unknown,
            interactive_placement: unknown,
            session_generation,
            revision: 0,
        }
    }

    /// Return an all-unknown capability set for the default session.
    #[must_use]
    pub const fn unavailable() -> Self {
        Self::unknown(0)
    }

    /// Return the intentionally incomplete media-only fixture.
    ///
    /// This is suitable for Kitty/media-only environments: it does not claim
    /// composition, layering, movement, interaction, or animation frames.
    #[must_use]
    pub const fn media_only(session_generation: u64) -> Self {
        let supported = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        Self {
            static_media: supported,
            static_composition: CapabilityEvidenceRecord::unknown(session_generation),
            interactive_placement: CapabilityEvidenceRecord::unknown(session_generation),
            session_generation,
            revision: 1,
        }
    }

    /// Alias for the media-only terminal fixture.
    #[must_use]
    pub const fn kitty_media_only(session_generation: u64) -> Self {
        Self::media_only(session_generation)
    }

    /// Return an explicit supported static-composition fixture.
    ///
    /// Animation remains unavailable until the complete typed Kitty proof
    /// boundary is satisfied.
    #[must_use]
    pub const fn supported(session_generation: u64) -> Self {
        let supported = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        Self {
            static_media: supported,
            static_composition: supported,
            interactive_placement: supported,
            session_generation,
            revision: 1,
        }
    }

    /// Build a composition projection from the shared capability ledger.
    #[must_use]
    pub fn from_ledger(ledger: &CapabilityLedger) -> Self {
        let session_generation = ledger.session_generation();
        Self {
            static_media: ledger.get(COMPOSITION_STATIC_MEDIA),
            static_composition: ledger.get(COMPOSITION_STATIC_COMPOSITION),
            interactive_placement: ledger.get(COMPOSITION_INTERACTIVE_PLACEMENT),
            session_generation,
            revision: ledger.revision(),
        }
    }

    /// Return the session generation attached to this capability set.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.session_generation
    }

    /// Return the latest local evidence revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return evidence for one independently modelled feature.
    #[must_use]
    pub const fn evidence(&self, feature: CompositionFeature) -> CapabilityEvidenceRecord {
        match feature {
            CompositionFeature::StaticMedia => self.static_media,
            CompositionFeature::StaticComposition => self.static_composition,
            CompositionFeature::InteractivePlacement => self.interactive_placement,
            CompositionFeature::AnimationFrames => {
                CapabilityEvidenceRecord::unknown(self.session_generation)
            }
        }
    }

    /// Alias for [`Self::evidence`].
    #[must_use]
    pub const fn state(&self, feature: CompositionFeature) -> CapabilityEvidenceRecord {
        self.evidence(feature)
    }

    /// Return a copy with one feature's evidence replaced.
    ///
    /// Animation-frame evidence cannot be replaced through this generic API.
    #[must_use]
    pub const fn with_evidence(
        mut self,
        feature: CompositionFeature,
        evidence: CapabilityEvidenceRecord,
    ) -> Self {
        self.set_evidence(feature, evidence);
        self
    }

    /// Return whether evidence explicitly proves one feature.
    ///
    /// `AnimationFrames` intentionally returns `false`; animation requires the
    /// complete typed Kitty context accepted by [`Self::animation_frame_decision`].
    #[must_use]
    pub const fn supports(&self, feature: CompositionFeature) -> bool {
        match feature {
            CompositionFeature::AnimationFrames => false,
            CompositionFeature::StaticMedia
            | CompositionFeature::StaticComposition
            | CompositionFeature::InteractivePlacement => {
                let evidence = self.evidence(feature);
                evidence.is_current(self.session_generation) && evidence.enables()
            }
        }
    }

    /// Decide whether the complete Kitty animation context may be used.
    ///
    /// No generic capability observation can bypass the typed physical capture
    /// boundary. A missing capture returns
    /// [`AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable`].
    ///
    /// # Errors
    ///
    /// Returns a stable reason when the context is stale, incomplete, or lacks
    /// the required physical animation capture.
    #[must_use = "inspect the animation capability decision before emitting output"]
    pub fn animation_frame_decision(
        &self,
        context: &KittyAnimationCapabilityContext,
    ) -> Result<(), AnimationFrameCapabilityReason> {
        let generation = self.session_generation;
        if context.generation.session() != generation
            || context.encoding.session_generation() != generation
            || context.route.session_generation() != generation
            || context.transfer.session_generation != generation
        {
            return Err(AnimationFrameCapabilityReason::GenerationMismatch);
        }
        if !self.supports(CompositionFeature::StaticMedia) {
            return Err(AnimationFrameCapabilityReason::StaticMediaUnavailable);
        }
        let profile_evidence = context.encoding.encoding(GraphicsEncoding::RawRgba);
        if !context.encoding.supports_encoding(GraphicsEncoding::RawRgba)
            || !animation_evidence_source_is_trusted(profile_evidence.source)
        {
            return Err(AnimationFrameCapabilityReason::ProfileUnavailable);
        }
        if !context.route.graphics.supports_kitty(generation)
            || !animation_evidence_source_is_trusted(context.route.graphics.images.source)
        {
            return Err(AnimationFrameCapabilityReason::RouteUnavailable);
        }
        // Direct and SSH routes both preserve the in-band Kitty command
        // stream.  Local-only media is rejected by `TransferCapability`, but
        // animation frames are deliberately direct/chunked payloads and can
        // be played by the terminal after the cache is populated.
        if !matches!(context.transfer.route, TransferRoute::Local | TransferRoute::Ssh) {
            return Err(AnimationFrameCapabilityReason::UnsupportedRoute);
        }
        if !animation_transfer_is_trusted(&context.transfer) {
            return Err(AnimationFrameCapabilityReason::TransferUnavailable);
        }
        let Some(capture) = &context.capture else {
            return Err(AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable);
        };
        capture.validate_for(&context.generation, &context.profile)?;
        Ok(())
    }

    /// Record one feature observation without changing sibling features.
    ///
    /// `AnimationFrames` is deliberately ignored; generic observations cannot
    /// authorize Kitty animation.
    pub fn observe(
        &mut self,
        feature: CompositionFeature,
        state: CapabilityEvidence,
    ) -> CapabilityEvidenceRecord {
        self.record(
            feature,
            state,
            CapabilityEvidenceSource::Observation,
            CapabilityConfidence::Observed,
        )
    }

    /// Record one feature with explicit evidence provenance.
    pub fn record(
        &mut self,
        feature: CompositionFeature,
        state: CapabilityState,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) -> CapabilityEvidenceRecord {
        if feature == CompositionFeature::AnimationFrames {
            return CapabilityEvidenceRecord::unknown(self.session_generation);
        }
        self.revision = self.revision.saturating_add(1);
        let record = CapabilityEvidenceRecord::new(
            state,
            source,
            confidence,
            self.session_generation,
            self.revision,
        );
        let current = self.evidence(feature);
        let record = current.merge(record);
        match feature {
            CompositionFeature::StaticMedia => self.static_media = record,
            CompositionFeature::StaticComposition => self.static_composition = record,
            CompositionFeature::InteractivePlacement => self.interactive_placement = record,
            CompositionFeature::AnimationFrames => {}
        }
        record
    }

    /// Merge pre-built evidence for one feature.
    ///
    /// # Errors
    ///
    /// Returns an error when `candidate` belongs to another session or targets
    /// the animation feature without the typed Kitty proof boundary.
    pub fn merge(
        &mut self,
        feature: CompositionFeature,
        candidate: CapabilityEvidenceRecord,
    ) -> Result<CapabilityEvidenceRecord, CompositionCapabilityError> {
        if feature == CompositionFeature::AnimationFrames {
            return Err(CompositionCapabilityError::AnimationRequiresTypedProof);
        }
        if !candidate.is_current(self.session_generation) {
            return Err(CompositionCapabilityError::StaleEvidence {
                expected: self.session_generation,
                actual: candidate.session_generation,
            });
        }
        self.revision = self.revision.max(candidate.revision).saturating_add(1);
        let record = self.evidence(feature).merge(candidate);
        self.set_evidence(feature, record);
        Ok(record)
    }

    const fn set_evidence(
        &mut self,
        feature: CompositionFeature,
        record: CapabilityEvidenceRecord,
    ) {
        match feature {
            CompositionFeature::StaticMedia => self.static_media = record,
            CompositionFeature::StaticComposition => self.static_composition = record,
            CompositionFeature::InteractivePlacement => self.interactive_placement = record,
            CompositionFeature::AnimationFrames => {}
        }
    }
}

const fn animation_evidence_source_is_trusted(source: CapabilityEvidenceSource) -> bool {
    matches!(
        source,
        CapabilityEvidenceSource::Probe
            | CapabilityEvidenceSource::ProbeReply
            | CapabilityEvidenceSource::LiveBehavior
            | CapabilityEvidenceSource::Observation
            | CapabilityEvidenceSource::RouteObservation
            | CapabilityEvidenceSource::Capture
    )
}

fn animation_transfer_is_trusted(transfer: &TransferCapabilities) -> bool {
    animation_evidence_source_is_trusted(transfer.route_evidence.source)
        && [TransferMedia::Direct, TransferMedia::Chunked].into_iter().any(|media| {
            let capability = transfer.get(media);
            capability.is_enabled()
                && animation_evidence_source_is_trusted(capability.evidence.source)
        })
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == KITTY_ANIMATION_SHA256_HEX_BYTES
        && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

// The physical fixture supplies a SHA-256 digest; keep verification local so
// the capability seam does not add a hashing dependency.
fn sha256_hex(bytes: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a_2f98,
        0x7137_4491,
        0xb5c0_fbcf,
        0xe9b5_dba5,
        0x3956_c25b,
        0x59f1_11f1,
        0x923f_82a4,
        0xab1c_5ed5,
        0xd807_aa98,
        0x1283_5b01,
        0x2431_85be,
        0x550c_7dc3,
        0x72be_5d74,
        0x80de_b1fe,
        0x9bdc_06a7,
        0xc19b_f174,
        0xe49b_69c1,
        0xefbe_4786,
        0x0fc1_9dc6,
        0x240c_a1cc,
        0x2de9_2c6f,
        0x4a74_84aa,
        0x5cb0_a9dc,
        0x76f9_88da,
        0x983e_5152,
        0xa831_c66d,
        0xb003_27c8,
        0xbf59_7fc7,
        0xc6e0_0bf3,
        0xd5a7_9147,
        0x06ca_6351,
        0x1429_2967,
        0x27b7_0a85,
        0x2e1b_2138,
        0x4d2c_6dfc,
        0x5338_0d13,
        0x650a_7354,
        0x766a_0abb,
        0x81c2_c92e,
        0x9272_2c85,
        0xa2bf_e8a1,
        0xa81a_664b,
        0xc24b_8b70,
        0xc76c_51a3,
        0xd192_e819,
        0xd699_0624,
        0xf40e_3585,
        0x106a_a070,
        0x19a4_c116,
        0x1e37_6c08,
        0x2748_774c,
        0x34b0_bcb5,
        0x391c_0cb3,
        0x4ed8_aa4a,
        0x5b9c_ca4f,
        0x682e_6ff3,
        0x748f_82ee,
        0x78a5_636f,
        0x84c8_7814,
        0x8cc7_0208,
        0x90be_fffa,
        0xa450_6ceb,
        0xbef9_a3f7,
        0xc671_78f2,
    ];
    let mut state = [
        0x6a09_e667,
        0xbb67_ae85,
        0x3c6e_f372,
        0xa54f_f53a,
        0x510e_527f,
        0x9b05_688c,
        0x1f83_d9ab,
        0x5be0_cd19,
    ];
    let mut offset = 0;
    while bytes.len().saturating_sub(offset) >= 64 {
        sha256_compress(&mut state, &bytes[offset..offset + 64], &K);
        offset += 64;
    }
    let remainder = &bytes[offset..];
    let mut tail = [0_u8; 128];
    tail[..remainder.len()].copy_from_slice(remainder);
    tail[remainder.len()] = 0x80;
    let tail_bytes = if remainder.len() < 56 { 64 } else { 128 };
    let bit_length = (bytes.len() as u64).saturating_mul(8);
    tail[tail_bytes - 8..tail_bytes].copy_from_slice(&bit_length.to_be_bytes());
    sha256_compress(&mut state, &tail[..64], &K);
    if tail_bytes == 128 {
        sha256_compress(&mut state, &tail[64..], &K);
    }
    let mut output = String::with_capacity(KITTY_ANIMATION_SHA256_HEX_BYTES);
    for word in state {
        use std::fmt::Write as _;
        let _ = write!(output, "{word:08x}");
    }
    output
}

fn sha256_compress(state: &mut [u32; 8], block: &[u8], constants: &[u32; 64]) {
    let mut schedule = [0_u32; 64];
    for (index, word) in schedule.iter_mut().take(16).enumerate() {
        let start = index * 4;
        let mut bytes = [0_u8; 4];
        bytes.copy_from_slice(&block[start..start + 4]);
        *word = u32::from_be_bytes(bytes);
    }
    for index in 16..64 {
        let s0 = schedule[index - 15].rotate_right(7)
            ^ schedule[index - 15].rotate_right(18)
            ^ (schedule[index - 15] >> 3);
        let s1 = schedule[index - 2].rotate_right(17)
            ^ schedule[index - 2].rotate_right(19)
            ^ (schedule[index - 2] >> 10);
        schedule[index] = schedule[index - 16]
            .wrapping_add(s0)
            .wrapping_add(schedule[index - 7])
            .wrapping_add(s1);
    }
    let mut working = *state;
    for (index, constant) in constants.iter().enumerate() {
        let choice = (working[4] & working[5]) ^ ((!working[4]) & working[6]);
        let majority =
            (working[0] & working[1]) ^ (working[0] & working[2]) ^ (working[1] & working[2]);
        let sigma1 =
            working[4].rotate_right(6) ^ working[4].rotate_right(11) ^ working[4].rotate_right(25);
        let sigma0 =
            working[0].rotate_right(2) ^ working[0].rotate_right(13) ^ working[0].rotate_right(22);
        let temp1 = working[7]
            .wrapping_add(sigma1)
            .wrapping_add(choice)
            .wrapping_add(*constant)
            .wrapping_add(schedule[index]);
        let temp2 = sigma0.wrapping_add(majority);
        working[7] = working[6];
        working[6] = working[5];
        working[5] = working[4];
        working[4] = working[3].wrapping_add(temp1);
        working[3] = working[2];
        working[2] = working[1];
        working[1] = working[0];
        working[0] = temp1.wrapping_add(temp2);
    }
    for (word, value) in state.iter_mut().zip(working) {
        *word = word.wrapping_add(value);
    }
}

impl Default for CompositionCapabilities {
    fn default() -> Self {
        Self::unknown(0)
    }
}

/// Errors returned while merging composition capability evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionCapabilityError {
    /// The candidate was recorded for another terminal session generation.
    StaleEvidence {
        /// Generation currently owned by the capability projection.
        expected: u64,
        /// Generation carried by the candidate record.
        actual: u64,
    },
    /// Animation evidence must arrive through the complete typed Kitty proof.
    AnimationRequiresTypedProof,
}

impl fmt::Display for CompositionCapabilityError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleEvidence { expected, actual } => write!(
                formatter,
                "composition capability evidence is stale: expected generation {expected}, got {actual}"
            ),
            Self::AnimationRequiresTypedProof => {
                formatter.write_str("animation capability requires a typed Kitty proof")
            }
        }
    }
}

impl std::error::Error for CompositionCapabilityError {}

/// The kind of resource retained by a composition.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum GraphicsResourceKind {
    /// One media asset, without any implied composition behavior.
    Media,
    /// An explicitly authored static group of resources and placements.
    Composition,
}

impl GraphicsResourceKind {
    /// Compatibility spelling for a static media resource.
    pub const STATIC_MEDIA: Self = Self::Media;
    /// Compatibility spelling for a static composition resource.
    pub const STATIC_COMPOSITION: Self = Self::Composition;
}

/// Human-readable fallback retained when a graphics resource is unavailable.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompositionPlaceholder {
    /// Bounded fallback label.
    pub label: String,
}

/// Alias for the common placeholder spelling.
pub type Placeholder = CompositionPlaceholder;

impl CompositionPlaceholder {
    /// Construct a placeholder label. Admission applies the byte bound.
    pub fn new(label: impl Into<String>) -> Self {
        Self { label: label.into() }
    }

    fn validate(&self) -> CompositionResult<()> {
        if self.label.len() > MAX_COMPOSITION_PLACEHOLDER_BYTES {
            return Err(CompositionError::PlaceholderTooLong);
        }
        Ok(())
    }
}

impl Default for CompositionPlaceholder {
    fn default() -> Self {
        Self::new("graphics unavailable")
    }
}

/// Current explicit state of a retained graphics resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GraphicsResourceState {
    /// Resource content is available to a renderer-owned surface.
    Available,
    /// Resource content is unavailable and should use the supplied fallback.
    Placeholder(CompositionPlaceholder),
    /// Resource content is unavailable without a visual fallback.
    Unavailable,
}

impl Default for GraphicsResourceState {
    fn default() -> Self {
        Self::Available
    }
}

/// One explicitly typed graphics resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsResource {
    /// Stable resource identity.
    pub id: GraphicsResourceId,
    /// Whether this is media or a static composition.
    pub kind: GraphicsResourceKind,
    /// Caller-managed replacement revision.
    pub revision: u64,
    /// Explicit availability state; no state is inferred from display.
    pub state: GraphicsResourceState,
}

impl GraphicsResource {
    /// Create an available resource with revision zero.
    #[must_use]
    pub const fn new(id: GraphicsResourceId, kind: GraphicsResourceKind) -> Self {
        Self { id, kind, revision: 0, state: GraphicsResourceState::Available }
    }

    /// Create a media resource.
    #[must_use]
    pub const fn media(id: GraphicsResourceId) -> Self {
        Self::new(id, GraphicsResourceKind::Media)
    }

    /// Create a static composition resource.
    #[must_use]
    pub const fn composition(id: GraphicsResourceId) -> Self {
        Self::new(id, GraphicsResourceKind::Composition)
    }

    /// Return a replacement with an explicit revision and state.
    #[must_use]
    pub const fn with_revision(mut self, revision: u64) -> Self {
        self.revision = revision;
        self
    }

    /// Return a replacement marked unavailable.
    #[must_use]
    pub fn unavailable(mut self) -> Self {
        self.state = GraphicsResourceState::Unavailable;
        self
    }

    /// Return a replacement with a human-readable fallback.
    #[must_use]
    pub fn with_placeholder(mut self, placeholder: CompositionPlaceholder) -> Self {
        self.state = GraphicsResourceState::Placeholder(placeholder);
        self
    }

    fn validate(&self) -> CompositionResult<()> {
        if let GraphicsResourceState::Placeholder(placeholder) = &self.state {
            placeholder.validate()?;
        }
        Ok(())
    }
}

/// Signed placement translation in terminal-cell coordinates.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct PlacementOffset {
    /// Horizontal translation.
    pub x: i32,
    /// Vertical translation.
    pub y: i32,
}

impl PlacementOffset {
    /// Construct a signed translation.
    #[must_use]
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// Alias for callers that use the shorter offset spelling.
pub type Offset = PlacementOffset;

/// Alias for callers that name the graphics offset explicitly.
pub type GraphicsOffset = PlacementOffset;

/// Non-negative placement dimensions in terminal cells.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PlacementSize {
    /// Horizontal extent.
    pub width: u32,
    /// Vertical extent.
    pub height: u32,
}

impl PlacementSize {
    /// Construct a non-empty size.
    #[must_use]
    pub const fn new(width: u32, height: u32) -> Self {
        Self { width, height }
    }

    fn validate(self) -> CompositionResult<()> {
        if self.width == 0 || self.height == 0 {
            return Err(CompositionError::InvalidPlacement);
        }
        Ok(())
    }
}

/// Source rectangle used to crop a resource before placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CropRect {
    /// Source horizontal origin.
    pub x: u32,
    /// Source vertical origin.
    pub y: u32,
    /// Cropped width.
    pub width: u32,
    /// Cropped height.
    pub height: u32,
}

impl CropRect {
    /// Construct a crop rectangle. Bounds are checked on placement admission.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }

    fn validate(self) -> CompositionResult<()> {
        if self.width == 0 || self.height == 0 {
            return Err(CompositionError::InvalidPlacement);
        }
        if self.x.checked_add(self.width).is_none() || self.y.checked_add(self.height).is_none() {
            return Err(CompositionError::InvalidPlacement);
        }
        Ok(())
    }
}

/// Alias for callers that use the shorter crop spelling.
pub type PlacementCrop = CropRect;

/// Anchor used for a relative placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlacementAnchor {
    /// Position relative to the viewport origin.
    Viewport,
    /// Position relative to another placement.
    Placement(PlacementId),
    /// Position relative to a resource-owned origin.
    Resource(GraphicsResourceId),
}

/// Explicit relative placement relation and signed offset.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RelativePlacement {
    /// Anchor whose origin is used.
    pub anchor: PlacementAnchor,
    /// Translation from the anchor origin.
    pub offset: PlacementOffset,
}

impl RelativePlacement {
    /// Construct a relative placement relation.
    #[must_use]
    pub const fn new(anchor: PlacementAnchor, offset: PlacementOffset) -> Self {
        Self { anchor, offset }
    }
}

/// Whether a graphics placement is traversed below or above native text.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum PlacementTextLayer {
    /// Paint the graphics placement below text.
    #[default]
    BelowText,
    /// Paint the graphics placement above text.
    AboveText,
}

impl PlacementTextLayer {
    /// Compatibility spelling for the below-text layer.
    pub const BELOW_TEXT: Self = Self::BelowText;
    /// Compatibility spelling for the above-text layer.
    pub const ABOVE_TEXT: Self = Self::AboveText;
}

/// Alias used by callers that name this relation as a text layer.
pub type TextLayer = PlacementTextLayer;

/// Axis affected by an explicit scroll binding.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ScrollAxis {
    /// Bind horizontal movement only.
    Horizontal,
    /// Bind vertical movement only.
    Vertical,
    /// Bind both axes.
    #[default]
    Both,
}

/// A placement's explicit relationship to an external scroll owner.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollBinding {
    /// Stable owner identity supplied by the retained scene.
    pub owner_id: u64,
    /// Axes that follow the owner.
    pub axis: ScrollAxis,
}

impl ScrollBinding {
    /// Construct a binding that follows both axes.
    #[must_use]
    pub const fn new(owner_id: u64) -> Self {
        Self { owner_id, axis: ScrollAxis::Both }
    }

    /// Set the bound axes.
    #[must_use]
    pub const fn with_axis(mut self, axis: ScrollAxis) -> Self {
        self.axis = axis;
        self
    }
}

/// Explicit animation loop policy.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum AnimationLoop {
    /// Stop after the final frame.
    Once,
    /// Repeat from the first frame.
    #[default]
    Repeat,
    /// Reverse direction at each endpoint.
    PingPong,
}

/// Explicit animation metadata. A media resource is never treated as
/// animated unless a placement carries this value.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnimationSpec {
    /// Stable animation identity.
    pub id: AnimationId,
    /// Number of frames.
    pub frame_count: u32,
    /// Duration of one frame in milliseconds.
    pub frame_duration_ms: u32,
    /// Loop policy.
    pub loop_mode: AnimationLoop,
}

impl AnimationSpec {
    /// Construct explicit animation metadata.
    #[must_use]
    pub const fn new(
        id: AnimationId,
        frame_count: u32,
        frame_duration_ms: u32,
        loop_mode: AnimationLoop,
    ) -> Self {
        Self { id, frame_count, frame_duration_ms, loop_mode }
    }

    fn validate(self) -> CompositionResult<()> {
        if self.frame_count == 0
            || self.frame_count > MAX_COMPOSITION_ANIMATION_FRAMES
            || self.frame_duration_ms == 0
        {
            return Err(CompositionError::InvalidAnimation);
        }
        Ok(())
    }
}

/// One retained placement of one graphics resource.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompositionPlacement {
    /// Stable placement identity.
    pub id: PlacementId,
    /// Resource displayed by this placement.
    pub resource_id: GraphicsResourceId,
    /// Viewport-relative origin.
    pub position: PlacementOffset,
    /// Additional signed source/anchor translation.
    pub offset: PlacementOffset,
    /// Optional destination dimensions.
    pub size: Option<PlacementSize>,
    /// Optional source crop.
    pub crop: Option<CropRect>,
    /// Opacity from fully transparent (`0`) to fully opaque (`255`).
    pub alpha: u8,
    /// Signed paint ordering within the chosen text layer.
    pub z_index: i32,
    /// Explicit relationship with native text.
    pub text_layer: PlacementTextLayer,
    /// Optional anchor relation.
    pub relative: Option<RelativePlacement>,
    /// Optional scroll owner relation.
    pub scroll_binding: Option<ScrollBinding>,
    /// Optional explicit animation.
    pub animation: Option<AnimationSpec>,
    /// Whether this placement participates in interaction.
    pub interactive: bool,
    /// Optional placement-level fallback.
    pub placeholder: Option<CompositionPlaceholder>,
}

/// Alias for callers that use the shorter placement spelling.
pub type Placement = CompositionPlacement;
/// Alias for callers that name the graphics surface explicitly.
pub type GraphicsPlacement = CompositionPlacement;

impl CompositionPlacement {
    /// Create a static, below-text placement at the viewport origin.
    #[must_use]
    pub const fn new(id: PlacementId, resource_id: GraphicsResourceId) -> Self {
        Self {
            id,
            resource_id,
            position: PlacementOffset::new(0, 0),
            offset: PlacementOffset::new(0, 0),
            size: None,
            crop: None,
            alpha: u8::MAX,
            z_index: 0,
            text_layer: PlacementTextLayer::BelowText,
            relative: None,
            scroll_binding: None,
            animation: None,
            interactive: false,
            placeholder: None,
        }
    }

    /// Set the viewport-relative origin.
    #[must_use]
    pub const fn with_position(mut self, position: PlacementOffset) -> Self {
        self.position = position;
        self
    }

    /// Alias for setting the viewport-relative origin.
    #[must_use]
    pub const fn with_origin(self, origin: PlacementOffset) -> Self {
        self.with_position(origin)
    }

    /// Set the signed anchor/source offset.
    #[must_use]
    pub const fn with_offset(mut self, offset: PlacementOffset) -> Self {
        self.offset = offset;
        self
    }

    /// Set destination dimensions.
    #[must_use]
    pub const fn with_size(mut self, size: PlacementSize) -> Self {
        self.size = Some(size);
        self
    }

    /// Set source crop bounds.
    #[must_use]
    pub const fn with_crop(mut self, crop: CropRect) -> Self {
        self.crop = Some(crop);
        self
    }

    /// Set alpha/opacity.
    #[must_use]
    pub const fn with_alpha(mut self, alpha: u8) -> Self {
        self.alpha = alpha;
        self
    }

    /// Set signed z ordering.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Set the independent above/below-text relation.
    #[must_use]
    pub const fn with_text_layer(mut self, text_layer: PlacementTextLayer) -> Self {
        self.text_layer = text_layer;
        self
    }

    /// Place below text.
    #[must_use]
    pub const fn below_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::BelowText)
    }

    /// Place above text.
    #[must_use]
    pub const fn above_text(self) -> Self {
        self.with_text_layer(PlacementTextLayer::AboveText)
    }

    /// Set an explicit relative anchor.
    #[must_use]
    pub const fn with_relative(mut self, relative: RelativePlacement) -> Self {
        self.relative = Some(relative);
        self
    }

    /// Set a scroll binding.
    #[must_use]
    pub const fn with_scroll_binding(mut self, binding: ScrollBinding) -> Self {
        self.scroll_binding = Some(binding);
        self
    }

    /// Set explicit animation metadata.
    #[must_use]
    pub const fn with_animation(mut self, animation: AnimationSpec) -> Self {
        self.animation = Some(animation);
        self
    }

    /// Mark this placement as interactive or static.
    #[must_use]
    pub const fn with_interactive(mut self, interactive: bool) -> Self {
        self.interactive = interactive;
        self
    }

    /// Set an explicit placement fallback.
    #[must_use]
    pub fn with_placeholder(mut self, placeholder: CompositionPlaceholder) -> Self {
        self.placeholder = Some(placeholder);
        self
    }

    fn validate(&self) -> CompositionResult<()> {
        if let Some(size) = self.size {
            size.validate()?;
        }
        if let Some(crop) = self.crop {
            crop.validate()?;
        }
        if let Some(animation) = self.animation {
            animation.validate()?;
        }
        if let Some(placeholder) = &self.placeholder {
            placeholder.validate()?;
        }
        if let Some(relative) = self.relative {
            if let PlacementAnchor::Placement(id) = relative.anchor {
                if id == self.id {
                    return Err(CompositionError::InvalidPlacement);
                }
            }
        }
        Ok(())
    }
}

/// Fields that can be changed without replacing a placement identity.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct PlacementUpdate {
    /// Replacement viewport-relative origin.
    pub position: Option<PlacementOffset>,
    /// Replacement signed offset.
    pub offset: Option<PlacementOffset>,
    /// Replacement destination dimensions.
    pub size: Option<Option<PlacementSize>>,
    /// Replacement source crop.
    pub crop: Option<Option<CropRect>>,
    /// Replacement alpha.
    pub alpha: Option<u8>,
    /// Replacement signed z ordering.
    pub z_index: Option<i32>,
    /// Replacement text relation.
    pub text_layer: Option<PlacementTextLayer>,
    /// Replacement relative relation.
    pub relative: Option<Option<RelativePlacement>>,
    /// Replacement scroll binding.
    pub scroll_binding: Option<Option<ScrollBinding>>,
    /// Replacement explicit animation.
    pub animation: Option<Option<AnimationSpec>>,
    /// Replacement interaction flag.
    pub interactive: Option<bool>,
    /// Replacement fallback.
    pub placeholder: Option<Option<CompositionPlaceholder>>,
}

impl PlacementUpdate {
    /// Construct an update that moves one placement.
    #[must_use]
    pub fn move_to(position: PlacementOffset) -> Self {
        Self { position: Some(position), ..Self::empty() }
    }

    /// Construct an empty update.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            position: None,
            offset: None,
            size: None,
            crop: None,
            alpha: None,
            z_index: None,
            text_layer: None,
            relative: None,
            scroll_binding: None,
            animation: None,
            interactive: None,
            placeholder: None,
        }
    }

    fn apply(self, placement: &mut CompositionPlacement) -> CompositionResult<()> {
        if let Some(position) = self.position {
            placement.position = position;
        }
        if let Some(offset) = self.offset {
            placement.offset = offset;
        }
        if let Some(size) = self.size {
            placement.size = size;
        }
        if let Some(crop) = self.crop {
            placement.crop = crop;
        }
        if let Some(alpha) = self.alpha {
            placement.alpha = alpha;
        }
        if let Some(z_index) = self.z_index {
            placement.z_index = z_index;
        }
        if let Some(text_layer) = self.text_layer {
            placement.text_layer = text_layer;
        }
        if let Some(relative) = self.relative {
            placement.relative = relative;
        }
        if let Some(scroll_binding) = self.scroll_binding {
            placement.scroll_binding = scroll_binding;
        }
        if let Some(animation) = self.animation {
            placement.animation = animation;
        }
        if let Some(interactive) = self.interactive {
            placement.interactive = interactive;
        }
        if let Some(placeholder) = self.placeholder {
            placement.placeholder = placeholder;
        }
        placement.validate()
    }
}

/// Errors returned by the retained composition model.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompositionError {
    /// An identifier was zero.
    InvalidId,
    /// A resource or placement identity was already retained.
    DuplicateId,
    /// A referenced resource or placement was not retained.
    MissingReference,
    /// A resource cannot be deleted while a placement still refers to it.
    ResourceInUse,
    /// A placement cannot be deleted while another placement anchors to it.
    AnchorInUse,
    /// Relative placement anchors form a cycle.
    RelativeCycle,
    /// A placement geometry or relation is invalid.
    InvalidPlacement,
    /// Animation metadata is empty or exceeds the configured bound.
    InvalidAnimation,
    /// A placeholder exceeds its admitted byte bound.
    PlaceholderTooLong,
    /// The configured resource or placement bound was exceeded.
    CapacityExceeded,
}

impl fmt::Display for CompositionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let message = match self {
            Self::InvalidId => "composition identifier must be non-zero",
            Self::DuplicateId => "composition identifier is already retained",
            Self::MissingReference => "composition reference is not retained",
            Self::ResourceInUse => "graphics resource is still used by a placement",
            Self::AnchorInUse => "placement is still used as a relative anchor",
            Self::RelativeCycle => "relative placement anchors form a cycle",
            Self::InvalidPlacement => "placement geometry or relation is invalid",
            Self::InvalidAnimation => "animation metadata is invalid",
            Self::PlaceholderTooLong => "composition placeholder exceeds its byte bound",
            Self::CapacityExceeded => "composition resource or placement capacity exceeded",
        };
        formatter.write_str(message)
    }
}

impl std::error::Error for CompositionError {}

/// Result returned by composition model operations.
pub type CompositionResult<T> = Result<T, CompositionError>;

/// Retained graphics resources and placements, without rendering behavior.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct CompositionModel {
    resources: BTreeMap<GraphicsResourceId, GraphicsResource>,
    placements: BTreeMap<PlacementId, CompositionPlacement>,
    revision: u64,
}

/// Alias for callers that use `Composition` as the model name.
pub type Composition = CompositionModel;

impl CompositionModel {
    /// Create an empty model.
    #[must_use]
    pub const fn new() -> Self {
        Self { resources: BTreeMap::new(), placements: BTreeMap::new(), revision: 0 }
    }

    /// Return the monotonically increasing model revision.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return the number of retained resources.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return the number of retained placements.
    #[must_use]
    pub fn placement_count(&self) -> usize {
        self.placements.len()
    }

    /// Return one resource by identity.
    #[must_use]
    pub fn resource(&self, id: GraphicsResourceId) -> Option<&GraphicsResource> {
        self.resources.get(&id)
    }

    /// Return one placement by identity.
    #[must_use]
    pub fn placement(&self, id: PlacementId) -> Option<&CompositionPlacement> {
        self.placements.get(&id)
    }

    /// Iterate resources in stable identity order.
    pub fn resources(&self) -> impl Iterator<Item = &GraphicsResource> {
        self.resources.values()
    }

    /// Iterate placements in stable identity order.
    pub fn placements(&self) -> impl Iterator<Item = &CompositionPlacement> {
        self.placements.values()
    }

    /// Insert a new resource without inferring any other capability.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata, a duplicate ID, or a full model.
    pub fn insert_resource(&mut self, resource: GraphicsResource) -> CompositionResult<bool> {
        resource.validate()?;
        if self.resources.len() >= MAX_COMPOSITION_RESOURCES {
            return Err(CompositionError::CapacityExceeded);
        }
        if self.resources.contains_key(&resource.id) {
            return Err(CompositionError::DuplicateId);
        }
        self.resources.insert(resource.id, resource);
        self.bump_revision();
        Ok(true)
    }

    /// Replace an existing resource while preserving references to its ID.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata or an unknown resource ID.
    pub fn replace_resource(&mut self, resource: GraphicsResource) -> CompositionResult<bool> {
        resource.validate()?;
        if !self.resources.contains_key(&resource.id) {
            return Err(CompositionError::MissingReference);
        }
        self.resources.insert(resource.id, resource);
        self.bump_revision();
        Ok(true)
    }

    /// Delete an unused resource explicitly.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is unknown or still referenced by a
    /// placement.
    pub fn delete_resource(&mut self, id: GraphicsResourceId) -> CompositionResult<bool> {
        if self.placements.values().any(|placement| placement.resource_id == id) {
            return Err(CompositionError::ResourceInUse);
        }
        if self.resources.remove(&id).is_none() {
            return Err(CompositionError::MissingReference);
        }
        self.bump_revision();
        Ok(true)
    }

    /// Alias for explicit resource deletion.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete_resource`].
    pub fn remove_resource(&mut self, id: GraphicsResourceId) -> CompositionResult<bool> {
        self.delete_resource(id)
    }

    /// Insert a placement whose resource and relative references are retained.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid placement data, duplicate IDs, missing
    /// references, or a full model.
    pub fn insert_placement(&mut self, placement: CompositionPlacement) -> CompositionResult<bool> {
        placement.validate()?;
        if self.placements.len() >= MAX_COMPOSITION_PLACEMENTS {
            return Err(CompositionError::CapacityExceeded);
        }
        if self.placements.contains_key(&placement.id) {
            return Err(CompositionError::DuplicateId);
        }
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(placement.id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Replace a placement while preserving its identity and references.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid placement data or unknown references.
    pub fn replace_placement(
        &mut self,
        placement: CompositionPlacement,
    ) -> CompositionResult<bool> {
        placement.validate()?;
        if !self.placements.contains_key(&placement.id) {
            return Err(CompositionError::MissingReference);
        }
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(placement.id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Apply an explicit update to one placement.
    ///
    /// # Errors
    ///
    /// Returns an error for an unknown placement, invalid update data, or
    /// missing references.
    pub fn update_placement(
        &mut self,
        id: PlacementId,
        update: PlacementUpdate,
    ) -> CompositionResult<bool> {
        let mut placement =
            self.placements.get(&id).cloned().ok_or(CompositionError::MissingReference)?;
        update.apply(&mut placement)?;
        self.validate_references(&placement)?;
        self.validate_relative_graph(&placement)?;
        self.placements.insert(id, placement);
        self.bump_revision();
        Ok(true)
    }

    /// Move one placement to a signed viewport-relative origin.
    ///
    /// # Errors
    ///
    /// Returns an error when `id` is unknown.
    pub fn move_placement(
        &mut self,
        id: PlacementId,
        position: PlacementOffset,
    ) -> CompositionResult<bool> {
        self.update_placement(id, PlacementUpdate::move_to(position))
    }

    /// Delete one placement.
    ///
    /// # Errors
    ///
    /// Returns an error when `id` is unknown.
    pub fn delete_placement(&mut self, id: PlacementId) -> CompositionResult<bool> {
        if !self.placements.contains_key(&id) {
            return Err(CompositionError::MissingReference);
        }
        if self.placements.values().any(|placement| {
            placement.relative.is_some_and(|relative| {
                matches!(relative.anchor, PlacementAnchor::Placement(anchor) if anchor == id)
            })
        }) {
            return Err(CompositionError::AnchorInUse);
        }
        if self.placements.remove(&id).is_none() {
            return Err(CompositionError::MissingReference);
        }
        self.bump_revision();
        Ok(true)
    }

    /// Alias for explicit placement deletion.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::delete_placement`].
    pub fn remove_placement(&mut self, id: PlacementId) -> CompositionResult<bool> {
        self.delete_placement(id)
    }

    fn validate_references(&self, placement: &CompositionPlacement) -> CompositionResult<()> {
        if !self.resources.contains_key(&placement.resource_id) {
            return Err(CompositionError::MissingReference);
        }
        if let Some(relative) = placement.relative {
            match relative.anchor {
                PlacementAnchor::Viewport => {}
                PlacementAnchor::Placement(id) => {
                    if !self.placements.contains_key(&id) {
                        return Err(CompositionError::MissingReference);
                    }
                }
                PlacementAnchor::Resource(id) => {
                    if !self.resources.contains_key(&id) {
                        return Err(CompositionError::MissingReference);
                    }
                }
            }
        }
        Ok(())
    }

    fn validate_relative_graph(&self, candidate: &CompositionPlacement) -> CompositionResult<()> {
        let mut ids = self.placements.keys().copied().collect::<Vec<_>>();
        if !self.placements.contains_key(&candidate.id) {
            ids.push(candidate.id);
        }
        let mut states = BTreeMap::new();
        for start in ids {
            if states.contains_key(&start) {
                continue;
            }
            let mut path = Vec::new();
            let mut current = start;
            loop {
                match states.get(&current) {
                    Some(true) => return Err(CompositionError::RelativeCycle),
                    Some(false) => break,
                    None => {
                        states.insert(current, true);
                        path.push(current);
                    }
                }
                let Some(next) = self.relative_anchor(current, candidate) else {
                    break;
                };
                current = next;
            }
            for id in path {
                states.insert(id, false);
            }
        }
        Ok(())
    }

    fn relative_anchor(
        &self,
        id: PlacementId,
        candidate: &CompositionPlacement,
    ) -> Option<PlacementId> {
        let placement = if id == candidate.id { candidate } else { self.placements.get(&id)? };
        match placement.relative.map(|relative| relative.anchor) {
            Some(PlacementAnchor::Placement(anchor)) => Some(anchor),
            Some(PlacementAnchor::Viewport | PlacementAnchor::Resource(_)) | None => None,
        }
    }

    fn bump_revision(&mut self) {
        self.revision = self.revision.saturating_add(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resource_id(value: u64) -> CompositionResult<GraphicsResourceId> {
        GraphicsResourceId::new(value)
    }

    fn placement_id(value: u64) -> CompositionResult<PlacementId> {
        PlacementId::new(value)
    }

    #[test]
    fn media_only_does_not_infer_composition_interaction_or_animation() {
        let capabilities = CompositionCapabilities::kitty_media_only(3);
        assert!(capabilities.supports(CompositionFeature::StaticMedia));
        assert!(!capabilities.supports(CompositionFeature::StaticComposition));
        assert!(!capabilities.supports(CompositionFeature::InteractivePlacement));
        assert!(!capabilities.supports(CompositionFeature::AnimationFrames));
        assert!(capabilities.evidence(CompositionFeature::AnimationFrames).state.is_unknown());
    }

    #[test]
    fn projection_reuses_shared_evidence_without_inference() {
        let mut ledger = CapabilityLedger::new(3);
        let _ = ledger.observe(
            COMPOSITION_STATIC_MEDIA,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        let capabilities = CompositionCapabilities::from_ledger(&ledger);
        assert!(capabilities.supports(CompositionFeature::StaticMedia));
        assert!(!capabilities.supports(CompositionFeature::StaticComposition));
        assert_eq!(capabilities.session_generation(), 3);
    }

    #[test]
    fn generic_animation_evidence_paths_never_authorize_the_feature() {
        let sources = [
            CapabilityEvidenceSource::Probe,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityEvidenceSource::Observation,
            CapabilityEvidenceSource::Capture,
            CapabilityEvidenceSource::TerminalName,
        ];
        for source in sources {
            let mut capabilities = CompositionCapabilities::unknown(3);
            let evidence = capabilities.record(
                CompositionFeature::AnimationFrames,
                CapabilityEvidence::Supported,
                source,
                CapabilityConfidence::Confirmed,
            );
            assert!(evidence.state.is_unknown());
            assert!(!capabilities.supports(CompositionFeature::AnimationFrames));
        }

        let mut capabilities = CompositionCapabilities::unknown(3);
        assert_eq!(
            capabilities.merge(
                CompositionFeature::AnimationFrames,
                CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Supported,
                    CapabilityEvidenceSource::ProbeReply,
                    CapabilityConfidence::Confirmed,
                    3,
                    1,
                ),
            ),
            Err(CompositionCapabilityError::AnimationRequiresTypedProof)
        );
        assert!(!capabilities.supports(CompositionFeature::AnimationFrames));

        let mut ledger = CapabilityLedger::new(3);
        let _ = ledger.observe(
            COMPOSITION_ANIMATION_FRAMES,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        assert!(
            !CompositionCapabilities::from_ledger(&ledger)
                .supports(CompositionFeature::AnimationFrames)
        );
    }

    #[test]
    fn physical_digest_uses_sha256() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    fn animation_generation(generation: u64, route: &str) -> crate::ProbeGeneration {
        crate::ProbeGeneration::new(generation, route).expect("bounded generation")
    }

    fn animation_profile_identity(
        identity: &str,
    ) -> Result<KittyAnimationProfileIdentity, AnimationFrameCapabilityReason> {
        KittyAnimationProfileIdentity::new(identity)
    }

    fn animation_operation(
        operation: KittyAnimationOperation,
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        capture_id: u64,
    ) -> Result<KittyAnimationOperationCapture, AnimationFrameCapabilityReason> {
        KittyAnimationOperationCapture::new(operation, generation, profile, capture_id, 257)
    }

    fn animation_context(
        generation: crate::ProbeGeneration,
        profile: KittyAnimationProfileIdentity,
        capture: Option<KittyAnimationPhysicalCapture>,
    ) -> KittyAnimationCapabilityContext {
        let session_generation = generation.session();
        let evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Observed,
            session_generation,
            1,
        );
        let mut route = TerminalRouteCapabilities::unavailable_for(session_generation);
        route.graphics.images = evidence;
        let transfer = TransferCapabilities::from_observations(
            crate::TransferRouteEvidence::new(TransferRoute::Local, evidence),
            &[crate::TransferCapabilityObservation::new(
                TransferMedia::Direct,
                CapabilityEvidenceRecord::new(
                    CapabilityEvidence::Supported,
                    CapabilityEvidenceSource::ProbeReply,
                    CapabilityConfidence::Confirmed,
                    session_generation,
                    1,
                ),
                crate::TransferReplyExpectation::None,
                crate::TransferLimits::default_for(TransferMedia::Direct),
            )],
        );
        KittyAnimationCapabilityContext::new(
            generation,
            profile,
            GraphicsCapabilityProfile::partial(session_generation),
            route,
            transfer,
            capture,
        )
        .expect("complete animation context")
    }

    #[test]
    fn animation_decision_requires_typed_physical_proof_and_keeps_static_media() {
        let generation = 7;
        let composition = CompositionCapabilities::media_only(generation);
        let profile = animation_profile_identity("kitty-0.48.1-macos-arm64").expect("profile");
        let context =
            animation_context(animation_generation(generation, "kitty-reference"), profile, None);

        assert!(composition.supports(CompositionFeature::StaticMedia));
        assert_eq!(
            composition.animation_frame_decision(&context),
            Err(AnimationFrameCapabilityReason::PhysicalEvidenceUnavailable)
        );
        assert!(composition.supports(CompositionFeature::StaticMedia));
        assert!(!composition.supports(CompositionFeature::AnimationFrames));
    }

    #[test]
    fn animation_capture_correlation_rejects_missing_tampered_cross_route_and_swapped_profile() {
        let generation = animation_generation(7, "kitty-reference");
        let profile = animation_profile_identity("kitty-0.48.1-macos-arm64").expect("profile");
        let load = animation_operation(
            KittyAnimationOperation::FrameLoad,
            generation.clone(),
            profile.clone(),
            1,
        )
        .expect("load");
        let compose = animation_operation(
            KittyAnimationOperation::FrameCompose,
            generation.clone(),
            profile.clone(),
            1,
        )
        .expect("compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                None,
                Some(compose),
            ),
            Err(AnimationFrameCapabilityReason::MissingFrameLoad)
        );
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                None,
            ),
            Err(AnimationFrameCapabilityReason::MissingFrameCompose)
        );

        let cross_route = animation_operation(
            KittyAnimationOperation::FrameCompose,
            animation_generation(7, "other-route"),
            profile.clone(),
            1,
        )
        .expect("cross-route compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                Some(cross_route),
            ),
            Err(AnimationFrameCapabilityReason::GenerationMismatch)
        );

        let swapped_profile = animation_operation(
            KittyAnimationOperation::FrameCompose,
            generation.clone(),
            animation_profile_identity("kitty-swapped").expect("swapped profile"),
            1,
        )
        .expect("swapped compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                Some(swapped_profile),
            ),
            Err(AnimationFrameCapabilityReason::ProfileMismatch)
        );

        let invalid_kind = animation_operation(
            KittyAnimationOperation::FrameLoad,
            generation.clone(),
            profile.clone(),
            1,
        )
        .expect("invalid compose kind");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation.clone(),
                profile.clone(),
                Some(load.clone()),
                Some(invalid_kind),
            ),
            Err(AnimationFrameCapabilityReason::InvalidOperation)
        );

        let tampered = animation_operation(
            KittyAnimationOperation::FrameCompose,
            generation.clone(),
            profile.clone(),
            2,
        )
        .expect("tampered compose");
        assert_eq!(
            KittyAnimationFrameCapture::from_operations(
                generation,
                profile,
                Some(load),
                Some(tampered),
            ),
            Err(AnimationFrameCapabilityReason::CaptureMismatch)
        );
    }

    #[test]
    fn placement_keeps_crop_alpha_signed_z_and_text_layer_independent() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let placement = CompositionPlacement::new(placement_id(1)?, resource)
            .with_position(PlacementOffset::new(-2, 3))
            .with_offset(PlacementOffset::new(4, -5))
            .with_crop(CropRect::new(1, 2, 3, 4))
            .with_alpha(127)
            .with_z_index(-9)
            .above_text();

        assert_eq!(placement.position, PlacementOffset::new(-2, 3));
        assert_eq!(placement.offset, PlacementOffset::new(4, -5));
        assert_eq!(placement.crop, Some(CropRect::new(1, 2, 3, 4)));
        assert_eq!(placement.alpha, 127);
        assert_eq!(placement.z_index, -9);
        assert_eq!(placement.text_layer, PlacementTextLayer::AboveText);
        Ok(())
    }

    #[test]
    fn model_supports_update_move_replacement_and_explicit_deletion() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let placement = placement_id(1)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());
        assert!(model.insert_placement(CompositionPlacement::new(placement, resource)).is_ok());
        assert!(model.move_placement(placement, PlacementOffset::new(7, -3)).is_ok());
        assert_eq!(
            model.placement(placement).map(|item| item.position),
            Some(PlacementOffset::new(7, -3))
        );

        let replacement = GraphicsResource::media(resource)
            .with_revision(2)
            .with_placeholder(CompositionPlaceholder::new("unavailable"));
        assert!(model.replace_resource(replacement).is_ok());
        assert_eq!(model.resource(resource).map(|item| item.revision), Some(2));
        assert!(model.delete_resource(resource).is_err());
        assert!(model.delete_placement(placement).is_ok());
        assert!(model.delete_resource(resource).is_ok());
        Ok(())
    }

    #[test]
    fn dangling_relative_anchor_is_rejected_and_anchor_delete_is_safe() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let anchor = placement_id(1)?;
        let child = placement_id(2)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());

        let dangling = CompositionPlacement::new(child, resource).with_relative(
            RelativePlacement::new(PlacementAnchor::Placement(anchor), PlacementOffset::default()),
        );
        assert_eq!(model.insert_placement(dangling), Err(CompositionError::MissingReference));

        assert!(model.insert_placement(CompositionPlacement::new(anchor, resource)).is_ok());
        let child = CompositionPlacement::new(child, resource).with_relative(
            RelativePlacement::new(PlacementAnchor::Placement(anchor), PlacementOffset::default()),
        );
        assert!(model.insert_placement(child).is_ok());
        assert_eq!(model.delete_placement(anchor), Err(CompositionError::AnchorInUse));
        assert!(model.placement(anchor).is_some());
        Ok(())
    }

    #[test]
    fn two_and_three_node_relative_cycles_are_rejected_without_mutation() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let first = placement_id(1)?;
        let second = placement_id(2)?;
        let third = placement_id(3)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());
        for id in [first, second, third] {
            assert!(model.insert_placement(CompositionPlacement::new(id, resource)).is_ok());
        }

        let first_to_second = PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(second),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert!(model.update_placement(first, first_to_second).is_ok());

        let replacement = CompositionPlacement::new(second, resource).with_relative(
            RelativePlacement::new(PlacementAnchor::Placement(first), PlacementOffset::default()),
        );
        assert_eq!(model.replace_placement(replacement), Err(CompositionError::RelativeCycle));
        assert_eq!(model.placement(second).and_then(|item| item.relative), None);

        let second_to_third = PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(third),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert!(model.update_placement(second, second_to_third).is_ok());
        let third_to_first = PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(first),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert_eq!(
            model.update_placement(third, third_to_first),
            Err(CompositionError::RelativeCycle)
        );
        assert_eq!(model.placement(third).and_then(|item| item.relative), None);
        Ok(())
    }

    #[test]
    fn valid_relative_dag_updates_and_replacements_remain_admitted() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let root = placement_id(1)?;
        let middle = placement_id(2)?;
        let leaf = placement_id(3)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::media(resource)).is_ok());
        for id in [root, middle, leaf] {
            assert!(model.insert_placement(CompositionPlacement::new(id, resource)).is_ok());
        }

        let anchor_update = |anchor| PlacementUpdate {
            relative: Some(Some(RelativePlacement::new(
                PlacementAnchor::Placement(anchor),
                PlacementOffset::default(),
            ))),
            ..PlacementUpdate::empty()
        };
        assert!(model.update_placement(middle, anchor_update(root)).is_ok());
        assert!(model.update_placement(leaf, anchor_update(middle)).is_ok());
        assert!(
            model
                .replace_placement(CompositionPlacement::new(leaf, resource).with_relative(
                    RelativePlacement::new(
                        PlacementAnchor::Placement(root),
                        PlacementOffset::new(2, -1),
                    )
                ),)
                .is_ok()
        );
        assert_eq!(
            model.placement(leaf).and_then(|item| item.relative),
            Some(RelativePlacement::new(
                PlacementAnchor::Placement(root),
                PlacementOffset::new(2, -1),
            ))
        );
        Ok(())
    }

    #[test]
    fn relative_placement_and_animation_are_explicit() -> CompositionResult<()> {
        let resource = resource_id(1)?;
        let anchor = placement_id(1)?;
        let child = placement_id(2)?;
        let mut model = CompositionModel::new();
        assert!(model.insert_resource(GraphicsResource::composition(resource)).is_ok());
        assert!(model.insert_placement(CompositionPlacement::new(anchor, resource)).is_ok());
        let animation = AnimationSpec::new(AnimationId::new(1)?, 2, 100, AnimationLoop::Repeat);
        let placement = CompositionPlacement::new(child, resource)
            .with_relative(RelativePlacement::new(
                PlacementAnchor::Placement(anchor),
                PlacementOffset::new(1, 2),
            ))
            .with_animation(animation)
            .with_interactive(true);
        assert!(model.insert_placement(placement).is_ok());
        assert!(model.placement(child).is_some_and(|item| item.animation == Some(animation)));
        Ok(())
    }
}
