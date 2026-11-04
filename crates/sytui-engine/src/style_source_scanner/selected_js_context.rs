use super::{ByteSpan, MAX_LEXICAL_NESTING, state::LexicalWork};

// Only positively recognized function scopes enable contextual keywords.
#[derive(Clone, Copy, Default)]
pub(super) struct Scope {
    generator: bool,
    asynchronous: bool,
}

#[derive(Default)]
pub(super) struct LexicalContext<'a> {
    pub(super) mask: Option<&'a mut [u8]>,
    pub(super) scope: Scope,
    pub(super) jsx: bool,
}

impl<'a> LexicalContext<'a> {
    pub(super) fn new(mask: &'a mut [u8]) -> Self {
        Self { mask: Some(mask), scope: Scope::default(), jsx: false }
    }

    pub(super) fn with_jsx(mut self, jsx: bool) -> Self {
        self.jsx = jsx;
        self
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Goal {
    Expected,
    Complete,
    Ambiguous,
}

#[derive(Clone, Copy, PartialEq)]
enum NamePosition {
    Ordinary,
    Member,
    Property,
    Escaped,
}

#[derive(Clone, Copy)]
struct Function {
    scope: Scope,
    expression: bool,
}

#[derive(Clone, Copy)]
enum FunctionName {
    Optional,
    Parameters,
}

#[derive(Clone, Copy, Default)]
enum Pending {
    #[default]
    None,
    Async {
        expression: bool,
    },
    Export {
        default: bool,
    },
    Function {
        function: Function,
        name: FunctionName,
    },
    Control {
        for_loop: bool,
    },
    Body(Function),
    ArrowBody(Function),
    UnresolvedPrefix,
}

#[derive(Clone, Copy)]
enum FrameKind {
    Group,
    Control { for_loop: bool },
    Parameters(Function),
    Bracket,
    Object,
    Block,
    Body(Function),
    Ambiguous,
    // Inside `<name ...>` or `</name>`; `closing` tags end their element at `>`.
    JsxTag { closing: bool },
    // Inside an element's children: raw text up to the next `<` or `{`.
    JsxChildren,
}

#[derive(Clone, Copy)]
struct Frame {
    delimiter: u8,
    kind: FrameKind,
    scope: Scope,
}

impl Frame {
    const EMPTY: Self = Self {
        delimiter: 0,
        kind: FrameKind::Ambiguous,
        scope: Scope { generator: false, asynchronous: false },
    };
}

pub(super) struct JsContext {
    goal: Goal,
    name_position: NamePosition,
    line_break: bool,
    block_position: bool,
    pending: Pending,
    frames: [Frame; MAX_LEXICAL_NESTING],
    depth: usize,
    scope: Scope,
    jsx: bool,
}

impl JsContext {
    pub(super) fn new(scope: Scope, expression: bool) -> Self {
        Self {
            goal: Goal::Expected,
            name_position: NamePosition::Ordinary,
            line_break: false,
            block_position: !expression,
            pending: Pending::None,
            frames: [Frame::EMPTY; MAX_LEXICAL_NESTING],
            depth: 0,
            scope,
            jsx: false,
        }
    }

    pub(super) fn enable_jsx(&mut self, jsx: bool) {
        self.jsx = jsx;
    }

    fn top_kind(&self) -> Option<FrameKind> {
        self.depth.checked_sub(1).map(|index| self.frames[index].kind)
    }

    /// Consumes JSX tag/text syntax at `cursor`, or returns `None` for ordinary JavaScript
    /// (including strings, comments and `{...}` expressions nested in JSX).
    pub(super) fn jsx(
        &mut self,
        source: &str,
        cursor: usize,
        work: &mut LexicalWork,
    ) -> Option<usize> {
        if !self.jsx {
            return None;
        }
        let bytes = source.as_bytes();
        let next = bytes.get(cursor + 1).copied();
        match self.top_kind() {
            Some(FrameKind::JsxTag { closing }) => match bytes[cursor] {
                b'/' if next == Some(b'>') => {
                    self.end_element(work, 2);
                    Some(cursor + 2)
                }
                b'>' if closing => {
                    self.end_element(work, 1);
                    Some(cursor + 1)
                }
                b'>' => {
                    self.frames[self.depth - 1].kind = FrameKind::JsxChildren;
                    work.charge(1).then_some(cursor + 1)
                }
                b'/' if matches!(next, Some(b'/' | b'*')) => None,
                b'{' | b'"' | b'\'' | b'`' => None,
                _ => Some(consume_until(source, cursor + 1, b"/>{\"'`", work)),
            },
            Some(FrameKind::JsxChildren) => match bytes[cursor] {
                b'{' => None,
                b'<' if next == Some(b'/') => {
                    self.frames[self.depth - 1].kind = FrameKind::JsxTag { closing: true };
                    work.charge(2).then_some(cursor + 2)
                }
                b'<' if jsx_tag_start(source, cursor) => {
                    self.push(0, FrameKind::JsxTag { closing: false }, work);
                    work.charge(1).then_some(cursor + 1)
                }
                _ => Some(consume_until(source, cursor + 1, b"<{", work)),
            },
            _ if bytes[cursor] == b'<'
                && self.goal == Goal::Expected
                && self.name_position == NamePosition::Ordinary
                && matches!(self.pending, Pending::None | Pending::ArrowBody(_))
                && jsx_tag_start(source, cursor) =>
            {
                if matches!(self.pending, Pending::ArrowBody(_)) {
                    self.scope = Scope::default();
                }
                self.pending = Pending::None;
                self.push(0, FrameKind::JsxTag { closing: false }, work);
                work.charge(1).then_some(cursor + 1)
            }
            _ => None,
        }
    }

    fn end_element(&mut self, work: &mut LexicalWork, bytes: usize) {
        work.charge(bytes);
        self.depth -= 1;
        if !matches!(self.top_kind(), Some(FrameKind::JsxChildren | FrameKind::JsxTag { .. })) {
            self.operand();
        }
    }

    pub(super) const fn scope(&self) -> Scope {
        self.scope
    }

    pub(super) fn trivia(&mut self, source: &str, work: &mut LexicalWork) {
        for character in source.chars() {
            if !work.charge(character.len_utf8()) {
                return;
            }
            self.line_break |= is_line_terminator(character);
        }
    }

    pub(super) fn comment(
        &mut self,
        source: &str,
        cursor: usize,
        work: &mut LexicalWork,
    ) -> Option<usize> {
        let comment = scan_comment(source, cursor, work)?;
        self.line_break |= comment.line_break;
        Some(comment.end)
    }

    pub(super) fn operand(&mut self) {
        if matches!(self.pending, Pending::UnresolvedPrefix) {
            self.goal = Goal::Ambiguous;
            return;
        }
        self.goal = Goal::Complete;
        self.name_position = NamePosition::Ordinary;
        self.line_break = false;
        self.block_position = false;
        self.pending = Pending::None;
    }

    pub(super) fn regex_start(&mut self, cursor: usize, work: &mut LexicalWork) -> Option<bool> {
        if !work.charge(1) {
            return None;
        }
        let pending = std::mem::take(&mut self.pending);
        if matches!(
            pending,
            Pending::Function { .. }
                | Pending::Control { .. }
                | Pending::Body(_)
                | Pending::Export { default: false }
                | Pending::UnresolvedPrefix
        ) {
            work.unresolved_regex = ByteSpan::new(cursor, cursor + 1);
            return None;
        }
        if matches!(pending, Pending::ArrowBody(_)) {
            self.scope = Scope::default();
        }
        match self.goal {
            Goal::Expected => Some(true),
            Goal::Complete => Some(false),
            Goal::Ambiguous => {
                work.unresolved_regex = ByteSpan::new(cursor, cursor + 1);
                None
            }
        }
    }

    pub(super) fn division(
        &mut self,
        source: &str,
        cursor: usize,
        work: &mut LexicalWork,
    ) -> usize {
        let bytes = 1 + usize::from(source.as_bytes().get(cursor + 1) == Some(&b'='));
        work.charge(bytes);
        self.operator();
        cursor + bytes
    }

    pub(super) fn token(&mut self, source: &str, cursor: usize, work: &mut LexicalWork) -> usize {
        let Some(character) = source[cursor..].chars().next() else { return cursor };
        if character.is_whitespace() || is_line_terminator(character) {
            self.trivia(&source[cursor..cursor + character.len_utf8()], work);
            return cursor + character.len_utf8();
        }
        if identifier_character(character) || character.is_ascii_digit() {
            let mut end = cursor;
            for character in source[cursor..].chars() {
                if !work.charge(character.len_utf8())
                    || !identifier_character(character) && !character.is_ascii_digit()
                {
                    break;
                }
                end += character.len_utf8();
            }
            self.identifier(&source[cursor..end]);
            self.line_break = false;
            return end;
        }
        let operator = if work.charge(1) {
            recognize_operator(source.as_bytes()[cursor], |operator| {
                work.charge(operator.len()) && source[cursor..].starts_with(operator)
            })
        } else {
            None
        };
        if let Some(operator) = operator {
            self.punctuation(operator, work);
            return cursor + operator.len();
        }
        if work.charge(character.len_utf8()) {
            if character.is_ascii() {
                self.punctuation(&source[cursor..cursor + character.len_utf8()], work);
            } else {
                self.goal = Goal::Ambiguous;
                self.name_position = NamePosition::Escaped;
            }
        }
        cursor + character.len_utf8()
    }

    fn identifier(&mut self, word: &str) {
        if matches!(self.name_position, NamePosition::Member | NamePosition::Property) {
            self.operand();
            return;
        }
        let pending = std::mem::take(&mut self.pending);
        match pending {
            Pending::Function { function, name: FunctionName::Optional } => {
                self.pending = Pending::Function { function, name: FunctionName::Parameters };
                self.goal = Goal::Expected;
                return;
            }
            Pending::Async { expression } if word == "function" => {
                self.begin_function(!self.line_break, expression && !self.line_break);
                return;
            }
            Pending::Export { default } if word == "default" && !default => {
                self.pending = Pending::Export { default: true };
                return;
            }
            Pending::Export { .. } if word == "async" => {
                self.pending = Pending::Async { expression: false };
                self.goal = Goal::Expected;
                return;
            }
            Pending::Export { .. } if word == "function" => {
                self.begin_function(false, false);
                return;
            }
            Pending::Export { default: false } if matches!(word, "const" | "let" | "var") => {
                self.block_position = true;
            }
            Pending::Export { default: true } => self.block_position = false,
            Pending::Export { default: false }
            | Pending::Control { .. }
            | Pending::Body(_)
            | Pending::Function { .. }
            | Pending::UnresolvedPrefix => {
                self.unresolved();
                self.pending = Pending::UnresolvedPrefix;
                return;
            }
            Pending::ArrowBody(_) => self.scope = Scope::default(),
            Pending::None | Pending::Async { .. } => {}
        }
        if self.name_position == NamePosition::Escaped {
            self.goal = Goal::Ambiguous;
            return;
        }
        let was_block = self.block_position;
        self.block_position = false;
        match word {
            "function" => self.begin_function(false, !was_block),
            "export" if was_block => {
                self.pending = Pending::Export { default: false };
                self.goal = Goal::Expected;
                self.block_position = true;
            }
            "async" => {
                self.pending = Pending::Async { expression: !was_block };
                self.goal = Goal::Complete;
            }
            "await" if self.scope.asynchronous => self.goal = Goal::Expected,
            "yield" if self.scope.generator => self.goal = Goal::Expected,
            "await" | "yield" | "export" => self.goal = Goal::Ambiguous,
            "of" if self.goal == Goal::Complete && self.in_for_head() => self.goal = Goal::Expected,
            "return" | "throw" | "case" | "default" | "delete" | "void" | "typeof" | "new"
            | "in" | "instanceof" | "const" | "let" | "var" => self.goal = Goal::Expected,
            "if" | "while" | "switch" | "catch" | "with" | "for" if was_block => {
                self.pending = Pending::Control { for_loop: word == "for" };
                self.goal = Goal::Expected;
            }
            "if" | "while" | "switch" | "catch" | "with" | "for" => self.unresolved(),
            "else" | "do" | "try" | "finally" => {
                self.goal = Goal::Expected;
                self.block_position = true;
            }
            _ => self.goal = Goal::Complete,
        }
    }

    fn begin_function(&mut self, asynchronous: bool, expression: bool) {
        self.pending = Pending::Function {
            function: Function { scope: Scope { generator: false, asynchronous }, expression },
            name: FunctionName::Optional,
        };
        self.goal = Goal::Expected;
        self.block_position = false;
    }

    fn unresolved(&mut self) {
        self.goal = Goal::Ambiguous;
        self.name_position = NamePosition::Escaped;
    }

    fn in_for_head(&self) -> bool {
        self.depth.checked_sub(1).is_some_and(|index| {
            matches!(self.frames[index].kind, FrameKind::Control { for_loop: true })
        })
    }

    fn operator(&mut self) {
        self.goal = Goal::Expected;
        self.name_position = NamePosition::Ordinary;
        self.line_break = false;
        self.block_position = false;
        self.pending = Pending::None;
    }

    fn punctuation(&mut self, token: &str, work: &mut LexicalWork) {
        let pending = std::mem::take(&mut self.pending);
        if matches!(pending, Pending::UnresolvedPrefix) && !matches!(token, "{" | ";") {
            self.unresolved();
            self.pending = Pending::UnresolvedPrefix;
            return;
        }
        match token {
            "(" => self.open_parenthesis(pending, work),
            "{" => self.open_brace(pending, work),
            "*" if matches!(pending, Pending::Function { name: FunctionName::Optional, .. }) => {
                if let Pending::Function { mut function, name } = pending {
                    if function.scope.generator {
                        self.unresolved();
                    } else {
                        function.scope.generator = true;
                        self.pending = Pending::Function { function, name };
                    }
                }
            }
            _ => {
                if matches!(
                    pending,
                    Pending::Function { .. } | Pending::Control { .. } | Pending::Body(_)
                ) && token != ";"
                {
                    self.unresolved();
                    self.pending = Pending::UnresolvedPrefix;
                    return;
                }
                if matches!(pending, Pending::ArrowBody(_)) {
                    self.scope = Scope::default();
                }
                self.ordinary_punctuation(token, work);
            }
        }
        self.line_break = false;
    }

    fn ordinary_punctuation(&mut self, token: &str, work: &mut LexicalWork) {
        match token {
            "++" | "--" => {
                if self.goal != Goal::Ambiguous && (self.goal != Goal::Complete || self.line_break)
                {
                    self.goal = Goal::Expected;
                }
                self.name_position = NamePosition::Ordinary;
            }
            "." | "?." => self.name_position = NamePosition::Member,
            "<" if self.goal != Goal::Complete => self.goal = Goal::Ambiguous,
            "[" => {
                self.push(b']', FrameKind::Bracket, work);
                self.operator();
            }
            ")" | "]" | "}" => self.close(token.as_bytes()[0]),
            "=>" => {
                self.operator();
                self.pending =
                    Pending::ArrowBody(Function { scope: Scope::default(), expression: true });
            }
            ";" => {
                self.operator();
                self.block_position = true;
                if let Some(index) = self.depth.checked_sub(1) {
                    if matches!(self.frames[index].kind, FrameKind::Control { for_loop: true }) {
                        self.frames[index].kind = FrameKind::Control { for_loop: false };
                    }
                }
            }
            "," => {
                self.operator();
                if self.in_object() {
                    self.name_position = NamePosition::Property;
                }
            }
            "\\" => self.unresolved(),
            ":" | "?" | "=" | "+" | "-" | "*" | "%" | "!" | "~" | "<" | ">" | "&" | "|" | "^"
            | "..." => self.operator(),
            _ if token.len() > 1 => self.operator(),
            _ => self.unresolved(),
        }
    }

    fn in_object(&self) -> bool {
        self.depth
            .checked_sub(1)
            .is_some_and(|index| matches!(self.frames[index].kind, FrameKind::Object))
    }

    fn open_parenthesis(&mut self, pending: Pending, work: &mut LexicalWork) {
        let kind = match pending {
            Pending::Function { function, .. } => FrameKind::Parameters(function),
            Pending::Control { for_loop } => FrameKind::Control { for_loop },
            Pending::Body(_) | Pending::Export { default: false } | Pending::UnresolvedPrefix => {
                FrameKind::Ambiguous
            }
            _ if self.goal == Goal::Ambiguous => FrameKind::Ambiguous,
            _ => FrameKind::Group,
        };
        if matches!(pending, Pending::ArrowBody(_)) {
            self.scope = Scope::default();
        }
        self.push(b')', kind, work);
        self.operator();
    }

    fn open_brace(&mut self, pending: Pending, work: &mut LexicalWork) {
        let kind = match pending {
            Pending::Body(function) | Pending::ArrowBody(function) => FrameKind::Body(function),
            Pending::Function { .. }
            | Pending::Control { .. }
            | Pending::Export { .. }
            | Pending::UnresolvedPrefix => FrameKind::Ambiguous,
            _ if matches!(
                self.top_kind(),
                Some(FrameKind::JsxTag { .. } | FrameKind::JsxChildren)
            ) =>
            {
                FrameKind::Group
            }
            _ if self.block_position => FrameKind::Block,
            _ if self.goal == Goal::Expected => FrameKind::Object,
            _ => FrameKind::Ambiguous,
        };
        self.push(b'}', kind, work);
        self.operator();
        self.block_position = !matches!(kind, FrameKind::Object);
        if matches!(kind, FrameKind::Object) {
            self.name_position = NamePosition::Property;
        }
        match kind {
            FrameKind::Body(function) => self.scope = function.scope,
            FrameKind::Ambiguous => self.scope = Scope::default(),
            _ => {}
        }
    }

    fn push(&mut self, delimiter: u8, kind: FrameKind, work: &mut LexicalWork) {
        if self.depth == self.frames.len() {
            work.exhausted = true;
            return;
        }
        self.frames[self.depth] = Frame { delimiter, kind, scope: self.scope };
        self.depth += 1;
    }

    fn close(&mut self, delimiter: u8) {
        let Some(index) = self.depth.checked_sub(1) else {
            self.goal = Goal::Ambiguous;
            return;
        };
        let frame = self.frames[index];
        if frame.delimiter != delimiter {
            self.goal = Goal::Ambiguous;
            return;
        }
        self.depth = index;
        self.scope = frame.scope;
        self.name_position = NamePosition::Ordinary;
        self.block_position = false;
        self.goal = match frame.kind {
            FrameKind::Parameters(function) => {
                self.pending = Pending::Body(function);
                Goal::Expected
            }
            FrameKind::Control { .. } | FrameKind::Block => {
                self.block_position = true;
                Goal::Expected
            }
            FrameKind::Body(function) if !function.expression => {
                self.block_position = true;
                Goal::Expected
            }
            FrameKind::Ambiguous => Goal::Ambiguous,
            _ => Goal::Complete,
        };
    }
}

// Consumes from `cursor` (the first byte is already known to be ordinary) up to a stop byte.
fn consume_until(source: &str, mut cursor: usize, stops: &[u8], work: &mut LexicalWork) -> usize {
    let bytes = source.as_bytes();
    while cursor < bytes.len() && !stops.contains(&bytes[cursor]) && work.charge(1) {
        cursor += 1;
    }
    while !source.is_char_boundary(cursor) {
        cursor += 1;
    }
    cursor
}

// `<` starts an element when a tag name or fragment follows and it cannot be a
// TypeScript generic parameter list (`<T,>` or `<T extends U>`).
fn jsx_tag_start(source: &str, cursor: usize) -> bool {
    let rest = &source[cursor + 1..];
    let name_end = rest
        .find(|c: char| {
            !(identifier_character(c) || c.is_ascii_digit() || matches!(c, '.' | '-' | ':'))
        })
        .unwrap_or(rest.len());
    if name_end == 0 {
        return rest.starts_with('>');
    }
    let after = rest[name_end..].trim_start();
    let generic = after.starts_with(',')
        || after.strip_prefix("extends").is_some_and(|tail| tail.starts_with(char::is_whitespace));
    !generic
        && after
            .chars()
            .next()
            .is_some_and(|c| matches!(c, '>' | '/' | '{') || identifier_character(c))
}

fn identifier_character(character: char) -> bool {
    character.is_alphanumeric()
        || matches!(character, '_' | '$' | '\u{200c}' | '\u{200d}' | '\u{0300}'..='\u{036f}')
}

fn is_line_terminator(character: char) -> bool {
    matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn recognize_operator(
    first: u8,
    mut probe: impl FnMut(&'static str) -> bool,
) -> Option<&'static str> {
    // Longest matches must precede their prefixes within each first-byte group.
    let operators: &[&str] = match first {
        b'>' => &[">>>=", ">>=", ">>>", ">=", ">>"],
        b'=' => &["===", "=>", "=="],
        b'!' => &["!==", "!="],
        b'*' => &["**=", "**", "*="],
        b'<' => &["<<=", "<=", "<<"],
        b'&' => &["&&=", "&&", "&="],
        b'|' => &["||=", "||", "|="],
        b'?' => &["??=", "?.", "??"],
        b'.' => &["..."],
        b'+' => &["++", "+="],
        b'-' => &["--", "-="],
        b'%' => &["%="],
        b'^' => &["^="],
        _ => &[],
    };
    operators.iter().copied().find(|operator| probe(operator))
}

pub(super) struct Comment {
    pub(super) end: usize,
    line_break: bool,
}

pub(super) fn scan_comment(source: &str, cursor: usize, work: &mut LexicalWork) -> Option<Comment> {
    if !work.charge(2) {
        return Some(Comment { end: source.len(), line_break: false });
    }
    let mut line_break = false;
    let bytes = source.as_bytes();
    if bytes.get(cursor..cursor + 2) == Some(b"//") {
        for (offset, character) in source[cursor + 2..].char_indices() {
            if !work.charge(character.len_utf8()) {
                return Some(Comment { end: source.len(), line_break });
            }
            if is_line_terminator(character) {
                return Some(Comment {
                    end: cursor + 2 + offset + character.len_utf8(),
                    line_break: true,
                });
            }
        }
        return Some(Comment { end: source.len(), line_break });
    }
    if bytes.get(cursor..cursor + 2) != Some(b"/*") {
        return None;
    }
    let mut end = cursor + 2;
    while end < source.len() {
        if !work.charge(16) {
            return Some(Comment { end: source.len(), line_break });
        }
        if bytes.get(end..end + 2) == Some(b"*/") {
            return Some(Comment { end: end + 2, line_break });
        }
        let character = source[end..].chars().next()?;
        line_break |= is_line_terminator(character);
        end += character.len_utf8();
    }
    Some(Comment { end, line_break })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEGACY_OPERATORS: &[&str] = &[
        ">>>=", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "...", "=>", "++",
        "--", "?.", "**", "&&", "||", "??", "==", "!=", "<=", ">=", "<<", ">>", "+=", "-=", "*=",
        "%=", "&=", "|=", "^=",
    ];

    fn operator_probes(source: &str, legacy: bool) -> (Option<&'static str>, usize, usize) {
        let mut probes = 0;
        let mut bytes = 0;
        let mut probe = |operator: &'static str| {
            probes += 1;
            bytes += operator.len();
            source.starts_with(operator)
        };
        let operator = if legacy {
            LEGACY_OPERATORS.iter().copied().find(|operator| probe(operator))
        } else {
            recognize_operator(source.as_bytes().first().copied().unwrap_or(0), probe)
        };
        (operator, probes, bytes)
    }

    #[test]
    fn operator_dispatch_matches_legacy_for_prefixes_and_adjacency() {
        for operator in LEGACY_OPERATORS {
            for end in 0..=operator.len() {
                for suffix in LEGACY_OPERATORS.iter().copied().chain([
                    "",
                    "x",
                    "0",
                    ":",
                    ";",
                    "[",
                    "]",
                    "{",
                    "}",
                    "(",
                    ")",
                    ",",
                    " ",
                    "/pattern/",
                    "\"p-1\"",
                    "'p-2'",
                    "`p-3`",
                    "\u{00a7}",
                ]) {
                    let source = format!("{}{suffix}", &operator[..end]);
                    assert_eq!(
                        operator_probes(&source, false).0,
                        operator_probes(&source, true).0,
                        "{source:?}"
                    );
                }
            }
        }
        for byte in 0..=127_u8 {
            let source = char::from(byte).to_string();
            assert_eq!(operator_probes(&source, false).0, operator_probes(&source, true).0);
        }
    }

    #[test]
    fn dispatched_tokens_preserve_legacy_context_and_consumed_length() {
        for prefix in ["", "count", "count\n", "object.", "const value = ", "function*", "for ("] {
            for operator in
                LEGACY_OPERATORS.iter().copied().chain([":", ";", "[", "]", "(", ")", "{"])
            {
                let mut actual = JsContext::new(Scope::default(), false);
                let mut expected = JsContext::new(Scope::default(), false);
                let mut actual_work = LexicalWork::default();
                actual_work.selected = true;
                let mut expected_work = LexicalWork::default();
                expected_work.selected = true;
                let mut cursor = 0;
                while cursor < prefix.len() {
                    let next = actual.token(prefix, cursor, &mut actual_work);
                    assert_eq!(next, expected.token(prefix, cursor, &mut expected_work));
                    cursor = next;
                }
                let source = format!("{operator}/pattern/");
                let legacy = operator_probes(&source, true).0.unwrap_or(&source[..1]);
                assert_eq!(actual.token(&source, 0, &mut actual_work), legacy.len());
                expected.punctuation(legacy, &mut expected_work);
                assert_eq!(
                    actual.regex_start(legacy.len(), &mut actual_work),
                    expected.regex_start(legacy.len(), &mut expected_work),
                    "{prefix:?} {operator:?}"
                );
                assert_eq!(actual_work.unresolved_regex, expected_work.unresolved_regex);
                assert_eq!(actual.scope.generator, expected.scope.generator);
                assert_eq!(actual.scope.asynchronous, expected.scope.asynchronous);
                assert_eq!(actual.depth, expected.depth);
                assert!(!actual_work.exhausted);
            }
        }
    }

    #[test]
    fn operator_dispatch_reduces_actual_prefix_probes_in_declarations() {
        let source =
            "interface Row { readonly offset: number; readonly rows: readonly string[]; }\n"
                .repeat(32);
        let mut context = JsContext::new(Scope::default(), false);
        let mut work = LexicalWork::default();
        work.selected = true;
        let mut cursor = 0;
        let mut legacy_probes = 0;
        let mut dispatched_probes = 0;
        while cursor < source.len() {
            let character = source[cursor..].chars().next().unwrap_or_default();
            if !character.is_whitespace() && !identifier_character(character) {
                let legacy = operator_probes(&source[cursor..], true);
                let dispatched = operator_probes(&source[cursor..], false);
                assert_eq!(legacy.0, dispatched.0);
                legacy_probes += legacy.1;
                dispatched_probes += dispatched.1;
            }
            cursor = context.token(&source, cursor, &mut work);
        }
        assert!(legacy_probes > 0);
        assert_eq!(dispatched_probes, 0);
        assert!(!work.exhausted);
        for operator in LEGACY_OPERATORS {
            assert!(operator_probes(operator, false).1 <= 5);
        }
    }

    #[test]
    fn operator_dispatch_charges_dispatch_and_each_performed_probe_at_the_boundary() {
        for source in LEGACY_OPERATORS.iter().copied().chain([
            ">", ">>", ">>>", "*", ".", "..", "?", ":", ";", "[", "]", "(", ")", "{", "}",
            "\u{00a7}",
        ]) {
            let (operator, _, probe_bytes) = operator_probes(source, false);
            let required = 1
                + probe_bytes
                + operator.map_or(source.chars().next().map_or(0, char::len_utf8), |_| 0);
            for remaining in [required, required - 1] {
                let mut context = JsContext::new(Scope::default(), false);
                let mut work = LexicalWork::default();
                work.selected = true;
                assert!(work.charge(67_108_864 - remaining));
                context.token(source, 0, &mut work);
                assert_eq!(work.exhausted, remaining < required, "{source:?}: {remaining}");
                assert!(!work.charge(1), "{source:?}: exact charge boundary");
            }
        }
    }

    #[test]
    fn pending_markers_expire_at_unrelated_significant_tokens() {
        for source in ["for;", "function;", "async;", "export;", "export default;", "function f;"] {
            let mut context = JsContext::new(Scope::default(), false);
            let mut work = LexicalWork::default();
            work.selected = true;
            let mut cursor = 0;
            while cursor < source.len() {
                cursor = context.token(source, cursor, &mut work);
            }
            assert!(matches!(context.pending, Pending::None), "{source}");
            assert!(!work.exhausted);
        }
    }

    #[test]
    fn first_js_comment_terminator_does_not_consume_following_source() {
        let source = "/* documenting token /* */\nnext";
        let mut work = LexicalWork::default();
        work.selected = true;
        let comment = scan_comment(source, 0, &mut work);
        assert_eq!(comment.map(|comment| comment.end), source.find('\n'));
        assert!(!work.exhausted);
    }

    #[test]
    fn pending_markers_cannot_certify_an_unexpected_regex_operand() {
        for source in [
            "for",
            "function f",
            "function f()",
            "function f(): void",
            "function f(): () => void",
            "export declare function f()",
            "export",
        ] {
            let mut context = JsContext::new(Scope::default(), false);
            let mut work = LexicalWork::default();
            work.selected = true;
            let mut cursor = 0;
            while cursor < source.len() {
                cursor = context.token(source, cursor, &mut work);
            }
            assert_eq!(context.regex_start(source.len(), &mut work), None, "{source}");
            assert!(work.unresolved_regex.is_some());
            assert!(!work.exhausted);
        }
    }
}
