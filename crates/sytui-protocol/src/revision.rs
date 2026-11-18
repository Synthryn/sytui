use core::{fmt, str::FromStr};

use crate::RevisionError;

/// A major/minor revision used by the private wire boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Revision {
    major: u16,
    minor: u16,
}

/// The protocol revision currently emitted by the native boundary.
pub type ProtocolRevision = Revision;
/// The SyTUI specification revision represented by the protocol values.
pub type SpecRevision = Revision;

/// Current private protocol revision.
pub const CURRENT_PROTOCOL_REVISION: ProtocolRevision = Revision::new(0, 7);
/// Current SyTUI specification revision.
pub const CURRENT_SPEC_REVISION: SpecRevision = Revision::new(0, 15);

impl Revision {
    /// A revision from its components.
    #[must_use]
    pub const fn new(major: u16, minor: u16) -> Self {
        Self { major, minor }
    }

    /// The major component.
    #[must_use]
    pub const fn major(self) -> u16 {
        self.major
    }

    /// The minor component.
    #[must_use]
    pub const fn minor(self) -> u16 {
        self.minor
    }

    /// Whether this supported revision can consume `required`.
    #[must_use]
    pub const fn is_compatible_with(self, required: Self) -> bool {
        self.major == required.major && self.minor >= required.minor
    }

    /// Return an error when this supported revision cannot consume `required`.
    ///
    /// # Errors
    ///
    /// Returns an error when the major revision differs or the minor revision is too new.
    pub const fn require_compatible(self, required: Self) -> Result<(), RevisionError> {
        if self.is_compatible_with(required) {
            Ok(())
        } else {
            Err(RevisionError::Incompatible { supported: self, requested: required })
        }
    }
}

impl FromStr for Revision {
    type Err = RevisionError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        if value.is_empty() {
            return Err(RevisionError::Empty);
        }

        let bytes = value.as_bytes();
        let Some(separator) = bytes.iter().position(|byte| *byte == b'.') else {
            return Err(RevisionError::InvalidFormat);
        };
        if bytes[separator + 1..].contains(&b'.') {
            return Err(RevisionError::InvalidFormat);
        }

        let major = parse_component(&bytes[..separator])?;
        let minor = parse_component(&bytes[separator + 1..])?;
        Ok(Self::new(major, minor))
    }
}

impl fmt::Display for Revision {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}.{}", self.major, self.minor)
    }
}

fn parse_component(component: &[u8]) -> Result<u16, RevisionError> {
    if component.is_empty() {
        return Err(RevisionError::InvalidFormat);
    }
    if component.len() > 1 && component[0] == b'0' {
        return Err(RevisionError::LeadingZero);
    }

    let mut value = 0_u16;
    let mut index = 0;
    while index < component.len() {
        let byte = component[index];
        if !byte.is_ascii_digit() {
            return Err(RevisionError::InvalidFormat);
        }
        let digit = u16::from(byte - b'0');
        value = value
            .checked_mul(10)
            .and_then(|value| value.checked_add(digit))
            .ok_or(RevisionError::ComponentOverflow)?;
        index += 1;
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use alloc::string::ToString;

    use super::*;

    #[test]
    fn canonical_revision_round_trips() {
        let revision: Revision = "12.34".parse().expect("valid revision");

        assert_eq!(revision, Revision::new(12, 34));
        assert_eq!(revision.to_string(), "12.34");
    }

    #[test]
    fn malformed_revision_is_rejected() {
        for value in ["", "1", "1.", ".1", "1.2.3", "01.2", "1.02", "x.1"] {
            assert!(value.parse::<Revision>().is_err(), "accepted {value:?}");
        }
    }

    #[test]
    fn revision_component_overflow_is_rejected() {
        assert_eq!("65536.0".parse::<Revision>(), Err(RevisionError::ComponentOverflow));
    }
}
