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
const READINESS_RECEIPT_SCHEMA: &str = "sytui.native-test-readiness:0.3";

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
enum ErrorCode {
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
struct RequestError {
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
struct Request {
    id: String,
    op: String,
    value: Map<String, Value>,
}

#[derive(Clone, Debug, Default)]
struct CapturedState {
    commits: Vec<Value>,
    input_events: Vec<Value>,
    input_admissions: Vec<Value>,
    output: Vec<u8>,
    resident_bytes: usize,
}

#[derive(Clone, Debug)]
struct ReadinessProbeReceipt {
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
struct ReadinessProbe {
    enabled: bool,
    clock: Option<ReadinessClock>,
    receipts: Vec<ReadinessProbeReceipt>,
    resident_bytes: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ReadinessAckIdentity {
    cursor: usize,
    page_hash: String,
    stream_hash: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ReadinessAppliedWitness {
    fingerprint: [u8; 32],
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ReadinessEventWitness {
    kind: String,
    transaction: String,
    node_count: u32,
    applied: Option<ReadinessAppliedWitness>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ReadinessOutputWitness {
    bytes: Vec<u8>,
    transaction: String,
    frame: String,
    root_epoch: String,
    offset: u32,
    total: u32,
}

#[derive(Clone, Debug)]
struct ReadinessAckEvidencePlan {
    candidate: ReadinessProbe,
    event_batches: Vec<Vec<ReadinessEventWitness>>,
    output_records: Vec<ReadinessOutputWitness>,
}

#[derive(Clone, Debug)]
struct ReadinessAckProgress {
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
struct ReadinessAckRequest {
    identity: Option<ReadinessAckIdentity>,
    failure_after_batches: Option<usize>,
    drain_only: bool,
}

#[derive(Clone, Debug)]
struct ReadinessClock {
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

struct Server {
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
struct BuildIdentity {
    build_digest: String,
    executable_digest: String,
    executable_bytes: u64,
}

#[derive(Debug, Clone, Eq, Ord, PartialEq, PartialOrd)]
struct TargetKey {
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

pub(crate) fn run<R: BufRead, W: Write>(reader: R, mut writer: W) -> Result<(), ProtocolError> {
    let identity = BuildIdentity::load()?;
    write_json(&mut writer, &startup(&identity))?;
    let mut server = Server::new(identity);
    let mut line = Vec::new();
    let mut request_count = 0_usize;
    let mut reader = reader;
    loop {
        line.clear();
        let read = read_bounded_line(&mut reader, &mut line)?;
        if read == 0 {
            break;
        }
        request_count = request_count.saturating_add(1);
        let response = if request_count > MAX_REQUESTS {
            RequestError::state("request budget is exhausted").response(None)
        } else {
            handle_line(&mut server, &line)
        };
        write_json(&mut writer, &response)?;
    }
    if let Some(session) = server.session.take() {
        let _ = session.dispose_handle();
    }
    Ok(())
}

fn read_bounded_line<R: BufRead>(reader: &mut R, line: &mut Vec<u8>) -> io::Result<usize> {
    let mut read = 0_usize;
    loop {
        let (take, has_newline) = {
            let chunk = reader.fill_buf()?;
            if chunk.is_empty() {
                return Ok(read);
            }
            let newline = chunk.iter().position(|byte| *byte == b'\n');
            (newline.map_or(chunk.len(), |index| index.saturating_add(1)), newline.is_some())
        };
        read = read.saturating_add(take);
        if read > MAX_REQUEST_BYTES {
            reader.consume(take);
            if !has_newline {
                loop {
                    let (discard, found_newline) = {
                        let rest = reader.fill_buf()?;
                        if rest.is_empty() {
                            break;
                        }
                        let newline = rest.iter().position(|byte| *byte == b'\n');
                        (
                            newline.map_or(rest.len(), |index| index.saturating_add(1)),
                            newline.is_some(),
                        )
                    };
                    reader.consume(discard);
                    if found_newline {
                        break;
                    }
                }
            }
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "native test request exceeds byte limit",
            ));
        }
        {
            let chunk = reader.fill_buf()?;
            line.extend_from_slice(&chunk[..take]);
        }
        reader.consume(take);
        if has_newline {
            return Ok(read);
        }
    }
}

fn startup(identity: &BuildIdentity) -> Value {
    let digest = &identity.build_digest;
    json!({
        "kind": "ready",
        "protocol": HELPER_PROTOCOL_NAME,
        "protocolRevision": { "major": HELPER_PROTOCOL_MAJOR, "minor": HELPER_PROTOCOL_MINOR },
        "nativeProtocolRevision": { "major": CURRENT_PROTOCOL_REVISION.major(), "minor": CURRENT_PROTOCOL_REVISION.minor() },
        "build": {
            "crate": env!("CARGO_PKG_NAME"),
            "version": env!("CARGO_PKG_VERSION"),
            "target": env!("SYTUI_NATIVE_TEST_TARGET"),
            "profile": env!("SYTUI_NATIVE_TEST_PROFILE"),
            "digest": digest,
            "sourceDigest": env!("SYTUI_NATIVE_TEST_SOURCE_DIGEST"),
            "compilerVersion": env!("SYTUI_NATIVE_TEST_COMPILER_VERSION"),
            "compilerDigest": env!("SYTUI_NATIVE_TEST_COMPILER_DIGEST"),
            "digestScope": "source+compiler+helper-protocol+native-protocol+executable-bytes",
        },
        "artifact": {
            "kind": "executable",
            "name": env!("CARGO_PKG_NAME"),
            "digest": identity.executable_digest,
            "bytes": identity.executable_bytes,
            "digestScope": "executable-bytes",
        },
        "buildDigest": digest,
        "limits": {
            "maxRequestBytes": MAX_REQUEST_BYTES,
            "maxBatchBytes": MAX_BATCH_BYTES,
            "maxEventBytes": MAX_EVENT_BYTES,
            "maxCaptureBytes": MAX_CAPTURE_BYTES,
            "maxResponseBytes": MAX_RESPONSE_BYTES,
            "maxFrameDimension": MAX_FRAME_DIMENSION,
            "maxFrameCells": MAX_FRAME_CELLS,
            "maxMaskBytes": MAX_MASK_BYTES,
            "maxMaskDepth": MAX_MASK_DEPTH,
        },
    })
}

impl BuildIdentity {
    fn load() -> io::Result<Self> {
        let mut executable = BufReader::new(open_running_executable()?);
        let before = executable.get_ref().metadata()?;
        if !before.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "native test executable handle is not a regular file",
            ));
        }
        let mut executable_hash = Sha256::new();
        let mut executable_bytes = 0_u64;
        let mut buffer = [0_u8; 16 * 1024];
        loop {
            let read = executable.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            executable_bytes = executable_bytes
                .checked_add(u64::try_from(read).map_err(io::Error::other)?)
                .ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "native test executable size overflowed",
                    )
                })?;
            executable_hash.update(&buffer[..read]);
        }
        let after = executable.get_ref().metadata()?;
        if executable_bytes != before.len()
            || before.len() != after.len()
            || before.modified().ok() != after.modified().ok()
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "native test executable changed while hashing",
            ));
        }
        let executable_digest = hex(&executable_hash.finalize());
        let source_digest =
            embedded_digest(env!("SYTUI_NATIVE_TEST_SOURCE_DIGEST"), "native test source digest")?;
        let compiler_digest = embedded_digest(
            env!("SYTUI_NATIVE_TEST_COMPILER_DIGEST"),
            "native test compiler digest",
        )?;
        let mut build = Sha256::new();
        let helper_revision = format!("{HELPER_PROTOCOL_MAJOR}.{HELPER_PROTOCOL_MINOR}");
        let native_revision = CURRENT_PROTOCOL_REVISION.to_string();
        for value in [
            HELPER_PROTOCOL_NAME,
            env!("CARGO_PKG_VERSION"),
            helper_revision.as_str(),
            native_revision.as_str(),
            env!("SYTUI_NATIVE_TEST_TARGET"),
            env!("SYTUI_NATIVE_TEST_PROFILE"),
            source_digest,
            compiler_digest,
            executable_digest.as_str(),
        ] {
            build.update(value.as_bytes());
            build.update([0]);
        }
        Ok(Self { build_digest: hex(&build.finalize()), executable_digest, executable_bytes })
    }
}

#[cfg(target_os = "linux")]
fn open_running_executable() -> io::Result<File> {
    File::open("/proc/self/exe")
}

#[cfg(target_os = "macos")]
fn open_running_executable() -> io::Result<File> {
    let file = File::open(std::env::current_exe()?)?;
    validate_macos_loaded_executable(&file)?;
    Ok(file)
}

#[cfg(target_os = "windows")]
fn open_running_executable() -> io::Result<File> {
    File::open(std::env::current_exe()?)
}

#[cfg(target_os = "macos")]
fn validate_macos_loaded_executable(file: &File) -> io::Result<()> {
    let metadata = file.metadata()?;
    let output = Command::new("/usr/sbin/lsof")
        .args(["-a", "-p", &std::process::id().to_string(), "-d", "txt", "-FfDin"])
        .output()?;
    if !output.status.success() {
        return Err(io::Error::other(format!(
            "loaded executable identity query failed: {}",
            output.status
        )));
    }
    let records = String::from_utf8(output.stdout).map_err(io::Error::other)?;
    let mut text = false;
    let mut device = None;
    let mut inode = None;
    for line in records.lines().chain(std::iter::once("f")) {
        if let Some(file_descriptor) = line.strip_prefix('f') {
            if text && device == Some(metadata.dev()) && inode == Some(metadata.ino()) {
                return Ok(());
            }
            text = file_descriptor == "txt";
            device = None;
            inode = None;
        } else if text {
            if let Some(value) = line.strip_prefix('D') {
                device = value
                    .strip_prefix("0x")
                    .and_then(|value| u64::from_str_radix(value, 16).ok())
                    .or_else(|| value.parse().ok());
            } else if let Some(value) = line.strip_prefix('i') {
                inode = value.parse().ok();
            }
        }
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "opened executable is not the process loaded-image identity",
    ))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn open_running_executable() -> io::Result<File> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "exact loaded executable identity is unsupported on this platform",
    ))
}

fn embedded_digest<'a>(value: &'a str, label: &str) -> io::Result<&'a str> {
    if value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(value)
    } else {
        Err(io::Error::new(io::ErrorKind::InvalidData, format!("{label} is invalid")))
    }
}

fn handle_line(server: &mut Server, line: &[u8]) -> Value {
    let value = match serde_json::from_slice::<Value>(trim_line(line)) {
        Ok(value) => value,
        Err(error) => {
            return RequestError::invalid(format!("request JSON is malformed: {error}"))
                .response(None);
        }
    };
    let request = match parse_request(value, &server.identity.build_digest) {
        Ok(request) => request,
        Err(error) => return error.response(None),
    };
    if let Err(error) = validate_request_scope(server, &request) {
        return error.response(Some(&request.id));
    }
    if let Err(error) = validate_operation_scope(server, &request) {
        return error.response(Some(&request.id));
    }
    if server.seen_request_ids.contains(&request.id) {
        return RequestError::invalid("request ID is stale or duplicated")
            .response(Some(&request.id));
    }
    let numeric_request_id = canonical_request_number(&request.id);
    if let Some(number) = numeric_request_id {
        if server.last_numeric_request_id.is_some_and(|previous| number <= previous) {
            return RequestError::invalid("request ID is stale or out of order")
                .response(Some(&request.id));
        }
    }
    if server.seen_request_ids.len() >= MAX_REQUESTS {
        return RequestError::state("request ID budget is exhausted").response(Some(&request.id));
    }
    let id = request.id.clone();
    let response = match dispatch(server, &request) {
        Ok(result) => bounded_response(&id, result),
        Err(error) => error.response(Some(&id)),
    };
    server.last_numeric_request_id = numeric_request_id.or(server.last_numeric_request_id);
    server.seen_request_ids.insert(id);
    response
}

fn trim_line(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\n")
        .unwrap_or(line)
        .strip_suffix(b"\r")
        .unwrap_or(line.strip_suffix(b"\n").unwrap_or(line))
}

fn parse_request(value: Value, build_digest: &str) -> Result<Request, RequestError> {
    let Value::Object(mut object) = value else {
        return Err(RequestError::invalid("request must be a JSON object"));
    };
    let id = take_string(
        &mut object,
        &["requestId", "request_id"],
        "requestId",
        MAX_REQUEST_ID_BYTES,
        false,
    )?;
    let op = take_string(&mut object, &["op", "operation"], "op", 64, false)?;
    let protocol = object
        .remove("protocol")
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or_else(|| RequestError::invalid("request protocol is required"))?;
    if protocol != HELPER_PROTOCOL_NAME {
        return Err(RequestError::invalid("request protocol is unsupported"));
    }
    let revision =
        take_alias(&mut object, &["protocolRevision", "protocol_revision"], "protocolRevision")?
            .ok_or_else(|| RequestError::invalid("request protocol revision is required"))?;
    validate_revision(&revision)?;
    let request_build_digest =
        take_alias(&mut object, &["buildDigest", "build_digest"], "buildDigest")?
            .and_then(|value| value.as_str().map(str::to_owned))
            .ok_or_else(|| RequestError::invalid("request build digest is required"))?;
    if request_build_digest != build_digest {
        return Err(RequestError::invalid("request build digest does not match helper build"));
    }
    if let Some(payload) = take_alias(&mut object, &["payload", "args"], "payload")? {
        let Value::Object(payload) = payload else {
            return Err(RequestError::invalid("request payload must be a JSON object"));
        };
        for (key, value) in payload {
            if is_envelope_field(&key) {
                return Err(RequestError::invalid(format!(
                    "request envelope field {key} is not permitted in payload"
                )));
            }
            if object.insert(key.clone(), value).is_some() {
                return Err(RequestError::invalid(format!("request field {key} is duplicated")));
            }
        }
    }
    for key in object.keys() {
        if !is_known_request_field(key) {
            return Err(RequestError::invalid(format!("request field {key} is unsupported")));
        }
    }
    let op = normalize_op(&op);
    validate_semantic_aliases(&op, &object)?;
    let op = resolve_operation(&op, &object)?;
    Ok(Request { id, op, value: object })
}

fn resolve_operation(op: &str, object: &Map<String, Value>) -> Result<String, RequestError> {
    let action = object
        .get("action")
        .map(|value| {
            value.as_str().ok_or_else(|| RequestError::invalid("operation action must be a string"))
        })
        .transpose()?;
    let canonical = match op {
        "lifecycle" => lifecycle_operation(action.unwrap_or("create"))?,
        "lifecycle.create" | "create" | "open" => {
            require_matching_action(action, &["create", "open", "start"], "lifecycle.create")?;
            "lifecycle.create"
        }
        "lifecycle.dispose" | "dispose" | "close" => {
            require_matching_action(action, &["dispose", "close", "stop"], "lifecycle.dispose")?;
            "lifecycle.dispose"
        }
        "session" => session_operation(action.unwrap_or("diagnostics"))?,
        "session.status" | "status" | "diagnostics" => {
            require_matching_action(action, &["diagnostics", "status"], "session.status")?;
            "session.status"
        }
        "session.observation" => {
            require_matching_action(action, &["observation", "terminal"], op)?;
            op
        }
        "session.snapshot" => {
            require_matching_action(action, &["snapshot", "authority"], op)?;
            op
        }
        "session.frame" => {
            require_matching_action(action, &["frame", "lastApplied", "last_applied"], op)?;
            op
        }
        "input" => input_operation(action.unwrap_or("feed"))?,
        "input.feed" => {
            require_matching_action(action, &["feed", "inject"], "input.feed")?;
            "input.feed"
        }
        "input.drain" | "input.resize" | "input.eof" | "input.signal" | "input.composition"
        | "input.advance" => {
            require_matching_action(action, &[op.trim_start_matches("input.")], op)?;
            op
        }
        "output" => output_operation(action.unwrap_or("drain"))?,
        "output.drain" | "output.peek" => {
            require_matching_action(action, &[op.trim_start_matches("output.")], op)?;
            op
        }
        "evidence" => evidence_operation(action.unwrap_or("snapshot"))?,
        "evidence.snapshot" => {
            require_matching_action(action, &["snapshot", "authority"], "evidence.snapshot")?;
            "evidence.snapshot"
        }
        "evidence.events" => {
            require_matching_action(action, &["events", "commits"], "evidence.events")?;
            "evidence.events"
        }
        "evidence.frame" => {
            require_matching_action(action, &["frame", "lastApplied"], "evidence.frame")?;
            "evidence.frame"
        }
        "evidence.hit" => {
            require_matching_action(action, &["hit", "hitTest"], "evidence.hit")?;
            "evidence.hit"
        }
        "evidence.diagnostics" => {
            require_matching_action(action, &["diagnostics"], op)?;
            op
        }
        "evidence.receipt" => {
            require_matching_action(action, &["receipt", "readiness"], op)?;
            op
        }
        "mask" => mask_operation(action.unwrap_or("list"))?,
        "mask.list" => {
            require_matching_action(action, &["list", "get"], "mask.list")?;
            "mask.list"
        }
        "mask.set" => {
            require_matching_action(action, &["set"], "mask.set")?;
            "mask.set"
        }
        "release" | "release.target" | "release.session" | "release.pointer" => {
            if action.is_some() {
                return Err(RequestError::invalid("release operations do not accept action"));
            }
            release_operation(op, object)?
        }
        "commit" | "commit.submit" => {
            reject_operation_action(action, "commit.submit")?;
            "commit.submit"
        }
        "capture" | "capture.pointer" => {
            reject_operation_action(action, op)?;
            op
        }
        _ => op,
    };
    Ok(canonical.to_owned())
}

fn require_matching_action(
    action: Option<&str>,
    allowed: &[&str],
    operation: &str,
) -> Result<(), RequestError> {
    if action.is_some_and(|action| !allowed.contains(&action)) {
        return Err(RequestError::invalid(format!("operation action conflicts with {operation}")));
    }
    Ok(())
}

fn reject_operation_action(action: Option<&str>, operation: &str) -> Result<(), RequestError> {
    if action.is_some() {
        return Err(RequestError::invalid(format!("{operation} does not accept action")));
    }
    Ok(())
}

fn lifecycle_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "create" | "open" | "start" => Ok("lifecycle.create"),
        "dispose" | "close" | "stop" => Ok("lifecycle.dispose"),
        _ => Err(RequestError::invalid("lifecycle action is unsupported")),
    }
}

fn session_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "diagnostics" | "status" => Ok("session.status"),
        "observation" | "terminal" => Ok("session.observation"),
        "snapshot" | "authority" => Ok("session.snapshot"),
        "lastApplied" | "last_applied" | "frame" => Ok("session.frame"),
        _ => Err(RequestError::invalid("session action is unsupported")),
    }
}

fn input_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "feed" | "inject" => Ok("input.feed"),
        "drain" => Ok("input.drain"),
        "resize" => Ok("input.resize"),
        "eof" => Ok("input.eof"),
        "signal" => Ok("input.signal"),
        "composition" => Ok("input.composition"),
        "advance" => Ok("input.advance"),
        _ => Err(RequestError::invalid("input action is unsupported")),
    }
}

fn output_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "drain" => Ok("output.drain"),
        "peek" => Ok("output.peek"),
        _ => Err(RequestError::invalid("output action is unsupported")),
    }
}

fn evidence_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "snapshot" | "authority" => Ok("evidence.snapshot"),
        "events" | "commits" => Ok("evidence.events"),
        "frame" | "lastApplied" => Ok("evidence.frame"),
        "hit" | "hitTest" => Ok("evidence.hit"),
        "diagnostics" => Ok("evidence.diagnostics"),
        "receipt" | "readiness" => Ok("evidence.receipt"),
        _ => Err(RequestError::invalid("evidence action is unsupported")),
    }
}

fn mask_operation(action: &str) -> Result<&'static str, RequestError> {
    match action {
        "list" | "get" => Ok("mask.list"),
        "set" => Ok("mask.set"),
        _ => Err(RequestError::invalid("mask action is unsupported")),
    }
}

