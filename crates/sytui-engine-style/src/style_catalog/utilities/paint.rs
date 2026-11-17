use super::StyleUtilityContract;

/// Gradient and shadow utilities.
pub(super) const PAINT_UTILITIES: &[StyleUtilityContract] = &[
    StyleUtilityContract {
        utility: "bg-gradient-to-t",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to top", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-t",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to top", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-gradient-to-tr",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to top right", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-tr",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to top right", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-gradient-to-r",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to right", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-r",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to right", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-gradient-to-br",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to bottom right", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-br",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to bottom right", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-gradient-to-b",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to bottom", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-b",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to bottom", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-gradient-to-bl",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to bottom left", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-bl",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to bottom left", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-gradient-to-l",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to left", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-l",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to left", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-gradient-to-tl",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to top left", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-to-tl",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to top left", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["to bottom", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-linear-<angle>",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["", "linear"],
    },
    StyleUtilityContract {
        utility: "-bg-linear-<angle>",
        properties: &["background-gradient-direction", "background-gradient-shape"],
        values: &["", "linear"],
    },
    StyleUtilityContract {
        utility: "bg-radial",
        properties: &["background-gradient-shape"],
        values: &["radial"],
    },
    StyleUtilityContract {
        utility: "from-<color>",
        properties: &["gradient-from-color"],
        values: &[],
    },
    StyleUtilityContract {
        utility: "via-<color>",
        properties: &["gradient-via-color"],
        values: &[],
    },
    StyleUtilityContract { utility: "to-<color>", properties: &["gradient-to-color"], values: &[] },
    StyleUtilityContract {
        utility: "shadow-2xs",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 1 0 0 #0000004d", "false"],
    },
    StyleUtilityContract {
        utility: "shadow-xs",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 1 2 0 #00000059", "false"],
    },
    StyleUtilityContract {
        utility: "shadow-sm",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 1 3 0 #00000066", "false"],
    },
    StyleUtilityContract {
        utility: "shadow",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 2 6 0 #00000073", "false"],
    },
    StyleUtilityContract {
        utility: "shadow-md",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 4 8 0 #00000073", "false"],
    },
    StyleUtilityContract {
        utility: "shadow-lg",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 8 16 0 #00000080", "false"],
    },
    StyleUtilityContract {
        utility: "shadow-xl",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 12 24 0 #0000008c", "false"],
    },
    StyleUtilityContract {
        utility: "shadow-2xl",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 20 40 0 #00000099", "false"],
    },
    StyleUtilityContract {
        utility: "shadow-inner",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["0 2 4 0 #00000066", "true"],
    },
    StyleUtilityContract {
        utility: "shadow-none",
        properties: &["box-shadow", "box-shadow-inset"],
        values: &["none", "false"],
    },
];
