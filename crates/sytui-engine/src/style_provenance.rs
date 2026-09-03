//! Bounded source-to-style provenance for extracted utility declarations.
//!
//! The scanner owns file candidates and the utility compiler owns token and
//! property identities.  This module only joins those two records.  Runtime
//! declarations use an explicit synthetic identity; they never pretend to
//! originate in a source file.

use std::{collections::BTreeSet, fmt};

use crate::{ByteSpan, SourceCandidate, StyleBundleProgramId, StyleProgram, StylePropertyId};

/// Maximum distinct source sites retained by one provenance map.
pub const MAX_STYLE_PROVENANCE_SITES: usize = 16_384;
/// Maximum declaration records retained by one provenance map.
pub const MAX_STYLE_PROVENANCE_ENTRIES: usize = 65_536;
/// Maximum bytes in a synthetic identity.
pub const MAX_STYLE_PROVENANCE_ID_BYTES: usize = 128;

/// Stable classification for provenance admission failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleProvenanceErrorKind {
    /// A source identity, span, or token record is malformed.
    InvalidSource,
    /// A bounded map collection is full.
    LimitExceeded,
    /// A source-span calculation overflowed.
    ArithmeticOverflow,
}

/// Error returned when a provenance record cannot be retained.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleProvenanceError {
    kind: StyleProvenanceErrorKind,
    message: String,
}

impl StyleProvenanceError {
    fn new(kind: StyleProvenanceErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(StyleProvenanceErrorKind::InvalidSource, message)
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleProvenanceErrorKind::LimitExceeded, message)
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self::new(StyleProvenanceErrorKind::ArithmeticOverflow, message)
    }

    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleProvenanceErrorKind {
        self.kind
    }
}

impl fmt::Display for StyleProvenanceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleProvenanceError {}

/// Identity of the source that contributed a declaration.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleSourceSite {
    /// A candidate extracted from a normalized source file.
    File { file: String, span: ByteSpan },
    /// A style supplied by a runtime caller rather than a source file.
    Synthetic { identity: String },
}

impl StyleSourceSite {
    /// Construct a file-backed source site.
    ///
    /// # Errors
    ///
    /// Returns an error when the file identity or span exceeds its bound.
    pub fn file(file: impl Into<String>, span: ByteSpan) -> Result<Self, StyleProvenanceError> {
        let file = file.into();
        validate_file(&file)?;
        if span.end() > crate::MAX_STYLE_BUNDLE_SOURCE_BYTES {
            return Err(StyleProvenanceError::invalid(
                "style provenance source span exceeds its limit",
            ));
        }
        Ok(Self::File { file, span })
    }

    /// Construct a runtime-only source site.
    ///
    /// # Errors
    ///
    /// Returns an error when the synthetic identity is empty, oversized, or
    /// contains a control character.
    pub fn synthetic(identity: impl Into<String>) -> Result<Self, StyleProvenanceError> {
        let identity = identity.into();
        validate_identity(&identity)?;
        Ok(Self::Synthetic { identity })
    }

    /// Return the normalized file identity, when source-backed.
    pub fn file_name(&self) -> Option<&str> {
        match self {
            Self::File { file, .. } => Some(file),
            Self::Synthetic { .. } => None,
        }
    }

    /// Alias for [`Self::file_name`].
    pub fn path(&self) -> Option<&str> {
        self.file_name()
    }

    /// Return the candidate span, when source-backed.
    pub const fn span(&self) -> Option<ByteSpan> {
        match self {
            Self::File { span, .. } => Some(*span),
            Self::Synthetic { .. } => None,
        }
    }

    /// Return the runtime identity, when synthetic.
    pub fn identity(&self) -> &str {
        match self {
            Self::File { file, .. } => file,
            Self::Synthetic { identity } => identity,
        }
    }

    /// Return whether this site is synthetic runtime provenance.
    pub const fn is_synthetic(&self) -> bool {
        matches!(self, Self::Synthetic { .. })
    }
}

/// Whether a declaration supplied the final value for its property.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleSourceContribution {
    /// The declaration is the last declaration for its property.
    Winner,
    /// A later declaration for the same property overrides this declaration.
    Overridden,
}

impl StyleSourceContribution {
    /// Return whether this declaration wins its property.
    pub const fn is_winner(self) -> bool {
        matches!(self, Self::Winner)
    }

    /// Return whether a later declaration overrides this declaration.
    pub const fn is_overridden(self) -> bool {
        matches!(self, Self::Overridden)
    }
}

