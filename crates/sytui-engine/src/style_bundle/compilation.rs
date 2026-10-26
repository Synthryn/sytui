//! Bounded compilation from admitted programs and source candidates.

use super::candidate::{CandidateProgram, ProgramInput, candidate_from_program};
use super::canonicalization::{
    compute_input_identity, encode_candidate_provenance, encode_payload,
};
use super::io::stable_digest;
use super::model::{StyleBundleError, registry_error};
use super::validation::{collect_bounded, map_provenance_error, validate_theme_metadata};
use super::{
    CURRENT_STYLE_BUNDLE_REVISION, MAX_STYLE_BUNDLE_DIAGNOSTICS,
    MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE, MAX_STYLE_BUNDLE_PROGRAMS, MAX_STYLE_BUNDLE_RAW_INPUTS,
    MAX_STYLE_PROGRAM_DECLARATIONS, SourceCandidate, SourceDiagnostic, StyleBundle,
    StyleBundleDiagnostic, StyleBundleErrorKind, StyleBundleInputIdentity, StyleBundleProgramId,
    StyleBundleSourceProvenance, StyleBundleTheme, StyleCatalog, StyleCatalogIdentity,
    StyleExtensionIdentity, StyleExtensionRegistry, StyleProgram, StyleSourceProvenance,
    StyleSourceProvenanceMap, StyleSourceSite, StyleTheme,
};

pub struct StyleBundleBuilder<'catalog> {
    catalog: &'catalog StyleCatalog,
    extensions_input: Option<StyleExtensionRegistry>,
    extensions: Option<StyleExtensionIdentity>,
    theme_input: StyleTheme,
    theme: StyleBundleTheme,
    raw_inputs: usize,
    selected_incomplete: bool,
    programs: Vec<ProgramInput>,
    diagnostics: Vec<StyleBundleDiagnostic>,
}

impl<'catalog> StyleBundleBuilder<'catalog> {
    /// Construct an empty builder over a validated catalog/theme pair.
    pub fn new(catalog: &'catalog StyleCatalog, theme: &StyleTheme) -> Self {
        Self {
            catalog,
            extensions_input: None,
            extensions: Some(StyleExtensionIdentity::empty()),
            theme_input: theme.clone(),
            theme: StyleBundleTheme::from_theme(theme),
            raw_inputs: 0,
            selected_incomplete: false,
            programs: Vec::new(),
            diagnostics: Vec::new(),
        }
    }

