//! Scoped, late-bound CSS custom-property storage for official Tailwind themes.
//!
//! Each theme scope owns a map of `--name: value` text (the `@theme`
//! namespaces flatten into names such as `--color-red-500`). Scopes nest:
//! a child inherits every variable and may override any of them. A value that
//! contains `var(--other, fallback)` is substituted in the scope that declares
//! it, as CSS does, and is resolved when read, so a value-only update never
//! recompiles a program. Readers register what they read; an update returns
//! only the readers whose lookup passes through the changed scope and name.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use sytui_engine_core::ChunkedMap;
use sytui_protocol::NodeId;

/// Maximum scopes retained, including the root.
pub const MAX_THEME_SCOPES: usize = 1024;
/// Maximum scope depth, with the root at depth 1.
pub const MAX_THEME_SCOPE_DEPTH: usize = 32;
/// Maximum variables declared by one scope.
pub const MAX_THEME_SCOPE_VARIABLES: usize = crate::MAX_STYLE_THEME_TOKENS;
/// Maximum UTF-8 bytes in a variable name.
pub const MAX_THEME_VARIABLE_NAME_BYTES: usize = 128;
/// Maximum UTF-8 bytes in a variable value or a substituted result.
pub const MAX_THEME_VARIABLE_VALUE_BYTES: usize = 8192;
/// Maximum `(scope, name)` reads one consumer may register.
pub const MAX_THEME_CONSUMER_READS: usize = 1024;
/// Maximum nested variable substitutions followed by one resolution.
pub const MAX_THEME_RESOLUTION_DEPTH: usize = crate::MAX_STYLE_THEME_REFERENCE_DEPTH;

/// Identity of a theme scope; `0` is the session root.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ThemeScopeId(u32);

/// The session root scope.
pub const ROOT_THEME_SCOPE: ThemeScopeId = ThemeScopeId(0);

impl ThemeScopeId {
    /// Wrap a raw wire identity.
    #[must_use]
    pub const fn new(raw: u32) -> Self {
        Self(raw)
    }

    /// Raw wire identity.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.0
    }
}

/// Caller-owned identity of something that depends on resolved variables.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ThemeConsumer(pub u64);

/// One `{ scopeId, variables, parentScopeId }` provider update.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThemeScopeUpdate {
    /// Scope to create or update.
    pub scope: ThemeScopeId,
    /// Parent scope; the root's parent is the root.
    pub parent: ThemeScopeId,
    /// Complete declared variable set.
    pub variables: BTreeMap<String, String>,
}

/// One variable lookup: where it started and which name it read.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ThemeRead {
    /// Scope the lookup started from.
    pub scope: ThemeScopeId,
    /// Custom-property name.
    pub name: String,
}

/// Stable failure codes for scope updates and lookups.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ThemeScopeError {
    /// A count, depth or size bound was exceeded.
    Limit,
    /// A name or value is malformed.
    Invalid,
    /// The scope is not defined.
    UnknownScope,
    /// The parent scope is not defined.
    UnknownParent,
    /// The update would make a scope its own ancestor.
    ParentCycle,
    /// The scope still has children.
    HasChildren,
    /// The root scope cannot be removed or reparented.
    Root,
}

impl ThemeScopeError {
    /// Stable machine-readable code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Limit => "style_theme_scope.limit",
            Self::Invalid => "style_theme_scope.invalid",
            Self::UnknownScope => "style_theme_scope.unknown_scope",
            Self::UnknownParent => "style_theme_scope.unknown_parent",
            Self::ParentCycle => "style_theme_scope.parent_cycle",
            Self::HasChildren => "style_theme_scope.has_children",
            Self::Root => "style_theme_scope.root",
        }
    }
}

impl fmt::Display for ThemeScopeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for ThemeScopeError {}

/// Why a variable resolved to the CSS guaranteed-invalid value.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum ThemeScopeDiagnosticCode {
    /// Variables reference each other in a cycle; every member is invalid.
    Cycle,
    /// A referenced variable is not declared, even when a fallback covered it.
    Missing,
    /// Substitution nested deeper than [`MAX_THEME_RESOLUTION_DEPTH`].
    Depth,
    /// A `var()` has no valid `--name` argument.
    InvalidReference,
    /// A substituted value exceeded [`MAX_THEME_VARIABLE_VALUE_BYTES`].
    ValueTooLarge,
}

