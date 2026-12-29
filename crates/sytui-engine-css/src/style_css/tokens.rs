//! Bounded CSS value tokenizer and `var()` substitution.
use std::collections::BTreeMap;

use super::{
    contract::MAX_TEXT_BYTES,
    value::{Reason, Res, ThemeVariables, fail, invalid},
};

const MAX_TOKENS: usize = 2048;
const MAX_DEPTH: usize = 16;
const MAX_VAR_DEPTH: usize = 16;

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Tok {
    /// Identifier as written, until [`fold_case`].
    Ident(String),
    Num(f64),
    Dim(f64, String),
    Pct(f64),
    Hash(String),
    Str(String),
    Func(String, Vec<Tok>),
    Paren(Vec<Tok>),
    Bracket(Vec<Tok>),
    Comma,
    Slash,
    Plus,
    Minus,
    Star,
}

impl Tok {
    pub(super) fn is_ident(&self, name: &str) -> bool {
        matches!(self, Self::Ident(value) if value == name)
    }
}

pub(super) fn split_commas(tokens: &[Tok]) -> Vec<&[Tok]> {
    tokens.split(|token| matches!(token, Tok::Comma)).collect()
}

struct Lexer<'a> {
    bytes: &'a [u8],
    text: &'a str,
    at: usize,
    count: usize,
}

fn is_ident_start(byte: u8) -> bool {
    byte.is_ascii_alphabetic() || byte == b'_' || byte >= 0x80
}

fn is_ident_byte(byte: u8) -> bool {
    is_ident_start(byte) || byte.is_ascii_digit() || byte == b'-'
}

