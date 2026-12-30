//! Unicode profiles, grapheme segmentation and cell widths. The engine reaches the Unicode
//! tables only through this module.

use unicode_bidi::BidiClass;
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

// A dependency update must fail here before new tables silently change persisted cell geometry.
const _: () = assert!(unicode_segmentation::UNICODE_VERSION.0 == 17);
const _: () = assert!(unicode_segmentation::UNICODE_VERSION.1 == 0);
const _: () = assert!(unicode_segmentation::UNICODE_VERSION.2 == 0);
const _: () = assert!(unicode_width::UNICODE_VERSION.0 == 17);
const _: () = assert!(unicode_width::UNICODE_VERSION.1 == 0);
const _: () = assert!(unicode_width::UNICODE_VERSION.2 == 0);

/// The Unicode version used by the SyTUI text profile.
pub const SYTUI_UNICODE_VERSION: &str = "17.0.0";
/// The extended grapheme-break revision used by the SyTUI text profile.
pub const SYTUI_GRAPHEME_REVISION: &str = "47";
/// The line-break revision reserved by the SyTUI text profile.
pub const SYTUI_LINE_BREAK_REVISION: &str = "55";
/// The East Asian Width revision used by the SyTUI text profile.
pub const SYTUI_EAST_ASIAN_WIDTH_REVISION: &str = "44";
/// The profile's horizontal tab stop size.
pub const SYTUI_TAB_SIZE: usize = 4;
/// Maximum UTF-8 payload admitted by the retained protocol.
pub const MAX_UNICODE_INPUT_BYTES: usize = sytui_protocol::MAX_TEXT_BYTES as usize;
/// Maximum number of clusters that one admitted payload can contain.
pub const MAX_UNICODE_CLUSTERS: usize = MAX_UNICODE_INPUT_BYTES;

/// A versioned SyTUI Unicode profile.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct UnicodeProfile {
    /// Stable profile identity used by cross-runtime contracts.
    pub id: &'static str,
    /// Unicode release represented by the profile's tables.
    pub unicode_version: &'static str,
    /// Unicode grapheme-break data revision.
    pub grapheme_revision: &'static str,
    /// Unicode line-break data revision reserved by the profile.
    pub line_break_revision: &'static str,
    /// Unicode East Asian Width data revision.
    pub east_asian_width_revision: &'static str,
    /// Width assigned to East Asian Ambiguous characters.
    pub ambiguous_width: u8,
    /// Horizontal tab stop size in terminal cells.
    pub tab_size: usize,
    /// Hash of the canonical profile metadata and Unicode source hashes.
    pub hash: &'static str,
}

/// The default profile, which treats East Asian Ambiguous characters as one
/// terminal cell.
pub const DEFAULT_UNICODE_PROFILE: UnicodeProfile = UnicodeProfile {
    id: "sytui-unicode-17-narrow-v1",
    unicode_version: SYTUI_UNICODE_VERSION,
    grapheme_revision: SYTUI_GRAPHEME_REVISION,
    line_break_revision: SYTUI_LINE_BREAK_REVISION,
    east_asian_width_revision: SYTUI_EAST_ASIAN_WIDTH_REVISION,
    ambiguous_width: 1,
    tab_size: SYTUI_TAB_SIZE,
    hash: "cd006bbe3a24d5834634e93e0dd679d8f04f050371d7aa8f07e553642d8a9a47",
};

/// The profile for terminals that render East Asian Ambiguous characters as
/// two cells.
pub const CJK_WIDE_UNICODE_PROFILE: UnicodeProfile = UnicodeProfile {
    id: "sytui-unicode-17-cjk-wide-v1",
    unicode_version: SYTUI_UNICODE_VERSION,
    grapheme_revision: SYTUI_GRAPHEME_REVISION,
    line_break_revision: SYTUI_LINE_BREAK_REVISION,
    east_asian_width_revision: SYTUI_EAST_ASIAN_WIDTH_REVISION,
    ambiguous_width: 2,
    tab_size: SYTUI_TAB_SIZE,
    hash: "32bc84e3c54a0541a03eb05769af803f4c2dd17a037fb062341da903aed4793f",
};

const MAX_PROFILE_TAB_SIZE: usize = 64;

fn is_supported_profile(profile: UnicodeProfile) -> bool {
    profile.tab_size <= MAX_PROFILE_TAB_SIZE
        && (profile == DEFAULT_UNICODE_PROFILE || profile == CJK_WIDE_UNICODE_PROFILE)
}