/// One resolution diagnostic.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThemeScopeDiagnostic {
    /// Stable code.
    pub code: ThemeScopeDiagnosticCode,
    /// Variable the diagnostic concerns.
    pub name: String,
}

/// Result of resolving a variable or value text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ThemeResolution {
    /// Substituted text, or `None` for the guaranteed-invalid value.
    pub value: Option<String>,
    /// Every lookup the decision depends on.
    pub reads: Vec<ThemeRead>,
    /// Why parts failed to resolve.
    pub diagnostics: Vec<ThemeScopeDiagnostic>,
}

/// Effect of one scope update.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ThemeInvalidation {
    /// Whether anything changed; a no-op update leaves generations alone.
    pub changed: bool,
    /// True when only values changed, so no program recompiles.
    pub value_only: bool,
    /// Variable names whose declaration changed in the scope.
    pub names: Vec<String>,
    /// Scope generation after the update.
    pub generation: u64,
    /// Registered consumers that must re-resolve.
    pub dirty: Vec<ThemeConsumer>,
}

#[derive(Clone, Debug)]
struct Scope {
    parent: ThemeScopeId,
    variables: BTreeMap<String, String>,
    generation: u64,
}

/// All theme scopes of one session.
#[derive(Clone, Debug)]
pub struct ThemeScopes {
    scopes: BTreeMap<ThemeScopeId, Scope>,
    epoch: u64,
    // Chunked by consumer identity so cloning the store per commit shares what no commit edits.
    by_name: BTreeMap<String, BTreeMap<ThemeScopeId, ChunkedMap<()>>>,
    by_consumer: ChunkedMap<BTreeSet<ThemeRead>>,
}

/// The node identity a consumer is keyed under; consumers are retained nodes, never zero.
fn consumer_id(consumer: ThemeConsumer) -> Result<NodeId, ThemeScopeError> {
    NodeId::new(consumer.0).map_err(|_| ThemeScopeError::Invalid)
}

impl Default for ThemeScopes {
    fn default() -> Self {
        Self::new()
    }
}

fn validate_name(name: &str) -> Result<(), ThemeScopeError> {
    if !name.starts_with("--")
        || name.len() == 2
        || name.len() > MAX_THEME_VARIABLE_NAME_BYTES
        || name.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '(' | ')' | ','))
    {
        return Err(ThemeScopeError::Invalid);
    }
    Ok(())
}

fn validate_variables(variables: &BTreeMap<String, String>) -> Result<(), ThemeScopeError> {
    if variables.len() > MAX_THEME_SCOPE_VARIABLES {
        return Err(ThemeScopeError::Limit);
    }
    for (name, value) in variables {
        validate_name(name)?;
        if value.len() > MAX_THEME_VARIABLE_VALUE_BYTES {
            return Err(ThemeScopeError::Limit);
        }
        if value.contains('\0') {
            return Err(ThemeScopeError::Invalid);
        }
    }
    Ok(())
}

impl ThemeScopes {
    /// A store holding only the empty root scope.
    #[must_use]
    pub fn new() -> Self {
        let root = Scope { parent: ROOT_THEME_SCOPE, variables: BTreeMap::new(), generation: 0 };
        Self {
            scopes: BTreeMap::from([(ROOT_THEME_SCOPE, root)]),
            epoch: 0,
            by_name: BTreeMap::new(),
            by_consumer: ChunkedMap::default(),
        }
    }

    /// Number of scopes including the root.
    #[must_use]
    pub fn len(&self) -> usize {
        self.scopes.len()
    }

