use std::{
    fmt,
    num::{NonZeroU32, NonZeroU64},
};

/// Maximum bytes in one captured Kitty animation profile identity.
pub const MAX_KITTY_ANIMATION_PROFILE_BYTES: usize = 128;
const MAX_KITTY_ANIMATION_CONTROL_BYTES: usize = 1_024;
const MAX_KITTY_ANIMATION_REPLY_BYTES: usize = 256;
const KITTY_ANIMATION_SHA256_HEX_BYTES: usize = 64;
const MAX_KITTY_ANIMATION_TRANSCRIPT_BYTES: usize = 16_384;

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
pub(super) enum KittyAnimationOperation {
    /// Load one animation frame into the terminal.
    FrameLoad,
    /// Compose a loaded animation frame.
    FrameCompose,
}

/// Correlated operation data retained from one Kitty capture.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct KittyAnimationOperationCapture {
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
    pub(super) fn new(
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
pub(super) struct KittyAnimationFrameCapture {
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
    pub(super) fn from_operations(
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

fn is_sha256_hex(value: &str) -> bool {
    value.len() == KITTY_ANIMATION_SHA256_HEX_BYTES
        && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Compute a lowercase SHA-256 digest without adding a crypto dependency.
pub fn sha256_hex(bytes: &[u8]) -> String {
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
