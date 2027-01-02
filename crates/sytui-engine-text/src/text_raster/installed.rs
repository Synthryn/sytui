//! Installed fonts: which of them stands in for letters no bundled face has.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex, OnceLock, PoisonError};
use std::thread::JoinHandle;

use fontdb::{Database, FaceInfo, ID, Stretch, Style};
use harfrust::{Buffer, Script, Tag};
use skrifa::instance::{LocationRef, Size};
use skrifa::raw::TableProvider;
use skrifa::{FontRef, MetadataProvider};
use unicode_segmentation::UnicodeSegmentation;

use super::fonts::{FontFamily, FontRequest, bundled_covers};
use super::shaping::is_emoji;

static INSTALLED: Early<Database> = Early::new();

/// The fonts of this computer, read once a process: ahead of need by [`prepare_installed_fonts`],
/// else the first time a text needs one of them.
pub(super) fn installed() -> &'static Database {
    INSTALLED.get(search)
}

fn search() -> Database {
    let mut db = Database::new();
    db.load_system_fonts();
    let unfit: Vec<ID> = db.faces().filter(|info| !draws_letters(info)).map(|i| i.id).collect();
    for id in unfit {
        db.remove_face(id);
    }
    db
}

/// Reads the installed fonts on a thread of its own, once a process.
///
/// The first letter no bundled face has then does not wait for the disk; one that arrives during
/// the search waits for it. For a `locale` (such as `ja_JP.UTF-8`, asked on that thread) with a
/// script of its own, the fonts that can draw it are read too: which of them draws a letter is
/// still decided by that letter.
pub fn prepare_installed_fonts(locale: fn() -> Option<String>) {
    // Nobody joins the thread, so it does not keep the process from ending. Without one, the
    // first letter that needs the fonts reads them.
    drop(INSTALLED.ahead(move |fonts| {
        let db = fonts.get(search);
        if let Some(letter) = locale().as_deref().and_then(locale_letter) {
            drop(suited(db, &[letter], Look::of(&FontRequest::sans(), false)));
        }
    }));
}

/// A letter of the script `locale` is written in that no bundled face has.
fn locale_letter(locale: &str) -> Option<char> {
    match locale.split(['_', '.', '@']).next()? {
        "ja" => Some('\u{8a9e}'),
        "zh" => Some('\u{9ad4}'),
        "ko" => Some('\u{d55c}'),
        "th" => Some('\u{e01}'),
        "he" | "yi" => Some('\u{5d0}'),
        "hi" | "mr" | "ne" => Some('\u{915}'),
        _ => None,
    }
}

/// A value that is made once, on whichever thread asks first; the others wait for that one.
struct Early<T> {
    value: OnceLock<T>,
    started: AtomicBool,
}

impl<T: Send + Sync + 'static> Early<T> {
    const fn new() -> Self {
        Self { value: OnceLock::new(), started: AtomicBool::new(false) }
    }

    /// A `make` that panics leaves nothing behind, and the next caller makes the value itself.
    fn get(&self, make: impl FnOnce() -> T) -> &T {
        self.value.get_or_init(make)
    }

    /// Runs `work` on a thread of its own, the first time only.
    fn ahead(
        &'static self,
        work: impl FnOnce(&'static Self) + Send + 'static,
    ) -> Option<JoinHandle<()>> {
        if self.started.swap(true, Ordering::Relaxed) {
            return None;
        }
        std::thread::Builder::new().name("sytui-fonts".to_owned()).spawn(move || work(self)).ok()
    }
}

/// Whether the face has letters to show. The ones of last resort have a box with a code for every
/// character there is, and a name that starts with a dot keeps a font for the system itself.
fn draws_letters(info: &FaceInfo) -> bool {
    !info.post_script_name.contains("LastResort")
        && !info.families.iter().any(|(name, _)| name.starts_with('.'))
}

/// The script of the first character that belongs to one; digits and punctuation belong to none.
pub(super) fn script_of(chars: &[char]) -> Option<Script> {
    let mut buffer = Buffer::new();
    for ch in chars {
        buffer.push(u32::from(*ch), 0);
    }
    buffer.guess_segment_properties();
    buffer.script()
}