fn release_operation<'a>(
    op: &'a str,
    object: &Map<String, Value>,
) -> Result<&'a str, RequestError> {
    let kind = object
        .get("kind")
        .or_else(|| object.get("targetKind"))
        .map(|value| {
            value.as_str().ok_or_else(|| RequestError::invalid("release kind must be a string"))
        })
        .transpose()?;
    let canonical = match op {
        "release" => match kind {
            Some("target") => "release.target",
            Some("session") => "release.session",
            Some("pointer") => "release.pointer",
            Some(_) => return Err(RequestError::invalid("release kind is unsupported")),
            None => return Err(RequestError::invalid("release kind is required")),
        },
        "release.target" => "release.target",
        "release.session" => "release.session",
        "release.pointer" => "release.pointer",
        _ => return Err(RequestError::invalid("release operation is unsupported")),
    };
    if kind.is_some_and(|kind| !canonical.ends_with(kind)) {
        return Err(RequestError::invalid("release kind conflicts with the requested operation"));
    }
    Ok(canonical)
}

fn validate_semantic_aliases(op: &str, object: &Map<String, Value>) -> Result<(), RequestError> {
    validate_nested_object_aliases(object)?;
    reject_alias_group(
        object,
        &["sessionId", "session_id", "targetSessionId"],
        "request session ID",
    )?;
    reject_alias_group(
        object,
        &["sessionGeneration", "session_generation", "targetSessionGeneration"],
        "request session generation",
    )?;
    reject_alias_group(object, &["maximum", "max"], "maximum")?;
    reject_alias_group(object, &["kind", "targetKind"], "release kind")?;
    if matches!(op, "commit" | "commit.submit") {
        reject_alias_group(object, &["bytes", "mutation"], "commit bytes")?;
    }
    if matches!(op, "input" | "input.feed") {
        reject_alias_group(object, &["bytes", "input"], "input bytes")?;
    }
    let release_target = op == "release.target"
        || (op == "release"
            && string_field(object, "kind").or_else(|| string_field(object, "targetKind"))
                == Some("target"));
    if release_target {
        reject_alias_group(object, &["target", "placement"], "release target")?;
    }
    if let Some(Value::Array(masks)) = object.get("masks") {
        for mask in masks {
            if let Value::Object(mask) = mask {
                reject_alias_group(mask, &["region", "placement"], "mask region")?;
            }
        }
    }
    let mask_set =
        op == "mask.set" || (op == "mask" && string_field(object, "action") == Some("set"));
    if mask_set && !object.contains_key("masks") {
        reject_alias_group(object, &["region", "placement"], "mask region")?;
    }
    Ok(())
}

fn validate_nested_aliases(value: &Value) -> Result<(), RequestError> {
    match value {
        Value::Array(values) => {
            for value in values {
                validate_nested_aliases(value)?;
            }
        }
        Value::Object(object) => validate_nested_object_aliases(object)?,
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
    Ok(())
}

fn validate_nested_object_aliases(object: &Map<String, Value>) -> Result<(), RequestError> {
    for (names, label) in [
        (&["sessionId", "session_id"][..], "session ID"),
        (&["sessionGeneration", "session_generation"][..], "session generation"),
        (&["nativeNode", "native_node"][..], "native node"),
        (&["publicNode", "public_node"][..], "public node"),
        (&["sceneRevision", "scene_revision"][..], "scene revision"),
        (&["rootEpoch", "root_epoch"][..], "root epoch"),
        (&["targetBindings", "target_bindings"][..], "target bindings"),
        (&["colorDepth", "color_depth"][..], "color depth"),
        (&["noColor", "no_color"][..], "no-color flag"),
        (&["unicodeProfile", "unicode_profile"][..], "Unicode profile"),
        (&["fullFrame", "full_frame"][..], "full-frame flag"),
        (&["recoveryOfTransaction", "recovery_of_transaction"][..], "recovery transaction"),
    ] {
        reject_alias_group(object, names, label)?;
    }
    if object.contains_key("session") {
        reject_alias_group(object, &["session", "sessionId", "session_id"], "target session")?;
    }
    for nested in object.values() {
        validate_nested_aliases(nested)?;
    }
    Ok(())
}

fn reject_alias_group(
    object: &Map<String, Value>,
    names: &[&str],
    label: &str,
) -> Result<(), RequestError> {
    if names.iter().filter(|name| object.contains_key(**name)).count() > 1 {
        return Err(RequestError::invalid(format!("{label} aliases are mutually exclusive")));
    }
    Ok(())
}

fn is_known_request_field(value: &str) -> bool {
    matches!(
        value,
        "action"
            | "bytes"
            | "mutation"
            | "context"
            | "awaitCompletion"
            | "await_completion"
            | "compactEvidence"
            | "compact_evidence"
            | "input"
            | "maximum"
            | "max"
            | "cursor"
            | "acknowledge"
            | "columns"
            | "rows"
            | "column"
            | "row"
            | "signal"
            | "phase"
            | "preedit"
            | "generation"
            | "pointerId"
            | "kind"
            | "targetKind"
            | "target"
            | "targetBindings"
            | "target_bindings"
            | "placement"
            | "mask"
            | "masks"
            | "sessionId"
            | "session_id"
            | "sessionGeneration"
            | "session_generation"
            | "targetSessionId"
            | "targetSessionGeneration"
            | "transaction"
            | "sceneRevision"
            | "rootEpoch"
            | "geometryHash"
            | "index"
            | "region"
            | "data"
            | "depth"
            | "shapeGeneration"
            | "session"
            | "bounds"
    )
}

fn is_envelope_field(value: &str) -> bool {
    matches!(
        value,
        "requestId"
            | "request_id"
            | "op"
            | "operation"
            | "protocol"
            | "protocolRevision"
            | "protocol_revision"
            | "buildDigest"
            | "build_digest"
            | "payload"
            | "args"
    )
}

fn take_alias(
    object: &mut Map<String, Value>,
    names: &[&str],
    label: &str,
) -> Result<Option<Value>, RequestError> {
    let present = names.iter().filter(|name| object.contains_key(**name)).count();
    if present > 1 {
        return Err(RequestError::invalid(format!(
            "request {label} aliases are mutually exclusive"
        )));
    }
    Ok(names.iter().find_map(|name| object.remove(*name)))
}

fn validate_request_scope(server: &Server, request: &Request) -> Result<(), RequestError> {
    let expected = server.session_generation.to_string();
    for key in [
        "sessionId",
        "session_id",
        "sessionGeneration",
        "session_generation",
        "targetSessionId",
        "targetSessionGeneration",
    ] {
        if let Some(value) = request.value.get(key) {
            let Some(value) = value.as_str() else {
                return Err(RequestError::invalid(format!("{key} must be a string")));
            };
            if server.session.is_none() || value != expected {
                return Err(RequestError::invalid("request targets a stale or foreign session"));
            }
        }
    }
    Ok(())
}

fn require_current_scope(server: &Server, request: &Request) -> Result<(), RequestError> {
    if server.session.is_none() {
        return Err(RequestError::state("operation requires an active session"));
    }
    let expected = server.session_generation.to_string();
    for key in ["sessionId", "sessionGeneration"] {
        if request.value.get(key).and_then(Value::as_str) != Some(expected.as_str()) {
            return Err(RequestError::invalid("operation requires the current session scope"));
        }
    }
    Ok(())
}

fn validate_operation_scope(server: &Server, request: &Request) -> Result<(), RequestError> {
    if matches!(request.op.as_str(), "lifecycle" | "lifecycle.create" | "create" | "open") {
        return Ok(());
    }
    require_current_scope(server, request)
}

fn same_target(left: &NativeGeometryTarget, right: &NativeGeometryTarget) -> bool {
    left.node == right.node
        && left.generation == right.generation
        && left.native_node == right.native_node
}

fn canonical_request_number(value: &str) -> Option<u64> {
    if value.is_empty()
        || (value.len() > 1 && value.starts_with('0'))
        || !value.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    value.parse().ok()
}

fn normalize_op(op: &str) -> String {
    op.trim().replace('_', ".").to_ascii_lowercase()
}

fn validate_revision(value: &Value) -> Result<(), RequestError> {
    let (major, minor) = match value {
        Value::String(version) => {
            let mut parts = version.split('.');
            let major = parts.next().and_then(|value| value.parse::<u16>().ok());
            let minor = parts.next().and_then(|value| value.parse::<u16>().ok());
            if parts.next().is_some() { (None, None) } else { (major, minor) }
        }
        Value::Object(object) => (
            object.get("major").and_then(Value::as_u64).and_then(|value| u16::try_from(value).ok()),
            object.get("minor").and_then(Value::as_u64).and_then(|value| u16::try_from(value).ok()),
        ),
        _ => (None, None),
    };
    if major != Some(HELPER_PROTOCOL_MAJOR) || minor != Some(HELPER_PROTOCOL_MINOR) {
        return Err(RequestError::invalid("request protocol revision is incompatible"));
    }
    Ok(())
}

fn dispatch(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    match request.op.as_str() {
        "lifecycle.create" => lifecycle(server, request),
        "lifecycle.dispose" => dispose(server, request),
        "session.status" | "session.observation" | "session.snapshot" | "session.frame" => {
            session(server, request)
        }
        "commit.submit" => commit(server, request),
        "input.feed" | "input.drain" | "input.resize" | "input.eof" | "input.signal"
        | "input.composition" | "input.advance" => input(server, request),
        "output.drain" | "output.peek" => output(server, request),
        "evidence.snapshot"
        | "evidence.events"
        | "evidence.frame"
        | "evidence.hit"
        | "evidence.diagnostics"
        | "evidence.receipt" => evidence(server, request),
        "mask.list" | "mask.set" => mask(server, request),
        "capture" => capture(server, request),
        "capture.pointer" => capture_pointer(server, request),
        "release" | "release.target" | "release.session" | "release.pointer" => {
            release(server, request)
        }
        _ => Err(RequestError::invalid("request operation is unsupported")),
    }
}

fn lifecycle(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    if let Some(session) = server.session.as_ref() {
        let result = lifecycle_json(session, server.session_generation)?;
        preflight_response(&request.id, &result)?;
        return Ok(result);
    }
    let generation = server
        .session_generation
        .checked_add(1)
        .ok_or_else(|| RequestError::state("session generation is exhausted"))?;
    let maximum = json!({
        "state": "active",
        "sessionId": u64::MAX.to_string(),
        "sessionGeneration": u64::MAX.to_string(),
        "headless": true,
        "terminal": {
            "route": "x".repeat(128),
            "columns": u32::MAX,
            "rows": u32::MAX,
            "colorDepth": "x".repeat(128),
            "inputIsTerminal": false,
            "outputIsTerminal": false,
            "headless": true,
        },
    });
    preflight_response(&request.id, &maximum)?;
    let session = NativeSession::new_headless_handle();
    let result = lifecycle_json(&session, generation)?;
    preflight_response(&request.id, &result)?;
    server.session_generation = generation;
    server.session = Some(session);
    Ok(result)
}

fn lifecycle_json(session: &NativeSession, generation: u64) -> Result<Value, RequestError> {
    let observation = session
        .terminal_observation_handle()
        .map_err(map_binding)?
        .map(|value| observation_json(&value));
    Ok(
        json!({ "state": "active", "sessionId": generation.to_string(), "sessionGeneration": generation.to_string(), "headless": true, "terminal": observation }),
    )
}

fn dispose(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    require_current_scope(server, request)?;
    let result = json!({ "disposed": true });
    preflight_response(&request.id, &result)?;
    server.session_ref()?.dispose_handle().map_err(map_binding)?;
    let _ = server.session.take();
    server.captured = CapturedState::default();
    server.readiness_probe = ReadinessProbe::default();
    server.readiness_ack = None;
    server.retained_targets.clear();
    server.retained_transaction = None;
    Ok(result)
}

fn release(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let supplied_kind =
        match (string_field(&request.value, "kind"), string_field(&request.value, "targetKind")) {
            (Some(_), Some(_)) => {
                return Err(RequestError::invalid("release kind aliases are mutually exclusive"));
            }
            (kind, target_kind) => kind.or(target_kind),
        };
    let kind = match request.op.as_str() {
        "release.session" => "session",
        "release.pointer" => "pointer",
        "release.target" => "target",
        "release" => {
            supplied_kind.ok_or_else(|| RequestError::invalid("release kind is required"))?
        }
        _ => return Err(RequestError::invalid("release operation is unsupported")),
    };
    if supplied_kind.is_some_and(|supplied| supplied != kind) {
        return Err(RequestError::invalid("release kind conflicts with the requested operation"));
    }
    match kind {
        "session" => return dispose(server, request),
        "pointer" => {
            require_current_scope(server, request)?;
            let release = parse_hit_test_release_request(&request.value)?;
            let result = json!({ "released": false, "pointerId": release.pointer_id });
            preflight_response(&request.id, &result)?;
            let released = server
                .session_ref()?
                .release_pointer_capture_handle(&release)
                .map_err(map_binding)?;
            return Ok(json!({ "released": released, "pointerId": release.pointer_id }));
        }
        "target" => {}
        _ => return Err(RequestError::invalid("release kind is unsupported")),
    }
    require_current_scope(server, request)?;
    let target = parse_target(
        request
            .value
            .get("target")
            .or_else(|| request.value.get("placement"))
            .ok_or_else(|| RequestError::invalid("release target is missing"))?,
    )?;
    let applied = server
        .session_ref()?
        .last_applied_commit_handle()
        .map_err(map_binding)?
        .ok_or_else(|| RequestError::state("target release requires an applied commit"))?;
    if !applied
        .geometry
        .hit_regions
        .iter()
        .any(|region| same_target(&region.target, &target) || same_target(&region.owner, &target))
    {
        return Err(RequestError::invalid("target release target is stale or foreign"));
    }
    let target_key = TargetKey::from_target(&target);
    let retained = if server.retained_transaction.as_deref() == Some(applied.transaction.as_str()) {
        server.retained_targets.contains(&target_key)
    } else {
        applied.geometry.placements.iter().any(|placement| {
            placement.node == target.node
                && placement.generation == target.generation
                && placement.native_node == target.native_node
        }) || applied.geometry.hit_regions.iter().any(|region| {
            same_target(&region.target, &target) || same_target(&region.owner, &target)
        })
    };
    if !retained {
        return Err(RequestError::invalid("release target is stale or belongs to another session"));
    }
    let result = json!({ "released": true, "target": target_json(&target) });
    preflight_response(&request.id, &result)?;
    server.session_ref()?.release_target_handle(&target).map_err(map_binding)?;
    sync_retained_targets(server, &applied);
    server.retained_targets.remove(&target_key);
    Ok(result)
}

fn session(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let session = server.session_ref()?;
    match request.op.as_str() {
        "session.status" => diagnostics_json(session),
        "session.observation" => Ok(session
            .terminal_observation_handle()
            .map_err(map_binding)?
            .map_or(Value::Null, |value| observation_json(&value))),
        "session.snapshot" => Ok(session
            .authority_snapshot_handle()
            .map_err(map_binding)?
            .map_or(Value::Null, |value| authority_json(&value))),
        "session.frame" => Ok(session
            .last_applied_commit_handle()
            .map_err(map_binding)?
            .map_or(Ok(Value::Null), |value| applied_json(&value))?),
        _ => Err(RequestError::internal("session operation was not normalized")),
    }
}

fn commit(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    if server.readiness_ack.is_some() {
        return Err(RequestError::state("readiness acknowledgement is in progress"));
    }
    let session = server.session_ref()?;
    let bytes = decode_bytes(
        request
            .value
            .get("bytes")
            .or_else(|| request.value.get("mutation"))
            .ok_or_else(|| RequestError::invalid("commit bytes are missing"))?,
        MAX_BATCH_BYTES as usize,
    )?;
    let readiness_enabled = server.readiness_probe.enabled();
    server.readiness_probe.preflight_admit()?;
    let ready_baseline = if readiness_enabled {
        Some(session.pending_ready_events_handle().map_err(map_binding)?)
    } else {
        None
    };
    let submitted_at_micros = readiness_enabled.then(|| server.readiness_probe.now_micros());
    let maximum = json!({ "accepted": false, "transaction": u64::MAX.to_string(), "queued": false, "woke": false });
    preflight_response(&request.id, &maximum)?;
    let acknowledgement = if let Some(context) = request.value.get("context") {
        session.commit_with_context_handle(&bytes, parse_context(context)?).map_err(map_binding)?
    } else {
        session.commit_handle(&bytes).map_err(map_binding)?
    };
    if acknowledgement.accepted && readiness_enabled {
        server.readiness_probe.admit(
            &acknowledgement.transaction,
            ready_baseline.unwrap_or(0),
            submitted_at_micros.unwrap_or(0),
        );
    }
    let await_completion =
        optional_bool_alias(&request.value, "awaitCompletion", "await_completion")?
            .unwrap_or(false);
    if await_completion {
        let compact = optional_bool_alias(&request.value, "compactEvidence", "compact_evidence")?
            .unwrap_or(false);
        return await_commit_completion(server, &request.id, &acknowledgement, compact);
    }
    Ok(commit_ack_json(&acknowledgement))
}

const MAX_COMMIT_COMPLETION_ATTEMPTS: usize = 1_000;

fn await_commit_completion(
    server: &mut Server,
    response_id: &str,
    acknowledgement: &CommitAck,
    compact: bool,
) -> Result<Value, RequestError> {
    if !acknowledgement.accepted {
        return Err(RequestError::state("completion evidence requires an accepted commit"));
    }
    for _ in 0..MAX_COMMIT_COMPLETION_ATTEMPTS {
        let session = server
            .session
            .as_ref()
            .ok_or_else(|| RequestError::state("operation requires an active session"))?;
        let ready_events = session.pending_ready_events_handle().map_err(map_binding)?;
        server.readiness_probe.enable(session)?;
        server.readiness_probe.observe_ready(session, ready_events)?;
        let preview =
            server.session_ref()?.preview_events_handle(MAX_DRAIN).map_err(map_binding)?;
        let Some(event) =
            preview.iter().find(|event| event.transaction == acknowledgement.transaction)
        else {
            std::thread::sleep(std::time::Duration::from_millis(1));
            continue;
        };
        let event_value = if compact { compact_event_json(event)? } else { event_json(event)? };
        let preview_witnesses = event_witnesses(&preview);
        let publication_micros =
            ReadinessProbe::publication_timestamps(server.session_ref()?, &preview)?;
        let worker_completions =
            ReadinessProbe::completion_receipts(server.session_ref()?, &preview)?;
        if !worker_completions
            .iter()
            .any(|(transaction, _)| transaction == &acknowledgement.transaction)
        {
            std::thread::sleep(std::time::Duration::from_millis(1));
            continue;
        }
        let count = u32::try_from(preview.len())
            .map_err(|_| RequestError::internal("event preview count exceeds uint32"))?;
        let receipt = server
            .readiness_probe
            .receipts
            .iter()
            .find(|receipt| receipt.transaction == acknowledgement.transaction)
            .ok_or_else(|| RequestError::internal("completion evidence receipt disappeared"))?;
        let Some(worker) = receipt.worker_completion.as_ref() else {
            return Err(RequestError::state(
                "completion evidence worker phases were not published",
            ));
        };
        let output_preview =
            preview_output_metadata(server.session_ref()?, &acknowledgement.transaction)?;
        let projected_receipt = projected_readiness_receipt(receipt, preview.len());
        let result = json!({
            "acknowledgement": commit_ack_json(acknowledgement),
            "event": event_value,
            "readiness": readiness_receipt_json(&projected_receipt),
            "workerPhases": worker_completion_json(worker),
            "output": output_preview.as_ref().map(output_metadata_json).unwrap_or(Value::Null),
        });
        preflight_response(response_id, &result)?;
        let events = server.session_ref()?.drain_events_handle(count).map_err(map_binding)?;
        if !event_witnesses_match(&events, &preview_witnesses) {
            return Err(RequestError::internal(
                "event queue changed between completion preview and destructive drain",
            ));
        }
        let output =
            drain_output_metadata(server, &acknowledgement.transaction, output_preview.as_ref())?;
        if output != output_preview {
            return Err(RequestError::internal(
                "completion output changed between preview and destructive drain",
            ));
        }
        server.readiness_probe.record_drain(
            &events,
            preview.len(),
            &publication_micros,
            &worker_completions,
        );
        let actual_receipt = server
            .readiness_probe
            .receipts
            .iter()
            .find(|candidate| candidate.transaction == acknowledgement.transaction)
            .ok_or_else(|| RequestError::internal("completion evidence receipt disappeared"))?;
        if readiness_receipt_json(actual_receipt) != readiness_receipt_json(&projected_receipt) {
            return Err(RequestError::internal(
                "completion readiness receipt changed during destructive drain",
            ));
        }
        return Ok(result);
    }
    Err(RequestError::state("native session did not publish bounded completion evidence"))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct OutputMetadata {
    bytes: u32,
    chunks: u32,
    frame: String,
    root_epoch: String,
    total: u32,
    transaction: String,
}

fn output_metadata_json(metadata: &OutputMetadata) -> Value {
    json!({
        "bytes": metadata.bytes,
        "chunks": metadata.chunks,
        "frame": metadata.frame,
        "rootEpoch": metadata.root_epoch,
        "total": metadata.total,
        "transaction": metadata.transaction,
    })
}

fn preview_output_metadata(
    session: &NativeSession,
    transaction: &str,
) -> Result<Option<OutputMetadata>, RequestError> {
    let Some(preview) = session.peek_output_with_provenance_handle().map_err(map_binding)? else {
        return Ok(None);
    };
    if preview.transaction != transaction {
        return Err(RequestError::state(
            "completion evidence output belongs to another transaction",
        ));
    }
    let bytes = u32::try_from(preview.bytes.len())
        .map_err(|_| RequestError::internal("completion output size exceeds uint32"))?;
    if bytes == 0 {
        return Err(RequestError::internal("completion evidence output contained an empty chunk"));
    }
    Ok(Some(OutputMetadata {
        bytes,
        chunks: 1,
        frame: preview.frame,
        root_epoch: preview.root_epoch,
        total: preview.total,
        transaction: preview.transaction,
    }))
}

fn drain_output_metadata(
    server: &mut Server,
    transaction: &str,
    expected: Option<&OutputMetadata>,
) -> Result<Option<OutputMetadata>, RequestError> {
    let Some(preview) =
        server.session_ref()?.peek_output_with_provenance_handle().map_err(map_binding)?
    else {
        if expected.is_some() {
            return Err(RequestError::internal("completion output disappeared during drain"));
        }
        return Ok(None);
    };
    if preview.transaction != transaction {
        return Err(RequestError::state(
            "completion evidence output belongs to another transaction",
        ));
    }
    let maximum = u32::try_from(preview.bytes.len())
        .map_err(|_| RequestError::internal("completion output size exceeds uint32"))?;
    let drained = server
        .session_ref()?
        .drain_output_with_provenance_handle(maximum)
        .map_err(map_binding)?
        .ok_or_else(|| RequestError::internal("completion output disappeared during drain"))?;
    if !same_output_chunk(&preview, &drained) {
        return Err(RequestError::internal("completion output changed between preview and drain"));
    }
    let actual = OutputMetadata {
        bytes: u32::try_from(preview.bytes.len())
            .map_err(|_| RequestError::internal("completion output size exceeds uint32"))?,
        chunks: 1,
        frame: preview.frame,
        root_epoch: preview.root_epoch,
        total: preview.total,
        transaction: preview.transaction,
    };
    if expected.is_none_or(|expected| expected != &actual) {
        return Err(RequestError::internal("completion output changed during drain"));
    }
    Ok(Some(actual))
}

fn projected_readiness_receipt(
    receipt: &ReadinessProbeReceipt,
    event_count: usize,
) -> ReadinessProbeReceipt {
    let mut projected = receipt.clone();
    projected.drain_batch_count = projected.drain_batch_count.saturating_add(1);
    projected.drain_event_count = projected.drain_event_count.saturating_add(1);
    projected.drain_decode_count =
        projected.drain_decode_count.saturating_add(u64::from(event_count > 0));
    projected
}

fn input(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("input.")
        .ok_or_else(|| RequestError::internal("input operation was not normalized"))?;
    match action {
        "feed" | "inject" => {
            let bytes = decode_bytes(
                request
                    .value
                    .get("bytes")
                    .or_else(|| request.value.get("input"))
                    .ok_or_else(|| RequestError::invalid("input bytes are missing"))?,
                262_144,
            )?;
            let maximum = json!({ "count": u32::MAX, "admissionId": u64::MAX.to_string() });
            preflight_response(&request.id, &maximum)?;
            let acknowledgement = server
                .session_ref()?
                .feed_input_with_admission_handle(&bytes)
                .map_err(map_binding)?;
            Ok(
                json!({ "count": acknowledgement.count, "admissionId": acknowledgement.admission_id }),
            )
        }
        "drain" => {
            let maximum =
                drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
            drain_input_into_capture(server, maximum, &request.id)
        }
        "resize" => {
            let columns = u32_field(&request.value, "columns")?;
            let rows = u32_field(&request.value, "rows")?;
            check_dimensions(columns, rows)?;
            let maximum = json!({ "columns": u32::MAX, "rows": u32::MAX, "sequence": u64::MAX.to_string(), "woke": false });
            preflight_response(&request.id, &maximum)?;
            let acknowledgement =
                server.session_ref()?.resize_handle(columns, rows).map_err(map_binding)?;
            Ok(
                json!({ "columns": acknowledgement.columns, "rows": acknowledgement.rows, "sequence": acknowledgement.sequence, "woke": acknowledgement.woke }),
            )
        }
        "eof" => {
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(&server.session_ref()?.eof_handle().map_err(map_binding)?))
        }
        "signal" => {
            let signal = string_field(&request.value, "signal")
                .ok_or_else(|| RequestError::invalid("input signal is missing"))?;
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(&server.session_ref()?.signal_handle(signal).map_err(map_binding)?))
        }
        "composition" => {
            let phase = string_field(&request.value, "phase")
                .ok_or_else(|| RequestError::invalid("composition phase is missing"))?;
            let preedit = string_field(&request.value, "preedit").unwrap_or("");
            let cursor = u32_field_or(&request.value, "cursor", 0)?;
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(
                &server
                    .session_ref()?
                    .composition_handle(phase, preedit.to_owned(), cursor)
                    .map_err(map_binding)?,
            ))
        }
        "advance" => {
            let generation = string_field(&request.value, "generation")
                .ok_or_else(|| RequestError::invalid("input deadline generation is missing"))?;
            preflight_feed_ack(&request.id)?;
            Ok(feed_ack_json(
                &server.session_ref()?.advance_input_handle(generation).map_err(map_binding)?,
            ))
        }
        _ => Err(RequestError::invalid("input action is unsupported")),
    }
}