    /// Construct a bundle builder with an explicit declarative extension set.
    ///
    /// # Errors
    ///
    /// Returns an error when the extension registry is invalid for the
    /// catalog.
    pub fn new_with_extensions(
        catalog: &'catalog StyleCatalog,
        extensions: &StyleExtensionRegistry,
        theme: &StyleTheme,
    ) -> Result<Self, StyleBundleError> {
        extensions.validate_against(catalog).map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::CatalogMismatch, error.to_string())
        })?;
        Ok(Self {
            catalog,
            extensions_input: Some(extensions.clone()),
            extensions: Some(extensions.identity()),
            theme_input: theme.clone(),
            theme: StyleBundleTheme::from_theme(theme),
            raw_inputs: 0,
            selected_incomplete: false,
            programs: Vec::new(),
            diagnostics: Vec::new(),
        })
    }

    /// Compatibility alias for [`Self::new_with_extensions`].
    ///
    /// # Errors
    ///
    /// Returns an error when the extension registry is invalid for the
    /// catalog.
    pub fn new_with_extension_registry(
        catalog: &'catalog StyleCatalog,
        extensions: &StyleExtensionRegistry,
        theme: &StyleTheme,
    ) -> Result<Self, StyleBundleError> {
        Self::new_with_extensions(catalog, extensions, theme)
    }

    /// Attach a declarative extension registry to an existing builder.
    ///
    /// # Errors
    ///
    /// Returns an error when the extension registry is invalid for the
    /// catalog.
    pub fn with_extensions(
        mut self,
        extensions: &StyleExtensionRegistry,
    ) -> Result<Self, StyleBundleError> {
        extensions.validate_against(self.catalog).map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::CatalogMismatch, error.to_string())
        })?;
        self.extensions_input = Some(extensions.clone());
        self.extensions = Some(extensions.identity());
        Ok(self)
    }

    /// Add one compiled program without source witnesses.
    ///
    /// # Errors
    ///
    /// Returns an error when the program belongs to another catalog or a bound is exceeded.
    pub fn add_program(&mut self, program: StyleProgram) -> Result<(), StyleBundleError> {
        self.add_program_with_provenance(program, std::iter::empty())
    }

    /// Add one compiled program and its source witnesses.
    ///
    /// # Errors
    ///
    /// Returns an error when the program belongs to another catalog or a bound is exceeded.
    pub fn add_program_with_provenance<I>(
        &mut self,
        program: StyleProgram,
        provenance: I,
    ) -> Result<(), StyleBundleError>
    where
        I: IntoIterator<Item = StyleBundleSourceProvenance>,
    {
        self.admit_raw_input()?;
        if program.catalog_identity() != StyleCatalogIdentity::from_catalog(self.catalog) {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::CatalogMismatch,
                "style program catalog identity does not match the bundle catalog",
            ));
        }
        let actual_extensions = program.extension_identity();
        if let Some(expected_extensions) = self.extensions {
            if expected_extensions != actual_extensions {
                return Err(StyleBundleError::new(
                    StyleBundleErrorKind::CatalogMismatch,
                    "style program extension identity does not match the bundle extension set",
                ));
            }
        }
        if program.theme_identity() != self.theme.identity
            || program.theme_generation() != self.theme.generation
        {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::ThemeMismatch,
                "style program theme identity or generation does not match the bundle theme",
            ));
        }
        let provenance = collect_bounded(
            provenance,
            MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE,
            "style bundle program provenance limit exceeded",
        )?;
        self.programs.push(ProgramInput { program, provenance, source_map: Vec::new() });
        Ok(())
    }

    /// Add one scanner candidate after compiling it through the canonical
    /// utility and style-program boundaries.
    ///
    /// # Errors
    ///
    /// Returns an error when the candidate is valid source but cannot be
    /// represented by the bounded bundle.
    pub fn add_source_candidate(
        &mut self,
        candidate: &SourceCandidate,
    ) -> Result<(), StyleBundleError> {
        let program = compile_candidate_source(
            self.catalog,
            self.extensions_input.as_ref(),
            &self.theme_input,
            candidate.source(),
        )
        .map_err(CandidateCompileFailure::legacy_error)?;
        self.admit_raw_input()?;
        let temporary_id = StyleBundleProgramId::new(1)
            .ok_or_else(|| StyleBundleError::overflow("temporary provenance ID is invalid"))?;
        let source_map = crate::map_candidate(temporary_id, &program, candidate)
            .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
        self.add_program_with_mapped_source(
            program,
            [StyleBundleSourceProvenance::from_candidate(candidate)?],
            source_map.entries().iter().cloned(),
        )
    }

    /// Add a precompiled program and its already translated source map.
    ///
    /// The map's program IDs are rebound to the bundle-local ID during
    /// canonicalization. File-backed sites are also retained in the legacy
    /// program-level provenance list.
    ///
    /// # Errors
    ///
    /// Returns an error when program identity or bounded provenance admission
    /// fails.
    pub fn add_program_with_provenance_map(
        &mut self,
        program: StyleProgram,
        map: &StyleSourceProvenanceMap,
    ) -> Result<(), StyleBundleError> {
        self.admit_raw_input()?;
        let mut source_sites = Vec::new();
        for entry in map.entries() {
            let StyleSourceSite::File { file, span } = entry.site() else { continue };
            source_sites.push(StyleBundleSourceProvenance::new(file, *span)?);
        }
        source_sites.sort_unstable();
        source_sites.dedup();
        let temporary_id = StyleBundleProgramId::new(1)
            .ok_or_else(|| StyleBundleError::overflow("temporary provenance ID is invalid"))?;
        self.add_program_with_mapped_source(
            program,
            source_sites,
            map.entries().iter().cloned().map(|entry| entry.rebind_program(temporary_id)),
        )
    }

    /// Compatibility alias for [`Self::add_program_with_provenance_map`].
    ///
    /// # Errors
    ///
    /// Returns an error when program identity or bounded provenance admission
    /// fails.
    pub fn add_program_with_source_map(
        &mut self,
        program: StyleProgram,
        map: &StyleSourceProvenanceMap,
    ) -> Result<(), StyleBundleError> {
        self.add_program_with_provenance_map(program, map)
    }

    /// Add all valid style candidates from one scanner result.
    ///
    /// Operational scanner diagnostics are copied into the bundle. Selected
    /// constructor traces remain in `SourceScanResult::constructed_fragments` and
    /// paired source reports, not standalone bundle diagnostics. Candidates which are
    /// ordinary non-style or malformed literals are ignored; scanner
    /// diagnostics remain available in the resulting bundle.
    ///
    /// # Errors
    ///
    /// Returns an error for an incomplete selected scan or when scanner diagnostics
    /// or a bundle collection exceeds its bound. Rejected selected admission
    /// permanently prevents this builder from finishing, even after a later complete scan.
    pub fn add_source_scan(
        &mut self,
        scan: &crate::SourceScanResult,
    ) -> Result<(), StyleBundleError> {
        if scan.selected_admission_attempts().is_some() && !scan.selected_complete() {
            self.selected_incomplete = true;
        }
        self.validate_selected_admission()?;
        for diagnostic in scan.diagnostics() {
            self.add_source_diagnostic(diagnostic)?;
        }
        for candidate in scan.candidates() {
            match self.add_source_candidate(candidate) {
                Ok(()) => {}
                Err(error) if error.kind() == StyleBundleErrorKind::InvalidProvenance => continue,
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    fn add_program_with_mapped_source<I, J>(
        &mut self,
        program: StyleProgram,
        provenance: I,
        source_map: J,
    ) -> Result<(), StyleBundleError>
    where
        I: IntoIterator<Item = StyleBundleSourceProvenance>,
        J: IntoIterator<Item = StyleSourceProvenance>,
    {
        if program.catalog_identity() != StyleCatalogIdentity::from_catalog(self.catalog) {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::CatalogMismatch,
                "style program catalog identity does not match the bundle catalog",
            ));
        }
        let actual_extensions = program.extension_identity();
        if let Some(expected_extensions) = self.extensions {
            if expected_extensions != actual_extensions {
                return Err(StyleBundleError::new(
                    StyleBundleErrorKind::CatalogMismatch,
                    "style program extension identity does not match the bundle extension set",
                ));
            }
        }
        if program.theme_identity() != self.theme.identity
            || program.theme_generation() != self.theme.generation
        {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::ThemeMismatch,
                "style program theme identity or generation does not match the bundle theme",
            ));
        }
        let provenance = collect_bounded(
            provenance,
            MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE,
            "style bundle program provenance limit exceeded",
        )?;
        let source_map = collect_bounded(
            source_map,
            MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE.saturating_mul(MAX_STYLE_PROGRAM_DECLARATIONS),
            "style bundle program source-map limit exceeded",
        )?;
        self.programs.push(ProgramInput { program, provenance, source_map });
        Ok(())
    }

    fn admit_raw_input(&mut self) -> Result<(), StyleBundleError> {
        if self.raw_inputs >= MAX_STYLE_BUNDLE_RAW_INPUTS {
            return Err(StyleBundleError::limit("style bundle raw input limit exceeded"));
        }
        self.raw_inputs += 1;
        Ok(())
    }

    /// Add one scanner diagnostic to the bundle.
    ///
    /// # Errors
    ///
    /// Returns an error when the diagnostic bound is exceeded.
    pub fn add_diagnostic(
        &mut self,
        diagnostic: StyleBundleDiagnostic,
    ) -> Result<(), StyleBundleError> {
        if self.diagnostics.len() >= MAX_STYLE_BUNDLE_DIAGNOSTICS {
            return Err(StyleBundleError::limit("style bundle diagnostic limit exceeded"));
        }
        self.diagnostics.push(diagnostic);
        Ok(())
    }

    /// Copy all diagnostics from one scanner result.
    ///
    /// # Errors
    ///
    /// Returns an error when the diagnostic or collection bound is exceeded.
    pub fn add_source_diagnostic(
        &mut self,
        diagnostic: &SourceDiagnostic,
    ) -> Result<(), StyleBundleError> {
        self.add_diagnostic(StyleBundleDiagnostic::from_source(diagnostic)?)
    }

    fn validate_selected_admission(&self) -> Result<(), StyleBundleError> {
        if self.selected_incomplete {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::SourceScanFailed,
                "selected style source scan is incomplete",
            ));
        }
        Ok(())
    }

    /// Finish and canonicalize the bundle.
    ///
    /// # Errors
    ///
    /// Returns an error when a program, theme, registry, or bundle bound is invalid.
    pub fn finish(self) -> Result<StyleBundle, StyleBundleError> {
        self.validate_selected_admission()?;
        let registry = self.catalog.canonical_bytes().map_err(|error| registry_error(&error))?;
        let catalog = StyleCatalogIdentity::from_catalog(self.catalog);
        validate_theme_metadata(&self.theme)?;
        let mut candidates = Vec::with_capacity(self.programs.len());
        for input in self.programs {
            candidates.push(candidate_from_program(
                self.catalog,
                self.theme.identity,
                self.theme.generation,
                input,
            )?);
        }
        candidates.sort_by(|left, right| left.semantic_key.cmp(&right.semantic_key));
        let mut deduplicated: Vec<CandidateProgram> = Vec::with_capacity(candidates.len());
        for candidate in candidates {
            if let Some(previous) = deduplicated.last_mut() {
                if previous.semantic_key == candidate.semantic_key {
                    if encode_candidate_provenance(&candidate)?
                        < encode_candidate_provenance(previous)?
                    {
                        previous.declarations.clone_from(&candidate.declarations);
                        previous.parameters.clone_from(&candidate.parameters);
                    }
                    previous.provenance.extend(candidate.provenance);
                    previous.provenance.sort_unstable();
                    previous.provenance.dedup();
                    previous.source_map.extend(candidate.source_map);
                    previous.source_map.sort_unstable();
                    previous.source_map.dedup();
                    continue;
                }
            }
            deduplicated.push(candidate);
        }
        if deduplicated.len() > MAX_STYLE_BUNDLE_PROGRAMS {
            return Err(StyleBundleError::limit("style bundle program limit exceeded"));
        }
        for (index, candidate) in deduplicated.iter_mut().enumerate() {
            let id = StyleBundleProgramId::new(
                u32::try_from(index + 1)
                    .map_err(|_| StyleBundleError::overflow("bundle program ID overflowed"))?,
            )
            .ok_or_else(|| StyleBundleError::overflow("bundle program ID is invalid"))?;
            candidate.assign_id(id);
        }
        let mut diagnostics = self.diagnostics;
        diagnostics.sort_unstable();
        diagnostics.dedup();
        let mut provenance = StyleSourceProvenanceMap::new();
        for candidate in &mut deduplicated {
            let id = candidate.id.ok_or_else(|| {
                StyleBundleError::invalid_program("bundle program ID was not assigned")
            })?;
            if candidate.source_map.is_empty() {
                for declaration in &candidate.declarations {
                    provenance
                        .push(
                            StyleSourceProvenance::synthetic(
                                id,
                                "runtime",
                                declaration.property,
                                declaration.contribution,
                            )
                            .map_err(|error| {
                                map_provenance_error(error.kind(), error.to_string())
                            })?,
                        )
                        .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
                }
            } else {
                for entry in candidate.source_map.drain(..) {
                    provenance
                        .push(entry.rebind_program(id))
                        .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
                }
            }
        }
        let programs = deduplicated
            .into_iter()
            .map(CandidateProgram::into_public)
            .collect::<Result<Vec<_>, _>>()?;
        let mut bundle = StyleBundle {
            revision: CURRENT_STYLE_BUNDLE_REVISION,
            catalog,
            extensions: self.extensions.unwrap_or_else(StyleExtensionIdentity::empty),
            registry,
            theme: self.theme,
            programs,
            provenance,
            diagnostics,
            input_identity: StyleBundleInputIdentity::new(1)
                .ok_or_else(|| StyleBundleError::overflow("bundle input identity is invalid"))?,
            checksum: 0,
        };
        bundle.input_identity = compute_input_identity(&bundle)?;
        let payload = encode_payload(&bundle, bundle.input_identity.digest())?;
        bundle.checksum = stable_digest(&payload);
        Ok(bundle)
    }
}

