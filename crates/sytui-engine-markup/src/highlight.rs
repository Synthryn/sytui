//! Token-class syntax highlighting over `TextMate` grammars.
//!
//! A grammar names a token by a dotted scope (`keyword.control.rust`); the engine maps the
//! innermost scope it recognises to one of a small set of [`TokenClass`]es, and the host maps a
//! class to a theme token. A highlight request carries a line window, so a huge input costs only
//! the window plus the parse from the nearest remembered checkpoint.

use std::sync::{LazyLock, Mutex, PoisonError};

use syntect::parsing::{ParseState, Scope, ScopeStack, SyntaxReference, SyntaxSet};

use crate::checkpoints::{CACHE_MIN_LINES, CheckpointCache, INTERVAL};

/// Lines at least this long are not parsed: a minified bundle would stall a frame.
const MAX_PARSED_LINE_BYTES: usize = 4096;

/// The theme-facing class of one token.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TokenClass {
    /// Text no rule claims.
    Plain,
    /// Comments and doc comments.
    Comment,
    /// String and character literals.
    String,
    /// Escape sequences inside strings.
    Escape,
    /// Numeric literals.
    Number,
    /// Language constants (`true`, `null`).
    Constant,
    /// Keywords and storage modifiers.
    Keyword,
    /// Operator symbols such as `+`, `=` and `=>`.
    Operator,
    /// Separators and brackets.
    Punctuation,
    /// Function and method names.
    Function,
    /// Type, class and namespace names.
    Type,
    /// Parameters and special variables.
    Variable,
    /// Object keys and members.
    Property,
    /// Markup tag names.
    Tag,
    /// Attribute and annotation names.
    Attribute,
    /// Added lines of a diff.
    Inserted,
    /// Removed lines of a diff.
    Deleted,
    /// Markup headings.
    Heading,
    /// Invalid or illegal text.
    Invalid,
}

impl TokenClass {
    /// The camelCase name hosts use for this class.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Plain => "plain",
            Self::Comment => "comment",
            Self::String => "string",
            Self::Escape => "escape",
            Self::Number => "number",
            Self::Constant => "constant",
            Self::Keyword => "keyword",
            Self::Operator => "operator",
            Self::Punctuation => "punctuation",
            Self::Function => "function",
            Self::Type => "type",
            Self::Variable => "variable",
            Self::Property => "property",
            Self::Tag => "tag",
            Self::Attribute => "attribute",
            Self::Inserted => "inserted",
            Self::Deleted => "deleted",
            Self::Heading => "heading",
            Self::Invalid => "invalid",
        }
    }
}

/// Scope prefixes in match order: the first rule a scope satisfies decides the class.
const RULES: &[(&str, TokenClass)] = &[
    ("comment", TokenClass::Comment),
    ("punctuation.definition.comment", TokenClass::Comment),
    ("constant.character.escape", TokenClass::Escape),
    ("constant.other.placeholder", TokenClass::Escape),
    ("string", TokenClass::String),
    ("punctuation.definition.string", TokenClass::String),
    ("constant.numeric", TokenClass::Number),
    ("constant", TokenClass::Constant),
    ("support.constant", TokenClass::Constant),
    ("invalid", TokenClass::Invalid),
    ("markup.inserted", TokenClass::Inserted),
    ("markup.deleted", TokenClass::Deleted),
    ("markup.heading", TokenClass::Heading),
    ("entity.name.tag", TokenClass::Tag),
    ("punctuation.definition.tag", TokenClass::Tag),
    ("entity.other.attribute-name", TokenClass::Attribute),
    ("variable.annotation", TokenClass::Attribute),
    ("storage.modifier.attribute", TokenClass::Attribute),
    ("meta.annotation", TokenClass::Attribute),
    ("entity.name.function", TokenClass::Function),
    ("support.function", TokenClass::Function),
    ("variable.function", TokenClass::Function),
    ("entity.name.type", TokenClass::Type),
    ("entity.name.class", TokenClass::Type),
    ("entity.name.struct", TokenClass::Type),
    ("entity.name.enum", TokenClass::Type),
    ("entity.name.trait", TokenClass::Type),
    ("entity.name.namespace", TokenClass::Type),
    ("entity.name.impl", TokenClass::Type),
    ("entity.other.inherited-class", TokenClass::Type),
    ("support.type.property-name", TokenClass::Property),
    ("support.type", TokenClass::Type),
    ("support.class", TokenClass::Type),
    ("meta.property-name", TokenClass::Property),
    ("variable.other.member", TokenClass::Property),
    ("variable.other.property", TokenClass::Property),
    ("variable.other.readwrite.member", TokenClass::Property),
    ("variable.parameter", TokenClass::Variable),
    ("variable.language", TokenClass::Variable),
    ("keyword.operator", TokenClass::Operator),
    ("keyword", TokenClass::Keyword),
    ("storage", TokenClass::Keyword),
    ("punctuation", TokenClass::Punctuation),
];

