//! Font database: bundled OFL faces, user fonts, system fonts, fallback.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, OnceLock};

use fontdb::{Database, Family, ID, Query, Source, Stretch, Style, Weight};
use harfrust::Tag;
use skrifa::Font;

const INTER: &[u8] = include_bytes!("../../assets/fonts/Inter-Variable.ttf");
const INTER_ITALIC: &[u8] = include_bytes!("../../assets/fonts/Inter-Variable-Italic.ttf");
const MONO: &[u8] = include_bytes!("../../assets/fonts/JetBrainsMono-Variable.ttf");
const MONO_ITALIC: &[u8] = include_bytes!("../../assets/fonts/JetBrainsMono-Variable-Italic.ttf");
const CJK: &[u8] = include_bytes!("../../assets/fonts/NotoSansSC-Subset.otf");
const ARABIC: &[u8] = include_bytes!("../../assets/fonts/NotoSansArabic-Subset.ttf");
const EMOJI: &[u8] = include_bytes!("../../assets/fonts/NotoColorEmoji-Subset.ttf");

/// Lowest and highest CSS-style weight accepted by [`FontRequest`].
pub(super) const MIN_WEIGHT: u16 = 100;
/// Highest CSS-style weight accepted by [`FontRequest`].
pub(super) const MAX_WEIGHT: u16 = 900;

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
}

impl FontRequest {
    /// Regular-weight upright bundled sans.
    #[must_use]
    pub fn sans() -> Self {
        Self { family: FontFamily::Sans, weight: 400, italic: false }
    }

    /// Regular-weight upright bundled mono.
    #[must_use]
    pub fn mono() -> Self {
        Self { family: FontFamily::Mono, weight: 400, italic: false }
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
}

impl LoadedFace {
    /// Whether the face maps `ch` to a real glyph.
    #[must_use]
    pub fn covers(&self, ch: char) -> bool {
        self.font.charmap().map_unicode(ch).is_some_and(|g| g.to_u32() != 0)
    }

    /// Whether the face has color glyph tables (`COLR` or bitmap strikes).
    #[must_use]
    pub fn has_color(&self) -> bool {
        !self.font.bitmap_strikes().is_empty() || !self.font.color_glyphs().is_empty()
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
    system_fallback: HashMap<(char, bool), Option<ID>>,
    system_loaded: bool,
    system_on_demand: bool,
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
            system_fallback: HashMap::new(),
            system_loaded: false,
            system_on_demand: false,
        }
    }

    /// Adds one user font file (TTF, OTF or collection).
    ///
    /// # Errors
    ///
    /// [`FontError::Unreadable`] when the file cannot be read or holds no face.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn add_font_file(&mut self, path: &Path) -> Result<(), FontError> {
        let before = self.db.len();
        self.db
            .load_font_file(path)
            .map_err(|_| FontError::Unreadable(path.display().to_string()))?;
        if self.db.len() == before {
            return Err(FontError::Unreadable(path.display().to_string()));
        }
        self.system_fallback.clear();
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
        self.system_fallback.clear();
        Ok(())
    }

    /// Enables the system font fallback (scans installed fonts once).
    pub fn load_system_fonts(&mut self) {
        if !self.system_loaded {
            self.db.load_system_fonts();
            self.system_loaded = true;
            self.system_fallback.clear();
        }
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
        let (sans, mono, cjk, arabic, emoji) = (
            self.bundled.sans.clone(),
            self.bundled.mono.clone(),
            self.bundled.cjk.clone(),
            self.bundled.arabic.clone(),
            self.bundled.emoji.clone(),
        );
        match &request.family {
            FontFamily::Sans => push(self.query_name(&sans, w, it), &mut ids),
            FontFamily::Mono => push(self.query_name(&mono, w, it), &mut ids),
            FontFamily::Named(name) => {
                push(self.query_name(name, w, it), &mut ids);
                push(self.query_name(&sans, w, it), &mut ids);
            }
        }
        push(self.query_name(&sans, w, it), &mut ids);
        push(self.query_name(&mono, w, it), &mut ids);
        push(self.query_name(&cjk, w, false), &mut ids);
        push(self.query_name(&arabic, w, false), &mut ids);
        push(self.query_name(&emoji, w, false), &mut ids);
        ids.into_iter()
            .map(|id| self.load(id, w))
            .collect::<Option<Vec<_>>>()
            .ok_or(FontError::NoFace)
    }

    /// First system face covering `ch`, when system fonts are enabled; with
    /// `color` only faces that carry color glyphs qualify.
    pub(super) fn system_face_for(
        &mut self,
        ch: char,
        weight: u16,
        italic: bool,
        color: bool,
    ) -> Option<Arc<LoadedFace>> {
        if !self.system_loaded && self.system_on_demand {
            self.load_system_fonts();
        }
        if !self.system_loaded {
            return None;
        }
        let found = if let Some(found) = self.system_fallback.get(&(ch, color)) {
            *found
        } else {
            let ids: Vec<ID> = self.db.faces().map(|face| face.id).collect();
            let wanted_style = if italic { Style::Italic } else { Style::Normal };
            let mut best: Option<(u32, ID)> = None;
            for id in ids {
                let Some(face) = self.load(id, 400) else { continue };
                if !face.covers(ch) || (color && !face.has_color()) {
                    continue;
                }
                let info = self.db.face(id)?;
                let rank = u32::from(info.style != wanted_style) * 1000
                    + u32::from(info.weight.0).abs_diff(u32::from(weight)) / 10;
                if best.is_none_or(|(r, _)| rank < r) {
                    best = Some((rank, id));
                }
            }
            let found = best.map(|(_, id)| id);
            self.system_fallback.insert((ch, color), found);
            found
        };
        self.load(found?, weight)
    }

    /// Loads a face instance; variable weight axes are set for `weight`.
    fn load(&mut self, id: ID, weight: u16) -> Option<Arc<LoadedFace>> {
        let key = FaceKey { id, weight };
        if let Some(face) = self.faces.get(&key) {
            return Some(Arc::clone(face));
        }
        let (source, index) = self.db.face_source(id)?;
        let base = match source {
            Source::SharedFile(_, data) | Source::Binary(data) => Font::new(data, index),
            Source::File(path) => Font::new(std::fs::read(path).ok()?, index),
        }?;
        let font = match base.axes().get_by_tag(Tag::new(b"wght")) {
            Some(axis) => {
                let value = f32::from(weight).clamp(axis.min_value(), axis.max_value());
                base.instance_builder().variations([(Tag::new(b"wght"), value)]).build()
            }
            None => base,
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
        });
        self.faces.insert(key, Arc::clone(&face));
        Some(face)
    }
}
