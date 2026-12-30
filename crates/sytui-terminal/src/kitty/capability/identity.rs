// What the terminal says about itself at start-up. The answers only choose which proof runs; a
// proof still decides the route.

mod text_sizing;

use crate::PointerShapeNames;

/// Longest answer kept.
const MAX_ANSWER_BYTES: usize = 128;

/// What the Kitty feature questions established.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum KittyFeatureAnswer {
    /// Silence, or an answer that says nothing about the features.
    #[default]
    Unknown,
    /// Both answers echoed the features.
    Supported,
    /// The terminal said it does not support one of them.
    Unsupported,
}

#[derive(Debug, Default)]
struct FeatureQuestion {
    image: Option<KittyQueryId>,
    answer: KittyFeatureAnswer,
}

const COLOR_SCHEME_REPORTS: u8 = 1;
const PIXEL_MOUSE: u8 = 2;
const SIDE_MARGINS: u8 = 4;
/// The terminal can lay out right-to-left text and said that it does not at present.
const BIDI_LAYOUT_OFF: u8 = 8;

/// The terminal said that it never turns right-to-left text.
const BIDI_LAYOUT_NEVER: u8 = 16;

/// Which of the optional identity questions one session may write.
#[derive(Clone, Copy, Debug, Default)]
pub struct IdentityQuestions {
    /// The Sixel size and graphics feature questions.
    pub graphics: bool,
    /// The DECRQSS questions: whether a 24-bit colour and a wavy underline are kept, and the
    /// cursor shape in use, so that leaving can put it back.
    pub settings: bool,
    /// Draw one scaled cell at the top left corner and ask where the cursor went. Only for a
    /// screen the application is about to paint over.
    pub text_sizing: bool,
}

/// Whether the terminal draws text sizing (OSC 66).
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
enum TextSizing {
    #[default]
    NotAsked,
    Asked,
    Answered(bool),
}

/// The identity questions of one session and their answers.
#[derive(Debug, Default)]
pub struct TerminalIdentity {
    version: Option<String>,
    device_attributes: Option<String>,
    secondary_attributes: Option<String>,
    graphics_attributes: Option<String>,
    keyboard_protocol: bool,
    /// Set by an answer to the pointer shape question.
    answered_shapes: Option<PointerShapeNames>,
    true_color: bool,
    /// Whether a wavy underline came back; `None` until an answer proves either.
    wavy_underline: Option<bool>,
    cursor_shape: Option<u8>,
    text_sizing: TextSizing,
    default_foreground: Option<[u8; 3]>,
    default_background: Option<[u8; 3]>,
    /// DEC private modes the terminal answered it can switch.
    switchable_modes: u8,
    // Unicode placeholders, then placement relative to a parent below text.
    features: [FeatureQuestion; 2],
    /// Set by any answer to a feature question, a refusal included.
    answered_graphics: bool,
}

const FEATURE_KEYS: [&str; 2] = ["e=T,U=1", "e=p,z=-1"];

/// Set a 24-bit colour, ask which attributes are set (DECRQSS), and reset them.
const TRUE_COLOR_QUERY: &[u8] = b"\x1b[38;2;1;2;3m\x1bP$qm\x1b\\\x1b[m";

/// Set bold and a wavy underline and ask which attributes are set. The bold shows that the answer
/// tells the truth: xterm.js answers `0` whatever is set. Asked apart from the colour, which some
/// terminals replace on this underline.
const WAVY_UNDERLINE_QUERY: &[u8] = b"\x1b[1m\x1b[4:3m\x1bP$qm\x1b\\\x1b[m";

/// Ask the default foreground and background (OSC 10 and 11).
pub const DEFAULT_COLORS_QUERY: &[u8] = b"\x1b]10;?\x1b\\\x1b]11;?\x1b\\";

/// Ask whether the terminal can report a change of its colour scheme (DECRQM 2031).
const COLOR_SCHEME_REPORTS_QUERY: &[u8] = b"\x1b[?2031$p";

/// Ask which cursor shape is in use (DECRQSS for DECSCUSR).
const CURSOR_SHAPE_QUERY: &[u8] = b"\x1bP$q q\x1b\\";

/// Write one space at twice the size at the top left corner and ask for the cursor position, which
/// is column 3 where the scale was drawn and column 1 where the sequence was ignored. The private
/// form of the report is never read as a function key.
const TEXT_SIZING_QUERY: &[u8] = b"\x1b7\x1b[H\x1b]66;s=2; \x07\x1b[?6n\x1b8";

