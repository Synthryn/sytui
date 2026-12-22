use serde_json::{Map, Value, json};
use std::error::Error;
use std::io::{self, BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::time::Duration;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

pub(crate) type TestResult<T = ()> = Result<T, Box<dyn Error>>;

/// Upper bound on any one wait for the helper's worker; only a hung helper reaches it.
pub(crate) const SETTLE_ATTEMPTS: u64 = 30_000;

pub(crate) struct Helper {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    stdout: BufReader<std::process::ChildStdout>,
    pub(crate) digest: String,
    pub(crate) scope: Option<(String, String)>,
}

impl Helper {
    pub(crate) fn spawn() -> TestResult<(Self, Value)> {
        let mut child = Command::new(env!("CARGO_BIN_EXE_sytui-native-test"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| io::Error::other("missing helper stdin"))?;
        let stdout =
            child.stdout.take().ok_or_else(|| io::Error::other("missing helper stdout"))?;
        let mut stdout = BufReader::new(stdout);
        let mut handshake_line = String::new();
        stdout.read_line(&mut handshake_line)?;
        let handshake: Value = serde_json::from_str(&handshake_line)?;
        let digest = handshake["buildDigest"]
            .as_str()
            .ok_or_else(|| io::Error::other("missing build digest"))?
            .to_owned();
        Ok((Self { child, stdin, stdout, digest, scope: None }, handshake))
    }

    pub(crate) fn envelope(&self, request_id: &str, op: &str) -> Map<String, Value> {
        Map::from_iter([
            ("requestId".to_owned(), Value::String(request_id.to_owned())),
            ("op".to_owned(), Value::String(op.to_owned())),
            ("protocol".to_owned(), Value::String("sytui-native-test".to_owned())),
            ("protocolRevision".to_owned(), json!({ "major": 0, "minor": 3 })),
            ("buildDigest".to_owned(), Value::String(self.digest.clone())),
        ])
    }

    pub(crate) fn send(&mut self, request: &Value) -> TestResult<Value> {
        serde_json::to_writer(&mut self.stdin, request)?;
        self.stdin.write_all(b"\n")?;
        self.stdin.flush()?;
        let mut line = String::new();
        self.stdout.read_line(&mut line)?;
        Ok(serde_json::from_str(&line)?)
    }

    pub(crate) fn request(
        &mut self,
        request_id: &str,
        op: &str,
        payload: Value,
    ) -> TestResult<Value> {
        let Value::Object(payload) = payload else {
            return Err(io::Error::other("test payload must be an object").into());
        };
        let mut request = self.envelope(request_id, op);
        if !matches!(op, "lifecycle" | "lifecycle.create" | "create" | "open")
            && let Some((session_id, generation)) = self.scope.as_ref()
        {
            request.entry("sessionId").or_insert_with(|| Value::String(session_id.clone()));
            request.entry("sessionGeneration").or_insert_with(|| Value::String(generation.clone()));
        }
        request.extend(payload);
        let response = self.send(&Value::Object(request))?;
        if response["ok"] == true
            && matches!(op, "lifecycle" | "lifecycle.create" | "create" | "open")
        {
            let session_id = response["result"]["sessionId"]
                .as_str()
                .ok_or_else(|| io::Error::other("create response omitted sessionId"))?;
            let generation = response["result"]["sessionGeneration"]
                .as_str()
                .ok_or_else(|| io::Error::other("create response omitted sessionGeneration"))?;
            self.scope = Some((session_id.to_owned(), generation.to_owned()));
        }
        Ok(response)
    }

    pub(crate) fn flush(&mut self) -> TestResult<Value> {
        for attempt in 0..32 {
            let response = self.request(&format!("flush-{attempt}"), "capture", json!({}))?;
            if response["ok"] == true {
                return Ok(response);
            }
            if response["error"]["message"]
                != "native session did not become ready within the bounded flush budget"
            {
                return Err(
                    io::Error::other(format!("unexpected flush response: {response}")).into()
                );
            }
            std::thread::yield_now();
        }
        Err(io::Error::other("native helper did not flush within the process-test budget").into())
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the child may already have exited; cleanup is best effort"
        )]
        let _ = self.stdin.flush();
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the child may already have exited; cleanup is best effort"
        )]
        let _ = self.child.kill();
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the child may already have exited; cleanup is best effort"
        )]
        let _ = self.child.wait();
    }
}

pub(crate) fn handle(node: u64) -> TestResult<HostHandle> {
    Ok(HostHandle::new(SessionId::new(1)?, NodeId::new(node)?, NodeGeneration::new(1)?))
}

pub(crate) fn interactive_batch() -> TestResult<Vec<u8>> {
    let root = handle(1)?;
    let child = handle(2)?;
    Ok(MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetStyle {
                handle: root,
                name: BoundedText::try_from_str("width", MAX_TEXT_BYTES)?,
                value: PropertyValue::Text(BoundedText::try_from_str("cells:8", MAX_TEXT_BYTES)?),
            },
            Mutation::SetStyle {
                handle: root,
                name: BoundedText::try_from_str("height", MAX_TEXT_BYTES)?,
                value: PropertyValue::Integer(4),
            },
            Mutation::CreateText {
                handle: child,
                parent: root,
                text: BoundedText::try_from_str("ready", MAX_TEXT_BYTES)?,
            },
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1)? },
        ],
    )?
    .encode()?)
}

pub(crate) fn commit_batch(transaction: u64) -> TestResult<Vec<u8>> {
    Ok(MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(transaction)? }],
    )?
    .encode()?)
}

pub(crate) fn target(value: &Value) -> Value {
    json!({
        "node": value["node"],
        "generation": value["generation"],
        "nativeNode": value["nativeNode"],
    })
}

/// Repeat a request until `ready` accepts its response. Each attempt gets its own request ID.
pub(crate) fn poll(
    helper: &mut Helper,
    request_prefix: &str,
    op: &str,
    payload: &Value,
    ready: impl Fn(&Value) -> bool,
) -> TestResult<Value> {
    for attempt in 0..SETTLE_ATTEMPTS {
        let response =
            helper.request(&format!("{request_prefix}-{attempt}"), op, payload.clone())?;
        if ready(&response) {
            return Ok(response);
        }
        std::thread::park_timeout(Duration::from_millis(1));
    }
    Err(io::Error::other(format!("`{op}` did not settle for {request_prefix}")).into())
}

pub(crate) fn wait_for_applied(
    helper: &mut Helper,
    request_prefix: &str,
    transaction: &str,
) -> TestResult<Value> {
    let response = poll(helper, request_prefix, "evidence.frame", &json!({}), |response| {
        response["ok"] == true && response["result"]["transaction"] == transaction
    })?;
    Ok(response["result"].clone())
}
