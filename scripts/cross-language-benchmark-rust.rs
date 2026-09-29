use std::error::Error;
use std::fs;
use std::io::{self, ErrorKind};
use std::time::Instant;

use sytui_native_session::{BindingError, NativeSession};

struct OutputChunk {
    transaction: String,
    offset: u32,
    total: u32,
    frame: String,
    root_epoch: String,
    bytes_hex: String,
}

struct CommitEvidence {
    accepted: bool,
    receipt_transaction: String,
    queued: u32,
    woke: bool,
    event_kind: String,
    event_transaction: String,
    node_count: u32,
    frame_transaction: String,
    session_generation: String,
    scene_revision: String,
    root_epoch: String,
    columns: u32,
    rows: u32,
    frame: String,
    native_frame_hash: String,
    unicode_profile: String,
    chunks: Vec<OutputChunk>,
    output_hex: String,
}

struct Sample {
    transaction: u64,
    elapsed_ns: u128,
    submit_ns: u128,
    wait_ns: u128,
    event_drain_ns: u128,
    output_drain_ns: u128,
    wire_bytes: usize,
    wire_hex: String,
    evidence: CommitEvidence,
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args().skip(1);
    let mode =
        args.next().ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "mode is required"))?;
    let input = args
        .next()
        .ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "batch file is required"))?;
    if mode != "--cold" && mode != "--warm" {
        return Err(io::Error::new(ErrorKind::InvalidInput, "mode must be --cold or --warm").into());
    }

    let native = NativeSession::new_headless_handle();
    let mut samples = Vec::new();
    let mut operations = Vec::new();
    for line in fs::read_to_string(input)?.lines() {
        let fields: Vec<_> = line.split('\t').collect();
        if fields.len() != 3 {
            return Err(
                io::Error::new(ErrorKind::InvalidData, "invalid benchmark batch row").into()
            );
        }
        let stage = fields[0];
        if mode == "--cold" && stage != "initial" && stage != "canonical" {
            continue;
        }
        let transaction = fields[1].parse::<u64>()?;
        let bytes = decode_hex(fields[2])?;
        let wire_hex = encode_hex(&bytes);
        let measured = if mode == "--cold" { stage == "canonical" } else { stage == "sample" };
        let completion = apply(&native, transaction, &bytes)?;
        if measured {
            samples.push(Sample {
                transaction,
                elapsed_ns: completion.elapsed_ns,
                submit_ns: completion.submit_ns,
                wait_ns: completion.wait_ns,
                event_drain_ns: completion.event_drain_ns,
                output_drain_ns: completion.output_drain_ns,
                wire_bytes: bytes.len(),
                wire_hex: wire_hex.clone(),
                evidence: completion.evidence,
            });
        }
        operations.push(format!(
            "{{\"stage\":\"{stage}\",\"transaction\":\"{transaction}\",\"wireBytes\":{},\"wireHex\":\"{wire_hex}\"}}",
            bytes.len()
        ));
    }
    check(native.dispose_handle())?;
    print_samples(samples, operations);
    Ok(())
}

struct Completion {
    elapsed_ns: u128,
    submit_ns: u128,
    wait_ns: u128,
    event_drain_ns: u128,
    output_drain_ns: u128,
    evidence: CommitEvidence,
}

fn apply(native: &NativeSession, transaction: u64, bytes: &[u8]) -> Result<Completion, io::Error> {
    let started = Instant::now();
    let submit_start = Instant::now();
    let receipt = check(native.commit_handle(bytes))?;
    let submit_ns = submit_start.elapsed().as_nanos();
    if !receipt.accepted || receipt.transaction != transaction.to_string() {
        return Err(io::Error::other("Rust NativeSession commit receipt mismatch"));
    }

    let wait_start = Instant::now();
    if !check(native.wait_for_commit_handle(&transaction.to_string()))? {
        return Err(io::Error::other("Rust NativeSession commit did not complete"));
    }
    let wait_ns = wait_start.elapsed().as_nanos();

    let event_drain_start = Instant::now();
    let mut events = check(native.drain_events_handle(1))?;
    let event_drain_ns = event_drain_start.elapsed().as_nanos();
    if events.len() != 1 || events[0].transaction != transaction.to_string() {
        return Err(io::Error::other("Rust NativeSession commit event mismatch"));
    }
    let event = events.pop().ok_or_else(|| io::Error::other("Rust commit event disappeared"))?;
    if event.kind != "commit" {
        return Err(io::Error::other("Rust NativeSession returned a non-commit event"));
    }
    let applied = event
        .applied
        .as_ref()
        .ok_or_else(|| io::Error::other("Rust NativeSession applied-frame witness is missing"))?;
    if applied.transaction != transaction.to_string() {
        return Err(io::Error::other("Rust NativeSession applied-frame transaction mismatch"));
    }

    let output_drain_start = Instant::now();
    let mut chunks = Vec::new();
    let mut output_hex = String::new();
    while let Some(chunk) = check(native.drain_output_with_provenance_handle(u32::MAX))? {
        if chunk.transaction != transaction.to_string() || chunk.frame != applied.frame {
            return Err(io::Error::other("Rust NativeSession output provenance mismatch"));
        }
        let chunk_hex = encode_hex(&chunk.bytes);
        output_hex.push_str(&chunk_hex);
        chunks.push(OutputChunk {
            transaction: chunk.transaction,
            offset: chunk.offset,
            total: chunk.total,
            frame: chunk.frame,
            root_epoch: chunk.root_epoch,
            bytes_hex: chunk_hex,
        });
    }
    let output_drain_ns = output_drain_start.elapsed().as_nanos();
    let evidence = CommitEvidence {
        accepted: receipt.accepted,
        receipt_transaction: receipt.transaction,
        queued: receipt.queued,
        woke: receipt.woke,
        event_kind: event.kind,
        event_transaction: event.transaction,
        node_count: event.node_count,
        frame_transaction: applied.transaction.clone(),
        session_generation: applied.session_generation.clone(),
        scene_revision: applied.scene_revision.clone(),
        root_epoch: applied.root_epoch.clone(),
        columns: applied.columns,
        rows: applied.rows,
        frame: applied.frame.clone(),
        native_frame_hash: applied.native_frame.frame_hash.clone(),
        unicode_profile: applied.native_frame.unicode_profile.clone(),
        chunks,
        output_hex,
    };
    Ok(Completion {
        elapsed_ns: started.elapsed().as_nanos(),
        submit_ns,
        wait_ns,
        event_drain_ns,
        output_drain_ns,
        evidence,
    })
}