/// Whether `text`, one grapheme or a few of one word, reads from right to left.
#[must_use]
pub fn reads_right_to_left(text: &str) -> bool {
    text.chars().next().is_some_and(|first| {
        matches!(unicode_bidi::bidi_class(first), BidiClass::R | BidiClass::AL)
    })
}

/// Extended grapheme clusters in `text`.
#[must_use]
pub fn grapheme_count(text: &str) -> usize {
    text.graphemes(true).count()
}

/// # Errors
///
/// Returns [`UnicodeInputError`] when `profile` is not one of the canonical profiles.
pub fn validate_unicode_profile(profile: UnicodeProfile) -> Result<(), UnicodeInputError> {
    if is_supported_profile(profile) { Ok(()) } else { Err(UnicodeInputError::invalid_profile()) }
}

/// Return a known profile by its stable identity.
#[must_use]
pub fn unicode_profile(id: &str) -> Option<UnicodeProfile> {
    if id == DEFAULT_UNICODE_PROFILE.id {
        Some(DEFAULT_UNICODE_PROFILE)
    } else if id == CJK_WIDE_UNICODE_PROFILE.id {
        Some(CJK_WIDE_UNICODE_PROFILE)
    } else {
        None
    }
}

/// Return the default SyTUI Unicode profile.
#[must_use]
pub const fn default_unicode_profile() -> UnicodeProfile {
    DEFAULT_UNICODE_PROFILE
}

impl UnicodeProfile {
    /// Return the Unicode table width for one grapheme under this profile.
    #[must_use]
    pub fn cell_width(self, grapheme: &str) -> usize {
        if !is_supported_profile(self) {
            return 0;
        }
        let component_width =
            grapheme.chars().map(|character| self.character_width(character)).max().unwrap_or(0);
        let has_zero_width_component =
            grapheme.chars().any(|character| self.character_width(character) == 0);
        let has_emoji_ligature = grapheme.contains('\u{200d}')
            || grapheme.contains('\u{20e3}')
            || grapheme.contains('\u{fe0f}')
            || grapheme.chars().filter(|character| is_regional_indicator(*character)).count() >= 2;
        // One letter with marks takes one cell, though the width tables count some marks on their
        // own. A conjunct of several letters of an Indian script takes two.
        // shortcut: other scripts with conjuncts (Khmer, Balinese) stay at one cell, as the width
        // tables treat their subscripts in ways the JavaScript side cannot mirror.
        let letters = grapheme.chars().filter(|c| self.character_width(*c) > 0).count();
        let conjunct =
            letters > 1 && grapheme.starts_with(|c| ('\u{0900}'..='\u{0d7f}').contains(&c));
        let width = if self.ambiguous_width == 2 { grapheme.width_cjk() } else { grapheme.width() };
        if has_zero_width_component && component_width <= 1 && !has_emoji_ligature {
            width.min(if conjunct { 2 } else { 1 })
        } else {
            width
        }
    }

    fn character_width(self, character: char) -> usize {
        if self.ambiguous_width == 2 {
            character.width_cjk().unwrap_or(0)
        } else {
            character.width().unwrap_or(0)
        }
    }
}

/// The kind of a bounded, display-ready grapheme cluster.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnicodeClusterKind {
    /// Ordinary text, including a valid grapheme with a non-ASCII width.
    Text,
    /// Horizontal tab expanded to the next profile tab stop.
    Tab,
    /// A mandatory line ending, represented structurally rather than visibly.
    HardBreak,
    /// A C0/C1 or bidi control rendered as a visible escaped token.
    Control,
    /// A malformed UTF-8 byte replaced with U+FFFD.
    Replacement,
}

/// One display-ready grapheme cluster with source byte offsets.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnicodeCluster {
    /// Display text. Tabs and hard breaks have empty text.
    pub text: String,
    /// Inclusive source byte offset.
    pub source_start: usize,
    /// Exclusive source byte offset.
    pub source_end: usize,
    /// Number of terminal cells occupied by this cluster.
    pub width: usize,
    /// Structural or visible interpretation of this cluster.
    pub kind: UnicodeClusterKind,
}

/// Segmentation output from the bounded UTF-8 admission seam.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UnicodeText {
    profile: UnicodeProfile,
    clusters: Vec<UnicodeCluster>,
    source_length: usize,
    malformed_count: usize,
}

impl UnicodeText {
    /// Return the profile used for segmentation and widths.
    #[must_use]
    pub const fn profile(&self) -> UnicodeProfile {
        self.profile
    }

    /// Return display-ready clusters in source order.
    #[must_use]
    pub fn clusters(&self) -> &[UnicodeCluster] {
        &self.clusters
    }

    /// Return the source length in bytes, before malformed replacement.
    #[must_use]
    pub const fn source_length(&self) -> usize {
        self.source_length
    }

