//! Which Rex draws pictures correctly.

use super::TerminalIdentity;

impl TerminalIdentity {
    /// Whether the terminal is Rex.
    #[must_use]
    pub fn is_rex(&self) -> bool {
        self.version().is_some_and(|version| version.starts_with("rex"))
    }

    /// Whether the terminal continues the colour of the first and last column into its window
    /// margin, as Rex does on every row. Ghostty can, but not unless it is configured to.
    #[must_use]
    pub fn fills_margin_from_edge_cells(&self) -> bool {
        self.is_rex()
    }

    /// Whether this is a Rex that is not known to draw pictures correctly.
    #[must_use]
    pub fn is_rex_before_pictures(&self) -> bool {
        self.version()
            .and_then(|version| version.strip_prefix("rex"))
            .is_some_and(|version| !rex_draws_pictures(version))
    }
}

/// Whether Rex `version`, such as `1.1.0-preview.1`, is one that draws text beside, over and under
/// pictures: 1.0.1 is the oldest seen to.
#[must_use]
pub fn rex_draws_pictures(version: &str) -> bool {
    let release = version.trim().split(['-', '+', ' ']).next().unwrap_or_default();
    let mut parts = release.split('.').map(str::parse::<u32>);
    match (parts.next(), parts.next(), parts.next()) {
        (Some(Ok(major)), Some(Ok(minor)), Some(Ok(patch))) => (major, minor, patch) >= (1, 0, 1),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::InputParser;

    #[test]
    fn a_rex_draws_pictures_from_1_0_1_on() {
        for (version, before) in [
            ("rex 0.9.0", true),
            ("rex 1.0.0", true),
            ("rex 1.0", true),
            ("rex dev", true),
            ("rex", true),
            ("rex 1.0.1", false),
            ("rex 1.0.10", false),
            ("rex 1.1.0-preview.1", false),
            ("rex 2.0.0+abc", false),
            ("kitty(0.32.2)", false),
        ] {
            let mut identity = TerminalIdentity::default();
            let reply = format!("\x1bP>|{version}\x1b\\");
            for record in InputParser::new().feed(reply.as_bytes(), 1).events {
                identity.observe(&record);
            }
            assert_eq!(identity.is_rex_before_pictures(), before, "{version}");
            assert_eq!(identity.fills_margin_from_edge_cells(), version.starts_with("rex"));
        }
        assert!(!TerminalIdentity::default().is_rex_before_pictures());
    }
}
