//! What the terminal is sent for a composed screen, kept with the frame so that the next one is
//! compared with it.

use super::ScreenBuffer;
use crate::{CompositeFrame, SentText};

/// The cells of a frame as the terminal is sent them.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum SentCells {
    /// As they are composed.
    AsRead,
    /// As they are composed, in a terminal that turns no text: none of it is right-to-left.
    AsSeen,
    /// In the order they are seen.
    Turned(ScreenBuffer),
    /// With the words of pictures of text beneath them.
    WithWords(ScreenBuffer),
}

impl CompositeFrame {
    /// Sets the cells to send for `text`. The answer for a screen still that of `previous` is
    /// taken from there.
    pub(crate) fn arrange_for(&mut self, text: SentText, previous: Option<&Self>) {
        self.sent = match (text, &self.sent) {
            (SentText::AsSeen, _) => {
                match previous.filter(|frame| frame.screen.shares_storage_with(&self.screen)) {
                    Some(Self {
                        sent: sent @ (SentCells::AsSeen | SentCells::Turned(_)), ..
                    }) => sent.clone(),
                    _ => self.screen.in_visual_order().map_or(SentCells::AsSeen, SentCells::Turned),
                }
            }
            (SentText::UnderPictures, SentCells::WithWords(_)) => return,
            (SentText::UnderPictures | SentText::AsRead, _) => SentCells::AsRead,
        };
    }

    pub(crate) const fn sent_screen(&self) -> &ScreenBuffer {
        match &self.sent {
            SentCells::AsRead | SentCells::AsSeen => &self.screen,
            SentCells::Turned(screen) | SentCells::WithWords(screen) => screen,
        }
    }

    /// The row and column among the cells that are sent of the caret, when it is `visible` or not.
    pub(crate) fn sent_caret(&self, visible: bool) -> Option<(usize, usize)> {
        let cursor = self.cursor.filter(|cursor| cursor.visible() == visible)?;
        let (row, column) = (cursor.row(), cursor.column());
        Some(match self.sent {
            SentCells::Turned(_) => (row, self.screen.caret_column(row, column)),
            _ => (row, column),
        })
    }

    /// Whether the cells sent for both frames are known to be the same without comparing them.
    pub(crate) fn sends_the_cells_of(&self, other: &Self) -> bool {
        let same_order = match (&self.sent, &other.sent) {
            (SentCells::WithWords(_), _) | (_, SentCells::WithWords(_)) => false,
            (one, other) => {
                matches!(one, SentCells::Turned(_)) == matches!(other, SentCells::Turned(_))
            }
        };
        same_order && self.screen.shares_storage_with(&other.screen)
    }

    /// The column of the text that the terminal was sent for `column` of `row`.
    #[must_use]
    pub fn text_column(&self, row: usize, column: usize) -> usize {
        match self.sent {
            SentCells::Turned(_) => self.screen.logical_column(row, column),
            _ => column,
        }
    }
}
