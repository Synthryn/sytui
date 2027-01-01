//! Which Kitty a terminal is.

use super::TerminalIdentity;

impl TerminalIdentity {
    /// The major and minor version a Kitty named, `None` for any other terminal.
    pub(super) fn kitty_minor_version(&self) -> Option<(u32, u32)> {
        let version = self.version()?.strip_prefix("kitty(")?;
        let mut parts = version.split(['.', ')']).map(str::parse::<u32>);
        Some((parts.next()?.ok()?, parts.next()?.ok()?))
    }

    /// Whether this is a Kitty in which a backspace leads from the first column to the row before, which it does
    /// from 0.43 on. Its secondary attributes have to give the same version as its name: those of another
    /// terminal that only takes the name do not.
    #[must_use]
    pub fn is_kitty_that_steps_back(&self) -> bool {
        self.kitty_minor_version().is_some_and(|(major, minor)| {
            (major, minor) >= (0, 43)
                && self.secondary_attributes()
                    == Some(format!("1;{};{minor}", 4000 + u64::from(major)).as_str())
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::{InputParser, TerminalIdentity};

    #[test]
    fn only_a_kitty_from_0_43_on_that_gives_one_version_twice_steps_back() {
        for (replies, steps_back) in [
            ("\x1bP>|kitty(0.51.1)\x1b\\\x1b[>1;4000;51c", true),
            ("\x1bP>|kitty(0.43.0)\x1b\\\x1b[>1;4000;43c", true),
            ("\x1bP>|kitty(1.2.0)\x1b\\\x1b[>1;4001;2c", true),
            ("\x1bP>|kitty(0.42.2)\x1b\\\x1b[>1;4000;42c", false),
            ("\x1bP>|kitty(0.51.1)\x1b\\\x1b[>1;115;0c", false),
            ("\x1bP>|kitty(0.51.1)\x1b\\\x1b[>1;4000;42c", false),
            ("\x1bP>|kitty(0.51.1)\x1b\\", false),
            ("\x1bP>|kitty\x1b\\\x1b[>1;4000;51c", false),
            ("\x1bP>|kitty(new)\x1b\\\x1b[>1;4000;51c", false),
            ("\x1bP>|ghostty 1.2.3\x1b\\\x1b[>1;4000;51c", false),
            ("\x1b[>1;4000;51c", false),
        ] {
            let mut identity = TerminalIdentity::default();
            for record in InputParser::new().feed(replies.as_bytes(), 1).events {
                identity.observe(&record);
            }
            assert_eq!(identity.is_kitty_that_steps_back(), steps_back, "{replies:?}");
        }
    }
}