/// One run of text with a class.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Token {
    /// The text of the run, without any line terminator.
    pub text: String,
    /// The class of the run.
    pub class: TokenClass,
}

/// A window of highlighted lines plus the size of the whole input.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Highlight {
    /// The grammar that was used; empty when the language is unknown and the text is plain.
    pub language: String,
    /// Lines in the whole input; a trailing newline does not start another line.
    pub total_lines: usize,
    /// Whether the window is highlighted; `false` means the parse budget ran out first.
    pub complete: bool,
    /// The lines of the window, each as consecutive tokens.
    pub lines: Vec<Vec<Token>>,
}

struct Engine {
    syntaxes: SyntaxSet,
    rules: Vec<(Scope, TokenClass)>,
}

static ENGINE: LazyLock<Engine> = LazyLock::new(|| Engine {
    syntaxes: two_face::syntax::extra_newlines(),
    rules: RULES
        .iter()
        .filter_map(|(prefix, class)| Scope::new(prefix).ok().map(|scope| (scope, *class)))
        .collect(),
});

/// Names a fence info string uses that no grammar lists as a token.
const ALIASES: &[(&str, &str)] = &[
    ("sh", "bash"),
    ("shell", "bash"),
    ("zsh", "bash"),
    ("console", "bash"),
    ("shellscript", "bash"),
    ("js", "javascript"),
    ("mjs", "javascript"),
    ("cjs", "javascript"),
    ("node", "javascript"),
    ("py", "python"),
    ("python3", "python"),
    ("rs", "rust"),
    ("golang", "go"),
    ("c++", "cpp"),
    ("cxx", "cpp"),
    ("cs", "c#"),
    ("csharp", "c#"),
    ("yml", "yaml"),
    ("md", "markdown"),
    ("jsonc", "json"),
    ("json5", "json"),
    ("kt", "kotlin"),
    ("rb", "ruby"),
    ("ps1", "powershell"),
    ("docker", "dockerfile"),
    ("make", "makefile"),
    ("patch", "diff"),
    ("objc", "objective-c"),
    ("vue", "html"),
    ("svelte", "html"),
];

fn syntax_for(language: &str) -> Option<&'static SyntaxReference> {
    let token = language.trim().to_ascii_lowercase();
    if token.is_empty() || matches!(token.as_str(), "text" | "txt" | "plain" | "plaintext") {
        return None;
    }
    let token = ALIASES.iter().find(|(alias, _)| *alias == token).map_or(token.as_str(), |a| a.1);
    let syntaxes = &ENGINE.syntaxes;
    let found = syntaxes
        .find_syntax_by_token(token)
        .or_else(|| syntaxes.find_syntax_by_name(token))
        .or_else(|| syntaxes.syntaxes().iter().find(|s| s.name.eq_ignore_ascii_case(token)));
    found.filter(|syntax| syntax.name != "Plain Text")
}

/// The name of the grammar `language` resolves to, or `None` when the text would be plain.
#[must_use]
pub fn resolve_language(language: &str) -> Option<&'static str> {
    syntax_for(language).map(|syntax| syntax.name.as_str())
}

fn classify(stack: &ScopeStack) -> TokenClass {
    let rules = &ENGINE.rules;
    for scope in stack.as_slice().iter().rev() {
        if let Some((_, class)) = rules.iter().find(|(prefix, _)| prefix.is_prefix_of(*scope)) {
            return *class;
        }
    }
    TokenClass::Plain
}

fn push_token(tokens: &mut Vec<Token>, text: &str, class: TokenClass) {
    if text.is_empty() {
        return;
    }
    if let Some(last) = tokens.last_mut()
        && last.class == class
    {
        last.text.push_str(text);
        return;
    }
    tokens.push(Token { text: text.to_owned(), class });
}

fn plain_line(text: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    push_token(&mut tokens, text, TokenClass::Plain);
    tokens
}

/// Lines of `code` as `(text, byte offset of the line start)`; a final unterminated line counts.
fn lines_of(code: &str) -> impl Iterator<Item = &str> {
    code.split_inclusive('\n')
}

fn without_terminator(line: &str) -> &str {
    let line = line.strip_suffix('\n').unwrap_or(line);
    line.strip_suffix('\r').unwrap_or(line)
}

