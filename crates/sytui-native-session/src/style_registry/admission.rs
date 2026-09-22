mod parse;
mod preflight;

use sytui_engine::MAX_STYLE_REGISTRY_BYTES;

pub(super) const MAX_STYLE_REGISTRY_INPUT_BYTES: usize = MAX_STYLE_REGISTRY_BYTES;

pub(super) const MAX_STYLE_EXTENSION_INPUT_BYTES: usize = sytui_engine::MAX_STYLE_EXTENSION_BYTES;

pub(super) use parse::parse_registration;
