//! SHA-256 for the manifest digests the tests pin.

use std::fmt::Write as _;

use sha2::{Digest, Sha256};

pub(crate) fn sha256_hex(value: &[u8]) -> String {
    Sha256::digest(value).iter().fold(String::with_capacity(64), |mut output, byte| {
        write!(output, "{byte:02x}").expect("writing to a String cannot fail");
        output
    })
}
