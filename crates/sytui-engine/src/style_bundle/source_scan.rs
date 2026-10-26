//! Canonical semantic admission before lexical occurrence retention.

use super::compilation::{CandidateCompileFailure, compile_candidate_source};
use super::{StyleBundle, StyleBundleError, StyleBundleErrorKind};
use crate::style_source_scanner::{SourceAdmission, SourceSelector};
use crate::{
    SourceScanResult, SourceScanner, SourceScannerError, SourceScannerOptions, StyleTheme,
    StyleValueCompileErrorKind, UtilityParseErrorKind,
};
use std::path::Path;

impl StyleBundle {
    /// Discover canonical SDK styles without retaining ordinary non-style source.
    ///
    /// # Errors
    /// Returns fatal filesystem, configuration, or canonical compiler failures.
    /// Inspect `selected_complete` before consuming a returned scan.
    pub fn scan_sdk_sources(
        root: impl AsRef<Path>,
        options: SourceScannerOptions,
    ) -> Result<SourceScanResult, StyleBundleError> {
        let catalog = crate::canonical_style_catalog().map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::CatalogMismatch, error.to_string())
        })?;
        let theme = StyleTheme::new();
        let selector: SourceSelector =
            Box::new(move |source| match compile_candidate_source(catalog, None, &theme, source) {
                Ok(_) => Ok(SourceAdmission::Admit),
                Err(CandidateCompileFailure::Tokenizer(error)) => {
                    let code = match error.kind() {
                        UtilityParseErrorKind::EmptyVariant => "EmptyVariant",
                        UtilityParseErrorKind::EmptyUtility => "EmptyUtility",
                        UtilityParseErrorKind::DanglingEscape => "DanglingEscape",
                        UtilityParseErrorKind::UnmatchedClosingDelimiter => {
                            "UnmatchedClosingDelimiter"
                        }
                        UtilityParseErrorKind::UnclosedDelimiter => "UnclosedDelimiter",
                        UtilityParseErrorKind::EmptyArbitraryValue => "EmptyArbitraryValue",
                        UtilityParseErrorKind::ControlCharacter => "ControlCharacter",
                        UtilityParseErrorKind::NonAsciiIdentifier => "NonAsciiIdentifier",
                        UtilityParseErrorKind::InvalidCharacter => "InvalidCharacter",
                        UtilityParseErrorKind::ImportantMarkerUnsupported => {
                            "ImportantMarkerUnsupported"
                        }
                        UtilityParseErrorKind::MultipleTokens => "MultipleTokens",
                        _ => {
                            return Err(SourceScannerError::Admission {
                                limit: true,
                                message: error.to_string(),
                            });
                        }
                    };
                    Ok(SourceAdmission::Reject { stage: "tokenizer", code, span: error.span() })
                }
                Err(CandidateCompileFailure::Value(error)) => {
                    if !matches!(
                        error.kind(),
                        StyleValueCompileErrorKind::UnknownUtility
                            | StyleValueCompileErrorKind::UnknownProperty
                            | StyleValueCompileErrorKind::UnsupportedProperty
                            | StyleValueCompileErrorKind::ContextOnlyProperty
                            | StyleValueCompileErrorKind::InvalidValue
                            | StyleValueCompileErrorKind::AmbiguousValue
                            | StyleValueCompileErrorKind::UnsupportedFunction
                            | StyleValueCompileErrorKind::InvalidVariable
                            | StyleValueCompileErrorKind::InvalidVariant
                    ) {
                        return Err(SourceScannerError::Admission {
                            limit: error.kind() == StyleValueCompileErrorKind::LimitExceeded,
                            message: error.to_string(),
                        });
                    }
                    Ok(SourceAdmission::Reject {
                        stage: "value",
                        code: error.code(),
                        span: error.span(),
                    })
                }
                Err(CandidateCompileFailure::Program(error)) => {
                    Err(SourceScannerError::Admission { limit: false, message: error.to_string() })
                }
            });
        let semantic_identity = format!(
            "sytui.style-source-scan\0{}\0{}\0sdk-style-v1\0{}\0{}\0{:016x}\0empty-theme-0\0empty-extensions-0\0",
            crate::style_source_scanner::SELECTED_CONTRACT_REVISION,
            crate::style_source_scanner::SELECTED_CONTRACT_DIGEST,
            catalog.revision(),
            catalog.registry_revision(),
            catalog.content_digest()
        )
        .into_bytes();
        SourceScanner::new(options)
            .scan_selected(root.as_ref(), selector, semantic_identity)
            .map_err(|error| {
                let kind = match &error {
                    SourceScannerError::Admission { limit: true, .. } => {
                        StyleBundleErrorKind::LimitExceeded
                    }
                    SourceScannerError::Admission { .. } => StyleBundleErrorKind::InvalidProgram,
                    _ => StyleBundleErrorKind::SourceScanFailed,
                };
                StyleBundleError::new(kind, error.to_string())
            })
    }
}