/// Ask which pointer shape is shown; only a terminal that takes shapes answers (OSC 22).
const POINTER_SHAPE_QUERY: &[u8] = b"\x1b]22;?__current__\x1b\\";
/// Ask whether the terminal can report the mouse in pixels (DECRQM 1016).
const PIXEL_MOUSE_QUERY: &[u8] = b"\x1b[?1016$p";
/// Ask whether the terminal has left and right margins (DECRQM 69).
const SIDE_MARGINS_QUERY: &[u8] = b"\x1b[?69$p";
/// Ask whether the terminal reorders right-to-left text itself (DECRQM of the ANSI mode 8).
const BIDI_LAYOUT_QUERY: &[u8] = b"\x1b[8$p";

impl TerminalIdentity {
    /// The version, secondary-attributes, keyboard and default-colour questions, plus the
    /// optional ones `questions` allows.
    ///
    /// The caller appends the device-attributes query or another one that ends with it.
    pub fn query(&mut self, questions: IdentityQuestions) -> Vec<u8> {
        let mut query = b"\x1b[>q\x1b[>c\x1b[?u".to_vec();
        query.extend_from_slice(DEFAULT_COLORS_QUERY);
        query.extend_from_slice(COLOR_SCHEME_REPORTS_QUERY);
        query.extend_from_slice(POINTER_SHAPE_QUERY);
        query.extend_from_slice(PIXEL_MOUSE_QUERY);
        query.extend_from_slice(SIDE_MARGINS_QUERY);
        query.extend_from_slice(BIDI_LAYOUT_QUERY);
        if questions.settings {
            query.extend_from_slice(TRUE_COLOR_QUERY);
            query.extend_from_slice(WAVY_UNDERLINE_QUERY);
            query.extend_from_slice(CURSOR_SHAPE_QUERY);
        }
        if questions.text_sizing {
            query.extend_from_slice(TEXT_SIZING_QUERY);
            self.text_sizing = TextSizing::Asked;
        }
        if !questions.graphics {
            return query;
        }
        query.extend_from_slice(b"\x1b[?2;1;0S");
        for (question, keys) in self.features.iter_mut().zip(FEATURE_KEYS) {
            if question.image.is_none() {
                question.image = allocate_process_kitty_query_id()
                    .ok()
                    .filter(|image| retain_active_kitty_probe_id(*image));
            }
            if let Some(image) = question.image {
                query.extend_from_slice(
                    format!("\x1b_Ga=q,i={},{keys}\x1b\\", image.get()).as_bytes(),
                );
            }
        }
        query
    }