impl Lexer<'_> {
    fn peek(&self, offset: usize) -> Option<u8> {
        self.bytes.get(self.at + offset).copied()
    }

    fn skip_space(&mut self) -> Res<()> {
        loop {
            match self.peek(0) {
                Some(b' ' | b'\t' | b'\n' | b'\r' | 0x0c) => self.at += 1,
                Some(b'/') if self.peek(1) == Some(b'*') => {
                    let Some(end) = self.text[self.at + 2..].find("*/") else {
                        return invalid("unterminated comment");
                    };
                    self.at += end + 4;
                }
                _ => return Ok(()),
            }
        }
    }

    fn ident(&mut self) -> &str {
        let start = self.at;
        while self.peek(0).is_some_and(is_ident_byte) {
            self.at += 1;
        }
        &self.text[start..self.at]
    }

    fn number_len(&self) -> Option<usize> {
        let mut i = 0;
        if matches!(self.peek(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let digits = |lexer: &Self, mut i: usize| {
            let start = i;
            while lexer.peek(i).is_some_and(|b| b.is_ascii_digit()) {
                i += 1;
            }
            (i, i > start)
        };
        let (next, int_digits) = digits(self, i);
        i = next;
        let mut frac_digits = false;
        if self.peek(i) == Some(b'.') {
            let (next, any) = digits(self, i + 1);
            if any {
                i = next;
                frac_digits = true;
            }
        }
        if !int_digits && !frac_digits {
            return None;
        }
        if matches!(self.peek(i), Some(b'e' | b'E')) {
            let mut j = i + 1;
            if matches!(self.peek(j), Some(b'+' | b'-')) {
                j += 1;
            }
            let (next, any) = digits(self, j);
            if any {
                i = next;
            }
        }
        Some(i)
    }

    fn token(&mut self, depth: usize) -> Res<Tok> {
        if depth > MAX_DEPTH {
            return fail(Reason::LimitExceeded, "value nesting exceeds 16");
        }
        self.count += 1;
        if self.count > MAX_TOKENS {
            return fail(Reason::LimitExceeded, "value exceeds 2048 tokens");
        }
        let Some(byte) = self.peek(0) else {
            return invalid("unexpected end of value");
        };
        if let Some(len) = self.number_len() {
            let literal = &self.text[self.at..self.at + len];
            let Ok(number) = literal.parse::<f64>() else {
                return invalid(format!("malformed number `{literal}`"));
            };
            if !number.is_finite() {
                return fail(Reason::LimitExceeded, "number is not finite");
            }
            self.at += len;
            if self.peek(0) == Some(b'%') {
                self.at += 1;
                return Ok(Tok::Pct(number));
            }
            if self.peek(0).is_some_and(is_ident_start) {
                let unit = self.ident().to_ascii_lowercase();
                return Ok(Tok::Dim(number, unit));
            }
            return Ok(Tok::Num(number));
        }
        match byte {
            b',' => Ok(self.single(Tok::Comma)),
            b'/' => Ok(self.single(Tok::Slash)),
            b'*' => Ok(self.single(Tok::Star)),
            b'+' => Ok(self.single(Tok::Plus)),
            b'(' => {
                self.at += 1;
                Ok(Tok::Paren(self.sequence(depth + 1, b')')?))
            }
            b'[' => {
                self.at += 1;
                Ok(Tok::Bracket(self.sequence(depth + 1, b']')?))
            }
            b'#' => {
                self.at += 1;
                let value = self.ident();
                if value.is_empty() {
                    return invalid("empty hash token");
                }
                Ok(Tok::Hash(value.to_ascii_lowercase()))
            }
            b'"' | b'\'' => {
                let quote = byte;
                self.at += 1;
                let start = self.at;
                while self.peek(0).is_some_and(|b| b != quote) {
                    if self.peek(0) == Some(b'\\') {
                        return invalid("string escapes are not supported");
                    }
                    self.at += 1;
                }
                if self.peek(0).is_none() {
                    return invalid("unterminated string");
                }
                let value = self.text[start..self.at].to_owned();
                self.at += 1;
                Ok(Tok::Str(value))
            }
            b'-' if !self.peek(1).is_some_and(is_ident_start) && self.peek(1) != Some(b'-') => {
                Ok(self.single(Tok::Minus))
            }
            byte if is_ident_start(byte) || byte == b'-' => {
                let name = self.ident().to_owned();
                if self.peek(0) == Some(b'(') {
                    self.at += 1;
                    let name = name.to_ascii_lowercase();
                    return Ok(Tok::Func(name, self.sequence(depth + 1, b')')?));
                }
                Ok(Tok::Ident(name))
            }
            other => invalid(format!("unexpected character `{}`", char::from(other))),
        }
    }

    fn single(&mut self, tok: Tok) -> Tok {
        self.at += 1;
        tok
    }

    /// Tokens up to the matching `close` (consumed) or end of input at depth zero.
    fn sequence(&mut self, depth: usize, close: u8) -> Res<Vec<Tok>> {
        let mut out = Vec::new();
        loop {
            self.skip_space()?;
            match self.peek(0) {
                None if depth == 0 => return Ok(out),
                Some(byte) if byte == close && depth > 0 => {
                    self.at += 1;
                    return Ok(out);
                }
                Some(b')' | b']') | None => return invalid("unbalanced parenthesis"),
                Some(_) => out.push(self.token(depth)?),
            }
        }
    }
}

/// Tokenize bounded CSS value text.
pub(super) fn tokenize(text: &str) -> Res<Vec<Tok>> {
    if text.len() > MAX_TEXT_BYTES {
        return fail(Reason::LimitExceeded, "value exceeds 8192 bytes");
    }
    Lexer { bytes: text.as_bytes(), text, at: 0, count: 0 }.sequence(0, b')')
}

/// The identifiers of a grid value that are keywords and not the name of a line or an area.
const GRID_KEYWORDS: [&str; 8] =
    ["auto", "none", "span", "min-content", "max-content", "auto-fill", "auto-fit", "subgrid"];

/// Lower-cases the identifiers in the value of `property`, whose keywords ignore case. The names
/// of grid lines and areas and of custom properties keep theirs.
pub(super) fn fold_case(tokens: &mut [Tok], property: &str) {
    let names_grid = property.starts_with("grid-") && !property.starts_with("grid-auto-");
    for tok in tokens {
        match tok {
            Tok::Ident(word) => {
                let keyword = || GRID_KEYWORDS.iter().any(|known| word.eq_ignore_ascii_case(known));
                if !word.starts_with("--") && (!names_grid || keyword()) {
                    word.make_ascii_lowercase();
                }
            }
            Tok::Func(_, args) | Tok::Paren(args) | Tok::Bracket(args) => fold_case(args, property),
            _ => {}
        }
    }
}

/// Resolved custom-property environment for one candidate set.
pub(super) struct Vars<'a> {
    raw: BTreeMap<String, String>,
    memo: BTreeMap<String, Option<Vec<Tok>>>,
    stack: Vec<String>,
    cycle: bool,
    budget: usize,
    external: Option<ThemeVariables<'a>>,
}