    /// Return the count of malformed source bytes replaced by U+FFFD.
    #[must_use]
    pub const fn malformed_count(&self) -> usize {
        self.malformed_count
    }
}

/// Segment UTF-8, replacing malformed bytes one byte at a time.
///
/// The retained protocol admits at most [`MAX_UNICODE_INPUT_BYTES`] bytes. Use
/// [`try_segment_utf8`] at an untrusted boundary when that limit must be
/// enforced before allocating the decoded representation.
#[must_use]
pub fn segment_utf8(input: &[u8], profile: UnicodeProfile) -> UnicodeText {
    segment_utf8_at(input, profile, 0)
}

/// Error returned when an input exceeds the native Unicode admission bound.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct UnicodeInputError {
    actual: usize,
    maximum: usize,
    profile_invalid: bool,
}

impl UnicodeInputError {
    /// Create an error reporting an input size against its bound.
    #[must_use]
    pub const fn new(actual: usize, maximum: usize) -> Self {
        Self { actual, maximum, profile_invalid: false }
    }

    const fn invalid_profile() -> Self {
        Self { actual: 0, maximum: 0, profile_invalid: true }
    }

    /// Return the rejected input length in bytes.
    #[must_use]
    pub const fn actual(self) -> usize {
        self.actual
    }

    /// Return the maximum admitted input length in bytes.
    #[must_use]
    pub const fn maximum(self) -> usize {
        self.maximum
    }

    /// Return whether the supplied Unicode profile was not a supported
    /// canonical profile.
    #[must_use]
    pub const fn is_profile_invalid(self) -> bool {
        self.profile_invalid
    }
}

impl std::fmt::Display for UnicodeInputError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.profile_invalid {
            f.write_str("Unicode profile is unsupported or malformed")
        } else {
            write!(f, "Unicode input exceeds {} bytes", self.maximum)
        }
    }
}

impl std::error::Error for UnicodeInputError {}

/// Segment UTF-8 after enforcing the retained text-size bound.
///
/// # Errors
///
/// Returns an error when `profile` is unsupported or `input` exceeds the bound.
pub fn try_segment_utf8(
    input: &[u8],
    profile: UnicodeProfile,
) -> Result<UnicodeText, UnicodeInputError> {
    validate_unicode_profile(profile)?;
    if input.len() > MAX_UNICODE_INPUT_BYTES {
        return Err(UnicodeInputError::new(input.len(), MAX_UNICODE_INPUT_BYTES));
    }
    Ok(segment_utf8(input, profile))
}