    /// Take in one reply; returns whether it answered one of these questions.
    pub fn observe(&mut self, record: &TerminalInputEvent) -> bool {
        let InputEvent::Reply { kind, command, payload } = &record.event else { return false };
        match kind {
            InputReplyKind::Dcs if command.starts_with("1$r") && command.ends_with(" q") => {
                self.cursor_shape =
                    command[3..command.len() - 2].parse().ok().filter(|shape| *shape <= 6);
                true
            }
            InputReplyKind::Dcs if command.starts_with("1$r") => {
                // The parser split the attributes at their first `;`.
                let attributes = format!("{};{payload}", &command[3..]);
                if attributes.contains("38:2") || attributes.contains("38;2") {
                    self.true_color = true;
                    return true;
                }
                let has = |wanted| {
                    attributes.split(';').any(|part| part.trim_end_matches('m') == wanted)
                };
                if has("1") {
                    self.wavy_underline = Some(has("4:3"));
                }
                true
            }
            InputReplyKind::Dcs => {
                let Some(name) = command.strip_prefix(">|") else { return false };
                // A version may itself hold a `;`, which the parser split off.
                let mut version = name.to_owned();
                if !payload.is_empty() {
                    version.push(';');
                    version.push_str(payload);
                }
                self.version = answer(&version);
                true
            }
            InputReplyKind::Csi
                if command == "R"
                    && self.text_sizing == TextSizing::Asked
                    && matches!(payload.as_str(), "1;1" | "1;3") =>
            {
                self.text_sizing = TextSizing::Answered(payload == "1;3");
                true
            }
            InputReplyKind::Csi if command == "u" => {
                self.keyboard_protocol = true;
                true
            }
            InputReplyKind::Csi if command == "y" => {
                let Some((mode, state)) = payload.split_once(';') else { return false };
                let mode = match mode {
                    "1016" => PIXEL_MOUSE,
                    "2031" => COLOR_SCHEME_REPORTS,
                    "69" => SIDE_MARGINS,
                    "8" => BIDI_LAYOUT_OFF,
                    _ => return false,
                };
                // Set or reset: the mode exists and can be switched.
                let state = state.trim_end_matches('$');
                if mode == BIDI_LAYOUT_OFF {
                    self.switchable_modes &= !BIDI_LAYOUT_NEVER;
                    self.switchable_modes |= if state == "4" { BIDI_LAYOUT_NEVER } else { 0 };
                }
                if state == "2" || (state == "1" && mode != BIDI_LAYOUT_OFF) {
                    self.switchable_modes |= mode;
                } else {
                    self.switchable_modes &= !mode;
                }
                true
            }
            InputReplyKind::Csi if command == "S" => {
                self.graphics_attributes = answer(payload);
                true
            }
            InputReplyKind::Csi if command == "c" => {
                if let Some(secondary) = payload.strip_prefix('>') {
                    self.secondary_attributes = answer(secondary);
                    return true;
                }
                // Seen by every query that ends with it, so the answer is not this type's to claim.
                self.device_attributes = answer(payload);
                false
            }
            InputReplyKind::Osc if command == "10" => {
                self.default_foreground = reported_color(payload).or(self.default_foreground);
                true
            }
            InputReplyKind::Osc if command == "11" => {
                self.default_background = reported_color(payload).or(self.default_background);
                true
            }
            // Kitty answers `22:0`, which the parser leaves whole; others may answer `22;0`.
            InputReplyKind::Osc if command == "22" || command.starts_with("22:") => {
                self.answered_shapes = Some(PointerShapeNames::Css);
                true
            }
            InputReplyKind::Apc => self.observe_feature(command, payload),
            _ => false,
        }
    }

    fn observe_feature(&mut self, command: &str, payload: &str) -> bool {
        let Some(keys) = command.strip_prefix("Gi=") else { return false };
        let (image, echoed) = keys.split_once(',').unwrap_or((keys, ""));
        let Ok(image) = image.parse::<u32>() else { return false };
        let Some(question) = self
            .features
            .iter_mut()
            .find(|question| question.image.is_some_and(|id| id.get() == image))
        else {
            return false;
        };
        question.answer = if echoed.split(',').any(|key| key.starts_with("e=")) {
            KittyFeatureAnswer::Supported
        } else if payload.starts_with("ENOTSUP") {
            KittyFeatureAnswer::Unsupported
        } else {
            KittyFeatureAnswer::Unknown
        };
        self.answered_graphics = true;
        true
    }

    /// The version the terminal gave, such as `kitty(0.51.1)`.
    #[must_use]
    pub fn version(&self) -> Option<&str> {
        self.version.as_deref()
    }

    /// Whether the terminal has shown that it reads Kitty graphics commands: it answered a
    /// feature question, or it is one known to.
    #[must_use]
    pub fn speaks_graphics(&self) -> bool {
        const KNOWN: [&str; 4] = ["kitty(", "ghostty", "WezTerm", "Konsole"];
        self.answered_graphics
            || self
                .version()
                .is_some_and(|version| KNOWN.iter().any(|name| version.starts_with(name)))
    }

    /// Whether the terminal draws double, wavy, dotted and dashed underlines (SGR `4:n`). A
    /// terminal that did not report the wavy one it was given back is trusted by name.
    #[must_use]
    pub fn draws_styled_underlines(&self) -> bool {
        const KNOWN: [&str; 6] = ["kitty(", "ghostty", "VTE(", "Konsole", "WezTerm", "xterm.js("];
        self.wavy_underline.unwrap_or_else(|| {
            self.version()
                .is_some_and(|version| KNOWN.iter().any(|name| version.starts_with(name)))
        })
    }

    /// The major and minor version a Kitty named, `None` for any other terminal.
    fn kitty_minor_version(&self) -> Option<(u32, u32)> {
        let version = self.version()?.strip_prefix("kitty(")?;
        let mut parts = version.split(['.', ')']).map(str::parse::<u32>);
        match (parts.next(), parts.next()) {
            (Some(Ok(major)), Some(Ok(minor))) => Some((major, minor)),
            _ => None,
        }
    }

