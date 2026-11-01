// Generated from spec/sytui/style-authoring.json.
pub(super) const MAGIC: &[u8; 4] = b"SYSA";
pub(super) const DIGEST: [u8; 32] = [
    218, 65, 195, 61, 87, 204, 244, 166, 17, 189, 99, 123, 96, 225, 54, 107, 226, 217, 58, 69, 248,
    224, 193, 177, 92, 224, 48, 200, 83, 67, 2, 250,
];
pub(super) const MAJOR: u16 = 0;
pub(super) const MINOR: u16 = 1;
pub(super) const LIMIT_PACKET_BYTES: usize = 262_144;
pub(super) const LIMIT_TEXT_BYTES: usize = 98_304;
pub(super) const LIMIT_KEY_BYTES: usize = 98_304;
pub(super) const LIMIT_ENTRIES: usize = 8_192;
pub(super) const LIMIT_VALUES: usize = 8_192;
pub(super) const LIMIT_NESTING: usize = 32;
pub(super) const ROOT_NODE: u8 = 1;
pub(super) const ROOT_THEME: u8 = 2;
pub(super) const VALUE_FALSE: u8 = 1;
pub(super) const VALUE_TRUE: u8 = 2;
pub(super) const VALUE_NUMBER: u8 = 3;
pub(super) const VALUE_TEXT: u8 = 4;
pub(super) const VALUE_LIST: u8 = 5;
pub(super) const VALUE_RECORD: u8 = 6;
pub(super) const NODE_FIELDS: &[(&str, &str)] = &[
    ("recipe", "text"),
    ("componentVariant", "record"),
    ("classUtilities", "text"),
    ("utilities", "text-or-text-list"),
    ("conditions", "text-list"),
    ("style", "record"),
];
pub(super) const NODE_REQUIRED: &[&str] = &[];
pub(super) const THEME_FIELDS: &[(&str, &str)] = &[
    ("id", "text"),
    ("mode", "text"),
    ("colorDepth", "text"),
    ("tokens", "record"),
    ("tokenAliases", "record"),
    ("utilityAliases", "record"),
    ("glyphs", "record"),
    ("branches", "record"),
    ("recipes", "record"),
];
pub(super) const THEME_REQUIRED: &[&str] = &["id", "mode", "colorDepth", "tokens", "glyphs"];
