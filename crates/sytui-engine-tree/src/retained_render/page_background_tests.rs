//! A complete frame names the page's own background, not what stands in its first cell.

use super::stacking_tests::{cells, engine, fill, pixels, root, view, word};
use sytui_protocol::Mutation;

const PAGE: (u8, u8, u8) = (19, 19, 22);
const BAR: (u8, u8, u8) = (47, 47, 53);

fn page(fills: impl IntoIterator<Item = Mutation>, boxes: &[(u64, u64)]) -> [String; 2] {
    let mut mutations = root();
    for &(id, parent) in boxes {
        mutations.extend(view(id, parent));
    }
    mutations.extend(fills);
    [cells(&mut engine(mutations.clone())), pixels(&mut engine(mutations))]
        .map(|frame| String::from_utf8_lossy(frame.ansi().bytes()).into_owned())
}

#[test]
fn the_app_s_own_element_colours_the_page() {
    for fills in [vec![fill(1, PAGE)], vec![fill(2, PAGE)], vec![fill(2, PAGE), fill(3, BAR)]] {
        for frame in page(fills, &[(2, 1), (3, 2)]) {
            assert!(frame.contains("\x1b[2J\x1b[H\x1b[48;2;19;19;22m\x1b[0m"), "{frame:?}");
        }
    }
}

#[test]
fn a_filled_row_of_the_page_does_not_colour_it() {
    // Inside the page, or one of several elements side by side.
    for boxes in [[(2, 1), (3, 2)], [(3, 1), (2, 1)]] {
        for frame in page([fill(3, BAR)], &boxes) {
            assert!(!frame.contains("\x1b[H\x1b[48;"), "{frame:?}");
        }
    }
}

#[test]
fn a_translucent_page_is_named_as_its_cells_show_it() {
    let translucent = |alpha| word(1, "background", &format!("truecolor:131316{alpha}"));
    for alpha in ["80", "01"] {
        let [cells, pixels] = page([translucent(alpha)], &[(2, 1), (3, 2)]);
        assert!(cells.contains("\x1b[2J\x1b[H\x1b[48;2;19;19;22m\x1b[0m"), "{cells:?}");
        assert!(cells.contains("\x1b[0;39;48;2;19;19;22m"), "{cells:?}");
        assert!(!pixels.contains("48;2;"), "{pixels:?}");
    }
}