/// Count the lines of `code`.
#[must_use]
pub fn count_lines(code: &str) -> usize {
    code.bytes().filter(|byte| *byte == b'\n').count()
        + usize::from(!code.is_empty() && !code.ends_with('\n'))
}

/// Parse one line, advancing `state` and `stack`; `emit` receives tokens when it is `Some`.
fn parse_line(parser: &mut (ParseState, ScopeStack), line: &str, emit: Option<&mut Vec<Token>>) {
    let text = without_terminator(line);
    if text.len() > MAX_PARSED_LINE_BYTES {
        if let Some(tokens) = emit {
            push_token(tokens, text, TokenClass::Plain);
        }
        return;
    }
    // Grammars written for newline-terminated input need the terminator even on the last line.
    let owned;
    let terminated = if line.ends_with('\n') && !line.ends_with("\r\n") {
        line
    } else {
        owned = format!("{text}\n");
        owned.as_str()
    };
    let (state, stack) = parser;
    let Ok(ops) = state.parse_line(terminated, &ENGINE.syntaxes) else {
        if let Some(tokens) = emit {
            push_token(tokens, text, TokenClass::Plain);
        }
        return;
    };
    let mut position = 0;
    let mut tokens = emit;
    for (index, op) in ops {
        let index = index.min(text.len());
        if let Some(tokens) = tokens.as_deref_mut()
            && index > position
        {
            push_token(tokens, &text[position..index], classify(stack));
        }
        position = position.max(index);
        if stack.apply(&op).is_err() {
            return;
        }
    }
    if let Some(tokens) = tokens
        && position < text.len()
    {
        push_token(tokens, &text[position..], classify(stack));
    }
}

static CACHE: Mutex<CheckpointCache> = Mutex::new(CheckpointCache::new());

/// Which lines to highlight and how much parsing one call may spend reaching them.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Window {
    /// Zero-based first line of the window.
    pub first_line: usize,
    /// Most lines in the window.
    pub line_limit: usize,
    /// Most lines parsed only to reach the window, for an input of [`CACHE_MIN_LINES`] lines or
    /// more; progress is remembered, so repeated calls converge on the window.
    pub parse_budget: usize,
}

/// Highlight a window of `code`.
///
/// An input of at least [`CACHE_MIN_LINES`] lines remembers parser state every [`INTERVAL`]
/// lines, so scrolling forward or appending to the input resumes from the nearest checkpoint
/// instead of the first line; a smaller input is parsed straight. When reaching the window needs
/// more than `parse_budget` lines the result is `complete: false` with plain lines in the window.
#[must_use]
pub fn highlight(language: &str, code: &str, window: Window) -> Highlight {
    let total_lines = count_lines(code);
    let first = window.first_line.min(total_lines);
    let range = first..first.saturating_add(window.line_limit).min(total_lines);
    let Some(syntax) = syntax_for(language) else {
        return Highlight {
            language: String::new(),
            total_lines,
            complete: true,
            lines: plain_lines(code, &range),
        };
    };
    let remembering = total_lines >= CACHE_MIN_LINES;
    let mut cache = CACHE.lock().unwrap_or_else(PoisonError::into_inner);
    let from = if remembering { cache.resume(&syntax.name, code, range.start) } else { None };
    let (mut line_index, mut byte, mut parser) = from.map_or_else(
        || (0, 0, (ParseState::new(syntax), ScopeStack::new())),
        |point| (point.line, point.byte, point.parser),
    );
    let start_line = line_index;
    let mut lines = Vec::with_capacity(range.len());
    for line in lines_of(&code[byte..]) {
        if line_index >= range.end {
            break;
        }
        if remembering && line_index > start_line && line_index % INTERVAL == 0 {
            cache.remember(line_index, byte, &parser);
        }
        if range.contains(&line_index) {
            let mut tokens = Vec::new();
            parse_line(&mut parser, line, Some(&mut tokens));
            lines.push(tokens);
        } else if remembering && line_index - start_line >= window.parse_budget {
            cache.remember(line_index, byte, &parser);
            let name = syntax.name.clone();
            return Highlight {
                language: name,
                total_lines,
                complete: false,
                lines: plain_lines(code, &range),
            };
        } else {
            parse_line(&mut parser, line, None);
        }
        byte += line.len();
        line_index += 1;
    }
    Highlight { language: syntax.name.clone(), total_lines, complete: true, lines }
}

fn plain_lines(code: &str, range: &std::ops::Range<usize>) -> Vec<Vec<Token>> {
    lines_of(code)
        .skip(range.start)
        .take(range.len())
        .map(|line| plain_line(without_terminator(line)))
        .collect()
}