/// One declaration mapped back to an extracted source site.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleSourceProvenance {
    program: StyleBundleProgramId,
    site: StyleSourceSite,
    token: Option<ByteSpan>,
    body: Option<ByteSpan>,
    token_text: Option<String>,
    property: StylePropertyId,
    contribution: StyleSourceContribution,
}

impl StyleSourceProvenance {
    /// Construct a source-backed declaration record.
    ///
    /// # Errors
    ///
    /// Returns an error when token spans are outside the candidate or token
    /// text does not match its source bytes.
    pub fn source(
        program: StyleBundleProgramId,
        candidate: &SourceCandidate,
        token: ByteSpan,
        body: ByteSpan,
        token_text: impl Into<String>,
        property: StylePropertyId,
        contribution: StyleSourceContribution,
    ) -> Result<Self, StyleProvenanceError> {
        let source = candidate.source();
        if token.end() > source.len()
            || body.start() < token.start()
            || body.end() > token.end()
            || !source.is_char_boundary(token.start())
            || !source.is_char_boundary(token.end())
            || !source.is_char_boundary(body.start())
            || !source.is_char_boundary(body.end())
        {
            return Err(StyleProvenanceError::invalid(
                "style provenance token span is outside its candidate",
            ));
        }
        let token_text = token_text.into();
        if token_text != source[token.as_range()] {
            return Err(StyleProvenanceError::invalid(
                "style provenance token text differs from its candidate span",
            ));
        }
        let start = candidate.span().start().checked_add(token.start()).ok_or_else(|| {
            StyleProvenanceError::overflow("style provenance token span overflowed")
        })?;
        let end = candidate.span().start().checked_add(token.end()).ok_or_else(|| {
            StyleProvenanceError::overflow("style provenance token span overflowed")
        })?;
        let body_start = candidate.span().start().checked_add(body.start()).ok_or_else(|| {
            StyleProvenanceError::overflow("style provenance body span overflowed")
        })?;
        let body_end = candidate.span().start().checked_add(body.end()).ok_or_else(|| {
            StyleProvenanceError::overflow("style provenance body span overflowed")
        })?;
        let token = ByteSpan::new(start, end).ok_or_else(|| {
            StyleProvenanceError::invalid("style provenance token span is reversed")
        })?;
        let body = ByteSpan::new(body_start, body_end).ok_or_else(|| {
            StyleProvenanceError::invalid("style provenance body span is reversed")
        })?;
        Ok(Self {
            program,
            site: StyleSourceSite::file(candidate.file(), candidate.span())?,
            token: Some(token),
            body: Some(body),
            token_text: Some(token_text),
            property,
            contribution,
        })
    }

    /// Construct a declaration record for a runtime-only style.
    ///
    /// # Errors
    ///
    /// Returns an error when the synthetic identity is outside its bound.
    pub fn synthetic(
        program: StyleBundleProgramId,
        identity: impl Into<String>,
        property: StylePropertyId,
        contribution: StyleSourceContribution,
    ) -> Result<Self, StyleProvenanceError> {
        Ok(Self {
            program,
            site: StyleSourceSite::synthetic(identity)?,
            token: None,
            body: None,
            token_text: None,
            property,
            contribution,
        })
    }

    /// Return the bundle-local style program identity.
    pub const fn program_id(&self) -> StyleBundleProgramId {
        self.program
    }

    /// Alias for [`Self::program_id`].
    pub const fn style_id(&self) -> StyleBundleProgramId {
        self.program_id()
    }

    /// Return the source site.
    pub const fn site(&self) -> &StyleSourceSite {
        &self.site
    }

    /// Return the source file, when this is file-backed provenance.
    pub fn file(&self) -> Option<&str> {
        self.site.file_name()
    }

    /// Return the candidate span, when this is file-backed provenance.
    pub const fn candidate_span(&self) -> Option<ByteSpan> {
        self.site.span()
    }

    /// Return the absolute token span, when source-backed.
    pub const fn token_span(&self) -> Option<ByteSpan> {
        self.token
    }

    /// Alias for [`Self::token_span`].
    pub const fn token(&self) -> Option<ByteSpan> {
        self.token_span()
    }

    /// Return the absolute utility body span, when source-backed.
    pub const fn body_span(&self) -> Option<ByteSpan> {
        self.body
    }

    /// Return the exact token spelling, when source-backed.
    pub fn token_text(&self) -> Option<&str> {
        self.token_text.as_deref()
    }