fn output(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("output.")
        .ok_or_else(|| RequestError::internal("output operation was not normalized"))?;
    match action {
        "drain" => {
            let maximum =
                drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
            let requested = usize::try_from(maximum)
                .map_err(|_| RequestError::invalid("output drain limit exceeds usize"))?;
            if requested == 0 {
                return Ok(Value::Null);
            }
            let preview = server
                .session_ref()?
                .peek_output_with_provenance_handle()
                .map_err(map_binding)?
                .map(|mut chunk| {
                    chunk.bytes.truncate(requested);
                    chunk
                });
            let Some(preview) = preview else { return Ok(Value::Null) };
            let result = output_chunk_json(&preview)?;
            preflight_response(&request.id, &result)?;
            preflight_capture_update(server, &[], &[], &[], &preview.bytes)?;
            let drained = server
                .session_ref()?
                .drain_output_with_provenance_handle(maximum)
                .map_err(map_binding)?;
            let Some(drained) = drained else {
                return Err(RequestError::internal(
                    "output queue changed between preview and destructive drain",
                ));
            };
            if !same_output_chunk(&preview, &drained) {
                return Err(RequestError::internal(
                    "output queue changed between preview and destructive drain",
                ));
            }
            append_output(server, &drained.bytes)?;
            Ok(result)
        }
        "peek" => server
            .session_ref()?
            .peek_output_with_provenance_handle()
            .map_err(map_binding)?
            .map_or(Ok(Value::Null), |chunk| output_chunk_json(&chunk)),
        _ => Err(RequestError::invalid("output action is unsupported")),
    }
}

fn evidence(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("evidence.")
        .ok_or_else(|| RequestError::internal("evidence operation was not normalized"))?;
    match action {
        "snapshot" | "authority" => Ok(server
            .session_ref()?
            .authority_snapshot_handle()
            .map_err(map_binding)?
            .map_or(Value::Null, |value| authority_json(&value))),
        "frame" | "lastApplied" => Ok(server
            .session_ref()?
            .last_applied_commit_handle()
            .map_err(map_binding)?
            .map_or(Ok(Value::Null), |value| applied_json(&value))?),
        "events" | "commits" => {
            let maximum =
                drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
            drain_events_into_capture(server, maximum, &request.id)
        }
        "hit" | "hitTest" => {
            let column = u32_field(&request.value, "column")?;
            let row = u32_field(&request.value, "row")?;
            let pointer = request.value.get("pointerId").and_then(Value::as_str);
            let applied = server
                .session_ref()?
                .last_applied_commit_handle()
                .map_err(map_binding)?
                .ok_or_else(|| RequestError::state("hit-test requires an applied commit"))?;
            if column >= applied.columns || row >= applied.rows {
                return Err(RequestError::invalid(
                    "hit-test coordinates are outside the applied frame",
                ));
            }
            Ok(server
                .session_ref()?
                .hit_test_handle(column, row, pointer)
                .map_err(map_binding)?
                .map_or(Value::Null, |value| hit_receipt_json(&value)))
        }
        "diagnostics" => diagnostics_json(server.session_ref()?),
        "receipt" => readiness_receipt(server, request),
        _ => Err(RequestError::invalid("evidence action is unsupported")),
    }
}

fn readiness_receipt(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let ack_request = parse_readiness_ack(request.value.get("acknowledge"))?;
    if let Some(progress) = server.readiness_ack.as_ref() {
        let Some(identity) = ack_request.identity.as_ref() else {
            return Err(RequestError::state(
                "readiness acknowledgement requires its original cursor and hashes",
            ));
        };
        if &progress.identity != identity {
            return Err(RequestError::invalid("readiness acknowledgement is stale or foreign"));
        }
        let mut progress = server.readiness_ack.take().ok_or_else(|| {
            RequestError::internal("readiness acknowledgement progress disappeared")
        })?;
        let result = apply_readiness_ack_progress(server, &mut progress);
        match result {
            Ok(Some(result)) => Ok({
                server.readiness_ack = None;
                result
            }),
            Ok(None) => {
                Err(RequestError::internal("readiness acknowledgement produced no response"))
            }
            Err(error) => {
                server.readiness_ack = Some(progress);
                Err(error)
            }
        }
    } else if let Some(identity) = ack_request.identity {
        let session = server.session_ref()?;
        let ready_events = session.pending_ready_events_handle().map_err(map_binding)?;
        let mut candidate = server.readiness_probe.clone();
        candidate.enable(session)?;
        candidate.observe_ready(session, ready_events)?;
        let progress = build_readiness_ack_progress(
            server,
            &candidate,
            identity,
            ack_request.failure_after_batches,
            &request.id,
        )?;
        server.readiness_ack = Some(progress);
        let mut progress = server.readiness_ack.take().ok_or_else(|| {
            RequestError::internal("readiness acknowledgement progress disappeared")
        })?;
        let result = apply_readiness_ack_progress(server, &mut progress);
        match result {
            Ok(Some(result)) => Ok(result),
            Ok(None) => {
                Err(RequestError::internal("readiness acknowledgement produced no response"))
            }
            Err(error) => {
                server.readiness_ack = Some(progress);
                Err(error)
            }
        }
    } else {
        readiness_receipt_page_request(server, request, ack_request.drain_only)
    }
}

fn readiness_receipt_page_request(
    server: &mut Server,
    request: &Request,
    acknowledge: bool,
) -> Result<Value, RequestError> {
    let session = server.session_ref()?;
    let ready_events = session.pending_ready_events_handle().map_err(map_binding)?;
    let mut candidate = server.readiness_probe.clone();
    candidate.enable(session)?;
    candidate.observe_ready(session, ready_events)?;
    let maximum = drain_limit(request.value.get("maximum").or_else(|| request.value.get("max")))?;
    if maximum == 0 {
        return Err(RequestError::invalid("readiness receipt page maximum must be positive"));
    }
    let cursor = readiness_receipt_cursor(request.value.get("cursor"))?;
    let total = candidate.receipts.len();
    if cursor > total {
        return Err(RequestError::invalid(
            "readiness receipt cursor is outside the receipt stream",
        ));
    }
    let preview = readiness_receipt_page(server, &candidate, cursor, maximum)?;
    preflight_response(&request.id, &preview)?;
    if acknowledge {
        acknowledge_readiness(server, &mut candidate)?;
    }
    let result = readiness_receipt_page(server, &candidate, cursor, maximum)?;
    preflight_response(&request.id, &result)?;
    server.readiness_probe = candidate;
    Ok(result)
}

fn readiness_receipt_page(
    server: &Server,
    probe: &ReadinessProbe,
    cursor: usize,
    maximum: u32,
) -> Result<Value, RequestError> {
    let total = probe.receipts.len();
    if cursor > total {
        return Err(RequestError::invalid(
            "readiness receipt cursor is outside the receipt stream",
        ));
    }
    let end =
        cursor
            .checked_add(usize::try_from(maximum).map_err(|_| {
                RequestError::internal("readiness receipt page maximum exceeds usize")
            })?)
            .unwrap_or(total)
            .min(total);
    let receipts =
        probe.receipts[cursor..end].iter().map(readiness_receipt_json).collect::<Vec<_>>();
    let all_receipts = probe.receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>();
    let page_hash = readiness_receipt_hash(&receipts)?;
    let stream_hash = readiness_receipt_hash(&all_receipts)?;
    let next_cursor = (end < total).then(|| end.to_string());
    let page_counters = readiness_receipt_counters(&probe.receipts[cursor..end]);
    let counters = readiness_receipt_counters(&probe.receipts);
    Ok(json!({
        "schema": READINESS_RECEIPT_SCHEMA,
        "artifactHash": server.identity.executable_digest,
        "buildDigest": server.identity.build_digest,
        "receipts": receipts,
        "page": {
            "cursor": cursor.to_string(),
            "count": end.saturating_sub(cursor),
            "total": total,
            "hasMore": next_cursor.is_some(),
            "nextCursor": next_cursor,
            "pageHash": page_hash,
            "streamHash": stream_hash,
            "pageCounters": page_counters,
            "counters": counters,
        },
    }))
}

fn readiness_ack_response(
    server: &Server,
    identity: &ReadinessAckIdentity,
    receipts: &[ReadinessProbeReceipt],
) -> Result<Value, RequestError> {
    let values = receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>();
    let page_hash = readiness_receipt_hash(&values)?;
    let counters = readiness_receipt_counters(receipts);
    Ok(json!({
        "schema": READINESS_RECEIPT_SCHEMA,
        "artifactHash": server.identity.executable_digest,
        "buildDigest": server.identity.build_digest,
        "acknowledged": true,
        "acknowledgedCursor": identity.cursor.to_string(),
        "receipts": values,
        "page": {
            "cursor": "0",
            "count": receipts.len(),
            "total": receipts.len(),
            "hasMore": false,
            "nextCursor": Value::Null,
            "pageHash": page_hash,
            "streamHash": identity.stream_hash,
            "pageCounters": counters,
            "counters": counters,
        },
    }))
}

fn validate_readiness_ack(
    probe: &ReadinessProbe,
    identity: &ReadinessAckIdentity,
) -> Result<(), RequestError> {
    if identity.cursor == 0 || identity.cursor > MAX_DRAIN as usize {
        return Err(RequestError::invalid("readiness acknowledgement range exceeds its bound"));
    }
    if identity.cursor > probe.receipts.len() {
        return Err(RequestError::invalid("readiness acknowledgement range is invalid"));
    }
    let page_hash = readiness_prefix_hash(probe, identity.cursor)?;
    if page_hash != identity.page_hash {
        return Err(RequestError::invalid(
            "readiness acknowledgement page hash is stale or foreign",
        ));
    }
    let all = probe.receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>();
    if readiness_receipt_hash(&all)? != identity.stream_hash {
        return Err(RequestError::invalid("readiness acknowledgement stream hash is stale"));
    }
    Ok(())
}

fn build_readiness_ack_progress(
    server: &Server,
    probe: &ReadinessProbe,
    identity: ReadinessAckIdentity,
    failure_after_batches: Option<usize>,
    response_id: &str,
) -> Result<ReadinessAckProgress, RequestError> {
    validate_readiness_ack(probe, &identity)?;
    let plan = preflight_readiness_ack_evidence(server, probe, identity.cursor)?;
    let mut candidate = plan.candidate;
    let acknowledged = candidate.retire_prefix(identity.cursor)?;
    let response = readiness_ack_response(server, &identity, &acknowledged)?;
    preflight_response(response_id, &response)?;
    Ok(ReadinessAckProgress {
        identity,
        candidate,
        response,
        event_batches: plan.event_batches,
        next_event_batch: 0,
        output_records: plan.output_records,
        next_output_record: 0,
        failure_after_batches,
    })
}

fn preflight_readiness_ack_evidence(
    server: &Server,
    probe: &ReadinessProbe,
    count: usize,
) -> Result<ReadinessAckEvidencePlan, RequestError> {
    wait_for_missing_readiness_events(server, probe)?;
    let first = snapshot_readiness_ack_evidence(server, probe)?;
    std::thread::yield_now();
    let second = snapshot_readiness_ack_evidence(server, probe)?;
    if !readiness_ack_plans_match(&first, &second)
        || !readiness_event_counts_are_exact(&second.candidate)
    {
        return Err(RequestError::state(
            "readiness acknowledgement preflight changed; retry the same acknowledgement",
        ));
    }
    validate_readiness_ack_evidence(&second.candidate, count)?;
    Ok(second)
}

fn wait_for_missing_readiness_events(
    server: &Server,
    probe: &ReadinessProbe,
) -> Result<(), RequestError> {
    for receipt in &probe.receipts {
        if receipt.drain_event_count != 0 {
            continue;
        }
        let completed = server
            .session_ref()?
            .wait_for_commit_handle(&receipt.transaction)
            .map_err(map_binding)?;
        if !completed {
            return Err(RequestError::state(
                "readiness acknowledgement completion deadline expired; retry the same acknowledgement",
            ));
        }
    }
    Ok(())
}

fn snapshot_readiness_ack_evidence(
    server: &Server,
    probe: &ReadinessProbe,
) -> Result<ReadinessAckEvidencePlan, RequestError> {
    let (pending_events, _, pending_output) = diagnostics_counts(server.session_ref()?)?;
    if pending_events > MAX_DRAIN as usize {
        return Err(RequestError::state(
            "readiness acknowledgement event queue exceeds its bounded drain",
        ));
    }
    let mut candidate = probe.clone();
    let events = if pending_events == 0 {
        Vec::new()
    } else {
        let session = server.session_ref()?;
        let events = session
            .preview_events_handle(
                u32::try_from(pending_events)
                    .map_err(|_| RequestError::internal("readiness event count exceeds uint32"))?,
            )
            .map_err(map_binding)?;
        validate_readiness_event_mapping(&candidate, &events)?;
        let publication_micros = ReadinessProbe::publication_timestamps(session, &events)?;
        let worker_completions = ReadinessProbe::completion_receipts(session, &events)?;
        candidate.record_drain(&events, events.len(), &publication_micros, &worker_completions);
        events
    };
    let event_batches = events.chunks(MAX_DRAIN as usize).map(event_witnesses).collect();
    let output_records = server
        .session_ref()?
        .preview_output_records_with_provenance_handle(
            u32::try_from(MAX_CAPTURE_BYTES)
                .map_err(|_| RequestError::internal("readiness output size exceeds uint32"))?,
        )
        .map_err(map_binding)?
        .into_iter()
        .map(readiness_output_witness)
        .collect::<Vec<_>>();
    validate_readiness_output_plan(&candidate, &output_records, pending_output)?;
    Ok(ReadinessAckEvidencePlan { candidate, event_batches, output_records })
}

fn readiness_ack_plans_match(
    left: &ReadinessAckEvidencePlan,
    right: &ReadinessAckEvidencePlan,
) -> bool {
    left.event_batches == right.event_batches && left.output_records == right.output_records
}

fn readiness_event_counts_are_exact(probe: &ReadinessProbe) -> bool {
    probe.receipts.iter().all(|receipt| {
        receipt.drain_event_count == 1
            && receipt.drain_decode_count == 1
            && receipt.first_ready_edge_micros.is_some()
            && receipt.worker_ready_publication_micros.is_some()
            && receipt.worker_completion.is_some()
    })
}

