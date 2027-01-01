//! Font database: bundled OFL faces, user fonts, system fonts, fallback.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

use fontdb::{Database, Family, ID, Query, Source, Stretch, Style, Weight};
use harfrust::{Script, Tag};
use skrifa::Font;

use super::color::Pictures;
use super::installed::{Look, installed, script_of, suited};

type FileBytes = Arc<dyn AsRef<[u8]> + Send + Sync>;

static INTER: &[u8] = include_bytes!("../../assets/fonts/Inter-Variable.ttf");
static INTER_ITALIC: &[u8] = include_bytes!("../../assets/fonts/Inter-Variable-Italic.ttf");
static MONO: &[u8] = include_bytes!("../../assets/fonts/JetBrainsMono-Variable.ttf");
static MONO_ITALIC: &[u8] = include_bytes!("../../assets/fonts/JetBrainsMono-Variable-Italic.ttf");
static CJK: &[u8] = include_bytes!("../../assets/fonts/NotoSansSC-Subset.otf");
static ARABIC: &[u8] = include_bytes!("../../assets/fonts/NotoSansArabic-Subset.ttf");
static EMOJI: &[u8] = include_bytes!("../../assets/fonts/NotoColorEmoji-Subset.ttf");

const MIN_WEIGHT: u16 = 100;
const MAX_WEIGHT: u16 = 900;
/// The lightest weight that counts as bold: a lighter face is thickened for it, as in browsers.
const BOLD: u16 = 600;

/// Error from loading fonts or resolving a request.
#[derive(Clone, Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum FontError {
    /// A requested weight is outside 100-900.
    WeightOutOfRange(u16),
    /// A font file or directory could not be read.
    Unreadable(String),
    /// No loaded face can render the request, not even the bundled fallback.
    NoFace,
}

impl core::fmt::Display for FontError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::WeightOutOfRange(w) => write!(f, "font weight {w} is outside 100-900"),
            Self::Unreadable(path) => write!(f, "font path {path} is unreadable"),
            Self::NoFace => f.write_str("no font face available"),
        }
    }
}

impl std::error::Error for FontError {}

/// Family selection for a [`FontRequest`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FontFamily {
    /// Bundled proportional sans family.
    Sans,
    /// Bundled monospace family.
    Mono,
    /// A family name resolved through user and system fonts first.
    Named(String),
}

/// Weight, style and family of requested text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FontRequest {
    /// Primary family; bundled faces always follow it in the fallback chain.
    pub family: FontFamily,
    /// CSS-style weight, 100-900.
    pub weight: u16,
    /// Select the italic face when the family has one.
    pub italic: bool,
    /// Give every digit the same width (OpenType `tnum`).
    pub tabular_figures: bool,
    /// Lay the text out as part of a right-to-left paragraph instead of a left-to-right one,
    /// whatever its first letter is.
    pub rtl: bool,
}

impl FontRequest {
    /// Regular-weight upright bundled sans.
    #[must_use]
    pub fn sans() -> Self {
        Self {
            family: FontFamily::Sans,
            weight: 400,
            italic: false,
            tabular_figures: false,
            rtl: false,
        }
    }

    /// Regular-weight upright bundled mono.
    #[must_use]
    pub fn mono() -> Self {
        Self {
            family: FontFamily::Mono,
            weight: 400,
            italic: false,
            tabular_figures: false,
            rtl: false,
        }
    }

    /// Same request at another weight.
    #[must_use]
    pub fn with_weight(mut self, weight: u16) -> Self {
        self.weight = weight;
        self
    }

    /// Same request, italic.
    #[must_use]
    pub fn italic(mut self) -> Self {
        self.italic = true;
        self
    }
}

/// Identity of a face instance: database face plus applied weight.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct FaceKey {
    pub(super) id: ID,
    pub(super) weight: u16,
    /// The optical size set on the face, in whole pixels; 0 is the face's default.
    pub(super) optical: u16,
}

/// One face at one weight, ready for shaping and outline drawing.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct LoadedFace {
    pub(super) key: FaceKey,
    pub(super) font: Font,
    pub(super) units_per_em: f32,
    pub(super) ascent: f32,
    pub(super) descent: f32,
    /// Bold was asked for and the face has no bold, so its outlines are thickened.
    pub(super) drawn_bold: bool,
    /// The bitmaps of a color font, which `font` is without.
    pub(super) pictures: Option<Pictures>,
}