/// What a text wants of the face that stands in for its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct Look {
    monospaced: bool,
    italic: bool,
    pub(super) weight: u16,
    /// Only a face with color glyphs will do.
    color: bool,
}

impl Look {
    pub(super) fn of(request: &FontRequest, color: bool) -> Self {
        Self {
            monospaced: request.family == FontFamily::Mono,
            italic: request.italic,
            weight: request.weight,
            color,
        }
    }
}

/// The ways a face differs from the one a text wants, the most visible first: five faults, the
/// distance in weight, whether the font leaves out what its letters look like, and the number of
/// Unicode ranges it says it is for.
type Misfit = ([bool; 5], u16, bool, u32);

/// The families macOS, Windows and Linux set their own windows in, for one script or a few each.
const SYSTEM_TEXT: [&str; 33] = [
    "Apple SD Gothic Neo",
    "Arial Hebrew",
    "Bangla Sangam MN",
    "Ebrima",
    "Gadugi",
    "Gujarati Sangam MN",
    "Gurmukhi Sangam MN",
    "Hiragino Sans",
    "Javanese Text",
    "Kailasa",
    "Kannada Sangam MN",
    "Kefa III",
    "Khmer Sangam MN",
    "Kohinoor Bangla",
    "Kohinoor Devanagari",
    "Kohinoor Gujarati",
    "Kohinoor Telugu",
    "Lao Sangam MN",
    "Leelawadee UI",
    "Malayalam Sangam MN",
    "Malgun Gothic",
    "Microsoft Himalaya",
    "Microsoft YaHei",
    "Myanmar Text",
    "Nirmala UI",
    "Oriya Sangam MN",
    "PingFang SC",
    "Segoe UI",
    "Sinhala Sangam MN",
    "Tamil Sangam MN",
    "Telugu Sangam MN",
    "Thonburi",
    "Yu Gothic UI",
];

/// Unicode ranges of a font for everything: Arial Unicode says 70, a large family such as
/// Helvetica Neue below 30.
const EVERYTHING: u32 = 50;

/// The faces of `db` with all of `chars`, the one that suits `look` best first.
pub(super) fn suited(db: &Database, chars: &[char], look: Look) -> Vec<ID> {
    let mut found: Vec<(Misfit, ID)> = db
        .faces()
        .filter_map(|info| {
            let read = |font: &FontRef<'_>| misfit(info, font, look);
            Some((with_covering(db, info.id, chars, look.color, read)?, info.id))
        })
        .collect();
    found.sort_by_key(|(misfit, _)| *misfit);
    found.into_iter().map(|(_, id)| id).collect()
}

fn misfit(info: &FaceInfo, font: &FontRef<'_>, look: Look) -> Misfit {
    let os2 = font.os2().ok();
    let sans = is_sans(&info.post_script_name, os2.as_ref().map_or(&[], |os2| os2.panose_10()));
    let ranges: u32 = os2.map_or(0, |os2| {
        [
            os2.ul_unicode_range_1(),
            os2.ul_unicode_range_2(),
            os2.ul_unicode_range_3(),
            os2.ul_unicode_range_4(),
        ]
        .into_iter()
        .map(u32::count_ones)
        .sum()
    });
    let any_weight = font.axes().get_by_tag(Tag::new(b"wght")).is_some();
    let of_system = |(name, _): &(String, _)| {
        name.starts_with("Noto Sans") || SYSTEM_TEXT.contains(&name.as_str())
    };
    let faults = [
        sans == Some(false),
        (info.monospaced || one_width(font)) != look.monospaced,
        !info.families.iter().any(of_system),
        (info.style != Style::Normal) != look.italic || info.stretch != Stretch::Normal,
        // Each script in it is drawn worse than by a font made for that one.
        ranges > EVERYTHING,
    ];
    let weight = if any_weight { 0 } else { info.weight.0.abs_diff(look.weight) };
    (faults, weight, sans.is_none(), ranges)
}

