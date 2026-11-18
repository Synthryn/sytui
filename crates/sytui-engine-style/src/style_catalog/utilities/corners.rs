//! Per-corner and per-side radius utilities.

use super::StyleUtilityContract;

/// Per-corner and per-side radius utilities.
pub(super) const CORNER_UTILITIES: &[StyleUtilityContract] = &[
    StyleUtilityContract {
        utility: "rounded-t",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-t-none",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-t-sm",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-t-md",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-t-lg",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-t-xl",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-t-2xl",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-t-3xl",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-t-full",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-t-<cells>",
        properties: &["border-top-left-radius", "border-top-right-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-r",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-r-none",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-r-sm",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-r-md",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-r-lg",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-r-xl",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-r-2xl",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-r-3xl",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-r-full",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-r-<cells>",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-b",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-b-none",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-b-sm",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-b-md",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-b-lg",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-b-xl",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-b-2xl",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-b-3xl",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-b-full",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-b-<cells>",
        properties: &["border-bottom-right-radius", "border-bottom-left-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-l",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-l-none",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-l-sm",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-l-md",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-l-lg",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-l-xl",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-l-2xl",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-l-3xl",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-l-full",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-l-<cells>",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-s",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-s-none",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-s-sm",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-s-md",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-s-lg",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-s-xl",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-s-2xl",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-s-3xl",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-s-full",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-s-<cells>",
        properties: &["border-top-left-radius", "border-bottom-left-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-e",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-e-none",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-e-sm",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-e-md",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-e-lg",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-e-xl",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-e-2xl",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-e-3xl",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-e-full",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-e-<cells>",
        properties: &["border-top-right-radius", "border-bottom-right-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-tl",
        properties: &["border-top-left-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-none",
        properties: &["border-top-left-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-sm",
        properties: &["border-top-left-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-md",
        properties: &["border-top-left-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-lg",
        properties: &["border-top-left-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-xl",
        properties: &["border-top-left-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-2xl",
        properties: &["border-top-left-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-3xl",
        properties: &["border-top-left-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-full",
        properties: &["border-top-left-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-tl-<cells>",
        properties: &["border-top-left-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-tr",
        properties: &["border-top-right-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-none",
        properties: &["border-top-right-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-sm",
        properties: &["border-top-right-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-md",
        properties: &["border-top-right-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-lg",
        properties: &["border-top-right-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-xl",
        properties: &["border-top-right-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-2xl",
        properties: &["border-top-right-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-3xl",
        properties: &["border-top-right-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-full",
        properties: &["border-top-right-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-tr-<cells>",
        properties: &["border-top-right-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-br",
        properties: &["border-bottom-right-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-br-none",
        properties: &["border-bottom-right-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-br-sm",
        properties: &["border-bottom-right-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-br-md",
        properties: &["border-bottom-right-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-br-lg",
        properties: &["border-bottom-right-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-br-xl",
        properties: &["border-bottom-right-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-br-2xl",
        properties: &["border-bottom-right-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-br-3xl",
        properties: &["border-bottom-right-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-br-full",
        properties: &["border-bottom-right-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-br-<cells>",
        properties: &["border-bottom-right-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-bl",
        properties: &["border-bottom-left-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-none",
        properties: &["border-bottom-left-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-sm",
        properties: &["border-bottom-left-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-md",
        properties: &["border-bottom-left-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-lg",
        properties: &["border-bottom-left-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-xl",
        properties: &["border-bottom-left-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-2xl",
        properties: &["border-bottom-left-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-3xl",
        properties: &["border-bottom-left-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-full",
        properties: &["border-bottom-left-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-bl-<cells>",
        properties: &["border-bottom-left-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-ss",
        properties: &["border-top-left-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-none",
        properties: &["border-top-left-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-sm",
        properties: &["border-top-left-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-md",
        properties: &["border-top-left-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-lg",
        properties: &["border-top-left-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-xl",
        properties: &["border-top-left-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-2xl",
        properties: &["border-top-left-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-3xl",
        properties: &["border-top-left-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-full",
        properties: &["border-top-left-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-ss-<cells>",
        properties: &["border-top-left-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-se",
        properties: &["border-top-right-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-se-none",
        properties: &["border-top-right-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-se-sm",
        properties: &["border-top-right-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-se-md",
        properties: &["border-top-right-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-se-lg",
        properties: &["border-top-right-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-se-xl",
        properties: &["border-top-right-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-se-2xl",
        properties: &["border-top-right-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-se-3xl",
        properties: &["border-top-right-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-se-full",
        properties: &["border-top-right-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-se-<cells>",
        properties: &["border-top-right-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-ee",
        properties: &["border-bottom-right-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-none",
        properties: &["border-bottom-right-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-sm",
        properties: &["border-bottom-right-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-md",
        properties: &["border-bottom-right-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-lg",
        properties: &["border-bottom-right-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-xl",
        properties: &["border-bottom-right-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-2xl",
        properties: &["border-bottom-right-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-3xl",
        properties: &["border-bottom-right-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-full",
        properties: &["border-bottom-right-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-ee-<cells>",
        properties: &["border-bottom-right-radius"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "rounded-es",
        properties: &["border-bottom-left-radius"],
        values: &["4"],
    },
    StyleUtilityContract {
        utility: "rounded-es-none",
        properties: &["border-bottom-left-radius"],
        values: &["0"],
    },
    StyleUtilityContract {
        utility: "rounded-es-sm",
        properties: &["border-bottom-left-radius"],
        values: &["2"],
    },
    StyleUtilityContract {
        utility: "rounded-es-md",
        properties: &["border-bottom-left-radius"],
        values: &["6"],
    },
    StyleUtilityContract {
        utility: "rounded-es-lg",
        properties: &["border-bottom-left-radius"],
        values: &["8"],
    },
    StyleUtilityContract {
        utility: "rounded-es-xl",
        properties: &["border-bottom-left-radius"],
        values: &["12"],
    },
    StyleUtilityContract {
        utility: "rounded-es-2xl",
        properties: &["border-bottom-left-radius"],
        values: &["16"],
    },
    StyleUtilityContract {
        utility: "rounded-es-3xl",
        properties: &["border-bottom-left-radius"],
        values: &["24"],
    },
    StyleUtilityContract {
        utility: "rounded-es-full",
        properties: &["border-bottom-left-radius"],
        values: &["1024"],
    },
    StyleUtilityContract {
        utility: "rounded-es-<cells>",
        properties: &["border-bottom-left-radius"],
        values: &[],
    },
];
