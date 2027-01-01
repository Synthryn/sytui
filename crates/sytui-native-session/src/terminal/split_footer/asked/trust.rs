//! A terminal device that has another size than the terminal, and keeps it.
//!
//! Somebody set it (`stty cols 80`), or nothing between the terminal and the app passes a resize on, as on a
//! serial line. The app lays out for the device and hears of no other size, so waiting for the two to agree
//! would keep the footer from ever being drawn.

use super::{Size, SizeCheck};

/// How long a terminal may say another size than its device has. tmux tells its panes of a resize a
/// quarter of a second late, and a network adds to that.
const LATE_MS: u64 = 1_000;

/// The terminal's size and the device's while they differ, and since when.
#[derive(Clone, Copy, Debug)]
pub(super) struct Mismatch {
    sizes: (Size, Size),
    since_ms: u64,
}

impl SizeCheck {
    /// The size to go by where the terminal says `size` and its device has `told`: the device's once they
    /// have differed in the same way for too long to be a resize on its way.
    pub(super) fn believed(&mut self, size: Size, told: Size, now_ms: u64) -> Size {
        if size == told {
            self.mismatch = None;
            return told;
        }
        let sizes = (size, told);
        let known = self.mismatch.filter(|known| known.sizes == sizes);
        let since_ms = known.map_or(now_ms, |known| known.since_ms);
        self.mismatch = Some(Mismatch { sizes, since_ms });
        if now_ms.saturating_sub(since_ms) < LATE_MS { size } else { told }
    }
}
