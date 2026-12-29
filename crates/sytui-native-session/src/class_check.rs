//! The session-free class check behind the lint plugin.
use crate::{BindingError, BindingResult, NativeStyleDiagnostic};

/// Runs the declaration checks of program packets with their conditions ignored.
///
/// # Errors
/// Returns an invalid-input error for a malformed packet.
pub fn native_validate_programs<'p>(
    packets: impl IntoIterator<Item = &'p [u8]>,
) -> BindingResult<Vec<NativeStyleDiagnostic>> {
    sytui_engine::validate_programs(packets)
        .map(|found| found.into_iter().map(NativeStyleDiagnostic::from).collect())
        .map_err(|error| BindingError::invalid_input(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_malformed_packet_is_refused() {
        let error = native_validate_programs([b"not a program".as_slice()]).expect_err("packet");

        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
    }
}