    /// Whether only the root exists.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.scopes.len() == 1
    }

    /// Whether `scope` is defined.
    #[must_use]
    pub fn contains(&self, scope: ThemeScopeId) -> bool {
        self.scopes.contains_key(&scope)
    }

    /// Parent of a scope; the root is its own parent.
    #[must_use]
    pub fn parent(&self, scope: ThemeScopeId) -> Option<ThemeScopeId> {
        self.scopes.get(&scope).map(|s| s.parent)
    }

    /// Generation of a scope's effective variable set: the newest change in
    /// the scope or any ancestor, so a stale cached resolution is detectable.
    #[must_use]
    pub fn generation(&self, scope: ThemeScopeId) -> Option<u64> {
        let mut generation = 0;
        let mut current = scope;
        loop {
            let entry = self.scopes.get(&current)?;
            generation = generation.max(entry.generation);
            if current == ROOT_THEME_SCOPE {
                return Some(generation);
            }
            current = entry.parent;
        }
    }

    /// Nearest declaration of `name` at or above `start`.
    fn declaration(&self, start: ThemeScopeId, name: &str) -> Option<(ThemeScopeId, &str)> {
        self.chain(start).into_iter().find_map(|scope| {
            let value = self.scopes.get(&scope)?.variables.get(name)?;
            Some((scope, value.as_str()))
        })
    }

    fn chain(&self, scope: ThemeScopeId) -> Vec<ThemeScopeId> {
        let mut chain = Vec::new();
        let mut current = scope;
        while let Some(entry) = self.scopes.get(&current) {
            chain.push(current);
            if current == ROOT_THEME_SCOPE || chain.len() > MAX_THEME_SCOPE_DEPTH {
                break;
            }
            current = entry.parent;
        }
        chain
    }

    fn is_descendant_or_self(&self, scope: ThemeScopeId, ancestor: ThemeScopeId) -> bool {
        self.chain(scope).contains(&ancestor)
    }

    fn height(&self, scope: ThemeScopeId) -> usize {
        1 + self
            .scopes
            .iter()
            .filter(|(id, entry)| entry.parent == scope && **id != ROOT_THEME_SCOPE)
            .map(|(id, _)| self.height(*id))
            .max()
            .unwrap_or(0)
    }

    /// Create a scope or update its variables and parent.
    ///
    /// A value-only update bumps the scope generation and returns exactly the
    /// consumers that read a changed name through this scope. A no-op update
    /// returns an unchanged invalidation.
    ///
    /// # Errors
    /// Bound, validation, unknown-parent and parent-cycle failures; a rejected
    /// update changes nothing.
    pub fn apply(
        &mut self,
        update: ThemeScopeUpdate,
    ) -> Result<ThemeInvalidation, ThemeScopeError> {
        validate_variables(&update.variables)?;
        let ThemeScopeUpdate { scope, parent, variables } = update;
        if scope == ROOT_THEME_SCOPE && parent != ROOT_THEME_SCOPE {
            return Err(ThemeScopeError::Root);
        }
        if !self.scopes.contains_key(&parent) {
            return Err(ThemeScopeError::UnknownParent);
        }
        let Some(existing) = self.scopes.get(&scope) else {
            return self.create(scope, parent, variables);
        };
        let parent_changed = existing.parent != parent;
        let names: Vec<String> = existing
            .variables
            .keys()
            .chain(variables.keys())
            .filter(|name| existing.variables.get(*name) != variables.get(*name))
            .cloned()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        if !parent_changed && names.is_empty() {
            return Ok(ThemeInvalidation {
                generation: self.generation(scope).unwrap_or(0),
                ..ThemeInvalidation::default()
            });
        }
        let mut inherited = BTreeSet::new();
        if parent_changed {
            if self.is_descendant_or_self(parent, scope) {
                return Err(ThemeScopeError::ParentCycle);
            }
            if self.chain(parent).len() + self.height(scope) > MAX_THEME_SCOPE_DEPTH {
                return Err(ThemeScopeError::Limit);
            }
            for ancestor in self.chain(existing.parent).into_iter().chain(self.chain(parent)) {
                if let Some(entry) = self.scopes.get(&ancestor) {
                    inherited.extend(entry.variables.keys().cloned());
                }
            }
        }
        self.epoch += 1;
        if let Some(entry) = self.scopes.get_mut(&scope) {
            entry.parent = parent;
            entry.variables = variables;
            entry.generation = self.epoch;
        }
        let mut dirty = BTreeSet::new();
        for name in &names {
            self.collect_dirty(scope, name, true, &mut dirty);
        }
        for name in &inherited {
            self.collect_dirty(scope, name, false, &mut dirty);
        }
        Ok(ThemeInvalidation {
            changed: true,
            value_only: !parent_changed,
            names,
            generation: self.generation(scope).unwrap_or(self.epoch),
            dirty: dirty.into_iter().collect(),
        })
    }

    fn create(
        &mut self,
        scope: ThemeScopeId,
        parent: ThemeScopeId,
        variables: BTreeMap<String, String>,
    ) -> Result<ThemeInvalidation, ThemeScopeError> {
        if self.scopes.len() >= MAX_THEME_SCOPES
            || self.chain(parent).len() >= MAX_THEME_SCOPE_DEPTH
        {
            return Err(ThemeScopeError::Limit);
        }
        self.epoch += 1;
        let names = variables.keys().cloned().collect();
        self.scopes.insert(scope, Scope { parent, variables, generation: self.epoch });
        Ok(ThemeInvalidation {
            changed: true,
            value_only: false,
            names,
            generation: self.generation(scope).unwrap_or(self.epoch),
            dirty: Vec::new(),
        })
    }

    /// Remove a leaf scope; consumers that started a lookup in it are dirtied.
    ///
    /// # Errors
    /// Unknown scope, the root, or a scope that still has children.
    pub fn remove(&mut self, scope: ThemeScopeId) -> Result<ThemeInvalidation, ThemeScopeError> {
        if scope == ROOT_THEME_SCOPE {
            return Err(ThemeScopeError::Root);
        }
        if !self.scopes.contains_key(&scope) {
            return Err(ThemeScopeError::UnknownScope);
        }
        if self.scopes.values().any(|entry| entry.parent == scope) {
            return Err(ThemeScopeError::HasChildren);
        }
        let mut dirty = BTreeSet::new();
        let reads: Vec<(ThemeConsumer, ThemeRead)> = self
            .by_consumer
            .iter()
            .flat_map(|(consumer, reads)| {
                reads
                    .iter()
                    .filter(|read| read.scope == scope)
                    .map(|read| (ThemeConsumer(consumer.get()), read.clone()))
            })
            .collect();
        for (consumer, read) in reads {
            dirty.insert(consumer);
            self.forget(consumer, &read);
        }
        self.scopes.remove(&scope);
        self.epoch += 1;
        Ok(ThemeInvalidation {
            changed: true,
            value_only: false,
            names: Vec::new(),
            generation: self.epoch,
            dirty: dirty.into_iter().collect(),
        })
    }

    /// Consumers reading `name` from a scope at or below `changed`. A lookup is
    /// affected when it reaches `changed` before a nearer scope declares the
    /// name; `own` says whether `changed` declaring the name already counts as
    /// a change (value updates) or shadows the change (reparenting).
    fn collect_dirty(
        &self,
        changed: ThemeScopeId,
        name: &str,
        own: bool,
        dirty: &mut BTreeSet<ThemeConsumer>,
    ) {
        let Some(starts) = self.by_name.get(name) else { return };
        for (start, consumers) in starts {
            let mut reaches = false;
            for scope in self.chain(*start) {
                if scope == changed {
                    reaches = own
                        || !self.scopes.get(&scope).is_some_and(|s| s.variables.contains_key(name));
                    break;
                }
                if self.scopes.get(&scope).is_some_and(|s| s.variables.contains_key(name)) {
                    break;
                }
            }
            if reaches {
                dirty.extend(consumers.iter().map(|(id, ())| ThemeConsumer(id.get())));
            }
        }
    }

    /// Resolve one variable as seen from `scope`.
    ///
    /// # Errors
    /// [`ThemeScopeError::UnknownScope`] or an invalid name.
    pub fn resolve_variable(
        &self,
        scope: ThemeScopeId,
        name: &str,
    ) -> Result<ThemeResolution, ThemeScopeError> {
        validate_name(name)?;
        self.resolution(scope, |resolver| resolver.variable(scope, name))
    }

    /// Whether any scope sets `name` itself.
    #[must_use]
    pub fn declares(&self, name: &str) -> bool {
        self.scopes.values().any(|scope| scope.variables.contains_key(name))
    }

    /// Whether any scope below the root sets one of `names` itself.
    #[must_use]
    pub fn declares_below_root(&self, names: &[&str]) -> bool {
        self.scopes.iter().any(|(id, scope)| {
            *id != ROOT_THEME_SCOPE && names.iter().any(|name| scope.variables.contains_key(*name))
        })
    }

    /// Resolve every `var()` in `text` as seen from `scope`.
    ///
    /// # Errors
    /// [`ThemeScopeError::UnknownScope`] or oversized text.
    pub fn resolve_text(
        &self,
        scope: ThemeScopeId,
        text: &str,
    ) -> Result<ThemeResolution, ThemeScopeError> {
        if text.len() > MAX_THEME_VARIABLE_VALUE_BYTES {
            return Err(ThemeScopeError::Limit);
        }
        self.resolution(scope, |resolver| resolver.substitute(scope, text))
    }

    fn resolution(
        &self,
        scope: ThemeScopeId,
        run: impl FnOnce(&mut Resolver<'_>) -> Option<String>,
    ) -> Result<ThemeResolution, ThemeScopeError> {
        if !self.scopes.contains_key(&scope) {
            return Err(ThemeScopeError::UnknownScope);
        }
        let mut resolver = Resolver {
            scopes: self,
            reads: BTreeSet::new(),
            diagnostics: Vec::new(),
            stack: Vec::new(),
            poisoned: BTreeSet::new(),
            done: BTreeMap::new(),
        };
        let value = run(&mut resolver);
        Ok(ThemeResolution {
            value,
            reads: resolver.reads.into_iter().collect(),
            diagnostics: resolver.diagnostics,
        })
    }

    /// Register the reads of one resolution for `consumer`, in addition to
    /// anything it already registered. Call [`Self::unwatch`] before a full
    /// re-resolution to replace them.
    ///
    /// # Errors
    /// [`ThemeScopeError::Limit`] past [`MAX_THEME_CONSUMER_READS`].
    pub fn watch(
        &mut self,
        consumer: ThemeConsumer,
        reads: &[ThemeRead],
    ) -> Result<(), ThemeScopeError> {
        let id = consumer_id(consumer)?;
        let held = self.by_consumer.get(&id);
        let new = reads
            .iter()
            .filter(|read| !held.is_some_and(|held| held.contains(*read)))
            .collect::<BTreeSet<_>>();
        if held.map_or(0, BTreeSet::len) + new.len() > MAX_THEME_CONSUMER_READS {
            return Err(ThemeScopeError::Limit);
        }
        if new.is_empty() {
            return Ok(());
        }
        let mut merged = held.cloned().unwrap_or_default();
        for read in new {
            merged.insert(read.clone());
            self.by_name
                .entry(read.name.clone())
                .or_default()
                .entry(read.scope)
                .or_default()
                .insert(id, ());
        }
        self.by_consumer.insert(id, merged);
        Ok(())
    }

    /// Resolve a variable and register its reads for `consumer`.
    ///
    /// # Errors
    /// Resolution or registration failures.
    pub fn resolve_variable_watched(
        &mut self,
        consumer: ThemeConsumer,
        scope: ThemeScopeId,
        name: &str,
    ) -> Result<ThemeResolution, ThemeScopeError> {
        let resolution = self.resolve_variable(scope, name)?;
        self.watch(consumer, &resolution.reads)?;
        Ok(resolution)
    }

    /// Resolve value text and register its reads for `consumer`.
    ///
    /// # Errors
    /// Resolution or registration failures.
    pub fn resolve_text_watched(
        &mut self,
        consumer: ThemeConsumer,
        scope: ThemeScopeId,
        text: &str,
    ) -> Result<ThemeResolution, ThemeScopeError> {
        let resolution = self.resolve_text(scope, text)?;
        self.watch(consumer, &resolution.reads)?;
        Ok(resolution)
    }

    /// Consumers with at least one registered read.
    #[must_use]
    pub fn watched_consumers(&self) -> usize {
        self.by_consumer.len()
    }

    /// Drop every registration of `consumer`.
    pub fn unwatch(&mut self, consumer: ThemeConsumer) {
        let Ok(id) = consumer_id(consumer) else { return };
        for read in self.by_consumer.remove(&id).into_iter().flatten() {
            self.forget_index(consumer, &read);
        }
    }

    fn forget(&mut self, consumer: ThemeConsumer, read: &ThemeRead) {
        let Ok(id) = consumer_id(consumer) else { return };
        if let Some(reads) = self.by_consumer.get_mut(&id) {
            reads.remove(read);
            if reads.is_empty() {
                self.by_consumer.remove(&id);
            }
        }
        self.forget_index(consumer, read);
    }

    fn forget_index(&mut self, consumer: ThemeConsumer, read: &ThemeRead) {
        let Some(starts) = self.by_name.get_mut(&read.name) else { return };
        if let Some(consumers) = starts.get_mut(&read.scope) {
            if let Ok(id) = consumer_id(consumer) {
                consumers.remove(&id);
            }
            if consumers.is_empty() {
                starts.remove(&read.scope);
            }
        }
        if starts.is_empty() {
            self.by_name.remove(&read.name);
        }
    }
}

