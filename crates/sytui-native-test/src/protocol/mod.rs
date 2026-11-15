//! Bounded line protocol and native-session owner for `sytui-native-test`.

use std::collections::BTreeSet;
use std::fmt;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Write};
#[cfg(target_os = "macos")]
use std::os::unix::fs::MetadataExt;
#[cfg(target_os = "macos")]
use std::process::Command;

use serde::Serialize;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sytui_native_session::InputDrain;
use sytui_native_session::{
    BindingError, BindingErrorKind, CommitAck, NativeAppliedCommit, NativeAuthoritySnapshot,
    NativeCommitContext, NativeEvent, NativeFrameSnapshot, NativeGeometryMask, NativeGeometryRect,
    NativeGeometryTarget, NativeHitTestCaptureRequest, NativeHitTestMask,
    NativeHitTestReleaseRequest, NativeInputAdmission, NativeInputEvent, NativeInputObservation,
    NativeOutputChunkData, NativeReadyPublicationClock, NativeSession, NativeTargetBinding,
    NativeTerminalObservation, NativeWorkerCompletionReceipt,
};
use sytui_protocol::{CURRENT_PROTOCOL_REVISION, MAX_BATCH_BYTES, MAX_EVENT_BYTES};

const HELPER_PROTOCOL_MAJOR: u16 = 0;
const HELPER_PROTOCOL_MINOR: u16 = 3;
const HELPER_PROTOCOL_NAME: &str = "sytui-native-test";
const MAX_REQUEST_BYTES: usize = 1_048_576;
const MAX_REQUEST_ID_BYTES: usize = 128;
const MAX_CAPTURE_BYTES: usize = 4 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = MAX_CAPTURE_BYTES;
const MAX_RESPONSE_ENVELOPE_BYTES: usize = MAX_REQUEST_ID_BYTES * 2 + 64;
const MAX_RESPONSE_PAYLOAD_BYTES: usize = MAX_RESPONSE_BYTES - MAX_RESPONSE_ENVELOPE_BYTES;
const MAX_FRAME_DIMENSION: u32 = 32_768;
const MAX_FRAME_CELLS: usize = 1_000_000;
const MAX_FRAME_TEXT_BYTES: usize = 65_536;
const MAX_MASK_BYTES: usize = MAX_EVENT_BYTES as usize;
const MAX_MASK_DEPTH: u32 = 64;
const MAX_MASKS: usize = 65_536;
const MAX_DRAIN: u32 = 256;
const MAX_READINESS_RECEIPTS: usize = 4_096;
const READINESS_RECEIPT_RESIDENT_BYTES: usize = 256;
const MAX_READINESS_RESIDENT_BYTES: usize = 1_048_576;
const READINESS_RECEIPT_SCHEMA: &str = "sytui.native-test-readiness:0.4";

const MAX_REQUESTS: usize = 1_000_000;
#[derive(Debug)]
pub(crate) enum ProtocolError {
    Io(io::Error),
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for ProtocolError {}

impl From<io::Error> for ProtocolError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ErrorCode {
    InvalidInput,
    InvalidState,
    Unsupported,
    Internal,
}

impl ErrorCode {
    const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidInput => "SYTUI_NATIVE_TEST_INVALID_INPUT",
            Self::InvalidState => "SYTUI_NATIVE_TEST_INVALID_STATE",
            Self::Unsupported => "SYTUI_NATIVE_TEST_UNSUPPORTED",
            Self::Internal => "SYTUI_NATIVE_TEST_INTERNAL",
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct RequestError {
    code: ErrorCode,
    message: String,
    expected: Option<String>,
    received: Option<String>,
    remedy: Option<String>,
}

impl RequestError {
    fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::InvalidInput,
            message: message.into(),
            expected: None,
            received: None,
            remedy: None,
        }
    }

    fn state(message: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::InvalidState,
            message: message.into(),
            expected: None,
            received: None,
            remedy: None,
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self {
            code: ErrorCode::Internal,
            message: message.into(),
            expected: None,
            received: None,
            remedy: None,
        }
    }