fn check<T>(result: Result<T, BindingError>) -> Result<T, io::Error> {
    result.map_err(|error| io::Error::other(error.message().to_owned()))
}

fn decode_hex(value: &str) -> Result<Vec<u8>, io::Error> {
    if value.len() % 2 != 0 {
        return Err(io::Error::new(ErrorKind::InvalidData, "odd mutation hex length"));
    }
    (0..value.len())
        .step_by(2)
        .map(|index| {
            u8::from_str_radix(&value[index..index + 2], 16)
                .map_err(|error| io::Error::new(ErrorKind::InvalidData, error))
        })
        .collect()
}

fn encode_hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(HEX[(byte >> 4) as usize] as char);
        encoded.push(HEX[(byte & 0x0f) as usize] as char);
    }
    encoded
}

fn print_samples(samples: Vec<Sample>, operations: Vec<String>) {
    print!("{{\"schema\":\"sytui.language-overhead.worker\",\"language\":\"rust\",\"operations\":[{}],\"samples\":[", operations.join(","));
    for (index, sample) in samples.iter().enumerate() {
        if index > 0 {
            print!(",");
        }
        let evidence = &sample.evidence;
        let chunks = evidence
            .chunks
            .iter()
            .map(|chunk| {
                format!(
                    "{{\"transaction\":\"{}\",\"offset\":{},\"total\":{},\"frame\":\"{}\",\"rootEpoch\":\"{}\",\"bytesHex\":\"{}\"}}",
                    chunk.transaction,
                    chunk.offset,
                    chunk.total,
                    chunk.frame,
                    chunk.root_epoch,
                    chunk.bytes_hex
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let drain_ns = sample.event_drain_ns + sample.output_drain_ns;
        print!(
            "{{\"transaction\":\"{}\",\"elapsedNs\":{},\"submitNs\":{},\"waitNs\":{},\"drainNs\":{},\"eventDrainNs\":{},\"outputDrainNs\":{},\"wireBytes\":{},\"wireHex\":\"{}\",\"receipt\":{{\"accepted\":{},\"transaction\":\"{}\",\"queued\":{},\"woke\":{}}},\"event\":{{\"kind\":\"{}\",\"transaction\":\"{}\",\"nodeCount\":{}}},\"frame\":{{\"transaction\":\"{}\",\"sessionGeneration\":\"{}\",\"sceneRevision\":\"{}\",\"rootEpoch\":\"{}\",\"columns\":{},\"rows\":{},\"frame\":\"{}\",\"nativeFrameHash\":\"{}\",\"unicodeProfile\":\"{}\"}},\"output\":{{\"chunks\":[{}],\"transaction\":\"{}\",\"byteCount\":{},\"bytesHex\":\"{}\"}},\"error\":null}}",
            sample.transaction,
            sample.elapsed_ns,
            sample.submit_ns,
            sample.wait_ns,
            drain_ns,
            sample.event_drain_ns,
            sample.output_drain_ns,
            sample.wire_bytes,
            sample.wire_hex,
            evidence.accepted,
            evidence.receipt_transaction,
            evidence.queued,
            evidence.woke,
            evidence.event_kind,
            evidence.event_transaction,
            evidence.node_count,
            evidence.frame_transaction,
            evidence.session_generation,
            evidence.scene_revision,
            evidence.root_epoch,
            evidence.columns,
            evidence.rows,
            evidence.frame,
            evidence.native_frame_hash,
            evidence.unicode_profile,
            chunks,
            sample.transaction,
            evidence.output_hex.len() / 2,
            evidence.output_hex,
        );
    }
    println!("]}}");
}
