//! The `SYTUI_LIMIT_*` limitations of `docs/limitations.md` that a style declaration can raise.
//!
//! A limitation has one stable id, one cause (HARD, DESIGN or ENGINE; see the page) and one
//! sentence. The id is the diagnostic code, so a development-mode warning, the page and the
//! probe row all name the same thing. A declaration that cannot change the output on a route is
//! reported through here instead of being dropped silently.

/// One limitation a declaration can run into.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Limit {
    /// The stable id, also the diagnostic code.
    pub id: &'static str,
    /// HARD, DESIGN or ENGINE.
    pub cause: &'static str,
    /// What does not happen, and where.
    pub note: &'static str,
    /// The declaration is dropped, so strict mode refuses it; otherwise it is kept and only
    /// advised about.
    pub dropped: bool,
    /// The Kitty route draws the declaration, so the limitation is advice on the cell route only.
    pub cell_only: bool,
}

impl Limit {
    /// The reason text of a diagnostic: the id, the cause and the sentence.
    pub(crate) fn describe(&self) -> String {
        format!("{} ({}): {}", self.id, self.cause, self.note)
    }

    /// Whether a declaration raising this limit is worth reporting when the route draws pixels
    /// (`pixel_route`) or only cells.
    #[must_use]
    pub const fn reported_on(&self, pixel_route: bool) -> bool {
        !(self.cell_only && pixel_route)
    }
}

const fn limit(id: &'static str, cause: &'static str, note: &'static str) -> Limit {
    Limit { id, cause, note, dropped: false, cell_only: false }
}

const fn dropped(limit: Limit) -> Limit {
    Limit { dropped: true, ..limit }
}

const fn cell_only(limit: Limit) -> Limit {
    Limit { cell_only: true, ..limit }
}

pub(crate) const FONT_SIZE_UNIT: Limit = dropped(limit(
    "SYTUI_LIMIT_ENGINE_FONT_SIZE_UNIT",
    "ENGINE",
    "a font size in %, vw, vh or ch needs the parent size, the viewport or the cell size when the style is read, so it is dropped",
));
pub(crate) const SHADOW_DROP: Limit = cell_only(limit(
    "SYTUI_LIMIT_DESIGN_SHADOW_DROP",
    "DESIGN",
    "drop-shadow follows the element's box, not the shape of what it paints",
));
pub(crate) const SHADOW_TEXT: Limit = cell_only(limit(
    "SYTUI_LIMIT_CELL_SHADOW_TEXT",
    "HARD",
    "a glyph has no second colour layer on the cell route; the Kitty route draws the first layer only",
));
pub(crate) const TEXT_METRICS: Limit = limit(
    "SYTUI_LIMIT_CELL_TEXT_STYLE",
    "DESIGN",
    "line height and letter spacing are fixed by the terminal's cell grid and change nothing",
);
pub(crate) const COLOR_UTILITY: Limit = limit(
    "SYTUI_LIMIT_UNKNOWN_COLOR_UTILITIES",
    "UNKNOWN",
    "fill and accent colours only reach components that read them; on a plain element they change nothing",
);
pub(crate) const CARET_COLOR: Limit = cell_only(limit(
    "SYTUI_LIMIT_DESIGN_CARET_COLOR",
    "DESIGN",
    "the cell route keeps the terminal's own cursor colour; the Kitty route sets it while an input is focused",
));
pub(crate) const CELL_TRANSFORM: Limit = cell_only(limit(
    "SYTUI_LIMIT_DESIGN_CELL_TRANSFORM",
    "DESIGN",
    "translate and scale move and resize a box by pixels; the cell route keeps the layout box, so they change nothing there, with or without a transition",
));
pub(crate) const CUSTOM_KEYFRAMES: Limit = limit(
    "SYTUI_LIMIT_ENGINE_CUSTOM_KEYFRAMES",
    "ENGINE",
    "a class plays only the animations spin, ping, pulse and bounce; any other animation name has no keyframes the style engine reads and plays nothing on either route",
);
const FILTER: Limit = dropped(limit(
    "SYTUI_LIMIT_CELL_FILTER",
    "HARD",
    "filters work on pixels; a cell holds one colour per layer",
));
const BLEND: Limit = dropped(limit(
    "SYTUI_LIMIT_CELL_BLEND",
    "HARD",
    "blending needs the pixels underneath; a cell holds only its own colours",
));
const TRANSFORM: Limit = dropped(limit(
    "SYTUI_LIMIT_ENGINE_TRANSFORM",
    "ENGINE",
    "only translate and scale are executed, on the Kitty route; other transforms are not built",
));
const WEB_LAYOUT: Limit = dropped(limit(
    "SYTUI_LIMIT_ENGINE_WEB_LAYOUT",
    "ENGINE",
    "a browser layout or scroll feature the engine does not build; the declaration is dropped",
));
const WEB_HINT: Limit = limit(
    "SYTUI_LIMIT_DESIGN_WEB_HINT",
    "DESIGN",
    "a hint for a browser engine or its form-control chrome; SyTUI components own that behaviour",
);
const TRANSITION_BEHAVIOR: Limit = dropped(limit(
    "SYTUI_LIMIT_ENGINE_TRANSITION_BEHAVIOR",
    "ENGINE",
    "transition-behavior is accepted and dropped: a discrete property switches at once on both routes",
));
const IMAGE_BACKGROUND: Limit = dropped(limit(
    "SYTUI_LIMIT_CELL_IMAGE_BACKGROUND",
    "HARD",
    "images need the graphics protocol; use the Kitty route or an Image with a cell fallback",
));
const NO_TERMINAL_FEATURE: Limit = dropped(limit(
    "SYTUI_LIMIT_NO_TERMINAL_FEATURE",
    "HARD",
    "SVG masks and print stylesheets have no counterpart in a terminal",
));
const CURSOR: Limit = limit(
    "SYTUI_LIMIT_ENGINE_POINTER_SHAPE",
    "ENGINE",
    "the terminal has no pointer shape, so cursor-* is accepted and changes nothing",
);
const DECORATION: Limit = dropped(limit(
    "SYTUI_LIMIT_ENGINE_TEXT_DECORATION",
    "ENGINE",
    "underline colour and thickness are not drawn; the line follows the text colour at one cell weight",
));