    /// Return the canonical style property identity.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Alias for [`Self::property`].
    pub const fn property_id(&self) -> StylePropertyId {
        self.property()
    }

    /// Return whether this declaration won or was overridden.
    pub const fn contribution(&self) -> StyleSourceContribution {
        self.contribution
    }

    /// Return whether this declaration is the property winner.
    pub const fn is_winner(&self) -> bool {
        self.contribution.is_winner()
    }

    /// Return whether a later declaration overrides this declaration.
    pub const fn is_overridden(&self) -> bool {
        self.contribution.is_overridden()
    }

    pub(crate) fn rebind_program(mut self, program: StyleBundleProgramId) -> Self {
        self.program = program;
        self
    }

    pub(crate) fn from_encoded(
        program: StyleBundleProgramId,
        site: StyleSourceSite,
        token: Option<ByteSpan>,
        body: Option<ByteSpan>,
        token_text: Option<String>,
        property: StylePropertyId,
        contribution: StyleSourceContribution,
    ) -> Result<Self, StyleProvenanceError> {
        if site.is_synthetic() && (token.is_some() || body.is_some() || token_text.is_some()) {
            return Err(StyleProvenanceError::invalid(
                "synthetic style provenance must not contain source spans",
            ));
        }
        if token_text.is_some() != token.is_some() {
            return Err(StyleProvenanceError::invalid(
                "style provenance token text must have a token span",
            ));
        }
        if token.is_some() != body.is_some() {
            return Err(StyleProvenanceError::invalid(
                "style provenance token and body spans must be paired",
            ));
        }
        if let (Some(site_span), Some(token), Some(body)) = (site.span(), token, body) {
            if token.start() < site_span.start()
                || token.end() > site_span.end()
                || body.start() < token.start()
                || body.end() > token.end()
            {
                return Err(StyleProvenanceError::invalid(
                    "style provenance declaration span is outside its source site",
                ));
            }
        }
        Ok(Self { program, site, token, body, token_text, property, contribution })
    }

    pub(crate) fn from_site(
        program: StyleBundleProgramId,
        site: StyleSourceSite,
        property: StylePropertyId,
        contribution: StyleSourceContribution,
    ) -> Self {
        Self { program, site, token: None, body: None, token_text: None, property, contribution }
    }
}

/// A bounded, sorted, deduplicated provenance map.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleSourceProvenanceMap {
    entries: Vec<StyleSourceProvenance>,
    sites: BTreeSet<StyleSourceSite>,
}

impl StyleSourceProvenanceMap {
    /// Construct an empty map.
    pub const fn new() -> Self {
        Self { entries: Vec::new(), sites: BTreeSet::new() }
    }

    /// Construct and canonicalize a bounded map.
    ///
    /// # Errors
    ///
    /// Returns an error when the map exceeds its declaration or source-site
    /// bounds.
    pub fn from_entries<I>(entries: I) -> Result<Self, StyleProvenanceError>
    where
        I: IntoIterator<Item = StyleSourceProvenance>,
    {
        let mut map = Self::new();
        for entry in entries {
            map.push(entry)?;
        }
        Ok(map)
    }

    /// Map one compiled scanner candidate into declaration provenance.
    ///
    /// # Errors
    ///
    /// Returns an error when a compiler span cannot be translated into the
    /// candidate's source-file coordinates.
    pub fn from_candidate(
        program: StyleBundleProgramId,
        compiled: &StyleProgram,
        candidate: &SourceCandidate,
    ) -> Result<Self, StyleProvenanceError> {
        map_candidate(program, compiled, candidate)
    }

    /// Add one entry, rejecting collection overflow and retaining no duplicate.
    ///
    /// # Errors
    ///
    /// Returns an error when a bounded collection is full.
    pub fn push(&mut self, entry: StyleSourceProvenance) -> Result<(), StyleProvenanceError> {
        if self.entries.binary_search(&entry).is_ok() {
            return Ok(());
        }
        if self.entries.len() >= MAX_STYLE_PROVENANCE_ENTRIES {
            return Err(StyleProvenanceError::limit(
                "style provenance declaration count exceeds its limit",
            ));
        }
        if !self.sites.contains(entry.site()) && self.sites.len() >= MAX_STYLE_PROVENANCE_SITES {
            return Err(StyleProvenanceError::limit(
                "style provenance source-site count exceeds its limit",
            ));
        }
        self.sites.insert(entry.site().clone());
        self.entries.push(entry);
        self.entries.sort_unstable();
        Ok(())
    }

