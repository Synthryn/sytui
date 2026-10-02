use crate::BindingError;

use super::{parse_motion_generation, parse_motion_identity, parse_motion_transaction};

#[test]
fn motion_identifiers_are_canonical_decimal_values() -> Result<(), BindingError> {
    assert_eq!(parse_motion_identity("1")?, 1);
    assert_eq!(parse_motion_generation("0", "generation")?, 0);
    assert_eq!(parse_motion_transaction("1")?, 1);

    assert!(parse_motion_identity("0").is_err());
    assert!(parse_motion_transaction("0").is_err());

    for value in ["", "00", "-1", "1.0", "18446744073709551616"] {
        assert!(parse_motion_identity(value).is_err(), "identity: {value}");
        assert!(parse_motion_generation(value, "generation").is_err(), "generation: {value}");
        assert!(parse_motion_transaction(value).is_err(), "transaction: {value}");
    }
    Ok(())
}