/// Segment UTF-8 starting at terminal column `initial_column`, which sets the tab stops.
/// An unsupported profile yields no clusters.
#[must_use]
pub fn segment_utf8_at(
    input: &[u8],
    profile: UnicodeProfile,
    initial_column: usize,
) -> UnicodeText {
    if !is_supported_profile(profile) {
        return UnicodeText {
            profile: DEFAULT_UNICODE_PROFILE,
            clusters: Vec::new(),
            source_length: input.len(),
            malformed_count: 0,
        };
    }
    let decoded = decode_utf8(input);
    let mut clusters = Vec::with_capacity(decoded.units.len().min(MAX_UNICODE_CLUSTERS));
    let mut unit_index = 0;
    let mut column = initial_column;
    for (byte_start, grapheme) in decoded.text.grapheme_indices(true) {
        let byte_end = byte_start + grapheme.len();
        let cluster_start = unit_index;
        while decoded.units.get(unit_index).is_some_and(|unit| unit.normalized_start < byte_start) {
            unit_index += 1;
        }
        while decoded.units.get(unit_index).is_some_and(|unit| unit.normalized_end <= byte_end) {
            unit_index += 1;
        }
        let cluster_units = &decoded.units[cluster_start..unit_index];
        if let Some(cluster) = materialize_cluster(grapheme, cluster_units, profile, &mut column) {
            clusters.push(cluster);
        }
    }
    UnicodeText {
        profile,
        clusters,
        source_length: input.len(),
        malformed_count: decoded.malformed_count,
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct DecodedUnit {
    pub normalized_start: usize,
    pub normalized_end: usize,
    pub source_start: usize,
    pub source_end: usize,
    pub replacement: bool,
}

#[derive(Debug)]
pub(crate) struct DecodedText {
    pub text: String,
    pub units: Vec<DecodedUnit>,
    malformed_count: usize,
}

pub(crate) fn decode_utf8(input: &[u8]) -> DecodedText {
    // The exact sizes of well-formed text: a unit for each byte that does not continue a character.
    let starts = input.iter().filter(|&&byte| byte & 0xc0 != 0x80).count();
    let mut text = String::with_capacity(input.len());
    let mut units = Vec::with_capacity(starts);
    let mut malformed_count = 0;
    let mut source_start = 0;
    let mut push = |character: char, length: usize, replacement: bool| {
        let normalized_start = text.len();
        text.push(character);
        units.push(DecodedUnit {
            normalized_start,
            normalized_end: text.len(),
            source_start,
            source_end: source_start + length,
            replacement,
        });
        source_start += length;
    };
    for chunk in input.utf8_chunks() {
        for character in chunk.valid().chars() {
            push(character, character.len_utf8(), false);
        }
        for _ in chunk.invalid() {
            push('\u{fffd}', 1, true);
        }
        malformed_count += chunk.invalid().len();
    }
    DecodedText { text, units, malformed_count }
}

fn materialize_cluster(
    grapheme: &str,
    units: &[DecodedUnit],
    profile: UnicodeProfile,
    column: &mut usize,
) -> Option<UnicodeCluster> {
    let first = units.first()?;
    let last = units.last()?;
    let source_start = first.source_start;
    let source_end = last.source_end;
    if is_hard_break(grapheme) {
        *column = 0;
        return Some(UnicodeCluster {
            text: String::new(),
            source_start,
            source_end,
            width: 0,
            kind: UnicodeClusterKind::HardBreak,
        });
    }
    if grapheme == "\t" {
        let tab_size = profile.tab_size.max(1);
        let width = tab_size - (*column % tab_size);
        *column = column.saturating_add(width);
        return Some(UnicodeCluster {
            text: " ".repeat(width),
            source_start,
            source_end,
            width,
            kind: UnicodeClusterKind::Tab,
        });
    }
    let marks = grapheme.chars().all(is_directional_mark);
    if marks || grapheme.chars().all(is_zero_width_format) {
        // Nothing of it is drawn: it keeps its place in the source (copying, caret offsets) and
        // takes no cell.
        return Some(UnicodeCluster {
            text: if marks { String::new() } else { grapheme.to_owned() },
            source_start,
            source_end,
            width: 0,
            kind: if marks { UnicodeClusterKind::Control } else { UnicodeClusterKind::Text },
        });
    }
    if grapheme.chars().all(|character| character.is_control() || is_bidi_control(character)) {
        let text = grapheme.chars().map(escape_control).collect::<String>();
        let width = text.chars().count();
        *column = column.saturating_add(width);
        return Some(UnicodeCluster {
            text,
            source_start,
            source_end,
            width,
            kind: UnicodeClusterKind::Control,
        });
    }
    let kind = if units.iter().any(|unit| unit.replacement) {
        UnicodeClusterKind::Replacement
    } else {
        UnicodeClusterKind::Text
    };
    let width = profile.cell_width(grapheme).max(1);
    *column = column.saturating_add(width);
    Some(UnicodeCluster { text: grapheme.to_owned(), source_start, source_end, width, kind })
}

fn is_hard_break(grapheme: &str) -> bool {
    grapheme == "\r\n" || {
        let mut characters = grapheme.chars();
        characters.next().is_some_and(is_line_break) && characters.next().is_none()
    }
}

/// A character that always ends a line: the mandatory breaks of UAX #14 (LF, CR, VT, FF, NEL, LS
/// and PS). Measuring and painting share it, so a box is as tall as the text drawn in it.
#[must_use]
pub const fn is_line_break(character: char) -> bool {
    matches!(
        character,
        '\n' | '\r' | '\u{000b}' | '\u{000c}' | '\u{0085}' | '\u{2028}' | '\u{2029}'
    )
}

/// Implicit marks and isolates: ordinary in Arabic and Hebrew text and around the variables of
/// formatted messages. Embeddings and overrides stay visible, because they can disguise text.
const fn is_directional_mark(character: char) -> bool {
    matches!(character, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2066}'..='\u{2069}')
}

/// Zero-width space, non-joiner, joiner, word joiner and byte order mark standing on their own.
const fn is_zero_width_format(character: char) -> bool {
    matches!(character, '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}')
}

fn is_bidi_control(character: char) -> bool {
    // The same set the diagnostic sanitizer escapes; other format characters stay.
    matches!(
        character,
        '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
    )
}

fn is_regional_indicator(character: char) -> bool {
    ('\u{1f1e6}'..='\u{1f1ff}').contains(&character)
}

fn escape_control(character: char) -> String {
    if character == '\u{1b}' {
        String::from("\\x1B")
    } else {
        format!("\\u{{{:X}}}", u32::from(character))
    }
}

#[cfg(test)]
mod tests {
    use super::{
        CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, UnicodeClusterKind, UnicodeProfile,
        default_unicode_profile, segment_utf8_at,
    };

    #[test]
    fn a_zero_width_space_takes_no_cell_and_keeps_its_place() {
        let value = super::segment_utf8("a\u{200b}b".as_bytes(), default_unicode_profile());
        let widths = value.clusters().iter().map(|c| c.width).collect::<Vec<_>>();
        assert_eq!(widths, [1, 0, 1]);
        assert_eq!(value.clusters()[1].source_end, 4);
    }

    #[test]
    fn marks_and_isolates_take_no_cell_and_overrides_stay_visible() {
        let profile = default_unicode_profile();
        let text = "a\u{61c}\u{200e}\u{200f}\u{2066}\u{2069}b";
        let value = super::segment_utf8(text.as_bytes(), profile);
        assert_eq!(value.clusters().iter().map(|c| c.width).sum::<usize>(), 2);
        let value = super::segment_utf8("a\u{202e}b".as_bytes(), profile);
        assert_eq!(value.clusters()[1].text, "\\u{202E}");
    }

    #[test]
    fn malformed_bytes_are_replaced_one_byte_at_a_time() {
        let value = super::segment_utf8(&[0xc3, 0x28, b'a'], default_unicode_profile());

        assert_eq!(value.malformed_count(), 1);
        assert_eq!(value.source_length(), 3);
        assert_eq!(value.clusters()[0].text, "�");
        assert_eq!(value.clusters()[0].source_start, 0);
        assert_eq!(value.clusters()[0].source_end, 1);
        assert_eq!(value.clusters()[0].kind, UnicodeClusterKind::Replacement);
        assert_eq!(value.clusters()[1].text, "(");
        assert_eq!(value.clusters()[2].text, "a");
    }

    #[test]
    fn tabs_follow_profile_stops_and_crlf_is_one_hard_break() {
        let value = segment_utf8_at(b"A\tB\r\nC", default_unicode_profile(), 0);
        let clusters = value.clusters();

        assert_eq!(clusters[1].kind, UnicodeClusterKind::Tab);
        assert_eq!(clusters[1].text, "   ");
        assert_eq!(clusters[3].kind, UnicodeClusterKind::HardBreak);
        assert_eq!(clusters[3].width, 0);
        assert_eq!(clusters[4].source_start, 5);
    }

    #[test]
    fn profiles_keep_ambiguous_width_distinct() {
        let narrow = super::segment_utf8("·".as_bytes(), default_unicode_profile());
        let wide = super::segment_utf8("·".as_bytes(), CJK_WIDE_UNICODE_PROFILE);

        assert_eq!(narrow.clusters()[0].width, 1);
        assert_eq!(wide.clusters()[0].width, 2);
    }

    #[test]
    fn forged_profile_metadata_is_rejected_before_materialization() {
        let forged_metadata = UnicodeProfile {
            id: DEFAULT_UNICODE_PROFILE.id,
            unicode_version: "16.0.0",
            grapheme_revision: DEFAULT_UNICODE_PROFILE.grapheme_revision,
            line_break_revision: DEFAULT_UNICODE_PROFILE.line_break_revision,
            east_asian_width_revision: DEFAULT_UNICODE_PROFILE.east_asian_width_revision,
            ambiguous_width: DEFAULT_UNICODE_PROFILE.ambiguous_width,
            tab_size: DEFAULT_UNICODE_PROFILE.tab_size,
            hash: DEFAULT_UNICODE_PROFILE.hash,
        };
        let mut forged_tab = DEFAULT_UNICODE_PROFILE;
        forged_tab.tab_size = usize::MAX;

        for forged in [forged_metadata, forged_tab] {
            assert!(!super::is_supported_profile(forged));
            assert_eq!(forged.cell_width("a"), 0);
            let value = segment_utf8_at(b"\t", forged, 0);
            assert_eq!(value.clusters().len(), 0);
            assert_eq!(value.profile(), DEFAULT_UNICODE_PROFILE);
            let error = super::try_segment_utf8(b"\t", forged).expect_err("forged profile");
            assert!(error.is_profile_invalid());
        }
    }

    #[test]
    fn canonical_profiles_are_accepted_by_the_guard() {
        for profile in [DEFAULT_UNICODE_PROFILE, CJK_WIDE_UNICODE_PROFILE] {
            assert!(super::is_supported_profile(profile));
            super::try_segment_utf8(b"\t", profile).unwrap();
            assert_eq!(segment_utf8_at(b"\t", profile, 0).clusters()[0].width, 4);
        }
    }
}