impl LoadedFace {
    /// Whether the face maps `ch` to a real glyph.
    #[must_use]
    pub fn covers(&self, ch: char) -> bool {
        self.font.charmap().map_unicode(ch).is_some_and(|g| g.to_u32() != 0)
    }

    /// Whether the face has color glyphs (`COLR` or bitmaps).
    #[must_use]
    pub fn has_color(&self) -> bool {
        self.pictures.is_some() || !self.font.color_glyphs().is_empty()
    }

    /// Ascent above the baseline in design units per em.
    #[must_use]
    pub fn ascent_em(&self) -> f32 {
        self.ascent / self.units_per_em
    }

    /// Descent below the baseline (positive) in design units per em.
    #[must_use]
    pub fn descent_em(&self) -> f32 {
        self.descent / self.units_per_em
    }
}

struct BundledFamilies {
    sans: String,
    mono: String,
    cjk: String,
    arabic: String,
    emoji: String,
}

/// Font database with bundled faces, user paths and optional system fonts.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct FontSystem {
    db: Database,
    bundled: BundledFamilies,
    emoji_id: Option<ID>,
    faces: HashMap<FaceKey, Arc<LoadedFace>>,
    /// Bytes of every font file a face was loaded from, shared by the faces of one collection.
    files: HashMap<PathBuf, FileBytes>,
    /// The installed face each cluster got, or none that has it.
    system_fallback: HashMap<(Box<[char]>, Look), Option<ID>>,
    /// The installed faces a script got so far: its next letters come from the same ones.
    script_faces: HashMap<(Script, Look), Vec<ID>>,
    system_loaded: bool,
    system_on_demand: bool,
    /// Optical size of the text being shaped, in whole pixels; 0 when it is not set.
    optical: u16,
}

/// Whether a bundled face draws `ch`, so shaping it never falls to a system face or `.notdef`.
/// Controls and default-ignorable scalars need no glyph.
#[must_use]
pub fn bundled_covers(ch: char) -> bool {
    static FACES: OnceLock<Vec<Font>> = OnceLock::new();
    static ASCII: OnceLock<[bool; 128]> = OnceLock::new();
    let covers = |ch: char| {
        ch.is_control()
            || super::shaping::is_default_ignorable(ch)
            || FACES
                .get_or_init(|| {
                    [INTER, MONO, CJK, ARABIC, EMOJI]
                        .into_iter()
                        .filter_map(|data| Font::new(data, 0))
                        .collect()
                })
                .iter()
                .any(|font| font.charmap().map_unicode(ch).is_some_and(|g| g.to_u32() != 0))
    };
    // Every frame asks about every character of the text it paints, and ASCII is most of it.
    let table = ASCII.get_or_init(|| {
        let mut table = [false; 128];
        for (code, slot) in (0_u8..).zip(table.iter_mut()) {
            *slot = covers(char::from(code));
        }
        table
    });
    match table.get(ch as usize) {
        Some(covered) => *covered,
        None => covers(ch),
    }
}

impl Default for FontSystem {
    fn default() -> Self {
        Self::new()
    }
}

