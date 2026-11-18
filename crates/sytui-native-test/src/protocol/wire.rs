//! Line-oriented wire loop: bounded reads, startup identity and executable verification.

use super::{
    BufRead, BufReader, BuildIdentity, CURRENT_PROTOCOL_REVISION, Digest, File,
    HELPER_PROTOCOL_MAJOR, HELPER_PROTOCOL_MINOR, HELPER_PROTOCOL_NAME, MAX_BATCH_BYTES,
    MAX_CAPTURE_BYTES, MAX_EVENT_BYTES, MAX_FRAME_CELLS, MAX_FRAME_DIMENSION, MAX_MASK_BYTES,
    MAX_MASK_DEPTH, MAX_REQUEST_BYTES, MAX_REQUESTS, MAX_RESPONSE_BYTES, ProtocolError, Read,
    RequestError, Serialize, Server, Sha256, Value, Write, handle_line, io, json,
};
#[cfg(target_os = "macos")]
use super::{Command, MetadataExt};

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
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
        let _ = session.dispose_handle();
    }
    Ok(())
}

pub(crate) fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    line: &mut Vec<u8>,
) -> io::Result<usize> {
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
        };
        reader.consume(take);
        if has_newline {
            return Ok(read);
        }
    }
}

pub(crate) fn startup(identity: &BuildIdentity) -> Value {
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
    pub(crate) fn load() -> io::Result<Self> {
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
pub(crate) fn open_running_executable() -> io::Result<File> {
    File::open("/proc/self/exe")
}

#[cfg(target_os = "macos")]
pub(crate) fn open_running_executable() -> io::Result<File> {
    let file = File::open(std::env::current_exe()?)?;
    validate_macos_loaded_executable(&file)?;
    Ok(file)
}

#[cfg(target_os = "windows")]
pub(crate) fn open_running_executable() -> io::Result<File> {
    File::open(std::env::current_exe()?)
}

#[cfg(target_os = "macos")]
pub(crate) fn validate_macos_loaded_executable(file: &File) -> io::Result<()> {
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
pub(crate) fn open_running_executable() -> io::Result<File> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "exact loaded executable identity is unsupported on this platform",
    ))
}

pub(crate) fn embedded_digest<'a>(value: &'a str, label: &str) -> io::Result<&'a str> {
    if value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(value)
    } else {
        Err(io::Error::new(io::ErrorKind::InvalidData, format!("{label} is invalid")))
    }
}

pub(crate) fn trim_line(line: &[u8]) -> &[u8] {
    line.strip_suffix(b"\n")
        .unwrap_or(line)
        .strip_suffix(b"\r")
        .unwrap_or(line.strip_suffix(b"\n").unwrap_or(line))
}

pub(crate) fn sha256(value: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(value);
    hex(&digest.finalize())
}
pub(crate) fn hex(bytes: &[u8]) -> String {
    const TABLE: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        output.push(char::from(TABLE[usize::from(byte >> 4)]));
        output.push(char::from(TABLE[usize::from(byte & 0x0f)]));
    }
    output
}

pub(crate) struct CappedWriter<W> {
    inner: W,
    written: usize,
    maximum: usize,
}

impl<W> CappedWriter<W> {
    const fn new(inner: W, maximum: usize) -> Self {
        Self { inner, written: 0, maximum }
    }

    pub(crate) fn into_inner(self) -> W {
        self.inner
    }
}

impl<W: Write> Write for CappedWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let next = self.written.checked_add(buf.len()).ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "JSON byte count overflowed")
        })?;
        if next > self.maximum {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "JSON exceeds its byte limit"));
        }
        self.inner.write_all(buf)?;
        self.written = next;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn serialized_len_capped(
    value: &impl Serialize,
    maximum: usize,
    label: &str,
) -> Result<usize, RequestError> {
    let mut writer = CappedWriter::new(io::sink(), maximum);
    serde_json::to_writer(&mut writer, value)
        .map_err(|_| RequestError::state(format!("{label} exceeds its byte limit")))?;
    Ok(writer.written)
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn serialize_json_capped(
    value: &impl Serialize,
    maximum: usize,
    label: &str,
) -> Result<Vec<u8>, RequestError> {
    let mut writer = CappedWriter::new(Vec::new(), maximum);
    serde_json::to_writer(&mut writer, value)
        .map_err(|_| RequestError::state(format!("{label} exceeds its byte limit")))?;
    Ok(writer.into_inner())
}

pub(crate) fn write_json<W: Write>(writer: &mut W, value: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, value).map_err(io::Error::other)?;
    writer.write_all(b"\n")?;
    writer.flush()
}
