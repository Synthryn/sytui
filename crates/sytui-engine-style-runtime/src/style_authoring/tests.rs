use super::{AuthoringError, patch::Patch};
use sytui_protocol::decode_style_authoring;

mod admission;
mod cascade;
mod utilities;
use admission::*;
use cascade::*;

fn framed(tag: u8, count: usize, payload: &[u8]) -> Vec<u8> {
    let mut bytes = vec![tag];
    bytes.extend_from_slice(&u32::try_from(payload.len()).expect("fixture bytes").to_le_bytes());
    bytes.extend_from_slice(&u32::try_from(count).expect("fixture count").to_le_bytes());
    bytes.extend_from_slice(payload);
    bytes
}
fn text(value: &str) -> Vec<u8> {
    let mut bytes = vec![4];
    bytes.extend_from_slice(&u32::try_from(value.len()).expect("fixture text").to_le_bytes());
    bytes.extend_from_slice(value.as_bytes());
    bytes
}
fn number(value: f64) -> Vec<u8> {
    let mut bytes = vec![3];
    bytes.extend_from_slice(&value.to_le_bytes());
    bytes
}
fn record(mut values: Vec<(&str, Vec<u8>)>) -> Vec<u8> {
    values.sort_by(|left, right| left.0.encode_utf16().cmp(right.0.encode_utf16()));
    let mut payload = Vec::new();
    for (key, value) in &values {
        payload.extend_from_slice(&text(key)[1..]);
        payload.extend_from_slice(value);
    }
    framed(6, values.len(), &payload)
}
fn list(values: &[Vec<u8>]) -> Vec<u8> {
    framed(5, values.len(), &values.concat())
}
fn root_packet(kind: u8, root: Vec<u8>) -> Vec<u8> {
    let mut bytes = b"SYSA\x00\x00\x01\x00".to_vec();
    bytes.extend_from_slice(&[
        0xda, 0x41, 0xc3, 0x3d, 0x57, 0xcc, 0xf4, 0xa6, 0x11, 0xbd, 0x63, 0x7b, 0x60, 0xe1, 0x36,
        0x6b, 0xe2, 0xd9, 0x3a, 0x45, 0xf8, 0xe0, 0xc1, 0xb1, 0x5c, 0xe0, 0x30, 0xc8, 0x53, 0x43,
        0x02, 0xfa,
    ]);
    bytes.push(kind);
    bytes.extend_from_slice(&root);
    bytes
}
fn packet(patch: Vec<u8>) -> Vec<u8> {
    root_packet(1, record(vec![("style", patch)]))
}
fn admit(bytes: &[u8]) -> Result<Patch<'_>, AuthoringError> {
    let source = decode_style_authoring(bytes)?;
    super::node::Node::read(&source)?.inline.ok_or(AuthoringError::Invalid("missing fixture patch"))
}
fn stop(position: f64, color: &str) -> Vec<u8> {
    record(vec![("position", number(position)), ("color", text(color))])
}

#[path = "tests/assembly.rs"]
mod assembly;
mod rich_parity;

#[path = "tests/transition.rs"]
mod transition;