    /// The DECSCUSR number of the cursor shape the terminal showed when it was asked.
    #[must_use]
    pub const fn cursor_shape(&self) -> Option<u8> {
        self.cursor_shape
    }

    /// Whether this terminal prints APC commands, the graphics questions among them, as letters.
    /// Apple Terminal names no version; its secondary attributes are its own, also over SSH.
    #[must_use]
    pub fn prints_apc(&self) -> bool {
        self.version.is_none() && self.secondary_attributes.as_deref() == Some("1;95;0")
    }

    /// Whether this is Mosh, which keeps its own screen: its server sets no variable.
    #[must_use]
    pub fn is_mosh(&self) -> bool {
        self.version.is_none()
            && self.device_attributes.as_deref() == Some("62")
            && self.secondary_attributes.as_deref() == Some("1;10;0")
    }

    /// The parameters of the device-attributes reply.
    #[must_use]
    pub fn device_attributes(&self) -> Option<&str> {
        self.device_attributes.as_deref()
    }

    /// The parameters of the secondary device-attributes reply.
    #[must_use]
    pub fn secondary_attributes(&self) -> Option<&str> {
        self.secondary_attributes.as_deref()
    }

    /// The Sixel geometry reply (XTSMGRAPHICS), as `item;status;width;height`.
    #[must_use]
    pub fn graphics_attributes(&self) -> Option<&str> {
        self.graphics_attributes.as_deref()
    }

    /// Whether the terminal answered the keyboard-protocol question.
    #[must_use]
    pub const fn keyboard_protocol(&self) -> bool {
        self.keyboard_protocol
    }

    /// Whether the terminal kept a 24-bit colour it was given.
    #[must_use]
    pub const fn true_color(&self) -> bool {
        self.true_color
    }

    /// The colour the terminal draws unstyled text in.
    #[must_use]
    pub const fn default_foreground(&self) -> Option<[u8; 3]> {
        self.default_foreground
    }

    /// The colour the terminal draws behind unstyled text.
    #[must_use]
    pub const fn default_background(&self) -> Option<[u8; 3]> {
        self.default_background
    }

    /// Whether the terminal can report a change of its colour scheme.
    #[must_use]
    pub const fn color_scheme_reports(&self) -> bool {
        self.switchable_modes & COLOR_SCHEME_REPORTS != 0
    }

    /// Whether the terminal can report the mouse in pixels.
    #[must_use]
    pub const fn pixel_mouse(&self) -> bool {
        self.switchable_modes & PIXEL_MOUSE != 0
    }

    /// Whether the terminal can lay out right-to-left text and has to be asked to. One that does
    /// so already is left alone: it could not be put back without knowing what it showed.
    #[must_use]
    pub const fn bidi_layout_off(&self) -> bool {
        self.switchable_modes & BIDI_LAYOUT_OFF != 0
    }

    /// Whether the terminal is known to show right-to-left text in the order it is written: it
    /// said so, or it is xterm or Alacritty. Any other is taken to turn it, since most do.
    #[must_use]
    pub fn never_turns_text(&self) -> bool {
        self.switchable_modes & BIDI_LAYOUT_NEVER != 0
            || self
                .version()
                .map_or_else(|| self.is_alacritty(), |version| version.starts_with("XTerm("))
    }

    /// Alacritty names no version, but no other terminal has its two attribute replies.
    fn is_alacritty(&self) -> bool {
        self.device_attributes.as_deref() == Some("6")
            && self
                .secondary_attributes
                .as_deref()
                .and_then(|reply| reply.strip_prefix("0;")?.strip_suffix(";1"))
                .is_some_and(|version| !version.is_empty() && !version.contains(';'))
    }

    /// Whether the terminal can scroll a block between a left and a right margin.
    #[must_use]
    pub const fn side_margins(&self) -> bool {
        self.switchable_modes & SIDE_MARGINS != 0
    }

    /// The names this terminal takes for pointer shapes; `None` when it takes none.
    ///
    /// tmux drops OSC 22, so nothing is named under it.
    #[must_use]
    pub fn pointer_shape_names(&self) -> Option<PointerShapeNames> {
        let version = self.version.as_deref().unwrap_or_default();
        if version.starts_with("tmux") {
            None
        } else if version.starts_with("XTerm(") {
            Some(PointerShapeNames::X11)
        } else if ["ghostty", "iTerm2", "Konsole"].iter().any(|name| version.starts_with(name)) {
            Some(PointerShapeNames::Css)
        } else {
            self.answered_shapes
        }
    }

