//! What the terminal does with Kitty's text sizing (OSC 66).

use super::{TerminalIdentity, TextSizing};

impl TerminalIdentity {
    /// Whether the terminal may draw text sizing (OSC 66). The cursor position after a scaled
    /// space decides. A terminal that was asked and has not answered is trusted only as Kitty 0.40
    /// or newer; one that was never asked is refused only as an older Kitty, which drops the text.
    #[must_use]
    pub fn draws_scaled_text(&self) -> bool {
        match self.text_sizing {
            TextSizing::Answered(drawn) => drawn,
            TextSizing::Asked => {
                self.kitty_minor_version().is_some_and(|version| version >= (0, 40))
            }
            TextSizing::NotAsked => {
                self.kitty_minor_version().is_none_or(|version| version >= (0, 40))
            }
        }
    }

    /// Whether the terminal fits a word into a stated number of cells (OSC 66 with `w=`): it drew
    /// the scaled space it was asked for, or it is a Kitty that knows the sequence.
    #[must_use]
    pub fn fits_text_into_cells(&self) -> bool {
        self.draws_scaled_text()
            && (self.text_sizing == TextSizing::Answered(true)
                || self.kitty_minor_version().is_some())
    }
}