fn apply_readiness_ack_progress(
    server: &mut Server,
    progress: &mut ReadinessAckProgress,
) -> Result<Option<Value>, RequestError> {
    loop {
        while progress.next_event_batch < progress.event_batches.len() {
            let witnesses = &progress.event_batches[progress.next_event_batch];
            let count = u32::try_from(witnesses.len())
                .map_err(|_| RequestError::internal("readiness event count exceeds uint32"))?;
            let preview =
                server.session_ref()?.preview_events_handle(count).map_err(map_binding)?;
            if !event_witnesses_match(&preview, witnesses) {
                return Err(RequestError::internal(
                    "event queue changed during readiness acknowledgement",
                ));
            }
            let events = server.session_ref()?.drain_events_handle(count).map_err(map_binding)?;
            if !event_witnesses_match(&events, witnesses) {
                return Err(RequestError::internal(
                    "event queue changed during readiness acknowledgement",
                ));
            }
            for event in &events {
                if let Some(applied) = event.applied.as_ref() {
                    sync_retained_targets(server, applied);
                }
            }
            progress.next_event_batch += 1;
            if let Some(remaining) = progress.failure_after_batches.as_mut() {
                if *remaining == 1 {
                    progress.failure_after_batches = None;
                    return Err(RequestError::state(
                        "injected readiness acknowledgement failure; retry the same acknowledgement",
                    ));
                }
                *remaining -= 1;
            }
        }
        while progress.next_output_record < progress.output_records.len() {
            let expected = &progress.output_records[progress.next_output_record];
            let maximum = u32::try_from(expected.bytes.len())
                .map_err(|_| RequestError::internal("readiness output size exceeds uint32"))?;
            let actual = server
                .session_ref()?
                .drain_output_with_provenance_handle(maximum)
                .map_err(map_binding)?
                .ok_or_else(|| {
                    RequestError::internal("output queue changed during readiness acknowledgement")
                })?;
            if readiness_output_witness(actual) != *expected {
                return Err(RequestError::internal(
                    "output provenance changed during readiness acknowledgement",
                ));
            }
            progress.next_output_record += 1;
        }
        let (pending_events, _, pending_output) = diagnostics_counts(server.session_ref()?)?;
        if pending_events == 0 && pending_output == 0 {
            break;
        }
        return Err(RequestError::state(
            "readiness acknowledgement observed unplanned native evidence",
        ));
    }
    server.readiness_probe = progress.candidate.clone();
    Ok(Some(progress.response.clone()))
}

fn acknowledge_readiness(
    server: &mut Server,
    probe: &mut ReadinessProbe,
) -> Result<(), RequestError> {
    for _ in 0..MAX_READINESS_RECEIPTS {
        let (pending_events, _, pending_output) = diagnostics_counts(server.session_ref()?)?;
        if pending_events == 0 && pending_output == 0 {
            return Ok(());
        }
        if pending_events > 0 {
            let maximum = u32::try_from(pending_events.min(MAX_DRAIN as usize))
                .map_err(|_| RequestError::internal("readiness drain size exceeds uint32"))?;
            let session = server.session_ref()?;
            let preview = session.preview_events_handle(maximum).map_err(map_binding)?;
            let preview_witnesses = event_witnesses(&preview);
            let publication_micros = ReadinessProbe::publication_timestamps(session, &preview)?;
            let worker_completions = ReadinessProbe::completion_receipts(session, &preview)?;
            let events =
                session
                    .drain_events_handle(u32::try_from(preview.len()).map_err(|_| {
                        RequestError::internal("readiness event count exceeds uint32")
                    })?)
                    .map_err(map_binding)?;
            if !event_witnesses_match(&events, &preview_witnesses) {
                return Err(RequestError::internal(
                    "event queue changed between readiness preview and drain",
                ));
            }
            for event in &events {
                if let Some(applied) = event.applied.as_ref() {
                    sync_retained_targets(server, applied);
                }
            }
            probe.record_drain(&events, events.len(), &publication_micros, &worker_completions);
        }
        if pending_output > 0 {
            let maximum = u32::try_from(pending_output.min(MAX_CAPTURE_BYTES))
                .map_err(|_| RequestError::internal("readiness output size exceeds uint32"))?;
            let output = server.session_ref()?.drain_output_handle(maximum).map_err(map_binding)?;
            if output.is_empty() {
                return Err(RequestError::internal(
                    "output queue changed before the readiness drain completed",
                ));
            }
        }
    }
    Err(RequestError::state("readiness acknowledgement exceeded its bounded drain budget"))
}

fn mask(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    let action = request
        .op
        .strip_prefix("mask.")
        .ok_or_else(|| RequestError::internal("mask operation was not normalized"))?;
    let applied = server.session_ref()?.last_applied_commit_handle().map_err(map_binding)?;
    let Some(applied) = applied else {
        if action == "set" {
            return Err(RequestError::state("mask replacement requires an applied commit"));
        }
        return Ok(Value::Array(Vec::new()));
    };
    enforce_frame_bounds(&applied.native_frame)?;
    enforce_geometry_bounds(&applied.geometry)?;
    match action {
        "list" | "get" => {
            if applied.geometry.hit_regions.len() > MAX_MASKS {
                return Err(RequestError::internal("native mask count exceeds response limit"));
            }
            let masks = applied.geometry.hit_regions.iter().enumerate().filter_map(|(index, region)| region.rounded_mask.as_ref().map(|mask| (index, mask))).map(|(index, mask)| {
                if mask.data.len() > MAX_MASK_BYTES { return Err(RequestError::internal("native mask exceeds response limit")); }
                if mask.depth > MAX_MASK_DEPTH { return Err(RequestError::internal("native mask depth exceeds response limit")); }
                Ok(json!({ "index": index, "bounds": rect_json(&mask.bounds), "depth": mask.depth, "shapeGeneration": mask.shape_generation, "data": encode_base64(&mask.data) }))
            }).collect::<Result<Vec<_>, RequestError>>()?;
            Ok(Value::Array(masks))
        }
        "set" => {
            let values = match request.value.get("masks") {
                Some(Value::Array(values)) => Some(values.as_slice()),
                Some(_) => return Err(RequestError::invalid("masks must be an array")),
                None => None,
            };
            let count = values.map_or(1, <[Value]>::len);
            if count > MAX_MASKS {
                return Err(RequestError::invalid("mask request exceeds its count limit"));
            }
            let mut parsed = Vec::with_capacity(count);
            if let Some(values) = values {
                for value in values {
                    let Value::Object(object) = value else {
                        return Err(RequestError::invalid("mask entry must be an object"));
                    };
                    parsed.push(parse_hit_test_mask(object)?);
                }
            } else {
                parsed.push(parse_hit_test_mask(&request.value)?);
            }
            let result = json!({ "accepted": true, "count": parsed.len() });
            preflight_response(&request.id, &result)?;
            server.session_ref()?.set_hit_test_masks_handle(&parsed).map_err(map_binding)?;
            Ok(result)
        }
        _ => Err(RequestError::invalid("mask action is unsupported")),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CanonicalCapture<'a> {
    schema: &'static str,
    harness_revision: &'static str,
    commits: &'a [Value],
    input_events: &'a [Value],
    input_admissions: &'a [Value],
    output_base64: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CapturePreview<'a> {
    schema: &'static str,
    harness_revision: &'static str,
    commits: &'a [Value],
    input_events: &'a [Value],
    input_admissions: &'a [Value],
    output_base64: &'a str,
    canonical_json: &'a str,
    sha256: &'a str,
    output_text: &'a str,
}

struct CaptureParts {
    output_base64: String,
    canonical: String,
    digest: String,
    output_text: String,
}

fn capture(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    require_current_scope(server, request)?;
    preflight_capture_response(&request.id, &server.captured)?;
    flush(server, &request.id)?;
    capture_result(&request.id, &server.captured)
}

fn capture_result(id: &str, captured: &CapturedState) -> Result<Value, RequestError> {
    let parts = capture_parts(captured)?;
    let result = json!({
        "schema": "sytui.native-test-capture:0.1",
        "harnessRevision": "0.1",
        "commits": &captured.commits,
        "inputEvents": &captured.input_events,
        "inputAdmissions": &captured.input_admissions,
        "outputBase64": parts.output_base64,
        "canonicalJson": parts.canonical,
        "sha256": parts.digest,
        "outputText": parts.output_text,
    });
    preflight_response(id, &result)?;
    Ok(result)
}

fn preflight_capture_response(id: &str, captured: &CapturedState) -> Result<(), RequestError> {
    let _ = capture_result(id, captured)?;
    Ok(())
}

fn capture_parts(captured: &CapturedState) -> Result<CaptureParts, RequestError> {
    let encoded_length = base64_encoded_len(captured.output.len())?;
    if encoded_length > MAX_CAPTURE_BYTES {
        return Err(RequestError::state("capture base64 output exceeds its byte limit"));
    }
    let output_base64 = encode_base64(&captured.output);
    let canonical_capture = CanonicalCapture {
        schema: "sytui.native-test-capture:0.1",
        harness_revision: "0.1",
        commits: &captured.commits,
        input_events: &captured.input_events,
        input_admissions: &captured.input_admissions,
        output_base64: &output_base64,
    };
    let canonical =
        String::from_utf8(serialize_json_capped(&canonical_capture, MAX_CAPTURE_BYTES, "capture")?)
            .map_err(|error| {
                RequestError::internal(format!("capture JSON is not UTF-8: {error}"))
            })?;
    let digest = sha256(canonical.as_bytes());
    let maximum_lossy_bytes = captured
        .output
        .len()
        .checked_mul(3)
        .ok_or_else(|| RequestError::state("capture text size overflowed"))?;
    if maximum_lossy_bytes > MAX_CAPTURE_BYTES {
        return Err(RequestError::state("capture text exceeds its byte limit"));
    }
    let output_text = String::from_utf8_lossy(&captured.output).into_owned();
    let preview = CapturePreview {
        schema: canonical_capture.schema,
        harness_revision: canonical_capture.harness_revision,
        commits: canonical_capture.commits,
        input_events: canonical_capture.input_events,
        input_admissions: canonical_capture.input_admissions,
        output_base64: canonical_capture.output_base64,
        canonical_json: &canonical,
        sha256: &digest,
        output_text: &output_text,
    };
    serialized_len_capped(&preview, MAX_RESPONSE_PAYLOAD_BYTES, "capture response")?;
    Ok(CaptureParts { output_base64, canonical, digest, output_text })
}

fn capture_pointer(server: &mut Server, request: &Request) -> Result<Value, RequestError> {
    require_current_scope(server, request)?;
    let capture = parse_hit_test_capture_request(&request.value)?;
    let result = json!({ "accepted": true, "pointerId": capture.pointer_id, "target": target_json(&capture.target) });
    preflight_response(&request.id, &result)?;
    server.session_ref()?.capture_pointer_handle(&capture).map_err(map_binding)?;
    server.retained_targets.insert(TargetKey::from_target(&capture.target));
    Ok(result)
}

fn flush(server: &mut Server, response_id: &str) -> Result<(), RequestError> {
    for _ in 0..256 {
        let pending = diagnostics_counts(server.session_ref()?)?;
        if pending.0 == 0 && pending.1 == 0 && pending.2 == 0 {
            return Ok(());
        }
        let event_preview = if pending.0 == 0 {
            Vec::new()
        } else {
            server.session_ref()?.preview_events_handle(u32::MAX).map_err(map_binding)?
        };
        let event_values = event_values(&event_preview)?;
        let input_preview = if pending.1 == 0 {
            None
        } else {
            Some(
                server
                    .session_ref()?
                    .preview_input_events_with_provenance_handle(u32::MAX)
                    .map_err(map_binding)?,
            )
        };
        let (input_admissions, input_events) = if let Some(preview) = input_preview.as_ref() {
            let (_, admissions, events) = input_drain_json(preview)?;
            (admissions, events)
        } else {
            (Vec::new(), Vec::new())
        };
        let output_preview = if pending.2 == 0 {
            Vec::new()
        } else {
            let output = server
                .session_ref()?
                .preview_output_handle(
                    u32::try_from(MAX_CAPTURE_BYTES)
                        .map_err(|_| RequestError::internal("capture byte limit exceeds uint32"))?,
                )
                .map_err(map_binding)?;
            if output.len() != pending.2 {
                return Err(RequestError::state("capture output exceeds its byte limit"));
            }
            output
        };
        let candidate = preflight_capture_update(
            server,
            &event_values,
            &input_admissions,
            &input_events,
            &output_preview,
        )?;
        preflight_capture_response(response_id, &candidate)?;
        if event_preview.is_empty()
            && input_preview.as_ref().is_none_or(|preview| preview.events.is_empty())
            && output_preview.is_empty()
        {
            std::thread::yield_now();
            continue;
        }
        let publication_micros = if event_preview.is_empty() {
            Vec::new()
        } else {
            ReadinessProbe::publication_timestamps(server.session_ref()?, &event_preview)?
        };
        let worker_completions = if event_preview.is_empty() {
            Vec::new()
        } else {
            ReadinessProbe::completion_receipts(server.session_ref()?, &event_preview)?
        };
        let expected_event_witnesses = event_witnesses(&event_preview);
        let events = if event_preview.is_empty() {
            Vec::new()
        } else {
            let event_count = u32::try_from(event_preview.len())
                .map_err(|_| RequestError::internal("event preview count exceeds uint32"))?;
            server.session_ref()?.drain_events_handle(event_count).map_err(map_binding)?
        };
        if !event_witnesses_match(&events, &expected_event_witnesses) {
            return Err(RequestError::internal(
                "event queue changed between preview and destructive drain",
            ));
        }
        server.readiness_probe.record_drain(
            &events,
            event_values.len(),
            &publication_micros,
            &worker_completions,
        );
        if let Some(preview) = input_preview.as_ref().filter(|preview| !preview.events.is_empty()) {
            let count = u32::try_from(preview.events.len())
                .map_err(|_| RequestError::internal("input preview count exceeds uint32"))?;
            let drained = server
                .session_ref()?
                .drain_input_events_with_provenance_handle(count)
                .map_err(map_binding)?;
            if !same_input_drain(preview, &drained) {
                return Err(RequestError::internal(
                    "input queue changed between preview and destructive drain",
                ));
            }
        }
        let output = drain_output_exact(server, output_preview.len())?;
        if output != output_preview {
            return Err(RequestError::internal(
                "output queue changed between preview and destructive drain",
            ));
        }
        retain_flushed_capture(
            server,
            &events,
            event_values,
            input_admissions,
            input_events,
            output,
        )?;
        std::thread::yield_now();
    }
    Err(RequestError::state("native session did not become ready within the bounded flush budget"))
}

fn retain_flushed_capture(
    server: &mut Server,
    events: &[NativeEvent],
    event_values: Vec<Value>,
    input_admissions: Vec<Value>,
    input_events: Vec<Value>,
    output: Vec<u8>,
) -> Result<(), RequestError> {
    for event in events {
        if let Some(applied) = event.applied.as_ref() {
            sync_retained_targets(server, applied);
        }
    }
    let charge = capture_values_resident_bytes(&event_values)?
        .checked_add(capture_values_resident_bytes(&input_admissions)?)
        .and_then(|bytes| bytes.checked_add(capture_values_resident_bytes(&input_events).ok()?))
        .and_then(|bytes| bytes.checked_add(output.len()))
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
    server.captured.reserve(charge)?;
    server.captured.commits.extend(event_values);
    server.captured.input_admissions.extend(input_admissions);
    server.captured.input_events.extend(input_events);
    server.captured.output.extend(output);
    Ok(())
}

fn drain_output_exact(server: &Server, length: usize) -> Result<Vec<u8>, RequestError> {
    let mut output = Vec::with_capacity(length);
    while output.len() < length {
        let remaining = length.saturating_sub(output.len());
        let maximum = u32::try_from(remaining)
            .map_err(|_| RequestError::internal("output drain size exceeds uint32"))?;
        let chunk = server.session_ref()?.drain_output_handle(maximum).map_err(map_binding)?;
        if chunk.is_empty() {
            return Err(RequestError::internal(
                "output queue changed before the preflighted drain completed",
            ));
        }
        output.extend(chunk);
    }
    Ok(output)
}

fn diagnostics_counts(session: &NativeSession) -> Result<(usize, usize, usize), RequestError> {
    Ok((
        session.pending_events_handle().map_err(map_binding)?,
        session.pending_input_events_handle().map_err(map_binding)?,
        session.pending_output_handle().map_err(map_binding)?,
    ))
}

fn diagnostics_json(session: &NativeSession) -> Result<Value, RequestError> {
    Ok(json!({
        "disposed": session.is_disposed_handle().map_err(map_binding)?,
        "pendingEvents": session.pending_events_handle().map_err(map_binding)?,
        "pendingInputEvents": session.pending_input_events_handle().map_err(map_binding)?,
        "pendingOutputBytes": session.pending_output_handle().map_err(map_binding)?,
        "wakeCount": session.wake_count_handle(),
        "lastFrameRevision": session.last_frame_revision_handle().map_err(map_binding)?.map(|value| value.to_string()),
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SuccessResponse<'a> {
    request_id: &'a str,
    ok: bool,
    result: &'a Value,
}

fn preflight_response(id: &str, result: &Value) -> Result<(), RequestError> {
    let envelope = SuccessResponse { request_id: id, ok: true, result };
    let _ = serialized_len_capped(&envelope, MAX_RESPONSE_BYTES, "response")?;
    Ok(())
}

fn preflight_feed_ack(id: &str) -> Result<(), RequestError> {
    let maximum = json!({ "count": u32::MAX, "admissionId": u64::MAX.to_string() });
    preflight_response(id, &maximum)
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "The response takes ownership of the JSON result for its envelope."
)]
fn response(id: &str, result: Value) -> Value {
    json!({ "requestId": id, "ok": true, "result": result })
}

fn bounded_response(id: &str, result: Value) -> Value {
    let response = response(id, result);
    match serialized_len_capped(&response, MAX_RESPONSE_BYTES, "response") {
        Ok(_) => response,
        Err(error) => error.response(Some(id)),
    }
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Binding errors are converted at the Result boundary and retained as owned messages."
)]
fn map_binding(error: BindingError) -> RequestError {
    let code = match error.kind() {
        BindingErrorKind::InvalidInput => ErrorCode::InvalidInput,
        BindingErrorKind::InvalidState => ErrorCode::InvalidState,
        BindingErrorKind::Unsupported => ErrorCode::Unsupported,
        BindingErrorKind::Internal => ErrorCode::Internal,
    };
    RequestError {
        code,
        message: error.message().to_owned(),
        expected: None,
        received: None,
        remedy: None,
    }
}

impl Server {
    fn new(identity: BuildIdentity) -> Self {
        Self {
            identity,
            session: None,
            session_generation: 0,
            last_numeric_request_id: None,
            seen_request_ids: BTreeSet::new(),
            captured: CapturedState::default(),
            readiness_probe: ReadinessProbe::default(),
            readiness_ack: None,
            retained_targets: BTreeSet::new(),
            retained_transaction: None,
        }
    }

    fn session_ref(&self) -> Result<&NativeSession, RequestError> {
        self.session
            .as_ref()
            .ok_or_else(|| RequestError::state("operation requires an active session"))
    }
}

impl ReadinessProbe {
    fn enable(&mut self, session: &NativeSession) -> Result<(), RequestError> {
        if !self.enabled {
            self.enabled = true;
            let clock = session.enable_ready_publication_probe_handle().map_err(map_binding)?;
            self.clock = Some(ReadinessClock::new(clock));
        }
        Ok(())
    }

    fn enabled(&self) -> bool {
        self.enabled
    }

    fn now_micros(&self) -> u64 {
        self.clock.as_ref().map_or(0, ReadinessClock::now_micros)
    }

    fn preflight_admit(&self) -> Result<(), RequestError> {
        if !self.enabled {
            return Ok(());
        }
        if self.receipts.len() >= MAX_READINESS_RECEIPTS {
            return Err(RequestError::state("readiness receipt count exceeds its bound"));
        }
        let next = self
            .resident_bytes
            .checked_add(READINESS_RECEIPT_RESIDENT_BYTES)
            .ok_or_else(|| RequestError::state("readiness receipt resident size overflowed"))?;
        if next > MAX_READINESS_RESIDENT_BYTES {
            return Err(RequestError::state("readiness receipt resident bytes exceed their limit"));
        }
        Ok(())
    }

    fn admit(&mut self, transaction: &str, ready_baseline: usize, submitted_at_micros: u64) {
        if self.clock.is_none() {
            return;
        }
        self.receipts.push(ReadinessProbeReceipt {
            transaction: transaction.to_owned(),
            submitted_at_micros,
            ready_baseline,
            readiness_read_count: 0,
            first_ready_edge_micros: None,
            worker_ready_publication_micros: None,
            worker_completion: None,
            drain_batch_count: 0,
            drain_event_count: 0,
            drain_decode_count: 0,
        });
        self.resident_bytes = self.resident_bytes.saturating_add(READINESS_RECEIPT_RESIDENT_BYTES);
    }

    fn observe_ready(
        &mut self,
        session: &NativeSession,
        ready_events: usize,
    ) -> Result<(), RequestError> {
        if !self.enabled() {
            return Ok(());
        }
        let Some(clock) = self.clock.as_ref() else { return Ok(()) };
        for receipt in &mut self.receipts {
            if receipt.worker_ready_publication_micros.is_some() {
                continue;
            }
            receipt.readiness_read_count = receipt.readiness_read_count.saturating_add(1);
            if ready_events <= receipt.ready_baseline {
                continue;
            }
            let Some(publication_micros) = session
                .ready_publication_timestamp_handle(&receipt.transaction)
                .map_err(map_binding)?
            else {
                continue;
            };
            let Some(worker_completion) = session
                .worker_completion_receipt_handle(&receipt.transaction)
                .map_err(map_binding)?
            else {
                continue;
            };
            if let Some(elapsed) =
                clock.interval_micros(receipt.submitted_at_micros, publication_micros)
            {
                receipt.worker_ready_publication_micros = Some(elapsed);
                receipt.worker_completion = Some(worker_completion);
                if receipt.first_ready_edge_micros.is_none() {
                    receipt.first_ready_edge_micros =
                        clock.interval_micros(receipt.submitted_at_micros, clock.now_micros());
                }
            }
        }
        Ok(())
    }

    fn publication_timestamps(
        session: &NativeSession,
        events: &[NativeEvent],
    ) -> Result<Vec<(String, u64)>, RequestError> {
        events.iter().try_fold(Vec::new(), |mut timestamps, event| {
            if let Some(timestamp) = session
                .ready_publication_timestamp_handle(&event.transaction)
                .map_err(map_binding)?
            {
                timestamps.push((event.transaction.clone(), timestamp));
            }
            Ok(timestamps)
        })
    }

    fn completion_receipts(
        session: &NativeSession,
        events: &[NativeEvent],
    ) -> Result<Vec<(String, NativeWorkerCompletionReceipt)>, RequestError> {
        events.iter().try_fold(Vec::new(), |mut receipts, event| {
            if let Some(receipt) =
                session.worker_completion_receipt_handle(&event.transaction).map_err(map_binding)?
            {
                receipts.push((event.transaction.clone(), receipt));
            }
            Ok(receipts)
        })
    }

    fn record_drain(
        &mut self,
        events: &[NativeEvent],
        decoded_events: usize,
        publication_micros: &[(String, u64)],
        worker_completions: &[(String, NativeWorkerCompletionReceipt)],
    ) {
        if !self.enabled() {
            return;
        }
        let decoded_events = u64::try_from(decoded_events).unwrap_or(u64::MAX);
        let Some(clock) = self.clock.as_ref() else { return };
        for event in events {
            let Some(receipt) =
                self.receipts.iter_mut().find(|receipt| receipt.transaction == event.transaction)
            else {
                continue;
            };
            receipt.drain_batch_count = receipt.drain_batch_count.saturating_add(1);
            receipt.drain_event_count = receipt.drain_event_count.saturating_add(1);
            receipt.drain_decode_count =
                receipt.drain_decode_count.saturating_add(u64::from(decoded_events > 0));
            if receipt.worker_ready_publication_micros.is_none() {
                if let Some((_, publication_micros)) = publication_micros
                    .iter()
                    .find(|(transaction, _)| transaction == &event.transaction)
                {
                    receipt.worker_ready_publication_micros =
                        clock.interval_micros(receipt.submitted_at_micros, *publication_micros);
                }
            }
            if receipt.worker_completion.is_none() {
                receipt.worker_completion = worker_completions
                    .iter()
                    .find(|(transaction, _)| transaction == &event.transaction)
                    .map(|(_, completion)| *completion);
            }
            if receipt.first_ready_edge_micros.is_none() {
                receipt.first_ready_edge_micros =
                    clock.interval_micros(receipt.submitted_at_micros, clock.now_micros());
            }
        }
    }

    fn retire_prefix(&mut self, count: usize) -> Result<Vec<ReadinessProbeReceipt>, RequestError> {
        if count == 0 || count > self.receipts.len() {
            return Err(RequestError::invalid("readiness acknowledgement range is invalid"));
        }
        let resident = count
            .checked_mul(READINESS_RECEIPT_RESIDENT_BYTES)
            .ok_or_else(|| RequestError::state("readiness receipt resident size overflowed"))?;
        self.resident_bytes = self
            .resident_bytes
            .checked_sub(resident)
            .ok_or_else(|| RequestError::state("readiness receipt resident size underflowed"))?;
        Ok(self.receipts.drain(..count).collect())
    }
}

impl CapturedState {
    fn ensure_capacity(&self, additional: usize) -> Result<usize, RequestError> {
        let next = self
            .resident_bytes
            .checked_add(additional)
            .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
        if next > MAX_CAPTURE_BYTES {
            return Err(RequestError::state("capture resident bytes exceed their limit"));
        }
        Ok(next)
    }

    fn reserve(&mut self, additional: usize) -> Result<(), RequestError> {
        self.resident_bytes = self.ensure_capacity(additional)?;
        Ok(())
    }
}

fn preflight_capture_update(
    server: &Server,
    commits: &[Value],
    admissions: &[Value],
    events: &[Value],
    output: &[u8],
) -> Result<CapturedState, RequestError> {
    let charge = capture_values_resident_bytes(commits)?
        .checked_add(capture_values_resident_bytes(admissions)?)
        .and_then(|bytes| bytes.checked_add(capture_values_resident_bytes(events).ok()?))
        .and_then(|bytes| bytes.checked_add(output.len()))
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
    server.captured.ensure_capacity(charge)?;
    let mut candidate = server.captured.clone();
    candidate.reserve(charge)?;
    candidate.commits.extend_from_slice(commits);
    candidate.input_admissions.extend_from_slice(admissions);
    candidate.input_events.extend_from_slice(events);
    candidate.output.extend_from_slice(output);
    let _ = capture_parts(&candidate)?;
    Ok(candidate)
}

fn capture_values_resident_bytes(values: &[Value]) -> Result<usize, RequestError> {
    values.iter().try_fold(0_usize, |total, value| {
        total
            .checked_add(value_resident_bytes(value)?)
            .ok_or_else(|| RequestError::state("capture resident size overflowed"))
    })
}

fn value_resident_bytes(value: &Value) -> Result<usize, RequestError> {
    let dynamic = match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => 0,
        Value::String(value) => value.capacity(),
        Value::Array(values) => {
            let allocation = values
                .capacity()
                .checked_mul(std::mem::size_of::<Value>())
                .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
            values.iter().try_fold(allocation, |total, value| {
                total
                    .checked_add(value_resident_bytes(value)?)
                    .ok_or_else(|| RequestError::state("capture resident size overflowed"))
            })?
        }
        Value::Object(values) => values.iter().try_fold(0_usize, |total, (key, value)| {
            let entry = std::mem::size_of::<String>()
                .checked_add(std::mem::size_of::<Value>())
                .and_then(|bytes| bytes.checked_add(key.capacity()))
                .and_then(|bytes| bytes.checked_add(3 * std::mem::size_of::<usize>()))
                .and_then(|bytes| bytes.checked_add(value_resident_bytes(value).ok()?))
                .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
            total
                .checked_add(entry)
                .ok_or_else(|| RequestError::state("capture resident size overflowed"))
        })?,
    };
    std::mem::size_of::<Value>()
        .checked_add(dynamic)
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))
}