    /// Whether the terminal's background is dark; `None` until it reported one.
    ///
    /// Only the colour decides: Ghostty's own light or dark report can contradict it.
    #[must_use]
    pub fn dark_background(&self) -> Option<bool> {
        self.default_background.map(|[red, green, blue]| {
            299 * u32::from(red) + 587 * u32::from(green) + 114 * u32::from(blue) < 127_500
        })
    }

    /// What the two feature questions established together.
    #[must_use]
    pub fn kitty_features(&self) -> KittyFeatureAnswer {
        let answers = self.features.each_ref().map(|question| question.answer);
        if answers.contains(&KittyFeatureAnswer::Unsupported) {
            KittyFeatureAnswer::Unsupported
        } else if answers == [KittyFeatureAnswer::Supported; 2] {
            KittyFeatureAnswer::Supported
        } else {
            KittyFeatureAnswer::Unknown
        }
    }

    /// Whether this terminal shows no text beside pictures (xterm.js, as in VS Code).
    #[must_use]
    pub fn draws_no_text_beside_pictures(&self) -> bool {
        self.version().is_some_and(|version| version.starts_with("xterm.js("))
    }

    /// Whether this is a Rex that is not known to draw pictures correctly.
    #[must_use]
    pub fn is_rex_before_pictures(&self) -> bool {
        self.version()
            .and_then(|version| version.strip_prefix("rex"))
            .is_some_and(|version| !rex_draws_pictures(version))
    }
}

/// Whether Rex `version`, such as `1.1.0-preview.1`, is one that draws text beside, over and under
/// pictures: 1.0.1 is the oldest seen to.
#[must_use]
pub fn rex_draws_pictures(version: &str) -> bool {
    let release = version.trim().split(['-', '+', ' ']).next().unwrap_or_default();
    let mut parts = release.split('.').map(str::parse::<u32>);
    match (parts.next(), parts.next(), parts.next()) {
        (Some(Ok(major)), Some(Ok(minor)), Some(Ok(patch))) => (major, minor, patch) >= (1, 0, 1),
        _ => false,
    }
}

impl Drop for TerminalIdentity {
    fn drop(&mut self) {
        for image in self.features.iter().filter_map(|question| question.image) {
            release_active_kitty_probe_id(image);
        }
    }
}

/// The colour of an OSC 10 or 11 answer: `rgb:` or `rgba:` with one to four hex digits a part.
fn reported_color(payload: &str) -> Option<[u8; 3]> {
    let (parts, count) = match payload.strip_prefix("rgb:") {
        Some(parts) => (parts, 3),
        None => (payload.strip_prefix("rgba:")?, 4),
    };
    let parts = parts.split('/').map(color_part).collect::<Option<Vec<u8>>>()?;
    if parts.len() != count {
        return None;
    }
    parts.first_chunk::<3>().copied()
}

fn color_part(digits: &str) -> Option<u8> {
    if !(1..=4).contains(&digits.len()) || !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let most = (1_u32 << (4 * digits.len())) - 1;
    let value = u32::from_str_radix(digits, 16).ok()?;
    u8::try_from((value * 255 + most / 2) / most).ok()
}

/// A reply as the host may show it: no control characters, bounded, never empty.
fn answer(reply: &str) -> Option<String> {
    let mut kept = reply.replace(char::is_control, "");
    kept.truncate(kept.floor_char_boundary(MAX_ANSWER_BYTES));
    (!kept.is_empty()).then_some(kept)
}

#[cfg(test)]
mod identity_tests {
    use super::*;
    use crate::InputParser;

    fn replies(bytes: &[u8]) -> Vec<TerminalInputEvent> {
        InputParser::new().feed(bytes, 1).events
    }

    fn feature_ids(query: &[u8]) -> Vec<u32> {
        String::from_utf8_lossy(query)
            .split("a=q,i=")
            .skip(1)
            .filter_map(|part| part.split(',').next()?.parse().ok())
            .collect()
    }

    fn observe(identity: &mut TerminalIdentity, bytes: &[u8]) {
        for record in replies(bytes) {
            identity.observe(&record);
        }
    }

