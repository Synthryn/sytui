//! The inventory of first-party utilities, in manifest order.

use super::StyleUtilityContract;

mod corners;
mod paint;

const BASE_UTILITIES: &[StyleUtilityContract] = &[
    StyleUtilityContract { utility: "row", properties: &["direction"], values: &["row"] },
    StyleUtilityContract { utility: "col", properties: &["direction"], values: &["column"] },
    StyleUtilityContract { utility: "flex-row", properties: &["direction"], values: &["row"] },
    StyleUtilityContract { utility: "flex-col", properties: &["direction"], values: &["column"] },
    StyleUtilityContract { utility: "grow", properties: &["flex-grow"], values: &[] },
    StyleUtilityContract { utility: "grow-0", properties: &["flex-grow"], values: &["0"] },
    StyleUtilityContract { utility: "grow-<cells>", properties: &["flex-grow"], values: &[] },
    StyleUtilityContract { utility: "shrink", properties: &["flex-shrink"], values: &["1"] },
    StyleUtilityContract { utility: "shrink-0", properties: &["flex-shrink"], values: &["0"] },
    StyleUtilityContract { utility: "shrink-<cells>", properties: &["flex-shrink"], values: &[] },
    StyleUtilityContract { utility: "basis-auto", properties: &["flex-basis"], values: &["auto"] },
    StyleUtilityContract { utility: "basis-<length>", properties: &["flex-basis"], values: &[] },
    StyleUtilityContract {
        utility: "scrollbar-width-<integer>",
        properties: &["scrollbar-width"],
        values: &[],
    },
    StyleUtilityContract { utility: "dim", properties: &["text-intensity"], values: &["dim"] },
    StyleUtilityContract {
        utility: "inverse",
        properties: &["text-inverse"],
        values: &["inverse"],
    },
    StyleUtilityContract { utility: "gap-<length>", properties: &["gap"], values: &[] },
    StyleUtilityContract { utility: "p-<length>", properties: &["padding"], values: &[] },
    StyleUtilityContract { utility: "w-<length>", properties: &["width"], values: &[] },
    StyleUtilityContract { utility: "h-<length>", properties: &["height"], values: &[] },
    StyleUtilityContract { utility: "w-px", properties: &["width"], values: &["1px"] },
    StyleUtilityContract { utility: "h-px", properties: &["height"], values: &["1px"] },
    StyleUtilityContract { utility: "width-<length>", properties: &["width"], values: &[] },
    StyleUtilityContract { utility: "height-<length>", properties: &["height"], values: &[] },
    StyleUtilityContract { utility: "min-width-<length>", properties: &["min-width"], values: &[] },
    StyleUtilityContract {
        utility: "min-height-<length>",
        properties: &["min-height"],
        values: &[],
    },
    StyleUtilityContract { utility: "width-full", properties: &["width"], values: &["100%"] },
    StyleUtilityContract { utility: "width-screen", properties: &["width"], values: &["100vw"] },
    StyleUtilityContract { utility: "width-px", properties: &["width"], values: &["1px"] },
    StyleUtilityContract { utility: "height-full", properties: &["height"], values: &["100%"] },
    StyleUtilityContract { utility: "height-screen", properties: &["height"], values: &["100vh"] },
    StyleUtilityContract { utility: "height-px", properties: &["height"], values: &["1px"] },
    StyleUtilityContract {
        utility: "size-<length>",
        properties: &["width", "height"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "size-full",
        properties: &["width", "height"],
        values: &["100%"],
    },
    StyleUtilityContract { utility: "size-px", properties: &["width", "height"], values: &["1px"] },
    StyleUtilityContract { utility: "rounded", properties: &["border-radius"], values: &["4"] },
    StyleUtilityContract {
        utility: "rounded-none",
        properties: &["border-radius"],
        values: &["0"],
    },
    StyleUtilityContract { utility: "rounded-sm", properties: &["border-radius"], values: &["2"] },
    StyleUtilityContract { utility: "rounded-md", properties: &["border-radius"], values: &["6"] },
    StyleUtilityContract { utility: "rounded-lg", properties: &["border-radius"], values: &["8"] },
    StyleUtilityContract { utility: "rounded-xl", properties: &["border-radius"], values: &["12"] },
    StyleUtilityContract {
        utility: "rounded-2xl",
        properties: &["border-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-3xl",
        properties: &["border-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-full",
        properties: &["border-radius"],
        values: &["1024"],
    },
    StyleUtilityContract { utility: "min-w-<length>", properties: &["min-width"], values: &[] },
    StyleUtilityContract { utility: "min-h-<length>", properties: &["min-height"], values: &[] },
    StyleUtilityContract { utility: "overflow-clip", properties: &["overflow"], values: &["clip"] },
    StyleUtilityContract {
        utility: "overflow-hidden",
        properties: &["overflow"],
        values: &["hidden"],
    },
    StyleUtilityContract {
        utility: "overflow-scroll",
        properties: &["overflow"],
        values: &["scroll"],
    },
    StyleUtilityContract {
        utility: "overflow-visible",
        properties: &["overflow"],
        values: &["visible"],
    },
    StyleUtilityContract {
        utility: "justify-start",
        properties: &["justify-content"],
        values: &["start"],
    },
    StyleUtilityContract {
        utility: "justify-center",
        properties: &["justify-content"],
        values: &["center"],
    },
    StyleUtilityContract {
        utility: "justify-end",
        properties: &["justify-content"],
        values: &["end"],
    },
    StyleUtilityContract {
        utility: "justify-between",
        properties: &["justify-content"],
        values: &["space-between"],
    },
    StyleUtilityContract {
        utility: "justify-around",
        properties: &["justify-content"],
        values: &["space-around"],
    },
    StyleUtilityContract {
        utility: "justify-evenly",
        properties: &["justify-content"],
        values: &["space-evenly"],
    },
    StyleUtilityContract {
        utility: "justify-stretch",
        properties: &["justify-content"],
        values: &["stretch"],
    },
    StyleUtilityContract {
        utility: "items-start",
        properties: &["align-items"],
        values: &["start"],
    },
    StyleUtilityContract {
        utility: "items-center",
        properties: &["align-items"],
        values: &["center"],
    },
    StyleUtilityContract { utility: "items-end", properties: &["align-items"], values: &["end"] },
    StyleUtilityContract {
        utility: "items-stretch",
        properties: &["align-items"],
        values: &["stretch"],
    },
    StyleUtilityContract { utility: "bold", properties: &["font-weight"], values: &["700"] },
    StyleUtilityContract { utility: "font-thin", properties: &["font-weight"], values: &["100"] },
    StyleUtilityContract {
        utility: "font-extralight",
        properties: &["font-weight"],
        values: &["200"],
    },
    StyleUtilityContract { utility: "font-light", properties: &["font-weight"], values: &["300"] },
    StyleUtilityContract { utility: "font-normal", properties: &["font-weight"], values: &["400"] },
    StyleUtilityContract { utility: "font-medium", properties: &["font-weight"], values: &["500"] },
    StyleUtilityContract {
        utility: "font-semibold",
        properties: &["font-weight"],
        values: &["600"],
    },
    StyleUtilityContract { utility: "font-bold", properties: &["font-weight"], values: &["700"] },
    StyleUtilityContract {
        utility: "font-extrabold",
        properties: &["font-weight"],
        values: &["800"],
    },
    StyleUtilityContract { utility: "font-black", properties: &["font-weight"], values: &["900"] },
    StyleUtilityContract { utility: "font-sans", properties: &["font-family"], values: &["sans"] },
    StyleUtilityContract { utility: "font-mono", properties: &["font-family"], values: &["mono"] },
    StyleUtilityContract { utility: "italic", properties: &["font-style"], values: &["italic"] },
    StyleUtilityContract {
        utility: "not-italic",
        properties: &["font-style"],
        values: &["normal"],
    },
    StyleUtilityContract { utility: "text-xs", properties: &["font-size"], values: &["1"] },
    StyleUtilityContract { utility: "text-sm", properties: &["font-size"], values: &["1"] },
    StyleUtilityContract { utility: "text-base", properties: &["font-size"], values: &["1"] },
    StyleUtilityContract { utility: "text-lg", properties: &["font-size"], values: &["1"] },
    StyleUtilityContract { utility: "text-xl", properties: &["font-size"], values: &["1"] },
    StyleUtilityContract { utility: "text-2xl", properties: &["font-size"], values: &["2"] },
    StyleUtilityContract { utility: "text-3xl", properties: &["font-size"], values: &["3"] },
    StyleUtilityContract { utility: "text-4xl", properties: &["font-size"], values: &["4"] },
    StyleUtilityContract { utility: "text-5xl", properties: &["font-size"], values: &["5"] },
    StyleUtilityContract { utility: "text-6xl", properties: &["font-size"], values: &["6"] },
    StyleUtilityContract { utility: "text-7xl", properties: &["font-size"], values: &["7"] },
    StyleUtilityContract { utility: "text-8xl", properties: &["font-size"], values: &["8"] },
    StyleUtilityContract { utility: "text-9xl", properties: &["font-size"], values: &["9"] },
    StyleUtilityContract {
        utility: "underline",
        properties: &["text-decoration"],
        values: &["underline"],
    },
    StyleUtilityContract {
        utility: "truncate",
        properties: &["text-overflow"],
        values: &["ellipsis"],
    },
    StyleUtilityContract { utility: "text-left", properties: &["text-align"], values: &["start"] },
    StyleUtilityContract {
        utility: "text-center",
        properties: &["text-align"],
        values: &["center"],
    },
    StyleUtilityContract { utility: "text-right", properties: &["text-align"], values: &["end"] },
    StyleUtilityContract { utility: "text-start", properties: &["text-align"], values: &["start"] },
    StyleUtilityContract { utility: "text-end", properties: &["text-align"], values: &["end"] },
    StyleUtilityContract { utility: "selectable", properties: &["selectable"], values: &["true"] },
    StyleUtilityContract { utility: "fg-<color>", properties: &["color"], values: &[] },
    StyleUtilityContract { utility: "text-<color>", properties: &["color"], values: &[] },
    StyleUtilityContract { utility: "bg-<color>", properties: &["background-color"], values: &[] },
    StyleUtilityContract { utility: "border-<color>", properties: &["border-color"], values: &[] },
    StyleUtilityContract { utility: "border", properties: &["border-width"], values: &["1"] },
    StyleUtilityContract { utility: "border-0", properties: &["border-width"], values: &["0"] },
    StyleUtilityContract { utility: "border-1", properties: &["border-width"], values: &["1"] },
    StyleUtilityContract { utility: "border-2", properties: &["border-width"], values: &["2"] },
    StyleUtilityContract { utility: "border-4", properties: &["border-width"], values: &["4"] },
    StyleUtilityContract { utility: "border-8", properties: &["border-width"], values: &["8"] },
    StyleUtilityContract {
        utility: "border-x",
        properties: &["border-left-width", "border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-x-0",
        properties: &["border-left-width", "border-right-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-x-1",
        properties: &["border-left-width", "border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-x-2",
        properties: &["border-left-width", "border-right-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-x-4",
        properties: &["border-left-width", "border-right-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-x-8",
        properties: &["border-left-width", "border-right-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-y",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-y-0",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-y-1",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-y-2",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-y-4",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-y-8",
        properties: &["border-top-width", "border-bottom-width"],
        values: &["8"],
    },
    StyleUtilityContract { utility: "border-t", properties: &["border-top-width"], values: &["1"] },
    StyleUtilityContract {
        utility: "border-t-0",
        properties: &["border-top-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-t-1",
        properties: &["border-top-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-t-2",
        properties: &["border-top-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-t-4",
        properties: &["border-top-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-t-8",
        properties: &["border-top-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-r",
        properties: &["border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-r-0",
        properties: &["border-right-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-r-1",
        properties: &["border-right-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-r-2",
        properties: &["border-right-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-r-4",
        properties: &["border-right-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-r-8",
        properties: &["border-right-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-b",
        properties: &["border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-b-0",
        properties: &["border-bottom-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-b-1",
        properties: &["border-bottom-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-b-2",
        properties: &["border-bottom-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-b-4",
        properties: &["border-bottom-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-b-8",
        properties: &["border-bottom-width"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "border-l",
        properties: &["border-left-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-l-0",
        properties: &["border-left-width"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "border-l-1",
        properties: &["border-left-width"],
        values: &["1"],
    },
    StyleUtilityContract {
        utility: "border-l-2",
        properties: &["border-left-width"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "border-l-4",
        properties: &["border-left-width"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "border-l-8",
        properties: &["border-left-width"],
        values: &["8"],
    },
    StyleUtilityContract { utility: "opacity-<percent>", properties: &["opacity"], values: &[] },
    StyleUtilityContract {
        utility: "rounded-<cells>",
        properties: &["border-radius"],
        values: &[],
    },
    StyleUtilityContract { utility: "disabled", properties: &["disabled"], values: &["true"] },
    StyleUtilityContract { utility: "ring-<cells>", properties: &["outline-width"], values: &[] },
    StyleUtilityContract { utility: "ring-<color>", properties: &["outline-color"], values: &[] },
    StyleUtilityContract { utility: "focusable", properties: &["focusable"], values: &["true"] },
    StyleUtilityContract {
        utility: "pointer-events-auto",
        properties: &["pointer-events"],
        values: &["auto"],
    },
    StyleUtilityContract {
        utility: "pointer-events-none",
        properties: &["pointer-events"],
        values: &["none"],
    },
    StyleUtilityContract { utility: "px-<cells>", properties: &["padding-inline"], values: &[] },
    StyleUtilityContract { utility: "py-<cells>", properties: &["padding-block"], values: &[] },
    StyleUtilityContract { utility: "pt-<cells>", properties: &["padding-top"], values: &[] },
    StyleUtilityContract { utility: "pr-<cells>", properties: &["padding-right"], values: &[] },
    StyleUtilityContract { utility: "pb-<cells>", properties: &["padding-bottom"], values: &[] },
    StyleUtilityContract { utility: "pl-<cells>", properties: &["padding-left"], values: &[] },
    StyleUtilityContract { utility: "w-full", properties: &["width"], values: &["100%"] },
    StyleUtilityContract { utility: "h-full", properties: &["height"], values: &["100%"] },
    StyleUtilityContract { utility: "w-screen", properties: &["width"], values: &["100vw"] },
    StyleUtilityContract { utility: "h-screen", properties: &["height"], values: &["100vh"] },
];

const PARTS: [&[StyleUtilityContract]; 3] =
    [BASE_UTILITIES, corners::CORNER_UTILITIES, paint::PAINT_UTILITIES];

const TOTAL: usize =
    BASE_UTILITIES.len() + corners::CORNER_UTILITIES.len() + paint::PAINT_UTILITIES.len();

/// Concatenates the parts in order; the inventory order is part of the manifest digest.
const fn concat() -> [StyleUtilityContract; TOTAL] {
    let mut out = [PARTS[0][0]; TOTAL];
    let (mut part, mut at) = (0, 0);
    while part < PARTS.len() {
        let mut index = 0;
        while index < PARTS[part].len() {
            out[at] = PARTS[part][index];
            at += 1;
            index += 1;
        }
        part += 1;
    }
    out
}

/// Exact accepted `StyleIR` utility inventory.
pub const STYLE_UTILITY_INVENTORY: &[StyleUtilityContract] = &concat();
