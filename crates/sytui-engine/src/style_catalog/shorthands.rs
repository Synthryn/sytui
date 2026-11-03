pub(crate) fn shorthand_properties(name: &str) -> &'static [&'static str] {
    match name {
        "border-width" => {
            &["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]
        }
        "padding" => &["padding-top", "padding-right", "padding-bottom", "padding-left"],
        "padding-inline" => &["padding-left", "padding-right"],
        "padding-block" => &["padding-top", "padding-bottom"],
        "border-radius" => &[
            "border-top-left-radius",
            "border-top-right-radius",
            "border-bottom-right-radius",
            "border-bottom-left-radius",
        ],
        "overflow" => &["overflow-x", "overflow-y"],
        _ => &[],
    }
}