    #[test]
    fn the_cursor_after_a_scaled_space_decides_text_sizing() {
        let asked = |replies: &[u8]| {
            let mut identity = TerminalIdentity::default();
            identity.query(IdentityQuestions { text_sizing: true, ..IdentityQuestions::default() });
            observe(&mut identity, replies);
            identity.draws_scaled_text()
        };
        assert!(asked(b"\x1b[?1;3R"));
        assert!(!asked(b"\x1b[?1;1R"));
        assert!(!asked(b""), "silence from a terminal without a version");
        assert!(asked(b"\x1bP>|kitty(0.42.0)\x1b\\"));
        assert!(!asked(b"\x1bP>|kitty(0.42.0)\x1b\\\x1b[?1;1R"), "the answer outranks the name");
    }

    #[test]
    fn the_answers_name_the_cursor_shape_apple_terminal_and_mosh() {
        let after = |replies: &[u8]| {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, replies);
            identity
        };
        assert_eq!(after(b"\x1bP1$r2 q\x1b\\").cursor_shape(), Some(2));
        assert!(!after(b"\x1bP1$r2 q\x1b\\").true_color());
        assert!(after(b"\x1b[>1;95;0c\x1b[?1;2c").prints_apc());
        assert!(!after(b"\x1b[>41;390;0c\x1b[?64;1c").prints_apc());
        assert!(after(b"\x1b[>1;10;0c\x1b[?62c").is_mosh());
        assert!(!after(b"\x1b[>1;10;0c\x1b[?62;22c").is_mosh());
    }

    #[test]
    fn only_a_kitty_before_0_40_is_refused_text_sizing() {
        let drawn = |version: &str| {
            let mut identity = TerminalIdentity::default();
            identity.version = Some(version.into());
            identity.draws_scaled_text()
        };
        assert!(!drawn("kitty(0.32.2)"));
        assert!(!drawn("kitty(0.39.1)"));
        assert!(drawn("kitty(0.40.0)"));
        assert!(drawn("kitty(1.0.0)"));
        assert!(TerminalIdentity::default().draws_scaled_text());
    }

    #[test]
    fn version_and_keyboard_replies_name_the_terminal() {
        let mut identity = TerminalIdentity::default();
        observe(&mut identity, b"\x1bP>|xterm.js(5.6.0-beta)\x1b\\\x1b[?0u");
        assert_eq!(identity.version(), Some("xterm.js(5.6.0-beta)"));
        assert!(identity.keyboard_protocol());
        assert!(identity.draws_no_text_beside_pictures());
        assert!(!identity.is_rex_before_pictures());
    }

    #[test]
    fn a_rex_draws_pictures_from_1_0_1_on() {
        for (version, before) in [
            ("rex 0.9.0", true),
            ("rex 1.0.0", true),
            ("rex 1.0", true),
            ("rex dev", true),
            ("rex", true),
            ("rex 1.0.1", false),
            ("rex 1.0.10", false),
            ("rex 1.1.0-preview.1", false),
            ("rex 2.0.0+abc", false),
            ("kitty(0.32.2)", false),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, format!("\x1bP>|{version}\x1b\\").as_bytes());
            assert_eq!(identity.is_rex_before_pictures(), before, "{version}");
        }
        assert!(!TerminalIdentity::default().is_rex_before_pictures());
    }

    #[test]
    fn attribute_replies_are_told_apart() {
        let mut identity = TerminalIdentity::default();
        observe(&mut identity, b"\x1b[>1;115;0c\x1b[?2;0;1000;1000S\x1b[?62;1;4c");
        assert_eq!(identity.secondary_attributes(), Some("1;115;0"));
        assert_eq!(identity.graphics_attributes(), Some("2;0;1000;1000"));
        assert_eq!(identity.device_attributes(), Some("62;1;4"));
        assert!(!identity.keyboard_protocol());
    }

    #[test]
    fn only_terminals_that_take_pointer_shapes_are_given_names() {
        use PointerShapeNames::{Css, X11};
        for (reply, names) in [
            (&b"\x1b]22:0\x1b\\"[..], Some(Css)),
            (b"\x1b]22;0\x1b\\", Some(Css)),
            (b"\x1bP>|ghostty 1.2.0\x1b\\", Some(Css)),
            (b"\x1bP>|iTerm2 3.5.0\x1b\\", Some(Css)),
            (b"\x1bP>|Konsole 25.04\x1b\\", Some(Css)),
            (b"\x1bP>|XTerm(390)\x1b\\", Some(X11)),
            (b"\x1bP>|tmux 3.4\x1b\\\x1b]22:0\x1b\\", None),
            (b"\x1bP>|foot(1.16.2)\x1b\\", None),
            (b"", None),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, reply);
            assert_eq!(identity.pointer_shape_names(), names, "{}", String::from_utf8_lossy(reply));
        }
    }

    #[test]
    fn only_a_kept_24_bit_colour_is_true_colour() {
        for (reply, expected) in [
            (&b"\x1bP1$r0;38:2:1:2:3m\x1b\\"[..], true),
            (b"\x1bP1$r38:2::1:2:3m\x1b\\", true),
            (b"\x1bP1$r0;38;2;1;2;3m\x1b\\", true),
            (b"\x1bP1$r38;2;1;2;3m\x1b\\", true),
            (b"\x1bP1$r0;38:5:16m\x1b\\", false),
            (b"\x1bP1$r0m\x1b\\", false),
            (b"\x1bP0$r\x1b\\", false),
            (b"", false),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, reply);
            assert_eq!(identity.true_color(), expected, "{}", String::from_utf8_lossy(reply));
            assert_eq!(identity.version(), None);
        }
    }

    #[test]
    fn the_colour_question_resets_the_colour_it_set() {
        let mut identity = TerminalIdentity::default();
        let asked = String::from_utf8(
            identity.query(IdentityQuestions { settings: true, ..IdentityQuestions::default() }),
        )
        .expect("ascii");
        assert!(asked.contains("\x1b[38;2;1;2;3m\x1bP$qm\x1b\\\x1b[m"), "{asked:?}");
        assert!(asked.ends_with("\x1bP$q q\x1b\\"), "{asked:?}");
        let plain = String::from_utf8(identity.query(IdentityQuestions::default())).expect("ascii");
        assert!(!plain.contains("$q"), "{plain:?}");
    }

    #[test]
    fn an_underline_style_is_used_only_where_the_terminal_draws_it() {
        for (replies, drawn) in [
            // Recorded: the answer to bold with a wavy underline, after the version.
            (&b"\x1bP>|kitty(0.32.2)\x1b\\\x1bP1$r22;1;4:3m\x1b\\"[..], true),
            (b"\x1bP>|foot(1.16.2)\x1b\\\x1bP1$r0;1;4m\x1b\\", false),
            (b"\x1bP>|XTerm(390)\x1b\\\x1bP1$r0;1;90m\x1b\\", false),
            (b"\x1bP>|mlterm(3.9.3)\x1b\\\x1bP1$r0;1;3;4m\x1b\\", false),
            (b"\x1bP>|VTE(7600)\x1b\\\x1bP0$r\x1b\\", true),
            (b"\x1bP>|xterm.js(6.1.0-beta.304)\x1b\\\x1bP1$r0m\x1b\\", true),
            (b"\x1bP>|tmux 3.4\x1b\\", false),
            (b"", false),
            // An answer outranks a name, in either order, and the colour's answer proves nothing.
            (b"\x1bP1$r0;1m\x1b\\\x1bP>|kitty(0.10.0)\x1b\\", false),
            (b"\x1bP1$r0;38;2;1;2;3m\x1b\\", false),
            (b"\x1bP1$r0;1;4:3m\x1b\\\x1bP1$r0;38;2;1;2;3m\x1b\\", true),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, replies);
            let shown = String::from_utf8_lossy(replies);
            assert_eq!(identity.draws_styled_underlines(), drawn, "{shown:?}");
        }
    }

    #[test]
    fn side_margins_are_used_only_where_the_terminal_can_switch_them() {
        for (reply, switched) in [
            (&b"\x1b[?69;2$y"[..], true),
            (b"\x1b[?69;1$y", true),
            (b"\x1b[?69;0$y", false),
            (b"\x1b[?69;4$y", false),
            (b"\x1b[?1016;2$y", false),
            (b"", false),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, reply);
            assert_eq!(identity.side_margins(), switched, "{}", String::from_utf8_lossy(reply));
        }
    }

    #[test]
    fn only_a_terminal_whose_bidi_layout_is_off_is_asked_to_switch_it_on() {
        for (reply, off) in [
            (&b"\x1b[8;2$y"[..], true),
            (b"\x1b[8;1$y", false),
            (b"\x1b[8;0$y", false),
            (b"\x1b[8;3$y", false),
            (b"\x1b[8;4$y", false),
            (b"\x1b[?8;2$y", false),
            (b"", false),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, reply);
            assert_eq!(identity.bidi_layout_off(), off, "{}", String::from_utf8_lossy(reply));
        }
    }

    #[test]
    fn only_a_terminal_known_to_turn_no_text_is_sent_it_as_it_is_seen() {
        for (replies, never) in [
            (&b"\x1bP>|XTerm(390)\x1b\\\x1b[>41;390;0c\x1b[?64;1;2c"[..], true),
            (b"\x1b[>0;2300;1c\x1b[?6c", true),
            (b"\x1b[8;4$y", true),
            (b"\x1b[8;1$y", false),
            (b"\x1b[8;4$y\x1b[8;2$y", false),
            (b"\x1b[>0;276;0c\x1b[?1;2c\x1bP>|xterm.js(6.1.0)\x1b\\", false),
            (b"\x1bP>|VTE(7600)\x1b\\\x1b[>61;7600;1c\x1b[?61;1;21;22c", false),
            (b"\x1bP>|kitty(0.32.2)\x1b\\\x1b[>1;4000;32c\x1b[?62;c", false),
            (b"\x1bP>|Konsole 23.08.5\x1b\\\x1b[>1;115;0c\x1b[?62;1;4c", false),
            (b"\x1b[?6c", false),
            (b"", false),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, replies);
            assert_eq!(identity.never_turns_text(), never, "{}", String::from_utf8_lossy(replies));
        }
    }

    #[test]
    fn default_colour_answers_give_the_colours_and_the_scheme() {
        for (reply, background, dark) in [
            (&b"\x1b]11;rgb:1e1e/1e1e/2e2e\x07"[..], Some([30, 30, 46]), Some(true)),
            (b"\x1b]11;rgb:ffff/ffff/ffff\x1b\\", Some([255, 255, 255]), Some(false)),
            (b"\x1b]11;rgb:ff/ff/dd\x07", Some([255, 255, 221]), Some(false)),
            (b"\x1b]11;rgb:f/0/8\x07", Some([255, 0, 136]), Some(true)),
            (b"\x1b]11;rgba:0000/0000/0000/8080\x1b\\", Some([0, 0, 0]), Some(true)),
            (b"\x1b]11;rgb:ffff/ffff\x07", None, None),
            (b"\x1b]11;rgb:fffff/0/0\x07", None, None),
            (b"\x1b]11;rgb:+f/00/00\x07", None, None),
            (b"\x1b]11;white\x07", None, None),
            (b"", None, None),
        ] {
            let mut identity = TerminalIdentity::default();
            observe(&mut identity, reply);
            let shown = String::from_utf8_lossy(reply);
            assert_eq!(identity.default_background(), background, "{shown:?}");
            assert_eq!(identity.dark_background(), dark, "{shown:?}");
            assert_eq!(identity.default_foreground(), None, "{shown:?}");
        }
    }

    #[test]
    fn a_later_background_replaces_the_first_and_a_malformed_one_does_not() {
        let mut identity = TerminalIdentity::default();
        observe(&mut identity, b"\x1b]10;rgb:0000/0000/0000\x07\x1b]11;rgb:ffff/ffff/ffff\x07");
        assert_eq!(identity.default_foreground(), Some([0, 0, 0]));
        assert_eq!(identity.dark_background(), Some(false));
        observe(&mut identity, b"\x1b]11;rgb:0000/0000/0000\x07\x1b]11;?\x07");
        assert_eq!(identity.dark_background(), Some(true));
    }

    #[test]
    fn feature_answers_need_the_echoed_key_from_both_questions() {
        for (first, second, expected) in [
            ("e=T,C=1,U=1;OK", "e=p,z=-1;OK", KittyFeatureAnswer::Supported),
            ("e=T,U=1;OK", ";EINVAL:x", KittyFeatureAnswer::Unknown),
            (";ENOTSUP", "e=p,z=-1;OK", KittyFeatureAnswer::Unsupported),
        ] {
            let mut identity = TerminalIdentity::default();
            let ids = feature_ids(
                &identity
                    .query(IdentityQuestions { graphics: true, ..IdentityQuestions::default() }),
            );
            for (id, answer) in ids.iter().zip([first, second]) {
                let separator = if answer.starts_with(';') { "" } else { "," };
                observe(&mut identity, format!("\x1b_Gi={id}{separator}{answer}\x1b\\").as_bytes());
            }
            assert_eq!(identity.kitty_features(), expected, "{first} / {second}");
        }
    }
}