impl FontSystem {
    /// Database containing only the bundled OFL faces.
    #[must_use]
    pub fn new() -> Self {
        let mut db = Database::new();
        let mut family_of = |data: &'static [u8]| -> String {
            let ids = db.load_font_source(Source::Binary(Arc::new(data)));
            ids.first()
                .and_then(|id| db.face(*id))
                .and_then(|face| face.families.first())
                .map_or_default(|(name, _)| name.clone())
        };
        let sans = family_of(INTER);
        family_of(INTER_ITALIC);
        let mono = family_of(MONO);
        family_of(MONO_ITALIC);
        let cjk = family_of(CJK);
        let arabic = family_of(ARABIC);
        let emoji = family_of(EMOJI);
        let emoji_id = db
            .faces()
            .find(|face| face.families.iter().any(|(name, _)| name.eq_ignore_ascii_case(&emoji)))
            .map(|face| face.id);
        Self {
            db,
            bundled: BundledFamilies { sans, mono, cjk, arabic, emoji },
            emoji_id,
            faces: HashMap::new(),
            files: HashMap::new(),
            system_fallback: HashMap::new(),
            script_faces: HashMap::new(),
            system_loaded: false,
            system_on_demand: false,
            optical: 0,
        }
    }

    /// Adds one user font file (TTF, OTF or collection).
    ///
    /// # Errors
    ///
    /// [`FontError::Unreadable`] when the file cannot be read or holds no face.
    pub fn add_font_file(&mut self, path: &Path) -> Result<(), FontError> {
        let before = self.db.len();
        self.db
            .load_font_file(path)
            .map_err(|_| FontError::Unreadable(path.display().to_string()))?;
        if self.db.len() == before {
            return Err(FontError::Unreadable(path.display().to_string()));
        }
        self.forget_fallback();
        Ok(())
    }

    /// Adds every font found under a user directory.
    ///
    /// # Errors
    ///
    /// [`FontError::Unreadable`] when the directory yields no faces.
    pub fn add_font_dir(&mut self, dir: &Path) -> Result<(), FontError> {
        let before = self.db.len();
        self.db.load_fonts_dir(dir);
        if self.db.len() == before {
            return Err(FontError::Unreadable(dir.display().to_string()));
        }
        self.forget_fallback();
        Ok(())
    }

    /// Enables the system font fallback (scans installed fonts once in the process).
    pub fn load_system_fonts(&mut self) {
        if !self.system_loaded {
            for face in installed().faces() {
                self.db.push_face_info(face.clone());
            }
            self.system_loaded = true;
            self.forget_fallback();
        }
    }

    fn forget_fallback(&mut self) {
        self.system_fallback.clear();
        self.script_faces.clear();
    }

    /// Scans installed fonts the first time a grapheme no bundled face covers needs one.
    pub fn load_system_fonts_on_demand(&mut self) {
        self.system_on_demand = true;
    }

    /// The bundled color emoji face in `chain`, when present.
    pub(super) fn emoji_face(&self, chain: &[Arc<LoadedFace>]) -> Option<Arc<LoadedFace>> {
        let id = self.emoji_id?;
        chain.iter().find(|face| face.key.id == id).cloned()
    }

    /// Number of faces in the database (bundled included).
    #[must_use]
    pub fn face_count(&self) -> usize {
        self.db.len()
    }

    fn query(&self, family: &Family<'_>, weight: u16, italic: bool) -> Option<ID> {
        let families = [*family];
        self.db.query(&Query {
            families: &families,
            weight: Weight(weight),
            stretch: Stretch::Normal,
            style: if italic { Style::Italic } else { Style::Normal },
        })
    }

    fn query_name(&self, name: &str, weight: u16, italic: bool) -> Option<ID> {
        // A bundled generic request must not accept a face of another family.
        let id = self.query(&Family::Name(name), weight, italic)?;
        let face = self.db.face(id)?;
        face.families.iter().any(|(n, _)| n.eq_ignore_ascii_case(name)).then_some(id)
    }

    /// Set the optical size the faces of the next text are instanced at, as browsers do.
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "clamped")]
    pub(super) fn set_optical_size(&mut self, size: f32) {
        self.optical = size.round().clamp(1.0, 256.0) as u16;
    }

    /// Resolves the ordered fallback chain for a request.
    ///
    /// # Errors
    ///
    /// [`FontError::WeightOutOfRange`] or [`FontError::NoFace`].
    pub(super) fn chain(
        &mut self,
        request: &FontRequest,
    ) -> Result<Vec<Arc<LoadedFace>>, FontError> {
        if !(MIN_WEIGHT..=MAX_WEIGHT).contains(&request.weight) {
            return Err(FontError::WeightOutOfRange(request.weight));
        }
        let (w, it) = (request.weight, request.italic);
        let mut ids: Vec<ID> = Vec::new();
        let push = |id: Option<ID>, ids: &mut Vec<ID>| {
            if let Some(id) = id.filter(|id| !ids.contains(id)) {
                ids.push(id);
            }
        };
        let bundled = &self.bundled;
        match &request.family {
            FontFamily::Sans => {}
            FontFamily::Mono => push(self.query_name(&bundled.mono, w, it), &mut ids),
            FontFamily::Named(name) => push(self.query_name(name, w, it), &mut ids),
        }
        push(self.query_name(&bundled.sans, w, it), &mut ids);
        push(self.query_name(&bundled.mono, w, it), &mut ids);
        push(self.query_name(&bundled.cjk, w, false), &mut ids);
        push(self.query_name(&bundled.arabic, w, false), &mut ids);
        push(self.query_name(&bundled.emoji, w, false), &mut ids);
        ids.into_iter()
            .map(|id| self.load(id, w))
            .collect::<Option<Vec<_>>>()
            .ok_or(FontError::NoFace)
    }

    /// The system face for all of `chars`, when system fonts are enabled: the one their script
    /// already has in this look, else the best suited one; with `color` only faces that carry
    /// color glyphs qualify.
    pub(super) fn system_face_for(
        &mut self,
        chars: &[char],
        request: &FontRequest,
        color: bool,
    ) -> Option<Arc<LoadedFace>> {
        if !self.system_loaded && self.system_on_demand {
            self.load_system_fonts();
        }
        if !self.system_loaded {
            return None;
        }
        let look = Look::of(request, color);
        let key = (Box::<[char]>::from(chars), look);
        let found = if let Some(found) = self.system_fallback.get(&key) {
            *found
        } else {
            let script = script_of(chars).map(|script| (script, look));
            let used = script.and_then(|script| self.script_faces.get(&script).cloned());
            let used = used.unwrap_or_default().into_iter().find(|id| {
                self.load(*id, look.weight)
                    .is_some_and(|face| chars.iter().all(|c| face.covers(*c)))
            });
            let found = used.or_else(|| {
                // Only the winner is read and kept; the next one stands in if it cannot be loaded.
                let mut suited = suited(&self.db, chars, look).into_iter();
                let found = suited.find(|id| self.load(*id, look.weight).is_some());
                if let (Some(script), Some(id)) = (script, found) {
                    self.script_faces.entry(script).or_default().push(id);
                }
                found
            });
            self.system_fallback.insert(key, found);
            found
        };
        self.load(found?, look.weight)
    }

    /// Loads a face instance; variable weight axes are set for `weight`.
    fn load(&mut self, id: ID, weight: u16) -> Option<Arc<LoadedFace>> {
        let key = FaceKey { id, weight, optical: self.optical };
        if let Some(face) = self.faces.get(&key) {
            return Some(Arc::clone(face));
        }
        let (source, index) = self.db.face_source(id)?;
        let (pictures, rest) = Pictures::split(&self.db, self.db.face(id)?).unzip();
        let base = match source {
            _ if let Some(rest) = rest => Font::new(Arc::new(rest) as FileBytes, 0),
            Source::SharedFile(_, data) | Source::Binary(data) => Font::new(data, index),
            Source::File(path) => {
                let data = if let Some(data) = self.files.get(&path) {
                    Arc::clone(data)
                } else {
                    let data: FileBytes = Arc::new(std::fs::read(&path).ok()?);
                    self.files.insert(path, Arc::clone(&data));
                    data
                };
                Font::new(data, index)
            }
        }?;
        let setting = |tag: &[u8; 4], wanted: f32| {
            base.axes()
                .get_by_tag(Tag::new(tag))
                .map(|axis| (Tag::new(tag), wanted.clamp(axis.min_value(), axis.max_value())))
        };
        let optical = (self.optical > 0).then(|| setting(b"opsz", f32::from(self.optical)));
        let heavy = setting(b"wght", f32::from(weight));
        let drawn_bold = heavy.is_none() && weight >= BOLD && self.db.face(id)?.weight.0 < BOLD;
        let settings: Vec<_> = [heavy, optical.flatten()].into_iter().flatten().collect();
        let font = if settings.is_empty() {
            base
        } else {
            base.instance_builder().variations(settings).build()
        };
        let metrics = font.metrics();
        let units_per_em = f32::from(metrics.units_per_em);
        let line = metrics.hhea_line.or(metrics.typo_line)?;
        let face = Arc::new(LoadedFace {
            key,
            font,
            units_per_em,
            ascent: line.ascender.to_f32(),
            descent: -line.descender.to_f32(),
            drawn_bold,
            pictures,
        });
        self.faces.insert(key, Arc::clone(&face));
        Some(face)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_character_from_an_installed_font_keeps_only_the_face_that_draws_it() {
        // Stands in for the installed fonts: every face here is covered by the search.
        let mut fonts = FontSystem::new();
        fonts.system_loaded = true;
        assert!(fonts.system_face_for(&['a'], &FontRequest::sans(), false).is_some());
        assert_eq!(fonts.faces.len(), 1);
    }

    #[test]
    fn a_cluster_takes_one_installed_face_that_has_all_of_it() {
        let mut fonts = FontSystem::new();
        fonts.system_loaded = true;
        // No bundled face has Latin with Arabic vowel marks and Han together.
        let chars = ['a', '\u{4e00}', '\u{1f600}'];
        assert!(fonts.system_face_for(&chars, &FontRequest::sans(), false).is_none());
    }

    #[test]
    fn an_installed_font_is_as_wide_per_letter_as_the_text_it_stands_in() {
        let mut fonts = FontSystem::new();
        fonts.system_loaded = true;
        let mut monospaced = |family| {
            let request = FontRequest { family, ..FontRequest::sans() };
            let face = fonts.system_face_for(&['a'], &request, false).expect("face");
            fonts.db.face(face.key.id).expect("info").monospaced
        };
        assert!(!monospaced(FontFamily::Sans));
        assert!(monospaced(FontFamily::Mono));
    }

    #[test]
    fn a_script_keeps_the_face_it_has_for_its_next_letters() {
        let mut fonts = FontSystem::new();
        fonts.system_loaded = true;
        let mut face =
            |ch| fonts.system_face_for(&[ch], &FontRequest::sans(), false).expect("face").key.id;
        // Han has one face with both; Latin another, which has neither.
        let (first, second, latin) = (face('\u{4f60}'), face('\u{597d}'), face('a'));
        assert_eq!(first, second);
        assert_ne!(first, latin);
        let faces: Vec<usize> = fonts.script_faces.values().map(Vec::len).collect();
        assert_eq!(faces, [1, 1]);
    }

    /// What macOS itself writes these scripts in, not its font of last resort, which has a box
    /// for every character, nor its one font for all scripts.
    #[cfg(target_os = "macos")]
    #[test]
    fn scripts_come_from_the_text_fonts_of_macos() {
        let mut fonts = FontSystem::new();
        fonts.load_system_fonts();
        for (text, family) in [
            ("\u{5e9}\u{5dc}", "Arial Hebrew"),
            ("\u{928}\u{92e}\u{938}\u{94d}\u{924}\u{947}\u{964}", "Kohinoor Devanagari"),
            ("\u{1781}\u{17d2}\u{1798}\u{17c2}", "Khmer Sangam MN"),
            ("\u{1019}\u{103c}\u{1014}\u{103a}", "Noto Sans Myanmar"),
        ] {
            let shaped = fonts.shape(text, &FontRequest::sans(), 16.0, &[]).expect("shape");
            let used: Vec<&str> = shaped
                .faces()
                .iter()
                .map(|face| fonts.db.face(face.key.id).expect("info").families[0].0.as_str())
                .collect();
            assert_eq!(used, [family]);
            assert!(shaped.glyphs().iter().all(|glyph| glyph.glyph != 0), "{family}");
        }
    }

    #[test]
    fn the_bitmaps_of_a_color_font_are_not_kept_with_its_face() {
        let mut fonts = FontSystem::new();
        let chain = fonts.chain(&FontRequest::sans()).expect("chain");
        let emoji = fonts.emoji_face(&chain).expect("emoji");
        assert!(emoji.has_color() && emoji.covers('\u{1f600}'));
        assert!(emoji.font.bitmap_strikes().is_empty());
    }

    #[test]
    fn a_fallback_face_does_not_move_the_line() {
        let mut fonts = FontSystem::new();
        let mut metrics = |text| {
            let shaped = fonts.shape(text, &FontRequest::sans(), 16.0, &[]).expect("shape");
            (shaped.ascent(), shaped.descent())
        };
        assert_eq!(metrics("ab"), metrics("ab \u{4e2d} \u{1f600}"));
    }

    #[test]
    fn controls_and_invisible_scalars_search_no_installed_font() {
        let mut fonts = FontSystem::new();
        fonts.load_system_fonts_on_demand();
        let text = "a\tb\u{1}\u{9b}\u{ad}\u{61c}\u{e0001}\u{e0100}";
        fonts.shape(text, &FontRequest::sans(), 16.0, &[]).expect("shape");
        assert!(!fonts.system_loaded);
    }

    #[test]
    fn a_tab_advances_to_the_next_stop_of_four_spaces() {
        let mut fonts = FontSystem::new();
        let mut advance = |text| {
            let shaped = fonts.shape(text, &FontRequest::sans(), 16.0, &[]);
            shaped.map_or(0.0, |shaped| shaped.advance())
        };
        let space = advance(" ");
        for text in ["\t", "a\t", "a \t"] {
            assert!((advance(text) - 4.0 * space).abs() < 0.01, "{text:?}");
        }
    }
}