/// Whether the narrowest and the widest letter take the same width: fonts with added icons are
/// monospaced without saying so.
fn one_width(font: &FontRef<'_>) -> bool {
    let (map, metrics) =
        (font.charmap(), font.glyph_metrics(Size::unscaled(), LocationRef::default()));
    let width = |letter: char| map.map(letter).and_then(|glyph| metrics.advance_width(glyph));
    width('i').is_some_and(|narrow| width('m') == Some(narrow))
}

/// Whether the letters are plain ones, without serifs, handwriting or ornaments. Fonts name their
/// serif and sans cuts; for the rest the PANOSE numbers of the face tell, if they are filled in.
fn is_sans(post_script_name: &str, panose: &[u8]) -> Option<bool> {
    if post_script_name.contains("Sans") {
        return Some(true);
    }
    if post_script_name.contains("Serif") {
        return Some(false);
    }
    match panose {
        // Latin text whose serif style is "normal sans" to "rounded", then one with serifs.
        [2, 11..=15, ..] => Some(true),
        [2, 2..=10, ..] | [3..=5, ..] => Some(false),
        _ => None,
    }
}

/// `read` of the face when it draws all of `chars` (with `color`, in color). The file is mapped
/// for the call only, so searching every installed font keeps none of them.
fn with_covering<T>(
    db: &Database,
    id: ID,
    chars: &[char],
    color: bool,
    read: impl FnOnce(&FontRef<'_>) -> T,
) -> Option<T> {
    db.with_face_data(id, |data, index| {
        let font = FontRef::from_index(data, index).ok()?;
        let (map, outlines) = (font.charmap(), font.outline_glyphs());
        let drawn = |ch: &char| {
            map.map(*ch).is_some_and(|glyph| {
                glyph.to_u32() != 0 && (color || outlines.get(glyph).is_some())
            })
        };
        let colored =
            || !font.bitmap_strikes().is_empty() || font.table_data(Tag::new(b"COLR")).is_some();
        (chars.iter().all(drawn) && (!color || colored())).then(|| read(&font))
    })?
}

/// Whether `ch` is written in the letters of a text: a letter, or a mark of one script, such as the
/// sign that joins two Javanese letters. Ticks, spinners and arrows over letters are not.
fn is_of_letters(ch: char) -> bool {
    let joins_a_letter = || String::from_iter(['a', ch]).graphemes(true).count() == 1;
    ch < '\u{2000}' || ch.is_alphabetic() || (script_of(&[ch]).is_some() && joins_a_letter())
}

/// Whether pixels can draw `ch`.
///
/// A bundled face has it, or an installed face has it and it is a letter, a mark of a script or an
/// emoji (symbols such as ticks and spinners stay with the terminal's font), an emoji in color.
/// The first letter no bundled face has waits for the installed fonts unless they were read ahead.
#[must_use]
pub fn pixels_draw(ch: char) -> bool {
    static KNOWN: LazyLock<Mutex<HashMap<char, bool>>> = LazyLock::new(Mutex::default);
    if bundled_covers(ch) {
        return true;
    }
    let emoji = is_emoji(ch);
    if !(emoji || is_of_letters(ch)) {
        return false;
    }
    let mut known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    *known.entry(ch).or_insert_with(|| {
        let db = installed();
        db.faces().any(|info| with_covering(db, info.id, &[ch], emoji, |_| ()).is_some())
    })
}

#[cfg(test)]
mod tests {
    use fontdb::Source;
    use std::sync::Arc;
    use std::sync::mpsc::channel;

    use super::*;

    const TEXT: &[u8] = include_bytes!("../../assets/fonts/Inter-Variable.ttf");
    const CODE: &[u8] = include_bytes!("../../assets/fonts/JetBrainsMono-Variable.ttf");

    /// One face from `data` under the given names, as an installed font would describe it.
    fn add(db: &mut Database, data: &'static [u8], family: &str, post_script_name: &str) -> ID {
        let mut own = Database::new();
        let id = own.load_font_source(Source::Binary(Arc::new(data)))[0];
        let mut info = own.face(id).expect("info").clone();
        info.families[0].0 = family.to_owned();
        info.post_script_name = post_script_name.to_owned();
        info.monospaced = false;
        db.push_face_info(info)
    }

    #[test]
    fn the_best_suited_font_is_plain_then_as_wide_as_asked_then_one_of_the_system() {
        let mut db = Database::new();
        let serif = add(&mut db, TEXT, "Noto Serif", "NotoSerif-Regular");
        // Monospaced, and it does not say so.
        let code = add(&mut db, CODE, "Noto Sans Code", "NotoSansCode-Regular");
        let other = add(&mut db, TEXT, "Other", "OtherSans-Regular");
        let system = add(&mut db, TEXT, "Segoe UI", "SegoeUI");
        let best = |request: FontRequest| suited(&db, &['a'], Look::of(&request, false));
        assert_eq!(best(FontRequest::sans()), [system, other, code, serif]);
        assert_eq!(best(FontRequest::mono()), [code, system, other, serif]);
    }

    #[test]
    fn fonts_of_the_system_itself_and_of_last_resort_are_not_used() {
        let mut db = Database::new();
        for (family, name, used) in [
            (".LastResort", "LastResort", false),
            ("Last Resort High-Efficiency", "LastResortHE-Regular", false),
            (".SF Hebrew", "SFHebrew-Regular", false),
            ("Arial Hebrew", "ArialHebrew", true),
        ] {
            let id = add(&mut db, TEXT, family, name);
            assert_eq!(draws_letters(db.face(id).expect("info")), used, "{family}");
        }
    }

    #[test]
    fn a_letter_that_arrives_during_the_search_ahead_does_not_search_again() {
        static FONTS: Early<u32> = Early::new();
        let (begun, has_begun) = channel();
        let (release, released) = channel::<()>();
        let ahead = FONTS.ahead(move |fonts| {
            fonts.get(|| {
                begun.send(()).expect("test waits");
                released.recv().expect("test releases");
                1
            });
        });
        has_begun.recv().expect("the search ahead begins");
        assert!(FONTS.ahead(|_| {}).is_none(), "one search ahead a process");
        let letter = std::thread::spawn(|| *FONTS.get(|| 2));
        release.send(()).expect("the search ahead waits");
        assert_eq!(letter.join().expect("letter"), 1);
        ahead.expect("thread").join().expect("search ahead");
    }

    #[test]
    fn a_search_ahead_that_fails_leaves_the_letter_to_search() {
        static FONTS: Early<u32> = Early::new();
        let ahead = FONTS.ahead(|fonts| {
            fonts.get(|| std::panic::resume_unwind(Box::new("no fonts")));
        });
        assert!(ahead.expect("thread").join().is_err());
        assert_eq!(*FONTS.get(|| 2), 2);
    }

    #[test]
    fn only_a_locale_with_a_script_no_bundled_face_has_reads_fonts_ahead() {
        for locale in ["ja_JP.UTF-8", "zh_TW", "ko_KR.UTF-8", "th_TH", "he_IL", "hi_IN"] {
            let letter = locale_letter(locale).expect(locale);
            assert!(!bundled_covers(letter), "{locale}");
        }
        for locale in ["en_US.UTF-8", "C", "POSIX", "de_DE@euro", ""] {
            assert_eq!(locale_letter(locale), None, "{locale}");
        }
    }

    #[test]
    fn symbols_stay_with_the_terminal_font() {
        assert!(pixels_draw('a'));
        assert!(!pixels_draw('\u{2714}') && !pixels_draw('\u{280b}'));
        assert!(!is_of_letters('\u{20d7}'), "an arrow over a letter");
    }

    #[test]
    fn the_signs_that_join_letters_of_a_script_are_drawn_with_them() {
        // Javanese, Meetei Mayek, Saurashtra and Chakma.
        for sign in ['\u{a9c0}', '\u{abed}', '\u{a8c4}', '\u{11133}'] {
            assert!(is_of_letters(sign), "{sign:?}");
        }
    }
}