    /// Return entries in deterministic site/token/property order.
    pub fn entries(&self) -> &[StyleSourceProvenance] {
        &self.entries
    }

    /// Alias for [`Self::entries`].
    pub fn sites(&self) -> &[StyleSourceProvenance] {
        self.entries()
    }

    /// Return the number of mapped declarations.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no entries were retained.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub(crate) fn validate(&self) -> Result<(), StyleProvenanceError> {
        if self.entries.len() > MAX_STYLE_PROVENANCE_ENTRIES {
            return Err(StyleProvenanceError::limit(
                "style provenance declaration count exceeds its limit",
            ));
        }
        if self.entries.windows(2).any(|pair| pair[0] >= pair[1]) {
            return Err(StyleProvenanceError::invalid(
                "style provenance entries are not in strict deterministic order",
            ));
        }
        let distinct_sites =
            self.entries.iter().map(StyleSourceProvenance::site).cloned().collect::<BTreeSet<_>>();
        if distinct_sites.len() > MAX_STYLE_PROVENANCE_SITES {
            return Err(StyleProvenanceError::limit(
                "style provenance source-site count exceeds its limit",
            ));
        }
        if distinct_sites != self.sites {
            return Err(StyleProvenanceError::invalid(
                "style provenance source-site index is not canonical",
            ));
        }
        for entry in &self.entries {
            if let (Some(site), Some(token), Some(body)) =
                (entry.site.span(), entry.token, entry.body)
            {
                if token.start() < site.start()
                    || token.end() > site.end()
                    || body.start() < token.start()
                    || body.end() > token.end()
                {
                    return Err(StyleProvenanceError::invalid(
                        "style provenance declaration span is outside its source site",
                    ));
                }
            } else if entry.site.is_synthetic()
                && (entry.token.is_some() || entry.body.is_some() || entry.token_text.is_some())
            {
                return Err(StyleProvenanceError::invalid(
                    "synthetic style provenance must not contain source spans",
                ));
            }
        }
        Ok(())
    }
}

/// Map all compiler declarations for one scanner candidate.
///
/// # Errors
///
/// Returns an error when a compiler span cannot be translated into the
/// candidate's source-file coordinates.
pub fn map_candidate(
    program: StyleBundleProgramId,
    compiled: &StyleProgram,
    candidate: &SourceCandidate,
) -> Result<StyleSourceProvenanceMap, StyleProvenanceError> {
    let mut map = StyleSourceProvenanceMap::new();
    for (index, declaration) in compiled.declarations().iter().enumerate() {
        let provenance = declaration.provenance();
        let contribution = if compiled
            .declarations()
            .iter()
            .rposition(|candidate| candidate.property() == declaration.property())
            == Some(index)
        {
            StyleSourceContribution::Winner
        } else {
            StyleSourceContribution::Overridden
        };
        map.push(StyleSourceProvenance::source(
            program,
            candidate,
            provenance.token(),
            provenance.body(),
            &candidate.source()[provenance.token().as_range()],
            declaration.property(),
            contribution,
        )?)?;
    }
    Ok(map)
}

fn validate_file(file: &str) -> Result<(), StyleProvenanceError> {
    if file.is_empty() || file.len() > crate::DEFAULT_MAX_PATH_BYTES {
        return Err(StyleProvenanceError::invalid(
            "style provenance source file identity is empty or oversized",
        ));
    }
    if file.chars().any(char::is_control) {
        return Err(StyleProvenanceError::invalid(
            "style provenance source file identity contains a control character",
        ));
    }
    Ok(())
}

fn validate_identity(identity: &str) -> Result<(), StyleProvenanceError> {
    if identity.is_empty() || identity.len() > MAX_STYLE_PROVENANCE_ID_BYTES {
        return Err(StyleProvenanceError::invalid(
            "style provenance synthetic identity is empty or oversized",
        ));
    }
    if identity.chars().any(char::is_control) {
        return Err(StyleProvenanceError::invalid(
            "style provenance synthetic identity contains a control character",
        ));
    }
    Ok(())
}

/// Compatibility spelling for callers that refer to a source map.
pub type StyleProvenanceMap = StyleSourceProvenanceMap;
/// Compatibility spelling for callers that refer to one mapped source site.
pub type StyleProvenanceSite = StyleSourceProvenance;