    fn response(&self, request_id: Option<&str>) -> Value {
        let mut error = Map::new();
        error.insert("code".to_owned(), Value::String(self.code.as_str().to_owned()));
        error.insert("message".to_owned(), Value::String(self.message.clone()));
        if let Some(value) = &self.expected {
            error.insert("expected".to_owned(), Value::String(value.clone()));
        }
        if let Some(value) = &self.received {
            error.insert("received".to_owned(), Value::String(value.clone()));
        }
        if let Some(value) = &self.remedy {
            error.insert("remedy".to_owned(), Value::String(value.clone()));
        }
        let mut response = Map::new();
        if let Some(request_id) = request_id {
            response.insert("requestId".to_owned(), Value::String(request_id.to_owned()));
        }
        response.insert("ok".to_owned(), Value::Bool(false));
        response.insert("error".to_owned(), Value::Object(error));
        Value::Object(response)
    }
}

#[derive(Debug)]
pub(crate) struct Request {
    id: String,
    op: String,
    value: Map<String, Value>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct CapturedState {
    commits: Vec<Value>,
    input_events: Vec<Value>,
    input_admissions: Vec<Value>,
    output: Vec<u8>,
    resident_bytes: usize,
}

#[derive(Clone, Debug)]
pub(crate) struct ReadinessProbeReceipt {
    transaction: String,
    submitted_at_micros: u64,
    ready_baseline: usize,
    readiness_read_count: u64,
    first_ready_edge_micros: Option<u64>,
    worker_ready_publication_micros: Option<u64>,
    worker_completion: Option<NativeWorkerCompletionReceipt>,
    drain_batch_count: u64,
    drain_event_count: u64,
    drain_decode_count: u64,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct ReadinessProbe {
    enabled: bool,
    clock: Option<ReadinessClock>,
    receipts: Vec<ReadinessProbeReceipt>,
    resident_bytes: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReadinessAckIdentity {
    cursor: usize,
    page_hash: String,
    stream_hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReadinessAppliedWitness {
    fingerprint: [u8; 32],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReadinessEventWitness {
    kind: String,
    transaction: String,
    node_count: u32,
    applied: Option<ReadinessAppliedWitness>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ReadinessOutputWitness {
    bytes: Vec<u8>,
    transaction: String,
    frame: String,
    root_epoch: String,
    offset: u32,
    total: u32,
}

#[derive(Clone, Debug)]
pub(crate) struct ReadinessAckEvidencePlan {
    candidate: ReadinessProbe,
    event_batches: Vec<Vec<ReadinessEventWitness>>,
    output_records: Vec<ReadinessOutputWitness>,
}

#[derive(Clone, Debug)]
pub(crate) struct ReadinessAckProgress {
    identity: ReadinessAckIdentity,
    candidate: ReadinessProbe,
    response: Value,
    event_batches: Vec<Vec<ReadinessEventWitness>>,
    next_event_batch: usize,
    output_records: Vec<ReadinessOutputWitness>,
    next_output_record: usize,
    failure_after_batches: Option<usize>,
}

#[derive(Clone, Debug)]
pub(crate) struct ReadinessAckRequest {
    identity: Option<ReadinessAckIdentity>,
    failure_after_batches: Option<usize>,
    drain_only: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct ReadinessClock {
    native: NativeReadyPublicationClock,
}

impl ReadinessClock {
    fn new(native: NativeReadyPublicationClock) -> Self {
        Self { native }
    }

    fn now_micros(&self) -> u64 {
        self.native.now_micros()
    }

    fn interval_micros(&self, started_at: u64, finished_at: u64) -> Option<u64> {
        finished_at.checked_sub(started_at)
    }
}

pub(crate) struct Server {
    identity: BuildIdentity,
    session: Option<NativeSession>,
    session_generation: u64,
    last_numeric_request_id: Option<u64>,
    seen_request_ids: BTreeSet<String>,
    captured: CapturedState,
    readiness_probe: ReadinessProbe,
    readiness_ack: Option<ReadinessAckProgress>,
    retained_targets: BTreeSet<TargetKey>,
    retained_transaction: Option<String>,
}

#[derive(Debug)]
pub(crate) struct BuildIdentity {
    build_digest: String,
    executable_digest: String,
    executable_bytes: u64,
}

#[derive(Debug, Clone, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct TargetKey {
    node: String,
    generation: String,
    native_node: String,
}

impl TargetKey {
    fn from_target(target: &NativeGeometryTarget) -> Self {
        Self {
            node: target.node.clone(),
            generation: target.generation.clone(),
            native_node: target.native_node.clone(),
        }
    }
}

mod capture;
mod dispatch;
mod readiness;
mod request;
mod response;
mod wire;

pub(crate) use capture::*;
pub(crate) use dispatch::*;
pub(crate) use readiness::*;
pub(crate) use request::*;
pub(crate) use response::*;
pub(crate) use wire::*;

#[cfg(test)]
mod tests;