type Key = (ThemeScopeId, String);

struct Resolver<'a> {
    scopes: &'a ThemeScopes,
    reads: BTreeSet<ThemeRead>,
    diagnostics: Vec<ThemeScopeDiagnostic>,
    stack: Vec<Key>,
    poisoned: BTreeSet<Key>,
    done: BTreeMap<Key, Option<String>>,
}

impl Resolver<'_> {
    fn diagnose(&mut self, code: ThemeScopeDiagnosticCode, name: &str) {
        let diagnostic = ThemeScopeDiagnostic { code, name: name.to_owned() };
        if !self.diagnostics.contains(&diagnostic) {
            self.diagnostics.push(diagnostic);
        }
    }

    fn variable(&mut self, start: ThemeScopeId, name: &str) -> Option<String> {
        self.reads.insert(ThemeRead { scope: start, name: name.to_owned() });
        let scopes = self.scopes;
        let Some((declarer, raw)) = scopes.declaration(start, name) else {
            self.diagnose(ThemeScopeDiagnosticCode::Missing, name);
            return None;
        };
        let key = (declarer, name.to_owned());
        if let Some(position) = self.stack.iter().position(|entry| *entry == key) {
            self.poisoned.extend(self.stack[position..].iter().cloned());
            self.diagnose(ThemeScopeDiagnosticCode::Cycle, name);
            return None;
        }
        if let Some(value) = self.done.get(&key) {
            return value.clone();
        }
        if self.stack.len() >= MAX_THEME_RESOLUTION_DEPTH {
            self.diagnose(ThemeScopeDiagnosticCode::Depth, name);
            return None;
        }
        self.stack.push(key.clone());
        let result = self.substitute(declarer, raw);
        self.stack.pop();
        // Cycle members are invalid at computed-value time even when a
        // fallback let their own substitution succeed.
        let result = if self.poisoned.contains(&key) { None } else { result };
        self.done.insert(key, result.clone());
        result
    }

    /// Replace each `var()` in `text`, resolving names from `scope`.
    fn substitute(&mut self, scope: ThemeScopeId, text: &str) -> Option<String> {
        let mut output = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(at) = find_var(rest) {
            output.push_str(&rest[..at]);
            let args_start = at + "var(".len();
            let Some(args_len) = closing_paren(&rest[args_start..]) else {
                self.diagnose(ThemeScopeDiagnosticCode::InvalidReference, rest);
                return None;
            };
            let args = &rest[args_start..args_start + args_len];
            rest = &rest[args_start + args_len + 1..];
            let (name, fallback) = split_args(args);
            let name = name.trim();
            if validate_name(name).is_err() {
                self.diagnose(ThemeScopeDiagnosticCode::InvalidReference, name);
                return None;
            }
            let replacement = match self.variable(scope, name) {
                Some(value) => value,
                None => self.substitute(scope, fallback?.trim_start())?,
            };
            output.push_str(&replacement);
            if output.len() > MAX_THEME_VARIABLE_VALUE_BYTES {
                self.diagnose(ThemeScopeDiagnosticCode::ValueTooLarge, name);
                return None;
            }
        }
        output.push_str(rest);
        if output.len() > MAX_THEME_VARIABLE_VALUE_BYTES {
            self.diagnose(ThemeScopeDiagnosticCode::ValueTooLarge, "");
            return None;
        }
        Some(output)
    }
}

/// Byte offset of the next `var(` that is not the tail of another identifier.
fn find_var(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut from = 0;
    while let Some(offset) = text[from..].find("var(") {
        let at = from + offset;
        let boundary = at == 0
            || !(bytes[at - 1].is_ascii_alphanumeric() || matches!(bytes[at - 1], b'-' | b'_'));
        if boundary {
            return Some(at);
        }
        from = at + 1;
    }
    None
}

/// Offset of the `)` closing an argument list, honoring nesting and strings.
fn closing_paren(text: &str) -> Option<usize> {
    let mut depth = 0_usize;
    let mut quote = None;
    for (offset, c) in text.char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (None, '"' | '\'') => quote = Some(c),
            (None, '(') => depth += 1,
            (None, ')') if depth == 0 => return Some(offset),
            (None, ')') => depth -= 1,
            _ => {}
        }
    }
    None
}

/// Split `--name, fallback` at the first top-level comma.
fn split_args(args: &str) -> (&str, Option<&str>) {
    match args.split_once(',') {
        Some((name, fallback)) => (name, Some(fallback)),
        None => (args, None),
    }
}