pub(super) enum CandidateCompileFailure {
    Tokenizer(crate::UtilityParseError),
    Value(crate::StyleValueCompileError),
    Program(crate::StyleProgramError),
}

impl CandidateCompileFailure {
    fn legacy_error(self) -> StyleBundleError {
        match self {
            Self::Tokenizer(error) => StyleBundleError::invalid_provenance(error.to_string()),
            Self::Value(error)
                if error.kind() == crate::StyleValueCompileErrorKind::LimitExceeded =>
            {
                StyleBundleError::limit(error.to_string())
            }
            Self::Value(error) => StyleBundleError::invalid_provenance(error.to_string()),
            Self::Program(error) => StyleBundleError::invalid_provenance(error.to_string()),
        }
    }
}

pub(super) fn compile_candidate_source(
    catalog: &StyleCatalog,
    extensions: Option<&StyleExtensionRegistry>,
    theme: &StyleTheme,
    source: &str,
) -> Result<StyleProgram, CandidateCompileFailure> {
    let parsed =
        crate::tokenize_utility_list(source).map_err(CandidateCompileFailure::Tokenizer)?;
    let values = match extensions {
        Some(extensions) => {
            crate::compile_style_utilities_with_extensions(catalog, extensions, &parsed)
        }
        None => crate::compile_style_utilities(catalog, &parsed),
    }
    .map_err(CandidateCompileFailure::Value)?;
    match extensions {
        Some(extensions) => {
            crate::compile_style_program_with_extensions(catalog, extensions, theme, &values)
        }
        None => crate::compile_style_program(catalog, theme, &values),
    }
    .map_err(CandidateCompileFailure::Program)
}
