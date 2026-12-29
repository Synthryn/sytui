//! Node-API records for bounded Markdown parsing and syntax highlighting.
//!
//! Both queries are pure data: they read no session, frame, input or selection authority. A
//! parse result is a block tree with UTF-16 source offsets; a highlight result is a window of
//! token-class lines, so the data crossing into JavaScript is bounded by the request.

use napi_derive::napi;
use sytui_engine_markup::{Highlight, Node, Window};

use crate::{BindingError, BindingResult};

/// Most UTF-8 bytes of Markdown one parse admits.
pub const MARKDOWN_MAX_BYTES: usize = 8 * 1024 * 1024;
/// Most UTF-8 bytes of code one highlight admits.
pub const HIGHLIGHT_MAX_BYTES: usize = 16 * 1024 * 1024;
/// Most lines one highlight window materializes.
pub const HIGHLIGHT_MAX_WINDOW_LINES: u32 = 4096;

/// Request the line diff of two texts.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeDiffRequest {
    /// The old text. Must be well-formed Unicode.
    pub old: String,
    /// The new text. Must be well-formed Unicode.
    pub new: String,
}

/// Request the block tree of one Markdown document.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMarkdownRequest {
    /// The Markdown source. Must be well-formed Unicode.
    pub source: String,
}

/// One node of a parsed Markdown document.
///
/// Fields a node leaves at their default are omitted, so a plain text run crosses the boundary as
/// two properties instead of eight.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeMarkdownNode {
    /// The node kind, camelCase: `paragraph`, `heading`, `codeBlock`, `inlineCode`, ...
    pub kind: String,
    /// Literal text, code or destination, by kind; omitted when empty.
    pub text: Option<String>,
    /// Info string, link title, alert kind or table alignments, by kind; omitted when empty.
    pub info: Option<String>,
    /// Heading level or first list number; omitted when zero.
    pub level: Option<u32>,
    /// Ordered list, header row or tight paragraph, by kind; omitted when false.
    pub flag: Option<bool>,
    /// UTF-16 offset where the node starts in the source (top-level blocks only).
    pub start: Option<u32>,
    /// UTF-16 offset where the node ends in the source (top-level blocks only).
    pub end: Option<u32>,
    /// Child nodes; omitted when there are none.
    pub children: Option<Vec<NativeMarkdownNode>>,
}

/// Request one window of highlighted lines.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeHighlightRequest {
    /// The language name or alias of a fence info string; empty or unknown means plain text.
    pub language: String,
    /// The whole code. Must be well-formed Unicode.
    pub code: String,
    /// Zero-based first line of the window.
    pub first_line: u32,
    /// Most lines in the window, `1..=HIGHLIGHT_MAX_WINDOW_LINES`.
    pub line_limit: u32,
    /// Most lines parsed only to reach the window; progress is remembered between calls.
    pub parse_budget: u32,
}

/// One run of text with a token class.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeHighlightToken {
    /// The text of the run, without a line terminator.
    pub text: String,
    /// The token class, camelCase: `keyword`, `string`, `comment`, ...
    pub class: String,
}

/// One highlighted line.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeHighlightLine {
    /// Consecutive runs; their text joined is the line.
    pub tokens: Vec<NativeHighlightToken>,
}

/// A highlighted window and the size of the whole input.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeHighlightOutput {
    /// The grammar used; empty when the text is plain.
    pub language: String,
    /// Lines in the whole input.
    pub total_lines: u32,
    /// Whether the window is highlighted; `false` means the parse budget ran out first.
    pub complete: bool,
    /// The window's lines, plain when `complete` is false.
    pub lines: Vec<NativeHighlightLine>,
}

/// Diff two texts into one unified hunk that holds every line.
///
/// # Errors
///
/// Returns an invalid-input error when either text exceeds [`HIGHLIGHT_MAX_BYTES`].
pub fn native_diff_text(request: NativeDiffRequest) -> BindingResult<String> {
    let NativeDiffRequest { old, new } = request;
    if old.len() > HIGHLIGHT_MAX_BYTES || new.len() > HIGHLIGHT_MAX_BYTES {
        return Err(BindingError::invalid_input(format!(
            "diff texts are {} and {} bytes; the native limit is {HIGHLIGHT_MAX_BYTES} each",
            old.len(),
            new.len()
        )));
    }
    Ok(sytui_engine_markup::diff(&old, &new))
}

/// Why `data` is not a picture the engine can draw; `None` when it decodes.
#[must_use]
pub fn native_image_error(data: &[u8]) -> Option<String> {
    sytui_engine::decode_image(data, sytui_engine::ImageDecodeLimits::default())
        .err()
        .map(|error| error.to_string())
}

/// Parse Markdown into its top-level blocks.
///
/// # Errors
///
/// Returns an invalid-input error when the source exceeds [`MARKDOWN_MAX_BYTES`].
pub fn native_markdown_parse(
    request: NativeMarkdownRequest,
) -> BindingResult<Vec<NativeMarkdownNode>> {
    let NativeMarkdownRequest { source } = request;
    if source.len() > MARKDOWN_MAX_BYTES {
        return Err(BindingError::invalid_input(format!(
            "markdown source is {} bytes; the native limit is {MARKDOWN_MAX_BYTES}",
            source.len()
        )));
    }
    sytui_engine_markup::parse(&source).into_iter().map(native_node).collect()
}