fn append_output(server: &mut Server, bytes: &[u8]) -> Result<(), RequestError> {
    server.captured.reserve(bytes.len())?;
    server.captured.output.extend_from_slice(bytes);
    Ok(())
}

fn sync_retained_targets(server: &mut Server, applied: &NativeAppliedCommit) {
    if server.retained_transaction.as_deref() == Some(applied.transaction.as_str()) {
        return;
    }
    server.retained_targets.clear();
    for placement in &applied.geometry.placements {
        server.retained_targets.insert(TargetKey {
            node: placement.node.clone(),
            generation: placement.generation.clone(),
            native_node: placement.native_node.clone(),
        });
    }
    for region in &applied.geometry.hit_regions {
        server.retained_targets.insert(TargetKey::from_target(&region.target));
        server.retained_targets.insert(TargetKey::from_target(&region.owner));
    }
    server.retained_transaction = Some(applied.transaction.clone());
}

fn commit_ack_json(ack: &CommitAck) -> Value {
    json!({ "accepted": ack.accepted, "transaction": ack.transaction, "queued": ack.queued, "woke": ack.woke })
}

fn readiness_receipt_json(receipt: &ReadinessProbeReceipt) -> Value {
    json!({
        "transaction": receipt.transaction,
        "readinessReadCount": receipt.readiness_read_count,
        "firstReadyEdgeCount": u64::from(receipt.first_ready_edge_micros.is_some()),
        "firstReadyEdgeMicros": receipt.first_ready_edge_micros,
        "workerReadyPublicationCount": u64::from(receipt.worker_ready_publication_micros.is_some()),
        "workerReadyPublicationMicros": receipt.worker_ready_publication_micros,
        "drainBatchCount": receipt.drain_batch_count,
        "drainEventCount": receipt.drain_event_count,
        "drainDecodeCount": receipt.drain_decode_count,
        "workerPhases": receipt.worker_completion.as_ref().map(worker_completion_json),
    })
}

fn worker_completion_json(receipt: &NativeWorkerCompletionReceipt) -> Value {
    let candidates = [
        ("accepted-mutation", receipt.accepted_mutation_micros),
        ("style-layout", receipt.style_layout_micros),
        ("composition-damage-output", receipt.composition_damage_output_micros),
        ("queue-publication", receipt.queue_publication_micros),
        ("ready-signaling", receipt.ready_signaling_micros),
    ];
    let dominant = candidates
        .into_iter()
        .reduce(|current, candidate| if candidate.1 > current.1 { candidate } else { current })
        .unwrap_or(("accepted-mutation", 0));
    json!({
        "acceptedMutationMicros": receipt.accepted_mutation_micros,
        "styleLayoutMicros": receipt.style_layout_micros,
        "compositionDamageOutputMicros": receipt.composition_damage_output_micros,
        "queuePublicationMicros": receipt.queue_publication_micros,
        "readySignalingMicros": receipt.ready_signaling_micros,
        "totalMicros": receipt.total_micros(),
        "dominantSubphase": dominant.0,
        "dominantMicros": dominant.1,
    })
}

fn readiness_receipt_cursor(value: Option<&Value>) -> Result<usize, RequestError> {
    let Some(value) = value else { return Ok(0) };
    let number = match value {
        Value::String(value) => value
            .parse::<u64>()
            .map_err(|_| RequestError::invalid("readiness receipt cursor must be a uint64"))?,
        Value::Number(value) => value
            .as_u64()
            .ok_or_else(|| RequestError::invalid("readiness receipt cursor must be a uint64"))?,
        _ => return Err(RequestError::invalid("readiness receipt cursor must be a uint64")),
    };
    usize::try_from(number)
        .map_err(|_| RequestError::invalid("readiness receipt cursor exceeds the host bound"))
}

fn parse_readiness_ack(value: Option<&Value>) -> Result<ReadinessAckRequest, RequestError> {
    let Some(value) = value else {
        return Ok(ReadinessAckRequest {
            identity: None,
            failure_after_batches: None,
            drain_only: false,
        });
    };
    let Value::Object(object) = value else {
        if value.as_bool() == Some(true) {
            return Ok(ReadinessAckRequest {
                identity: None,
                failure_after_batches: None,
                drain_only: true,
            });
        }
        return Err(RequestError::invalid("readiness acknowledgement must be an object"));
    };
    for key in object.keys() {
        if !matches!(key.as_str(), "cursor" | "pageHash" | "streamHash" | "failAfterBatches") {
            return Err(RequestError::invalid("readiness acknowledgement field is unsupported"));
        }
    }
    let cursor = readiness_receipt_cursor(object.get("cursor"))?;
    let page_hash = object
        .get("pageHash")
        .and_then(Value::as_str)
        .ok_or_else(|| RequestError::invalid("readiness acknowledgement page hash is missing"))?;
    let stream_hash = object
        .get("streamHash")
        .and_then(Value::as_str)
        .ok_or_else(|| RequestError::invalid("readiness acknowledgement stream hash is missing"))?;
    if !is_sha256_hex(page_hash) || !is_sha256_hex(stream_hash) {
        return Err(RequestError::invalid("readiness acknowledgement hash is invalid"));
    }
    let failure_after_batches = object
        .get("failAfterBatches")
        .map(|value| {
            value
                .as_u64()
                .and_then(|value| usize::try_from(value).ok())
                .filter(|value| *value > 0)
                .ok_or_else(|| {
                    RequestError::invalid("readiness acknowledgement failure point is invalid")
                })
        })
        .transpose()?;
    Ok(ReadinessAckRequest {
        identity: Some(ReadinessAckIdentity {
            cursor,
            page_hash: page_hash.to_owned(),
            stream_hash: stream_hash.to_owned(),
        }),
        failure_after_batches,
        drain_only: false,
    })
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn readiness_receipt_hash(receipts: &[Value]) -> Result<String, RequestError> {
    // Polling counts and edge latency remain per-receipt evidence, not stream identity.
    let structural = receipts.iter().map(readiness_receipt_structural_json).collect::<Vec<_>>();
    let bytes = serialize_json_capped(
        &Value::Array(structural),
        MAX_READINESS_RESIDENT_BYTES,
        "readiness receipt stream",
    )?;
    Ok(sha256(&bytes))
}

fn readiness_prefix_hash(probe: &ReadinessProbe, count: usize) -> Result<String, RequestError> {
    let values = probe.receipts[..count].iter().map(readiness_receipt_json).collect::<Vec<_>>();
    readiness_receipt_hash(&values)
}

fn fingerprint_bytes(hasher: &mut Sha256, value: &[u8]) {
    hasher.update((value.len() as u64).to_be_bytes());
    hasher.update(value);
}

fn fingerprint_string(hasher: &mut Sha256, value: &str) {
    fingerprint_bytes(hasher, value.as_bytes());
}

fn fingerprint_u32(hasher: &mut Sha256, value: u32) {
    hasher.update(value.to_be_bytes());
}

fn fingerprint_i32(hasher: &mut Sha256, value: i32) {
    hasher.update(value.to_be_bytes());
}

fn fingerprint_bool(hasher: &mut Sha256, value: bool) {
    hasher.update([u8::from(value)]);
}

fn fingerprint_len(hasher: &mut Sha256, value: usize) {
    hasher.update((value as u64).to_be_bytes());
}

fn fingerprint_optional_string(hasher: &mut Sha256, value: Option<&String>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_string(hasher, value);
        }
        None => hasher.update([0]),
    }
}

fn fingerprint_optional_u32(hasher: &mut Sha256, value: Option<u32>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_u32(hasher, value);
        }
        None => hasher.update([0]),
    }
}

fn fingerprint_rect(hasher: &mut Sha256, value: &NativeGeometryRect) {
    fingerprint_i32(hasher, value.column);
    fingerprint_i32(hasher, value.row);
    fingerprint_u32(hasher, value.width);
    fingerprint_u32(hasher, value.height);
}

fn fingerprint_optional_rect(hasher: &mut Sha256, value: Option<&NativeGeometryRect>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_rect(hasher, value);
        }
        None => hasher.update([0]),
    }
}

fn fingerprint_target(hasher: &mut Sha256, value: &NativeGeometryTarget) {
    fingerprint_string(hasher, &value.node);
    fingerprint_string(hasher, &value.generation);
    fingerprint_string(hasher, &value.native_node);
}

fn fingerprint_optional_target(hasher: &mut Sha256, value: Option<&NativeGeometryTarget>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_target(hasher, value);
        }
        None => hasher.update([0]),
    }
}

fn fingerprint_mask(hasher: &mut Sha256, value: &NativeGeometryMask) {
    fingerprint_rect(hasher, &value.bounds);
    fingerprint_u32(hasher, value.depth);
    fingerprint_string(hasher, &value.shape_generation);
    fingerprint_bytes(hasher, &value.data);
}

fn fingerprint_optional_mask(hasher: &mut Sha256, value: Option<&NativeGeometryMask>) {
    match value {
        Some(value) => {
            hasher.update([1]);
            fingerprint_mask(hasher, value);
        }
        None => hasher.update([0]),
    }
}

fn fingerprint_geometry(
    hasher: &mut Sha256,
    value: &sytui_native_session::NativeInteractionGeometry,
) {
    fingerprint_string(hasher, &value.geometry_hash);
    fingerprint_string(hasher, &value.witness.transaction);
    fingerprint_string(hasher, &value.witness.session_generation);
    fingerprint_string(hasher, &value.witness.scene_revision);
    fingerprint_string(hasher, &value.witness.root_epoch);
    fingerprint_u32(hasher, value.witness.columns);
    fingerprint_u32(hasher, value.witness.rows);
    fingerprint_len(hasher, value.active_conditions.len());
    for condition in &value.active_conditions {
        fingerprint_string(hasher, condition);
    }
    fingerprint_len(hasher, value.placements.len());
    for placement in &value.placements {
        fingerprint_string(hasher, &placement.node);
        fingerprint_string(hasher, &placement.generation);
        fingerprint_optional_string(hasher, placement.owner.as_ref());
        fingerprint_string(hasher, &placement.native_node);
        fingerprint_optional_string(hasher, placement.native_owner.as_ref());
        fingerprint_rect(hasher, &placement.rect);
        fingerprint_rect(hasher, &placement.content_rect);
        fingerprint_optional_rect(hasher, placement.clipped_rect.as_ref());
        fingerprint_u32(hasher, placement.scroll_extent.width);
        fingerprint_u32(hasher, placement.scroll_extent.height);
        fingerprint_u32(hasher, placement.scroll_offset.columns);
        fingerprint_u32(hasher, placement.scroll_offset.rows);
        fingerprint_bool(hasher, placement.visible);
        fingerprint_bool(hasher, placement.is_overlay);
        fingerprint_i32(hasher, placement.z_index);
        fingerprint_u32(hasher, placement.source_order);
        fingerprint_bool(hasher, placement.backdrop);
        fingerprint_optional_target(hasher, placement.modal_scope.as_ref());
    }
    fingerprint_len(hasher, value.hit_regions.len());
    for region in &value.hit_regions {
        fingerprint_target(hasher, &region.target);
        fingerprint_target(hasher, &region.owner);
        fingerprint_rect(hasher, &region.rect);
        fingerprint_optional_rect(hasher, region.clip_rect.as_ref());
        fingerprint_optional_rect(hasher, region.owner_span.as_ref());
        fingerprint_u32(hasher, region.scroll_offset.columns);
        fingerprint_u32(hasher, region.scroll_offset.rows);
        fingerprint_bool(hasher, region.visible);
        fingerprint_u32(hasher, region.paint_order);
        fingerprint_bool(hasher, region.backdrop);
        fingerprint_optional_target(hasher, region.modal_scope.as_ref());
        fingerprint_string(hasher, &region.pointer_events);
        fingerprint_bool(hasher, region.disabled);
        fingerprint_optional_mask(hasher, region.rounded_mask.as_ref());
    }
}

