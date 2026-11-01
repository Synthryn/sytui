pub(crate) fn shorthand_properties(name: &str) -> &'static [&'static str] {
    match name {
        "border-width" => {
            &["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]
        }
        "padding" => &["padding-top", "padding-right", "padding-bottom", "padding-left"],
        "padding-inline" => &["padding-left", "padding-right"],
        "padding-block" => &["padding-top", "padding-bottom"],
        "overflow" => &["overflow-x", "overflow-y"],
        _ => &[],
    }
}