impl<'a> Vars<'a> {
    pub(super) fn new(raw: BTreeMap<String, String>, external: Option<ThemeVariables<'a>>) -> Self {
        Self {
            raw,
            memo: BTreeMap::new(),
            stack: Vec::new(),
            cycle: false,
            budget: MAX_TOKENS,
            external,
        }
    }

    /// Replace every `var()` in `tokens`; the whole substitution shares one expansion budget.
    pub(super) fn substitute(&mut self, tokens: Vec<Tok>) -> Res<Vec<Tok>> {
        self.budget = MAX_TOKENS;
        self.cycle = false;
        self.walk(tokens, 0)
    }

    fn walk(&mut self, tokens: Vec<Tok>, depth: usize) -> Res<Vec<Tok>> {
        if depth > MAX_VAR_DEPTH {
            return fail(Reason::LimitExceeded, "var() nesting exceeds 16");
        }
        let mut out = Vec::with_capacity(tokens.len());
        for tok in tokens {
            match tok {
                Tok::Func(name, args) if name == "var" => {
                    let expanded = self.expand(&args, depth)?;
                    self.take(expanded.len())?;
                    out.extend(expanded);
                }
                Tok::Func(name, args) => out.push(Tok::Func(name, self.walk(args, depth + 1)?)),
                Tok::Paren(args) => out.push(Tok::Paren(self.walk(args, depth + 1)?)),
                other => out.push(other),
            }
        }
        Ok(out)
    }

    fn take(&mut self, count: usize) -> Res<()> {
        self.budget = self.budget.checked_sub(count).ok_or_else(|| super::value::Fail {
            reason: Reason::LimitExceeded,
            detail: "var() expansion exceeds 2048 tokens".to_owned(),
        })?;
        Ok(())
    }

    fn expand(&mut self, args: &[Tok], depth: usize) -> Res<Vec<Tok>> {
        let mut parts = args.splitn(2, |tok| matches!(tok, Tok::Comma));
        let name = match parts.next() {
            Some([Tok::Ident(name)]) if name.starts_with("--") => name.clone(),
            _ => return invalid("var() requires one custom property name"),
        };
        let fallback = parts.next().map(<[Tok]>::to_vec);
        if let Some(value) = self.lookup(&name, depth)? {
            return Ok(value);
        }
        match fallback {
            Some(fallback) => self.walk(fallback, depth + 1),
            None if self.cycle => {
                fail(Reason::VariableCycle, format!("`{name}` is part of a reference cycle"))
            }
            None => fail(
                Reason::UnresolvedVariable,
                format!("`{name}` has no value and var() has no fallback"),
            ),
        }
    }

    /// `None` is the guaranteed-invalid value (undefined, `initial`, or cyclic).
    fn lookup(&mut self, name: &str, depth: usize) -> Res<Option<Vec<Tok>>> {
        if let Some(done) = self.memo.get(name) {
            return Ok(done.clone());
        }
        if self.stack.iter().any(|open| open == name) {
            self.cycle = true;
            return Ok(None);
        }
        let text =
            self.raw.get(name).cloned().or_else(|| self.external.and_then(|lookup| lookup(name)));
        let Some(text) = text else {
            return Ok(None);
        };
        let tokens = tokenize(&text)?;
        if matches!(tokens.as_slice(), [Tok::Ident(only)] if only.eq_ignore_ascii_case("initial")) {
            self.memo.insert(name.to_owned(), None);
            return Ok(None);
        }
        self.stack.push(name.to_owned());
        let resolved = self.walk_value(tokens, depth);
        self.stack.pop();
        let resolved = resolved?;
        if !self.cycle {
            self.memo.insert(name.to_owned(), resolved.clone());
        }
        Ok(resolved)
    }

    /// A custom property whose own `var()` has no value is itself guaranteed-invalid.
    fn walk_value(&mut self, tokens: Vec<Tok>, depth: usize) -> Res<Option<Vec<Tok>>> {
        match self.walk(tokens, depth + 1) {
            Ok(value) => Ok(Some(value)),
            Err(fail)
                if matches!(fail.reason, Reason::UnresolvedVariable | Reason::VariableCycle) =>
            {
                Ok(None)
            }
            Err(fail) => Err(fail),
        }
    }
}
