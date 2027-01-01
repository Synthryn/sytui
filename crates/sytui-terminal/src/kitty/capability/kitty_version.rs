//! Which Kitty a terminal is.

use super::TerminalIdentity;

impl TerminalIdentity {
    /// The major and minor version a Kitty named, `None` for any other terminal.
    pub(super) fn kitty_minor_version(&self) -> Option<(u32, u32)> {
        let version = self.version()?.strip_prefix("kitty(")?;
        let mut parts = version.split(['.', ')']).map(str::parse::<u32>);
        Some((parts.next()?.ok()?, parts.next()?.ok()?))
    }

    /// That version where the secondary attributes give the same one. Those of another terminal that only takes
    /// the name do not.
    #[must_use]
    pub fn sure_kitty_version(&self) -> Option<(u32, u32)> {
        let (major, minor) = self.kitty_minor_version()?;
        let same = format!("1;{};{minor}", 4000 + u64::from(major));
        (self.secondary_attributes() == Some(&same)).then_some((major, minor))
    }
}

#[cfg(test)]
mod tests {
    use crate::{InputParser, TerminalIdentity};

    #[test]
    fn a_kitty_is_known_by_the_version_it_gives_twice() {
        for (replies, version) in [
            ("\x1bP>|kitty(0.51.1)\x1b\\\x1b[>1;4000;51c", Some((0, 51))),
            ("\x1bP>|kitty(0.43.0)\x1b\\\x1b[>1;4000;43c", Some((0, 43))),
            ("\x1bP>|kitty(1.2.0)\x1b\\\x1b[>1;4001;2c", Some((1, 2))),
            ("\x1bP>|kitty(0.42.2)\x1b\\\x1b[>1;4000;42c", Some((0, 42))),
            ("\x1bP>|kitty(0.51.1)\x1b\\\x1b[>1;115;0c", None),
            ("\x1bP>|kitty(0.51.1)\x1b\\\x1b[>1;4000;42c", None),
            ("\x1bP>|kitty(0.51.1)\x1b\\", None),
            ("\x1bP>|kitty\x1b\\\x1b[>1;4000;51c", None),
            ("\x1bP>|kitty(new)\x1b\\\x1b[>1;4000;51c", None),
            ("\x1bP>|ghostty 1.2.3\x1b\\\x1b[>1;4000;51c", None),
            ("\x1b[>1;4000;51c", None),
        ] {
            let mut identity = TerminalIdentity::default();
            for record in InputParser::new().feed(replies.as_bytes(), 1).events {
                identity.observe(&record);
            }
            assert_eq!(identity.sure_kitty_version(), version, "{replies:?}");
        }
    }
}
