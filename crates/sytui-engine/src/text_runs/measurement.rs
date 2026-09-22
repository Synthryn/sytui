use crate::{UnicodeClusterKind, UnicodeProfile};

use super::segmentation::TextAtom;

pub(super) fn atom_width(atom: &TextAtom, column: usize, profile: UnicodeProfile) -> usize {
    if atom.kind == UnicodeClusterKind::Tab {
        let size = profile.tab_size.max(1);
        size - column % size
    } else {
        atom.width.max(1)
    }
}

pub(super) fn atom_text(atom: &TextAtom, width: usize) -> String {
    if atom.kind == UnicodeClusterKind::Tab { " ".repeat(width) } else { atom.text.clone() }
}