fn fingerprint_frame(hasher: &mut Sha256, value: &NativeFrameSnapshot) {
    fingerprint_string(hasher, &value.frame_hash);
    fingerprint_string(hasher, &value.unicode_profile);
    fingerprint_u32(hasher, value.columns);
    fingerprint_u32(hasher, value.rows);
    fingerprint_len(hasher, value.spans.len());
    for span in &value.spans {
        fingerprint_string(hasher, &span.id);
        fingerprint_u32(hasher, span.row);
        fingerprint_u32(hasher, span.column);
        fingerprint_u32(hasher, span.width);
        fingerprint_string(hasher, &span.text);
        fingerprint_string(hasher, &span.style_id);
        fingerprint_optional_u32(hasher, span.source_start);
        fingerprint_optional_u32(hasher, span.source_end);
        fingerprint_optional_string(hasher, span.source_node.as_ref());
        fingerprint_bool(hasher, span.selectable);
        fingerprint_bool(hasher, span.selected);
        fingerprint_bool(hasher, span.renderer_selected);
    }
    fingerprint_len(hasher, value.cells.len());
    for cell in &value.cells {
        fingerprint_string(hasher, &cell.kind);
        fingerprint_optional_string(hasher, cell.span_id.as_ref());
        fingerprint_optional_u32(hasher, cell.head_offset);
        fingerprint_string(hasher, &cell.style_id);
        fingerprint_bool(hasher, cell.selectable);
        fingerprint_bool(hasher, cell.selected);
        fingerprint_bool(hasher, cell.renderer_selected);
    }
    match value.cursor.as_ref() {
        Some(cursor) => {
            hasher.update([1]);
            fingerprint_u32(hasher, cursor.column);
            fingerprint_u32(hasher, cursor.row);
            fingerprint_bool(hasher, cursor.visible);
            fingerprint_string(hasher, &cursor.shape);
        }
        None => hasher.update([0]),
    }
}

fn applied_witness(value: &NativeAppliedCommit) -> ReadinessAppliedWitness {
    let mut hasher = Sha256::new();
    fingerprint_string(&mut hasher, &value.transaction);
    fingerprint_string(&mut hasher, &value.session_generation);
    fingerprint_string(&mut hasher, &value.scene_revision);
    fingerprint_string(&mut hasher, &value.root_epoch);
    fingerprint_u32(&mut hasher, value.columns);
    fingerprint_u32(&mut hasher, value.rows);
    fingerprint_string(&mut hasher, &value.frame);
    fingerprint_geometry(&mut hasher, &value.geometry);
    fingerprint_frame(&mut hasher, &value.native_frame);
    fingerprint_len(&mut hasher, value.ansi_spans.len());
    for span in &value.ansi_spans {
        fingerprint_u32(&mut hasher, span.row);
        fingerprint_u32(&mut hasher, span.column);
        fingerprint_u32(&mut hasher, span.width);
        fingerprint_u32(&mut hasher, span.start);
        fingerprint_u32(&mut hasher, span.end);
    }
    ReadinessAppliedWitness { fingerprint: hasher.finalize().into() }
}

fn event_witness(event: &NativeEvent) -> ReadinessEventWitness {
    ReadinessEventWitness {
        kind: event.kind.clone(),
        transaction: event.transaction.clone(),
        node_count: event.node_count,
        applied: event.applied.as_ref().map(applied_witness),
    }
}

fn event_witnesses(events: &[NativeEvent]) -> Vec<ReadinessEventWitness> {
    events.iter().map(event_witness).collect()
}

fn readiness_output_witness(value: NativeOutputChunkData) -> ReadinessOutputWitness {
    ReadinessOutputWitness {
        bytes: value.bytes,
        transaction: value.transaction,
        frame: value.frame,
        root_epoch: value.root_epoch,
        offset: value.offset,
        total: value.total,
    }
}

fn validate_readiness_event_mapping(
    probe: &ReadinessProbe,
    events: &[NativeEvent],
) -> Result<(), RequestError> {
    let mut previous_index = None;
    for event in events {
        let Some(index) =
            probe.receipts.iter().position(|receipt| receipt.transaction == event.transaction)
        else {
            return Err(RequestError::state(
                "readiness acknowledgement found an event without a receipt",
            ));
        };
        if previous_index.is_some_and(|previous| index <= previous) {
            return Err(RequestError::state(
                "readiness acknowledgement event order is stale or duplicated",
            ));
        }
        previous_index = Some(index);
    }
    Ok(())
}

fn validate_readiness_output_plan(
    probe: &ReadinessProbe,
    records: &[ReadinessOutputWitness],
    pending_output: usize,
) -> Result<(), RequestError> {
    if records.len() > MAX_READINESS_RECEIPTS {
        return Err(RequestError::state(
            "readiness acknowledgement output record count exceeds its bound",
        ));
    }
    let total = records.iter().try_fold(0_usize, |used, record| {
        if record.bytes.is_empty() || record.offset > record.total {
            return Err(RequestError::state("readiness output provenance is invalid"));
        }
        let remaining = usize::try_from(record.total - record.offset)
            .map_err(|_| RequestError::internal("readiness output size exceeds usize"))?;
        if record.bytes.len() != remaining {
            return Err(RequestError::state("readiness output provenance is truncated"));
        }
        used.checked_add(record.bytes.len())
            .ok_or_else(|| RequestError::state("readiness output resident size overflowed"))
    })?;
    if total != pending_output {
        return Err(RequestError::state(
            "readiness output preview does not cover the pending queue",
        ));
    }
    let mut previous_index = None;
    for record in records {
        let Some(index) =
            probe.receipts.iter().position(|receipt| receipt.transaction == record.transaction)
        else {
            return Err(RequestError::state(
                "readiness acknowledgement found output without a receipt",
            ));
        };
        if previous_index.is_some_and(|previous| index <= previous) {
            return Err(RequestError::state("readiness output provenance is stale or duplicated"));
        }
        previous_index = Some(index);
    }
    Ok(())
}

fn validate_readiness_ack_evidence(
    probe: &ReadinessProbe,
    count: usize,
) -> Result<(), RequestError> {
    for receipt in &probe.receipts[..count] {
        if receipt.first_ready_edge_micros.is_none()
            || receipt.worker_ready_publication_micros.is_none()
            || receipt.worker_completion.is_none()
            || receipt.drain_event_count != 1
            || receipt.drain_decode_count != 1
        {
            return Err(RequestError::state(
                "readiness acknowledgement range does not have exact event evidence",
            ));
        }
    }
    Ok(())
}

fn event_witnesses_match(events: &[NativeEvent], witnesses: &[ReadinessEventWitness]) -> bool {
    if events.len() != witnesses.len() {
        return false;
    }
    for (event, witness) in events.iter().zip(witnesses) {
        if event_witness(event) != *witness {
            return false;
        }
    }
    true
}

fn readiness_receipt_structural_json(receipt: &Value) -> Value {
    json!([
        receipt["transaction"],
        receipt["drainBatchCount"],
        receipt["drainEventCount"],
        receipt["drainDecodeCount"],
        readiness_worker_phase_structural_json(&receipt["workerPhases"]),
    ])
}

fn readiness_worker_phase_structural_json(value: &Value) -> Value {
    let Some(object) = value.as_object() else { return Value::Null };
    json!([
        object.get("acceptedMutationMicros"),
        object.get("styleLayoutMicros"),
        object.get("compositionDamageOutputMicros"),
        object.get("queuePublicationMicros"),
        object.get("readySignalingMicros"),
        object.get("totalMicros"),
        object.get("dominantSubphase"),
        object.get("dominantMicros"),
    ])
}

fn readiness_receipt_counters(receipts: &[ReadinessProbeReceipt]) -> Value {
    let mut readiness_read_count = 0_u64;
    let mut first_ready_edge_count = 0_u64;
    let mut worker_ready_publication_count = 0_u64;
    let mut drain_batch_count = 0_u64;
    let mut drain_event_count = 0_u64;
    let mut drain_decode_count = 0_u64;
    for receipt in receipts {
        readiness_read_count = readiness_read_count.saturating_add(receipt.readiness_read_count);
        first_ready_edge_count = first_ready_edge_count
            .saturating_add(u64::from(receipt.first_ready_edge_micros.is_some()));
        worker_ready_publication_count = worker_ready_publication_count
            .saturating_add(u64::from(receipt.worker_ready_publication_micros.is_some()));
        drain_batch_count = drain_batch_count.saturating_add(receipt.drain_batch_count);
        drain_event_count = drain_event_count.saturating_add(receipt.drain_event_count);
        drain_decode_count = drain_decode_count.saturating_add(receipt.drain_decode_count);
    }
    json!({
        "readinessReadCount": readiness_read_count,
        "firstReadyEdgeCount": first_ready_edge_count,
        "workerReadyPublicationCount": worker_ready_publication_count,
        "drainBatchCount": drain_batch_count,
        "drainEventCount": drain_event_count,
        "drainDecodeCount": drain_decode_count,
    })
}

fn feed_ack_json(ack: &sytui_native_session::InputFeedAck) -> Value {
    json!({ "count": ack.count, "admissionId": ack.admission_id })
}

fn observation_json(value: &NativeTerminalObservation) -> Value {
    json!({ "route": value.route, "columns": value.columns, "rows": value.rows, "colorDepth": value.color_depth, "inputIsTerminal": value.input_is_terminal, "outputIsTerminal": value.output_is_terminal, "headless": value.headless })
}
fn admission_json(value: &NativeInputAdmission) -> Value {
    json!({ "sequence": value.sequence, "admissionId": value.admission_id, "transaction": value.transaction, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch })
}
fn output_chunk_json(value: &NativeOutputChunkData) -> Result<Value, RequestError> {
    let encoded = base64_encoded_len(value.bytes.len())?;
    if encoded > MAX_RESPONSE_BYTES.saturating_sub(512) {
        return Err(RequestError::state("output response exceeds its byte limit"));
    }
    Ok(
        json!({ "bytes": encode_base64(&value.bytes), "transaction": value.transaction, "frame": value.frame, "rootEpoch": value.root_epoch, "offset": value.offset, "total": value.total }),
    )
}

fn same_output_chunk(left: &NativeOutputChunkData, right: &NativeOutputChunkData) -> bool {
    left.bytes == right.bytes
        && left.transaction == right.transaction
        && left.frame == right.frame
        && left.root_epoch == right.root_epoch
        && left.offset == right.offset
        && left.total == right.total
}

fn input_drain_json(value: &InputDrain) -> Result<(Value, Vec<Value>, Vec<Value>), RequestError> {
    let encoded = base64_encoded_len(value.bytes.len())?;
    let mut used = encoded
        .checked_add(1_024)
        .ok_or_else(|| RequestError::state("input response size overflowed"))?;
    if used > MAX_RESPONSE_BYTES {
        return Err(RequestError::state("input response exceeds its byte limit"));
    }
    let mut admissions = Vec::with_capacity(value.admissions.len());
    for admission in &value.admissions {
        push_bounded_value(&mut admissions, admission_json(admission), &mut used)?;
    }
    let mut events = Vec::with_capacity(value.events.len());
    for event in &value.events {
        push_bounded_value(&mut events, input_event_json(event), &mut used)?;
    }
    let result = json!({
        "bytes": encode_base64(&value.bytes),
        "admissions": &admissions,
        "events": &events,
    });
    serialized_len_capped(&result, MAX_RESPONSE_BYTES.saturating_sub(256), "input response")?;
    Ok((result, admissions, events))
}

fn same_input_drain(left: &InputDrain, right: &InputDrain) -> bool {
    left.bytes == right.bytes
        && left.admissions.len() == right.admissions.len()
        && left.events.len() == right.events.len()
        && left.admissions.iter().zip(&right.admissions).all(|(left, right)| {
            left.sequence == right.sequence
                && left.admission_id == right.admission_id
                && left.transaction == right.transaction
                && left.scene_revision == right.scene_revision
                && left.root_epoch == right.root_epoch
        })
        && left.events.iter().zip(&right.events).all(|(left, right)| {
            left.sequence == right.sequence
                && left.route_generation == right.route_generation
                && left.kind == right.kind
        })
}

fn drain_input_into_capture(
    server: &mut Server,
    maximum: u32,
    response_id: &str,
) -> Result<Value, RequestError> {
    let preview = server
        .session_ref()?
        .preview_input_events_with_provenance_handle(maximum)
        .map_err(map_binding)?;
    let (result, admissions, events) = input_drain_json(&preview)?;
    preflight_response(response_id, &result)?;
    let charge = capture_values_resident_bytes(&admissions)?
        .checked_add(capture_values_resident_bytes(&events)?)
        .ok_or_else(|| RequestError::state("capture resident size overflowed"))?;
    preflight_capture_update(server, &[], &admissions, &events, &[])?;
    let count = u32::try_from(preview.events.len())
        .map_err(|_| RequestError::internal("input preview count exceeds uint32"))?;
    let drain = server
        .session_ref()?
        .drain_input_events_with_provenance_handle(count)
        .map_err(map_binding)?;
    if !same_input_drain(&preview, &drain) {
        return Err(RequestError::internal(
            "input queue changed between preview and destructive drain",
        ));
    }
    server.captured.reserve(charge)?;
    server.captured.input_admissions.extend(admissions);
    server.captured.input_events.extend(events);
    Ok(result)
}

fn event_json(value: &NativeEvent) -> Result<Value, RequestError> {
    Ok(
        json!({ "kind": value.kind, "transaction": value.transaction, "nodeCount": value.node_count, "applied": value.applied.as_ref().map(applied_json).transpose()? }),
    )
}

fn compact_event_json(value: &NativeEvent) -> Result<Value, RequestError> {
    Ok(json!({
        "kind": value.kind,
        "transaction": value.transaction,
        "nodeCount": value.node_count,
        "applied": value
            .applied
            .as_ref()
            .map(compact_applied_json)
            .transpose()?,
    }))
}

fn event_values(events: &[NativeEvent]) -> Result<Vec<Value>, RequestError> {
    let mut values = Vec::with_capacity(events.len());
    let mut used = 2_usize;
    for event in events {
        push_bounded_value(&mut values, event_json(event)?, &mut used)?;
    }
    Ok(values)
}

fn drain_events_into_capture(
    server: &mut Server,
    maximum: u32,
    response_id: &str,
) -> Result<Value, RequestError> {
    let preview = server.session_ref()?.preview_events_handle(maximum).map_err(map_binding)?;
    let values = event_values(&preview)?;
    let result = Value::Array(values.clone());
    preflight_response(response_id, &result)?;
    let charge = capture_values_resident_bytes(&values)?;
    preflight_capture_update(server, &values, &[], &[], &[])?;
    let preview_witnesses = event_witnesses(&preview);
    let count = u32::try_from(preview.len())
        .map_err(|_| RequestError::internal("event preview count exceeds uint32"))?;
    let publication_micros =
        ReadinessProbe::publication_timestamps(server.session_ref()?, &preview)?;
    let worker_completions = ReadinessProbe::completion_receipts(server.session_ref()?, &preview)?;
    let events = server.session_ref()?.drain_events_handle(count).map_err(map_binding)?;
    if !event_witnesses_match(&events, &preview_witnesses) {
        return Err(RequestError::internal(
            "event queue changed between preview and destructive drain",
        ));
    }
    server.readiness_probe.record_drain(
        &events,
        values.len(),
        &publication_micros,
        &worker_completions,
    );
    for event in &events {
        if let Some(applied) = event.applied.as_ref() {
            sync_retained_targets(server, applied);
        }
    }
    server.captured.reserve(charge)?;
    server.captured.commits.extend(values.iter().cloned());
    Ok(result)
}

fn push_bounded_value(
    values: &mut Vec<Value>,
    value: Value,
    used: &mut usize,
) -> Result<(), RequestError> {
    let separator = usize::from(!values.is_empty());
    let remaining =
        MAX_RESPONSE_BYTES.saturating_sub(256).saturating_sub(*used).saturating_sub(separator);
    let serialized = serialized_len_capped(&value, remaining, "response")?;
    *used = used
        .checked_add(separator)
        .and_then(|bytes| bytes.checked_add(serialized))
        .ok_or_else(|| RequestError::state("response size overflowed"))?;
    values.push(value);
    Ok(())
}

fn applied_json(value: &NativeAppliedCommit) -> Result<Value, RequestError> {
    enforce_frame_bounds(&value.native_frame)?;
    enforce_geometry_bounds(&value.geometry)?;
    enforce_applied_response_budget(value)?;
    Ok(
        json!({ "transaction": value.transaction, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "columns": value.columns, "rows": value.rows, "frame": value.frame, "geometry": geometry_json(&value.geometry), "nativeFrame": frame_json(&value.native_frame), "ansiSpans": value.ansi_spans.iter().map(|span| json!({ "row": span.row, "column": span.column, "width": span.width, "start": span.start, "end": span.end })).collect::<Vec<_>>() }),
    )
}

fn compact_applied_json(value: &NativeAppliedCommit) -> Result<Value, RequestError> {
    let cells_scanned = value.geometry.placements.iter().try_fold(0_u64, |total, placement| {
        let area = u64::from(placement.rect.width)
            .checked_mul(u64::from(placement.rect.height))
            .ok_or_else(|| RequestError::state("native geometry area overflowed"))?;
        total
            .checked_add(area)
            .ok_or_else(|| RequestError::state("native geometry area overflowed"))
    })?;
    let visible_placements =
        value.geometry.placements.iter().filter(|placement| placement.visible).count();
    Ok(json!({
        "transaction": value.transaction,
        "sessionGeneration": value.session_generation,
        "sceneRevision": value.scene_revision,
        "rootEpoch": value.root_epoch,
        "columns": value.columns,
        "rows": value.rows,
        "frame": value.frame,
        "geometry": {
            "geometryHash": value.geometry.geometry_hash,
            "placementCount": value.geometry.placements.len(),
            "hitRegionCount": value.geometry.hit_regions.len(),
            "visiblePlacementCount": visible_placements,
            "cellsScanned": cells_scanned,
        },
        "nativeFrameHash": value.native_frame.frame_hash,
    }))
}

fn geometry_json(value: &sytui_native_session::NativeInteractionGeometry) -> Value {
    json!({ "geometryHash": value.geometry_hash, "witness": { "transaction": value.witness.transaction, "sessionGeneration": value.witness.session_generation, "sceneRevision": value.witness.scene_revision, "rootEpoch": value.witness.root_epoch, "columns": value.witness.columns, "rows": value.witness.rows }, "activeConditions": value.active_conditions, "placements": value.placements.iter().map(placement_json).collect::<Vec<_>>(), "hitRegions": value.hit_regions.iter().map(hit_region_json).collect::<Vec<_>>() })
}

fn placement_json(value: &sytui_native_session::NativeGeometryPlacement) -> Value {
    json!({ "node": value.node, "generation": value.generation, "owner": value.owner, "nativeNode": value.native_node, "nativeOwner": value.native_owner, "rect": rect_json(&value.rect), "contentRect": rect_json(&value.content_rect), "clippedRect": value.clipped_rect.as_ref().map(rect_json), "scrollExtent": { "width": value.scroll_extent.width, "height": value.scroll_extent.height }, "scrollOffset": { "columns": value.scroll_offset.columns, "rows": value.scroll_offset.rows }, "visible": value.visible, "isOverlay": value.is_overlay, "zIndex": value.z_index, "sourceOrder": value.source_order, "backdrop": value.backdrop, "modalScope": value.modal_scope.as_ref().map(target_json) })
}

fn hit_region_json(value: &sytui_native_session::NativeGeometryHitRegion) -> Value {
    json!({ "target": target_json(&value.target), "owner": target_json(&value.owner), "rect": rect_json(&value.rect), "clipRect": value.clip_rect.as_ref().map(rect_json), "ownerSpan": value.owner_span.as_ref().map(rect_json), "scrollOffset": { "columns": value.scroll_offset.columns, "rows": value.scroll_offset.rows }, "visible": value.visible, "paintOrder": value.paint_order, "backdrop": value.backdrop, "modalScope": value.modal_scope.as_ref().map(target_json), "pointerEvents": value.pointer_events, "disabled": value.disabled, "roundedMask": value.rounded_mask.as_ref().map(mask_json) })
}
fn mask_json(value: &NativeGeometryMask) -> Value {
    json!({ "bounds": rect_json(&value.bounds), "depth": value.depth, "shapeGeneration": value.shape_generation, "data": encode_base64(&value.data) })
}
fn target_json(value: &NativeGeometryTarget) -> Value {
    json!({ "node": value.node, "generation": value.generation, "nativeNode": value.native_node })
}
fn rect_json(value: &NativeGeometryRect) -> Value {
    json!({ "column": value.column, "row": value.row, "width": value.width, "height": value.height })
}
fn hit_receipt_json(value: &sytui_native_session::NativeHitTestReceipt) -> Value {
    json!({ "sequence": value.sequence, "admissionId": value.admission_id, "transaction": value.transaction, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "pointerId": value.pointer_id, "target": { "session": value.target.session, "node": value.target.node, "generation": value.target.generation }, "owner": { "session": value.owner.session, "node": value.owner.node, "generation": value.owner.generation }, "column": value.column, "row": value.row, "visibleRect": rect_json(&value.visible_rect), "layer": value.layer, "paintOrder": value.paint_order, "captured": value.captured })
}

