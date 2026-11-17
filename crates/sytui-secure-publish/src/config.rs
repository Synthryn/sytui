//! The only module of this crate that reads the process environment.
#![expect(
    clippy::disallowed_methods,
    reason = "Test processes tell a spawned child from the parent run through one variable."
)]

use std::ffi::OsString;

pub(crate) fn test_variable(name: &str) -> Option<OsString> {
    std::env::var_os(name)
}