/// The limitation a property the lowering refuses belongs to, if the page lists one.
#[must_use]
pub(crate) fn for_property(property: &str) -> Option<&'static Limit> {
    Some(match property {
        "filter" | "backdrop-filter" | "-webkit-backdrop-filter" => &FILTER,
        "mix-blend-mode" | "isolation" => &BLEND,
        "transform" | "rotate" | "transform-origin" | "perspective" => &TRANSFORM,
        "transition-behavior" => &TRANSITION_BEHAVIOR,
        "background-image" => &IMAGE_BACKGROUND,
        "mask-type" => &NO_TERMINAL_FEATURE,
        "cursor" => &CURSOR,
        "text-decoration-thickness" | "text-decoration-color" | "text-underline-offset" => {
            &DECORATION
        }
        "columns"
        | "column-count"
        | "column-width"
        | "float"
        | "clear"
        | "object-fit"
        | "object-position"
        | "list-style-type"
        | "list-style-position"
        | "list-style-image"
        | "table-layout"
        | "border-collapse"
        | "clip-path"
        | "scroll-snap-type"
        | "scroll-snap-align"
        | "scroll-snap-stop"
        | "overscroll-behavior"
        | "scroll-behavior"
        | "-webkit-hyphens"
        | "hyphens" => &WEB_LAYOUT,
        "will-change"
        | "touch-action"
        | "appearance"
        | "resize"
        | "-webkit-user-select"
        | "user-select" => &WEB_HINT,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [&Limit; 18] = [
        &FONT_SIZE_UNIT,
        &SHADOW_DROP,
        &SHADOW_TEXT,
        &TEXT_METRICS,
        &COLOR_UTILITY,
        &FILTER,
        &BLEND,
        &TRANSFORM,
        &WEB_LAYOUT,
        &WEB_HINT,
        &CURSOR,
        &DECORATION,
        &CARET_COLOR,
        &TRANSITION_BEHAVIOR,
        &IMAGE_BACKGROUND,
        &NO_TERMINAL_FEATURE,
        &CELL_TRANSFORM,
        &CUSTOM_KEYFRAMES,
    ];

    #[test]
    fn every_id_is_unique_and_names_its_cause() {
        for (index, one) in ALL.iter().enumerate() {
            assert!(one.id.starts_with("SYTUI_LIMIT"), "{}", one.id);
            assert!(["HARD", "DESIGN", "ENGINE", "UNKNOWN"].contains(&one.cause), "{}", one.id);
            assert!(ALL[index + 1..].iter().all(|other| other.id != one.id), "{}", one.id);
        }
    }

    #[test]
    fn shadow_advice_is_for_the_cell_route_and_other_limits_apply_everywhere() {
        for shadow in [&SHADOW_DROP, &SHADOW_TEXT, &CELL_TRANSFORM] {
            assert!(shadow.reported_on(false), "{}", shadow.id);
            assert!(!shadow.reported_on(true), "{}", shadow.id);
        }
        for limit in [&FILTER, &BLEND, &TRANSFORM, &FONT_SIZE_UNIT, &CUSTOM_KEYFRAMES] {
            assert!(limit.reported_on(true) && limit.reported_on(false), "{}", limit.id);
        }
    }

    #[test]
    fn a_refused_property_maps_to_its_limitation() {
        assert_eq!(for_property("filter"), Some(&FILTER));
        assert_eq!(for_property("float"), Some(&WEB_LAYOUT));
        assert_eq!(for_property("transition-behavior"), Some(&TRANSITION_BEHAVIOR));
        assert_eq!(for_property("background-image"), Some(&IMAGE_BACKGROUND));
        assert_eq!(for_property("mask-type"), Some(&NO_TERMINAL_FEATURE));
        assert_eq!(for_property("color"), None);
    }

    /// Every id the engine can raise is on the limitations page.
    #[test]
    fn every_id_is_listed_on_the_limitations_page() {
        let page = include_str!("../../../../docs/limitations.md");
        for one in ALL {
            assert!(page.contains(&format!("`{}`", one.id)), "{} is not on the page", one.id);
        }
    }
}
