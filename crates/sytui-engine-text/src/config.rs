//! The only module of this crate that reads the process environment.
#![expect(
    clippy::disallowed_methods,
    reason = "Test data locations are chosen by the developer or CI environment running the tests."
)]

use std::ffi::OsString;

/// `SYTUI_TEST_UNICODE_CACHE`: where the Unicode conformance corpus is cached.
pub(crate) fn unicode_cache_directory() -> Option<OsString> {
    std::env::var_os("SYTUI_TEST_UNICODE_CACHE")
}