fn authority_json(value: &NativeAuthoritySnapshot) -> Value {
    json!({ "scene": { "rootId": value.scene.root_id, "nodes": value.scene.nodes.iter().map(|node| json!({ "id": node.id, "kind": node.kind, "children": node.children, "text": node.text })).collect::<Vec<_>>() }, "style": { "classes": value.style.classes }, "focus": { "focusedNodeId": value.focus.focused_node_id, "order": value.focus.order, "scope": value.focus.scope }, "semanticSnapshot": semantic_json(&value.semantic_snapshot), "input": value.input.as_ref().map(input_observation_json), "events": value.events.iter().map(event_observation_json).collect::<Vec<_>>() })
}

fn semantic_json(value: &sytui_native_session::NativeSemanticSnapshot) -> Value {
    json!({ "specContractId": value.spec_contract_id, "specRevision": value.spec_revision, "sessionGeneration": value.session_generation, "revision": value.revision, "focusedNodeId": value.focused_node_id, "nodes": value.nodes.iter().map(|node| json!({ "actions": node.actions, "bounds": node.bounds.as_ref().map(rect_json), "description": node.description, "id": node.id, "name": node.name, "parentId": node.parent_id, "redacted": node.redacted, "relationships": node.relationships, "role": node.role, "state": { "checked": node.state.checked, "disabled": node.state.disabled, "expanded": node.state.expanded, "selected": node.state.selected }, "textRange": node.text_range.as_ref().map(|range| json!({ "start": range.start, "end": range.end })), "value": node.value })).collect::<Vec<_>>(), "textualProjection": value.textual_projection.iter().map(|item| json!({ "nodeId": item.node_id, "order": item.order, "text": item.text })).collect::<Vec<_>>(), "liveUpdates": value.live_updates.iter().map(|item| json!({ "nodeId": item.node_id, "politeness": item.politeness, "text": item.text })).collect::<Vec<_>>(), "fullResync": value.full_resync })
}

fn input_observation_json(value: &NativeInputObservation) -> Value {
    json!({ "callbackToken": value.callback_token, "commandId": value.command_id, "key": value.key, "modifiers": value.modifiers, "outcome": value.outcome, "registration": value.registration, "route": value.route, "sequence": value.sequence, "targetId": value.target_id, "targetGeneration": value.target_generation, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "routeGeneration": value.route_generation })
}
fn event_observation_json(value: &sytui_native_session::NativeEventObservation) -> Value {
    json!({ "callbackToken": value.callback_token, "kind": value.kind, "key": value.key, "modifiers": value.modifiers, "sequence": value.sequence, "targetId": value.target_id, "actionId": value.action_id, "commandId": value.command_id, "inputRoute": value.input_route, "outcome": value.outcome, "registration": value.registration, "targetGeneration": value.target_generation, "sessionGeneration": value.session_generation, "sceneRevision": value.scene_revision, "rootEpoch": value.root_epoch, "routeGeneration": value.route_generation })
}

fn input_event_json(value: &NativeInputEvent) -> Value {
    json!({ "sequence": value.sequence, "routeGeneration": value.route_generation, "kind": value.kind, "target": value.target.as_ref().map(|target| json!({ "session": target.session, "node": target.node, "generation": target.generation })), "hitTestPresent": value.hit_test_present, "hitTest": value.hit_test.as_ref().map(hit_receipt_json), "pointerId": value.pointer_id, "key": value.key, "modifiers": value.modifiers, "eventType": value.event_type, "shiftedKey": value.shifted_key, "baseLayoutKey": value.base_layout_key, "text": value.text, "action": value.action, "button": value.button, "column": value.column, "row": value.row, "delta": value.delta, "deltaColumn": value.delta_column, "focused": value.focused, "replyKind": value.reply_kind, "command": value.command, "payload": value.payload, "controlKind": value.control_kind, "recognized": value.recognized, "columns": value.columns, "rows": value.rows, "signal": value.signal, "composition": value.composition, "preedit": value.preedit, "compositionCursor": value.composition_cursor, "errorCode": value.error_code, "errorClass": value.error_class, "terminalOutcome": value.terminal_outcome, "retryability": value.retryability, "expected": value.expected, "received": value.received, "remedy": value.remedy })
}

fn frame_json(value: &NativeFrameSnapshot) -> Value {
    json!({ "frameHash": value.frame_hash, "unicodeProfile": value.unicode_profile, "columns": value.columns, "rows": value.rows, "spans": value.spans.iter().map(|span| json!({ "id": span.id, "row": span.row, "column": span.column, "width": span.width, "text": span.text, "styleId": span.style_id, "sourceStart": span.source_start, "sourceEnd": span.source_end, "sourceNode": span.source_node, "selectable": span.selectable, "selected": span.selected, "rendererSelected": span.renderer_selected })).collect::<Vec<_>>(), "cells": value.cells.iter().map(|cell| json!({ "kind": cell.kind, "spanId": cell.span_id, "headOffset": cell.head_offset, "styleId": cell.style_id, "selectable": cell.selectable, "selected": cell.selected, "rendererSelected": cell.renderer_selected })).collect::<Vec<_>>(), "cursor": value.cursor.as_ref().map(|cursor| json!({ "column": cursor.column, "row": cursor.row, "visible": cursor.visible, "shape": cursor.shape })) })
}

fn enforce_frame_bounds(value: &NativeFrameSnapshot) -> Result<(), RequestError> {
    if value.columns == 0
        || value.rows == 0
        || value.columns > MAX_FRAME_DIMENSION
        || value.rows > MAX_FRAME_DIMENSION
    {
        return Err(RequestError::invalid("native frame dimensions exceed their bound"));
    }
    let cells = usize::try_from(value.columns)
        .ok()
        .and_then(|columns| {
            usize::try_from(value.rows).ok().and_then(|rows| columns.checked_mul(rows))
        })
        .ok_or_else(|| RequestError::invalid("native frame cell count overflowed"))?;
    if cells > MAX_FRAME_CELLS || value.cells.len() != cells {
        return Err(RequestError::invalid("native frame cell count is invalid"));
    }
    if value.spans.len() > MAX_FRAME_CELLS {
        return Err(RequestError::invalid("native frame span count exceeds its bound"));
    }
    let text_bytes = value
        .spans
        .iter()
        .try_fold(0_usize, |total, span| total.checked_add(span.text.len()))
        .ok_or_else(|| RequestError::invalid("native frame text size overflowed"))?;
    if text_bytes > MAX_FRAME_TEXT_BYTES {
        return Err(RequestError::invalid("native frame text exceeds its bound"));
    }
    Ok(())
}

fn enforce_geometry_bounds(
    value: &sytui_native_session::NativeInteractionGeometry,
) -> Result<(), RequestError> {
    if value.hit_regions.len() > MAX_MASKS {
        return Err(RequestError::invalid("native hit region count exceeds its bound"));
    }
    for region in &value.hit_regions {
        if let Some(mask) = region.rounded_mask.as_ref() {
            if mask.data.len() > MAX_MASK_BYTES || mask.depth > MAX_MASK_DEPTH {
                return Err(RequestError::invalid("native hit mask exceeds its bound"));
            }
        }
    }
    Ok(())
}

fn enforce_applied_response_budget(value: &NativeAppliedCommit) -> Result<(), RequestError> {
    let text_bytes = value
        .native_frame
        .spans
        .iter()
        .try_fold(0usize, |total, span| total.checked_add(span.text.len()))
        .ok_or_else(|| RequestError::state("native evidence size overflowed"))?;
    let estimated = text_bytes
        .checked_add(value.native_frame.cells.len().saturating_mul(96))
        .and_then(|size| size.checked_add(value.native_frame.spans.len().saturating_mul(192)))
        .and_then(|size| size.checked_add(value.geometry.placements.len().saturating_mul(320)))
        .and_then(|size| size.checked_add(value.geometry.hit_regions.len().saturating_mul(320)))
        .and_then(|size| size.checked_add(value.ansi_spans.len().saturating_mul(64)))
        .ok_or_else(|| RequestError::state("native evidence size overflowed"))?;
    if estimated > MAX_RESPONSE_BYTES {
        return Err(RequestError::state("native evidence exceeds response limit"));
    }
    Ok(())
}

fn parse_context(value: &Value) -> Result<NativeCommitContext, RequestError> {
    let Value::Object(object) = value else {
        return Err(RequestError::invalid("commit context must be an object"));
    };
    let columns = u32_field(object, "columns")?;
    let rows = u32_field(object, "rows")?;
    check_dimensions(columns, rows)?;
    Ok(NativeCommitContext {
        session_generation: string_field(object, "sessionGeneration")
            .or_else(|| string_field(object, "session_generation"))
            .unwrap_or("1")
            .to_owned(),
        scene_revision: string_field(object, "sceneRevision")
            .or_else(|| string_field(object, "scene_revision"))
            .unwrap_or("0")
            .to_owned(),
        root_epoch: string_field(object, "rootEpoch")
            .or_else(|| string_field(object, "root_epoch"))
            .unwrap_or("0")
            .to_owned(),
        columns,
        rows,
        frame: optional_string(object, "frame")?,
        target_bindings: parse_target_bindings(
            object.get("targetBindings").or_else(|| object.get("target_bindings")),
        )?,
        overlays: None,
        color_depth: optional_string_alias(object, "colorDepth", "color_depth")?,
        no_color: optional_bool_alias(object, "noColor", "no_color")?,
        profile: None,
        unicode_profile: optional_string_alias(object, "unicodeProfile", "unicode_profile")?,
        capability_snapshot: None,
        style_states: None,
        selection: None,
        reduced_motion: None,
        modes: None,
        full_frame: optional_bool_alias(object, "fullFrame", "full_frame")?,
        recovery_of_transaction: optional_string_alias(
            object,
            "recoveryOfTransaction",
            "recovery_of_transaction",
        )?,
    })
}

fn parse_target_bindings(
    value: Option<&Value>,
) -> Result<Option<Vec<NativeTargetBinding>>, RequestError> {
    let Some(value) = value else { return Ok(None) };
    let Value::Array(values) = value else {
        return Err(RequestError::invalid("targetBindings must be an array"));
    };
    if values.len() > MAX_MASKS {
        return Err(RequestError::invalid("targetBindings exceed their count limit"));
    }
    values
        .iter()
        .map(|value| {
            let Value::Object(binding) = value else {
                return Err(RequestError::invalid("target binding must be an object"));
            };
            Ok(NativeTargetBinding {
                public_node: required_string_alias(binding, "publicNode", "public_node")?,
                native_node: required_string_alias(binding, "nativeNode", "native_node")?,
                generation: required_string(binding, "generation")?,
            })
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

fn parse_target(value: &Value) -> Result<NativeGeometryTarget, RequestError> {
    let Value::Object(object) = value else {
        return Err(RequestError::invalid("target must be an object"));
    };
    for key in ["session", "sessionId", "session_id"] {
        if let Some(value) = object.get(key) {
            if value.as_str() != Some("1") {
                return Err(RequestError::invalid("target belongs to another session"));
            }
        }
    }
    Ok(NativeGeometryTarget {
        node: required_string(object, "node")?,
        generation: required_string(object, "generation")?,
        native_node: required_string_alias(object, "nativeNode", "native_node")?,
    })
}

fn parse_hit_test_mask(object: &Map<String, Value>) -> Result<NativeHitTestMask, RequestError> {
    let bounds =
        object.get("bounds").ok_or_else(|| RequestError::invalid("mask bounds are missing"))?;
    let Value::Object(bounds) = bounds else {
        return Err(RequestError::invalid("mask bounds must be an object"));
    };
    let mask = NativeGeometryMask {
        bounds: NativeGeometryRect {
            column: i32::try_from(
                bounds
                    .get("column")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| RequestError::invalid("mask column is invalid"))?,
            )
            .map_err(|_| RequestError::invalid("mask column is out of range"))?,
            row: i32::try_from(
                bounds
                    .get("row")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| RequestError::invalid("mask row is invalid"))?,
            )
            .map_err(|_| RequestError::invalid("mask row is out of range"))?,
            width: u32_field(bounds, "width")?,
            height: u32_field(bounds, "height")?,
        },
        depth: u32_field(object, "depth")?,
        shape_generation: required_string(object, "shapeGeneration")?,
        data: decode_bytes(
            object.get("data").ok_or_else(|| RequestError::invalid("mask data is missing"))?,
            MAX_MASK_BYTES,
        )?,
    };
    let region = parse_target(
        object
            .get("region")
            .or_else(|| object.get("placement"))
            .ok_or_else(|| RequestError::invalid("mask region is missing"))?,
    )?;
    let target = parse_target(
        object.get("target").ok_or_else(|| RequestError::invalid("mask target is missing"))?,
    )?;
    Ok(NativeHitTestMask {
        transaction: required_string(object, "transaction")?,
        session_generation: required_string(object, "sessionGeneration")?,
        scene_revision: required_string(object, "sceneRevision")?,
        root_epoch: required_string(object, "rootEpoch")?,
        columns: u32_field(object, "columns")?,
        rows: u32_field(object, "rows")?,
        geometry_hash: required_string(object, "geometryHash")?,
        region,
        target,
        mask,
    })
}

fn parse_hit_test_capture_request(
    object: &Map<String, Value>,
) -> Result<NativeHitTestCaptureRequest, RequestError> {
    Ok(NativeHitTestCaptureRequest {
        pointer_id: required_pointer_id(object)?,
        transaction: required_string(object, "transaction")?,
        session_generation: required_string(object, "sessionGeneration")?,
        scene_revision: required_string(object, "sceneRevision")?,
        root_epoch: required_string(object, "rootEpoch")?,
        columns: u32_field(object, "columns")?,
        rows: u32_field(object, "rows")?,
        geometry_hash: required_string(object, "geometryHash")?,
        placement: parse_target(
            object
                .get("placement")
                .ok_or_else(|| RequestError::invalid("pointer capture placement is missing"))?,
        )?,
        target: parse_target(
            object
                .get("target")
                .ok_or_else(|| RequestError::invalid("pointer capture target is missing"))?,
        )?,
    })
}

fn parse_hit_test_release_request(
    object: &Map<String, Value>,
) -> Result<NativeHitTestReleaseRequest, RequestError> {
    Ok(NativeHitTestReleaseRequest {
        pointer_id: required_pointer_id(object)?,
        transaction: required_string(object, "transaction")?,
        session_generation: required_string(object, "sessionGeneration")?,
        scene_revision: required_string(object, "sceneRevision")?,
        root_epoch: required_string(object, "rootEpoch")?,
        columns: u32_field(object, "columns")?,
        rows: u32_field(object, "rows")?,
        geometry_hash: required_string(object, "geometryHash")?,
        placement: parse_target(
            object
                .get("placement")
                .ok_or_else(|| RequestError::invalid("pointer release placement is missing"))?,
        )?,
        target: parse_target(
            object
                .get("target")
                .ok_or_else(|| RequestError::invalid("pointer release target is missing"))?,
        )?,
    })
}

fn required_pointer_id(object: &Map<String, Value>) -> Result<String, RequestError> {
    let value = required_string(object, "pointerId")?;
    if value == "0" || value.parse::<u64>().is_err() || value.starts_with('0') {
        return Err(RequestError::invalid("pointerId must be a canonical non-zero uint64"));
    }
    Ok(value)
}

fn decode_bytes(value: &Value, maximum: usize) -> Result<Vec<u8>, RequestError> {
    let bytes = match value {
        Value::String(value) => {
            if value.len() > base64_encoded_len(maximum)? {
                return Err(RequestError::invalid("byte payload exceeds its bound"));
            }
            decode_base64(value)?
        }
        Value::Array(values) => {
            if values.len() > maximum {
                return Err(RequestError::invalid("byte payload exceeds its bound"));
            }
            values
                .iter()
                .map(|value| {
                    value.as_u64().and_then(|value| u8::try_from(value).ok()).ok_or_else(|| {
                        RequestError::invalid("byte array contains a non-byte value")
                    })
                })
                .collect::<Result<Vec<_>, _>>()?
        }
        _ => return Err(RequestError::invalid("bytes must be base64 text or an array of bytes")),
    };
    if bytes.len() > maximum {
        return Err(RequestError::invalid("byte payload exceeds its bound"));
    }
    Ok(bytes)
}

fn decode_base64(value: &str) -> Result<Vec<u8>, RequestError> {
    if value.len() > MAX_REQUEST_BYTES {
        return Err(RequestError::invalid("base64 payload exceeds its bound"));
    }
    let bytes = value.as_bytes();
    if bytes.len() % 4 != 0 {
        return Err(RequestError::invalid("base64 payload has invalid padding"));
    }
    let mut result = Vec::with_capacity(bytes.len() / 4 * 3);
    let mut index = 0;
    while index < bytes.len() {
        let a = base64_value(bytes[index])?;
        let b = base64_value(bytes[index + 1])?;
        let third_padding = bytes[index + 2] == b'=';
        let fourth_padding = bytes[index + 3] == b'=';
        if third_padding && !fourth_padding {
            return Err(RequestError::invalid("base64 payload has invalid padding"));
        }
        if (third_padding || fourth_padding) && index + 4 != bytes.len() {
            return Err(RequestError::invalid("base64 padding is only permitted at the end"));
        }
        let c = if third_padding { 0 } else { base64_value(bytes[index + 2])? };
        let d = if fourth_padding { 0 } else { base64_value(bytes[index + 3])? };
        if third_padding && b & 0x0f != 0 {
            return Err(RequestError::invalid("base64 payload has non-zero unused bits"));
        }
        if fourth_padding && !third_padding && c & 0x03 != 0 {
            return Err(RequestError::invalid("base64 payload has non-zero unused bits"));
        }
        result.push((a << 2) | (b >> 4));
        if !third_padding {
            result.push((b << 4) | (c >> 2));
        }
        if !fourth_padding {
            result.push((c << 6) | d);
        }
        index += 4;
    }
    Ok(result)
}

fn base64_value(value: u8) -> Result<u8, RequestError> {
    match value {
        b'A'..=b'Z' => Ok(value - b'A'),
        b'a'..=b'z' => Ok(value - b'a' + 26),
        b'0'..=b'9' => Ok(value - b'0' + 52),
        b'+' => Ok(62),
        b'/' => Ok(63),
        _ => Err(RequestError::invalid("base64 payload contains an invalid character")),
    }
}

fn encode_base64(value: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let capacity = value.len().div_ceil(3).saturating_mul(4);
    let mut output = String::with_capacity(capacity);
    for chunk in value.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied();
        let third = chunk.get(2).copied();
        output.push(char::from(TABLE[usize::from(first >> 2)]));
        output.push(char::from(
            TABLE[usize::from(((first & 0x03) << 4) | (second.unwrap_or(0) >> 4))],
        ));
        output.push(second.map_or('=', |second| {
            char::from(TABLE[usize::from(((second & 0x0f) << 2) | (third.unwrap_or(0) >> 6))])
        }));
        output.push(third.map_or('=', |third| char::from(TABLE[usize::from(third & 0x3f)])));
    }
    output
}

fn base64_encoded_len(length: usize) -> Result<usize, RequestError> {
    length
        .checked_add(2)
        .map(|value| value / 3)
        .and_then(|value| value.checked_mul(4))
        .ok_or_else(|| RequestError::state("base64 output size overflowed"))
}

fn sha256(value: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(value);
    hex(&digest.finalize())
}
fn hex(bytes: &[u8]) -> String {
    const TABLE: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        output.push(char::from(TABLE[usize::from(byte >> 4)]));
        output.push(char::from(TABLE[usize::from(byte & 0x0f)]));
    }
    output
}

struct CappedWriter<W> {
    inner: W,
    written: usize,
    maximum: usize,
}

impl<W> CappedWriter<W> {
    const fn new(inner: W, maximum: usize) -> Self {
        Self { inner, written: 0, maximum }
    }

    fn into_inner(self) -> W {
        self.inner
    }
}