/// Highlight one window of lines.
///
/// # Errors
///
/// Returns an invalid-input error when the code or window is outside the bounded contract.
pub fn native_highlight_code(
    request: NativeHighlightRequest,
) -> BindingResult<NativeHighlightOutput> {
    let NativeHighlightRequest { language, code, first_line, line_limit, parse_budget } = request;
    if code.len() > HIGHLIGHT_MAX_BYTES {
        return Err(BindingError::invalid_input(format!(
            "code is {} bytes; the native limit is {HIGHLIGHT_MAX_BYTES}",
            code.len()
        )));
    }
    if line_limit == 0 || line_limit > HIGHLIGHT_MAX_WINDOW_LINES {
        return Err(BindingError::invalid_input(format!(
            "highlight line limit must be 1..={HIGHLIGHT_MAX_WINDOW_LINES}"
        )));
    }
    let window = Window {
        first_line: first_line as usize,
        line_limit: line_limit as usize,
        parse_budget: parse_budget as usize,
    };
    native_highlight(sytui_engine_markup::highlight(&language, &code, window))
}

fn native_highlight(highlight: Highlight) -> BindingResult<NativeHighlightOutput> {
    let lines = highlight
        .lines
        .into_iter()
        .map(|line| NativeHighlightLine {
            tokens: line
                .into_iter()
                .map(|token| NativeHighlightToken {
                    text: token.text,
                    class: token.class.name().to_owned(),
                })
                .collect(),
        })
        .collect();
    Ok(NativeHighlightOutput {
        language: highlight.language,
        total_lines: to_u32(highlight.total_lines, "highlight total lines")?,
        complete: highlight.complete,
        lines,
    })
}

fn native_node(node: Node) -> BindingResult<NativeMarkdownNode> {
    let children = if node.children.is_empty() {
        None
    } else {
        Some(node.children.into_iter().map(native_node).collect::<BindingResult<Vec<_>>>()?)
    };
    let span = node.end > 0;
    Ok(NativeMarkdownNode {
        kind: node.kind.name().to_owned(),
        text: Some(node.text).filter(|text| !text.is_empty()),
        info: Some(node.info).filter(|info| !info.is_empty()),
        level: Some(node.level).filter(|level| *level != 0),
        flag: node.flag.then_some(true),
        start: if span { Some(to_u32(node.start, "markdown start")?) } else { None },
        end: if span { Some(to_u32(node.end, "markdown end")?) } else { None },
        children,
    })
}

fn to_u32(value: usize, what: &str) -> BindingResult<u32> {
    u32::try_from(value)
        .map_err(|_overflow| BindingError::internal(format!("{what} exceeds uint32")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BindingErrorKind;

    fn request(
        language: &str,
        code: &str,
        first_line: u32,
        line_limit: u32,
    ) -> NativeHighlightRequest {
        NativeHighlightRequest {
            language: language.to_owned(),
            code: code.to_owned(),
            first_line,
            line_limit,
            parse_budget: 1000,
        }
    }

    #[test]
    fn a_text_node_carries_only_its_kind_and_text() {
        let blocks = native_markdown_parse(NativeMarkdownRequest { source: "hi **b**".to_owned() })
            .expect("parse");
        let [paragraph] = blocks.as_slice() else { panic!("one block expected") };
        assert_eq!(paragraph.kind, "paragraph");
        assert_eq!((paragraph.start, paragraph.end), (Some(0), Some(8)));
        let children = paragraph.children.as_deref().expect("children");
        assert_eq!(children[0].kind, "text");
        assert_eq!(children[0].text.as_deref(), Some("hi "));
        assert_eq!(children[0].info, None);
        assert_eq!(children[0].level, None);
        assert_eq!(children[0].flag, None);
        assert_eq!((children[0].start, children[0].end), (None, None));
        assert!(children[0].children.is_none());
    }

    #[test]
    fn a_source_over_the_limit_is_refused_before_parsing() {
        let source = "a".repeat(MARKDOWN_MAX_BYTES + 1);
        let error = native_markdown_parse(NativeMarkdownRequest { source }).expect_err("limit");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
    }

    #[test]
    fn hostile_nesting_parses_on_a_small_stack() {
        let sources = [
            format!("{} x", ">".repeat(100_000)),
            format!("{}x", "- ".repeat(100_000)),
            format!("{}b{}", "*a ".repeat(100_000), " c*".repeat(100_000)),
        ];
        std::thread::Builder::new()
            .stack_size(512 * 1024)
            .spawn(move || {
                for source in sources {
                    native_markdown_parse(NativeMarkdownRequest { source }).expect("parse");
                }
            })
            .expect("spawn")
            .join()
            .expect("join");
    }

    #[test]
    fn an_image_that_cannot_be_drawn_says_why() {
        assert_eq!(
            native_image_error(b"GIF89a").as_deref(),
            Some("unsupported image format; convert to PNG or JPEG")
        );
    }

    #[test]
    fn a_highlight_window_maps_classes_to_their_names() {
        let output =
            native_highlight_code(request("rust", "fn a() {}\nlet b = 1;", 0, 2)).expect("ok");
        assert_eq!(output.language, "Rust");
        assert_eq!(output.total_lines, 2);
        assert!(output.complete);
        assert_eq!(output.lines[0].tokens[0].text, "fn");
        assert_eq!(output.lines[0].tokens[0].class, "keyword");
    }

    #[test]
    fn highlight_windows_and_code_outside_the_contract_are_refused() {
        for bad in
            [request("rust", "x", 0, 0), request("rust", "x", 0, HIGHLIGHT_MAX_WINDOW_LINES + 1)]
        {
            let error = native_highlight_code(bad).expect_err("window");
            assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        }
        let big = request("rust", &"a".repeat(HIGHLIGHT_MAX_BYTES + 1), 0, 1);
        assert_eq!(
            native_highlight_code(big).expect_err("size").kind(),
            BindingErrorKind::InvalidInput
        );
    }
}
