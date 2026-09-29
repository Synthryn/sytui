use std::error::Error;
use std::fs;
use std::io::{self, ErrorKind};
use std::time::Instant;

use sytui_engine::{Runtime, RuntimeSessionOptions};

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
    let mut runtime = Runtime::try_new()?;
    let domain = runtime.create_domain()?;
    let session = runtime
        .create_session_with_options(domain, RuntimeSessionOptions::new(80).with_rows(24))?;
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
        if measured {
            let start = Instant::now();
            let submit_start = Instant::now();
            let receipt = runtime.submit_bytes(session, &bytes)?;
            let submit_ns = submit_start.elapsed().as_nanos();
            if !receipt.accepted || receipt.transaction.get() != transaction {
                return Err(io::Error::other("Rust commit receipt mismatch").into());
            }
            let drain_start = Instant::now();
            let events = runtime.drain_events(session, 1)?;
            let drain_ns = drain_start.elapsed().as_nanos();
            let elapsed_ns = start.elapsed().as_nanos();
            if events.len() != 1 || events[0].transaction().get() != transaction {
                return Err(io::Error::other("Rust commit event mismatch").into());
            }
            samples.push((
                transaction,
                elapsed_ns,
                submit_ns,
                drain_ns,
                bytes.len(),
                wire_hex.clone(),
            ));
        } else {
            let receipt = runtime.submit_bytes(session, &bytes)?;
            if !receipt.accepted || receipt.transaction.get() != transaction {
                return Err(io::Error::other("Rust commit receipt mismatch").into());
            }
            let events = runtime.drain_events(session, 1)?;
            if events.len() != 1 || events[0].transaction().get() != transaction {
                return Err(io::Error::other("Rust commit event mismatch").into());
            }
        }
        operations.push(format!(
            "{{\"stage\":\"{stage}\",\"transaction\":\"{transaction}\",\"wireBytes\":{},\"wireHex\":\"{wire_hex}\"}}",
            bytes.len()
        ));
    }
    print_samples(samples, operations);
    Ok(())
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

fn print_samples(samples: Vec<(u64, u128, u128, u128, usize, String)>, operations: Vec<String>) {
    print!("{{\"schema\":\"sytui.language-overhead.worker\",\"language\":\"rust\",\"operations\":[{}],\"samples\":[", operations.join(","));
    for (index, (transaction, elapsed, submit, drain, bytes, hex)) in samples.iter().enumerate() {
        if index > 0 {
            print!(",");
        }
        print!(
            "{{\"transaction\":\"{transaction}\",\"elapsedNs\":{elapsed},\"submitNs\":{submit},\"waitNs\":0,\"drainNs\":{drain},\"wireBytes\":{bytes},\"wireHex\":\"{hex}\",\"error\":null}}"
        );
    }
    println!("]}}");
}