impl<W: Write> Write for CappedWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let next = self.written.checked_add(bytes.len()).ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "JSON byte count overflowed")
        })?;
        if next > self.maximum {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "JSON exceeds its byte limit"));
        }
        self.inner.write_all(bytes)?;
        self.written = next;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

fn serialized_len_capped(
    value: &impl Serialize,
    maximum: usize,
    label: &str,
) -> Result<usize, RequestError> {
    let mut writer = CappedWriter::new(io::sink(), maximum);
    serde_json::to_writer(&mut writer, value)
        .map_err(|_| RequestError::state(format!("{label} exceeds its byte limit")))?;
    Ok(writer.written)
}

fn serialize_json_capped(
    value: &impl Serialize,
    maximum: usize,
    label: &str,
) -> Result<Vec<u8>, RequestError> {
    let mut writer = CappedWriter::new(Vec::new(), maximum);
    serde_json::to_writer(&mut writer, value)
        .map_err(|_| RequestError::state(format!("{label} exceeds its byte limit")))?;
    Ok(writer.into_inner())
}

fn write_json<W: Write>(writer: &mut W, value: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, value).map_err(io::Error::other)?;
    writer.write_all(b"\n")?;
    writer.flush()
}

fn required_string(object: &Map<String, Value>, name: &str) -> Result<String, RequestError> {
    string_field(object, name)
        .map(str::to_owned)
        .ok_or_else(|| RequestError::invalid(format!("{name} must be a string")))
}
fn required_string_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<String, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| RequestError::invalid(format!("{primary} must be a string")))
}
fn take_string(
    object: &mut Map<String, Value>,
    names: &[&str],
    label: &str,
    maximum: usize,
    allow_empty: bool,
) -> Result<String, RequestError> {
    let value = take_alias(object, names, label)?
        .and_then(|value| value.as_str().map(str::to_owned))
        .ok_or_else(|| RequestError::invalid(format!("{label} must be a string")))?;
    if (!allow_empty && value.is_empty())
        || value.len() > maximum
        || value.chars().any(char::is_control)
    {
        return Err(RequestError::invalid(format!("{label} is outside its bound")));
    }
    Ok(value)
}
fn string_field<'a>(object: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    object.get(name).and_then(Value::as_str)
}
fn optional_string(
    object: &Map<String, Value>,
    name: &str,
) -> Result<Option<String>, RequestError> {
    object
        .get(name)
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| RequestError::invalid(format!("{name} must be a string")))
                .and_then(|value| {
                    if value.len() > 65_536 || value.chars().any(char::is_control) {
                        Err(RequestError::invalid(format!("{name} is outside its bound")))
                    } else {
                        Ok(value)
                    }
                })
        })
        .transpose()
}
fn optional_string_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<Option<String>, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .map(|value| {
            value
                .as_str()
                .map(str::to_owned)
                .ok_or_else(|| RequestError::invalid(format!("{primary} must be a string")))
        })
        .transpose()
}
fn optional_bool_alias(
    object: &Map<String, Value>,
    primary: &str,
    alias: &str,
) -> Result<Option<bool>, RequestError> {
    object
        .get(primary)
        .or_else(|| object.get(alias))
        .map(|value| {
            value
                .as_bool()
                .ok_or_else(|| RequestError::invalid(format!("{primary} must be a boolean")))
        })
        .transpose()
}
fn u32_field(object: &Map<String, Value>, name: &str) -> Result<u32, RequestError> {
    object
        .get(name)
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .ok_or_else(|| RequestError::invalid(format!("{name} must be a uint32")))
}
fn u32_field_or(
    object: &Map<String, Value>,
    name: &str,
    fallback: u32,
) -> Result<u32, RequestError> {
    object.get(name).map_or(Ok(fallback), |value| {
        value
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
            .ok_or_else(|| RequestError::invalid(format!("{name} must be a uint32")))
    })
}
fn drain_limit(value: Option<&Value>) -> Result<u32, RequestError> {
    let value = value.map_or(Ok(MAX_DRAIN), |value| {
        value
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
            .ok_or_else(|| RequestError::invalid("drain maximum must be a uint32"))
    })?;
    if value > MAX_DRAIN {
        return Err(RequestError::invalid("drain maximum exceeds its bound"));
    }
    Ok(value)
}
fn check_dimensions(columns: u32, rows: u32) -> Result<(), RequestError> {
    if columns == 0 || rows == 0 || columns > MAX_FRAME_DIMENSION || rows > MAX_FRAME_DIMENSION {
        return Err(RequestError::invalid("frame dimensions exceed their bound"));
    }
    let cells = usize::try_from(columns)
        .ok()
        .and_then(|columns| usize::try_from(rows).ok().and_then(|rows| columns.checked_mul(rows)))
        .ok_or_else(|| RequestError::invalid("frame dimensions overflow"))?;
    if cells > MAX_FRAME_CELLS {
        return Err(RequestError::invalid("frame cell count exceeds its bound"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_native_session::{
        NativeAnsiSpan, NativeFrameCell, NativeGeometryHitRegion, NativeGeometryPlacement,
        NativeGeometryScroll, NativeGeometrySize, NativeGeometryTarget, NativeGeometryWitness,
    };
    use sytui_protocol::{
        BoundedText, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
        PropertyValue, SessionId, TransactionId,
    };

    fn request(id: &str, op: &str, digest: &str) -> Vec<u8> {
        format!(
            "{{\"requestId\":\"{id}\",\"op\":\"{op}\",\"protocol\":\"{HELPER_PROTOCOL_NAME}\",\"protocolRevision\":{{\"major\":{HELPER_PROTOCOL_MAJOR},\"minor\":{HELPER_PROTOCOL_MINOR}}},\"buildDigest\":\"{digest}\"}}",
        )
        .into_bytes()
    }

    fn pending_server() -> Server {
        pending_server_with_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") }],
            )
            .expect("batch")
            .encode()
            .expect("encoded batch"),
        )
    }

    fn pending_server_with_batch(batch: &[u8]) -> Server {
        let identity = BuildIdentity::load().expect("test executable identity");
        let mut server = Server::new(identity);
        server.session_generation = 1;
        server.session = Some(NativeSession::new_headless_handle());
        server.session_ref().expect("session").commit_handle(batch).expect("commit");
        for _ in 0..100_000 {
            if server
                .session_ref()
                .expect("session")
                .pending_ready_events_handle()
                .expect("ready count")
                > 0
            {
                return server;
            }
            std::thread::yield_now();
        }
        panic!("commit did not complete")
    }

    fn interactive_server() -> Server {
        let session = SessionId::new(1).expect("session");
        let generation = NodeGeneration::new(1).expect("generation");
        let handle = |node| HostHandle::new(session, NodeId::new(node).expect("node"), generation);
        pending_server_with_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::SetStyle {
                        handle: handle(1),
                        name: BoundedText::try_from_str("width", MAX_TEXT_BYTES).expect("width"),
                        value: PropertyValue::Text(
                            BoundedText::try_from_str("cells:8", MAX_TEXT_BYTES)
                                .expect("width value"),
                        ),
                    },
                    Mutation::CreateText {
                        handle: handle(2),
                        parent: handle(1),
                        text: BoundedText::try_from_str("ready", MAX_TEXT_BYTES).expect("text"),
                    },
                    Mutation::Append { parent: handle(1), child: handle(2) },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch")
            .encode()
            .expect("encoded batch"),
        )
    }

    #[test]
    fn startup_advertises_bounded_revision_and_digest() {
        let identity = BuildIdentity::load().expect("test executable identity");
        let value = startup(&identity);
        assert_eq!(value["kind"], "ready");
        assert_eq!(value["protocol"], HELPER_PROTOCOL_NAME);
        assert_eq!(value["buildDigest"].as_str().map(str::len), Some(64));
    }

    #[test]
    fn readiness_probe_preflights_bounded_receipt_residency() {
        let server = pending_server();
        let mut probe = ReadinessProbe::default();
        assert!(probe.preflight_admit().is_ok());
        probe.enable(server.session_ref().expect("session")).expect("enable readiness probe");
        for index in 0..MAX_READINESS_RECEIPTS {
            probe.preflight_admit().expect("bounded receipt admission");
            probe.admit(&index.to_string(), 0, 0);
        }
        assert!(probe.preflight_admit().is_err());
        assert_eq!(probe.receipts.len(), MAX_READINESS_RECEIPTS);
        assert!(probe.resident_bytes <= MAX_READINESS_RESIDENT_BYTES);
    }

    #[test]
    fn readiness_ack_rejects_a_range_above_the_bounded_page() {
        let server = pending_server();
        let mut probe = ReadinessProbe::default();
        probe.enable(server.session_ref().expect("session")).expect("enable readiness probe");
        for index in 0..=MAX_DRAIN {
            probe.admit(&index.to_string(), 0, 0);
        }
        let cursor = MAX_DRAIN as usize + 1;
        let identity = ReadinessAckIdentity {
            cursor,
            page_hash: readiness_prefix_hash(&probe, cursor).expect("page hash"),
            stream_hash: readiness_receipt_hash(
                &probe.receipts.iter().map(readiness_receipt_json).collect::<Vec<_>>(),
            )
            .expect("stream hash"),
        };
        assert!(validate_readiness_ack(&probe, &identity).is_err());
    }

    #[test]
    fn malformed_and_duplicate_requests_fail_closed() {
        let identity = BuildIdentity::load().expect("test executable identity");
        let digest = identity.build_digest.clone();
        let mut server = Server::new(identity);
        let malformed = handle_line(&mut server, br"{");
        assert_eq!(malformed["ok"], false);
        let first = handle_line(&mut server, &request("1", "create", &digest));
        assert_eq!(first["ok"], true);
        let duplicate = handle_line(&mut server, &request("1", "create", &digest));
        assert_eq!(duplicate["ok"], false);
        assert_eq!(duplicate["error"]["code"], "SYTUI_NATIVE_TEST_INVALID_INPUT");
    }

    #[test]
    fn base64_round_trips_without_unbounded_decode() {
        let values = [b"".as_slice(), b"a", b"ab", b"abc", b"native test\0"];
        for value in values {
            assert_eq!(decode_base64(&encode_base64(value)).expect("bounded base64"), value);
        }
        assert!(decode_base64("AB==").is_err());
        assert!(decode_base64("AAB=").is_err());
        assert!(decode_base64("AA=A").is_err());
    }

    #[test]
    fn capture_resident_budget_is_cumulative_and_atomic() {
        let value = Value::String("x".repeat(1_024));
        let charge = value_resident_bytes(&value).expect("resident charge");
        let mut capture = CapturedState::default();
        while capture.ensure_capacity(charge).is_ok() {
            capture.reserve(charge).expect("charge fits");
            capture.commits.push(value.clone());
        }
        let before = capture.resident_bytes;
        let count = capture.commits.len();
        assert!(capture.reserve(charge).is_err());
        assert_eq!(capture.resident_bytes, before);
        assert_eq!(capture.commits.len(), count);
        assert!(capture.resident_bytes <= MAX_CAPTURE_BYTES);
    }

    #[test]
    fn serialization_stops_at_the_configured_limit() {
        let value = "x".repeat(1_024);
        assert!(serialize_json_capped(&value, 1_000, "test JSON").is_err());
        assert_eq!(
            serialize_json_capped(&value, 1_026, "test JSON").expect("quoted JSON").len(),
            1_026
        );
    }

    #[test]
    fn response_preflight_counts_escaped_request_id_bytes() {
        let plain_id = "a".repeat(MAX_REQUEST_ID_BYTES);
        let escaped_id = "\\".repeat(MAX_REQUEST_ID_BYTES);
        let empty = Value::String(String::new());
        let plain_overhead = serialized_len_capped(
            &SuccessResponse { request_id: &plain_id, ok: true, result: &empty },
            MAX_RESPONSE_BYTES,
            "response",
        )
        .expect("plain response overhead");
        let payload = Value::String("x".repeat(MAX_RESPONSE_BYTES - plain_overhead));

        preflight_response(&plain_id, &payload).expect("plain ID fits exactly");
        assert!(preflight_response(&escaped_id, &payload).is_err());
    }

    #[test]
    fn event_budget_rejection_does_not_consume_the_native_queue() {
        let mut server = pending_server();
        server.captured.resident_bytes = MAX_CAPTURE_BYTES;
        assert!(drain_events_into_capture(&mut server, 1, "events").is_err());
        assert_eq!(
            server
                .session_ref()
                .expect("session")
                .pending_ready_events_handle()
                .expect("ready count"),
            1
        );
    }

    #[test]
    fn input_budget_rejection_does_not_consume_the_native_queue() {
        let mut server = pending_server();
        server.session_ref().expect("session").drain_events_handle(1).expect("event drain");
        server.session_ref().expect("session").feed_input_handle(b"a").expect("input");
        for _ in 0..100_000 {
            if server
                .session_ref()
                .expect("session")
                .pending_ready_input_events_handle()
                .expect("ready input")
                > 0
            {
                break;
            }
            std::thread::yield_now();
        }
        server.captured.resident_bytes = MAX_CAPTURE_BYTES;
        assert!(drain_input_into_capture(&mut server, 1, "input").is_err());
        assert_eq!(
            server
                .session_ref()
                .expect("session")
                .pending_ready_input_events_handle()
                .expect("ready input"),
            1
        );
    }

    #[test]
    fn output_budget_rejection_does_not_consume_the_native_queue() {
        let mut server = interactive_server();
        let pending =
            server.session_ref().expect("session").pending_output_handle().expect("pending output");
        assert!(pending > 0);
        server.captured.resident_bytes = MAX_CAPTURE_BYTES;
        let request = Request {
            id: String::from("output"),
            op: String::from("output.drain"),
            value: Map::from_iter([
                (String::from("sessionId"), Value::String(String::from("1"))),
                (String::from("sessionGeneration"), Value::String(String::from("1"))),
                (String::from("maximum"), Value::from(MAX_DRAIN)),
            ]),
        };
        assert!(output(&mut server, &request).is_err());
        assert_eq!(
            server.session_ref().expect("session").pending_output_handle().expect("pending output"),
            pending
        );
    }

    #[test]
    fn combined_capture_preflight_preserves_all_state_at_the_budget_edge() {
        let mut server = interactive_server();
        let pending_events = server
            .session_ref()
            .expect("session")
            .pending_ready_events_handle()
            .expect("pending events");
        let pending_output =
            server.session_ref().expect("session").pending_output_handle().expect("pending output");
        assert!(pending_events > 0);
        assert!(pending_output > 0);
        server.captured.resident_bytes = MAX_CAPTURE_BYTES;
        server.captured.commits.push(json!({ "sentinel": true }));
        server.retained_targets.insert(TargetKey {
            node: String::from("sentinel"),
            generation: String::from("1"),
            native_node: String::from("1"),
        });
        let retained = server.retained_targets.clone();
        let captured_commits = server.captured.commits.clone();
        let captured_events = server.captured.input_events.clone();
        let captured_admissions = server.captured.input_admissions.clone();
        let captured_output = server.captured.output.clone();
        let captured_bytes = server.captured.resident_bytes;

        assert!(flush(&mut server, "capture").is_err());
        assert_eq!(
            server
                .session_ref()
                .expect("session")
                .pending_ready_events_handle()
                .expect("pending events"),
            pending_events
        );
        assert_eq!(
            server.session_ref().expect("session").pending_output_handle().expect("pending output"),
            pending_output
        );
        assert_eq!(server.captured.commits, captured_commits);
        assert_eq!(server.captured.input_events, captured_events);
        assert_eq!(server.captured.input_admissions, captured_admissions);
        assert_eq!(server.captured.output, captured_output);
        assert_eq!(server.captured.resident_bytes, captured_bytes);
        assert_eq!(server.retained_targets, retained);
    }

    fn applied_identity(geometry_hash: &str) -> NativeAppliedCommit {
        NativeAppliedCommit {
            transaction: String::from("1"),
            session_generation: String::from("1"),
            scene_revision: String::from("1"),
            root_epoch: String::from("1"),
            columns: 1,
            rows: 1,
            frame: String::from("frame"),
            geometry: sytui_native_session::NativeInteractionGeometry {
                geometry_hash: geometry_hash.to_owned(),
                witness: NativeGeometryWitness {
                    transaction: String::from("1"),
                    session_generation: String::from("1"),
                    scene_revision: String::from("1"),
                    root_epoch: String::from("1"),
                    columns: 1,
                    rows: 1,
                },
                active_conditions: Vec::new(),
                placements: Vec::new(),
                hit_regions: Vec::new(),
            },
            native_frame: NativeFrameSnapshot {
                frame_hash: String::from("native-frame"),
                unicode_profile: String::from("profile"),
                columns: 1,
                rows: 1,
                spans: Vec::new(),
                cells: vec![NativeFrameCell {
                    kind: String::from("empty"),
                    span_id: None,
                    head_offset: None,
                    style_id: String::from("default"),
                    selectable: false,
                    selected: false,
                    renderer_selected: false,
                }],
                cursor: None,
            },
            ansi_spans: Vec::new(),
        }
    }

    fn witness_target(node: &str) -> NativeGeometryTarget {
        NativeGeometryTarget {
            node: node.to_owned(),
            generation: String::from("1"),
            native_node: node.to_owned(),
        }
    }

    fn witness_placement() -> NativeGeometryPlacement {
        let rect = NativeGeometryRect { column: 0, row: 0, width: 1, height: 1 };
        NativeGeometryPlacement {
            node: String::from("1"),
            generation: String::from("1"),
            owner: None,
            native_node: String::from("1"),
            native_owner: None,
            rect: rect.clone(),
            content_rect: rect,
            clipped_rect: None,
            scroll_extent: NativeGeometrySize { width: 1, height: 1 },
            scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
            visible: true,
            is_overlay: false,
            z_index: 0,
            source_order: 0,
            backdrop: false,
            modal_scope: None,
        }
    }

    fn witness_hit_region() -> NativeGeometryHitRegion {
        let target = witness_target("1");
        NativeGeometryHitRegion {
            target: target.clone(),
            owner: target,
            rect: NativeGeometryRect { column: 0, row: 0, width: 1, height: 1 },
            clip_rect: None,
            owner_span: None,
            scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
            visible: true,
            paint_order: 0,
            backdrop: false,
            modal_scope: None,
            pointer_events: String::from("auto"),
            disabled: false,
            rounded_mask: None,
        }
    }

    #[test]
    fn event_compare_rejects_same_headers_with_different_applied_identity() {
        let left = NativeEvent {
            kind: String::from("commit"),
            transaction: String::from("1"),
            node_count: 1,
            applied: Some(applied_identity("left")),
        };
        let right = NativeEvent {
            kind: String::from("commit"),
            transaction: String::from("1"),
            node_count: 1,
            applied: Some(applied_identity("right")),
        };
        let expected = event_witnesses(&[left]);
        assert!(!event_witnesses_match(&[right], &expected));
    }

    #[test]
    fn applied_fingerprint_rejects_equal_hashes_with_changed_bound_observables() {
        let baseline = applied_identity("same");
        for variant in [
            {
                let mut value = baseline.clone();
                value.geometry.placements.push(witness_placement());
                value
            },
            {
                let mut value = baseline.clone();
                value.geometry.hit_regions.push(witness_hit_region());
                value
            },
            {
                let mut value = baseline.clone();
                value.ansi_spans.push(NativeAnsiSpan {
                    row: 0,
                    column: 0,
                    width: 1,
                    start: 0,
                    end: 1,
                });
                value
            },
        ] {
            let expected = event_witnesses(&[NativeEvent {
                kind: String::from("commit"),
                transaction: String::from("1"),
                node_count: 1,
                applied: Some(baseline.clone()),
            }]);
            let actual = [NativeEvent {
                kind: String::from("commit"),
                transaction: String::from("1"),
                node_count: 1,
                applied: Some(variant),
            }];
            assert!(!event_witnesses_match(&actual, &expected));
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn atomic_path_replacement_identity_is_rejected() {
        let source = std::env::current_exe().expect("test executable path");
        let replacement = std::env::temp_dir()
            .join(format!("sytui-native-test-{}-atomic-replacement", std::process::id()));
        std::fs::copy(source, &replacement).expect("byte-identical replacement");
        let replacement_file = File::open(&replacement).expect("replacement handle");
        let rejected = validate_macos_loaded_executable(&replacement_file).is_err();
        std::fs::remove_file(replacement).expect("replacement cleanup");
        assert!(rejected);
    }
}
