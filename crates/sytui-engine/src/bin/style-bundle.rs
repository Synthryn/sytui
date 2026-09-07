//! Build-time style extraction entry point.
//!
//! This binary keeps source discovery, utility semantics, bundle admission,
//! and bundle validation in the Rust engine. The TypeScript build invokes it
//! to produce the same canonical bundle that the runtime can consume.

use std::{
    env, fmt, fs,
    path::{Path, PathBuf},
};

use sytui_engine::{
    MAX_STYLE_BUNDLE_BYTES, SourceCandidateKind, SourceDiagnosticKind, SourceScanResult,
    SourceScanner, SourceScannerOptions, StyleBundle, StyleTheme, canonical_style_catalog,
};

#[derive(Debug)]
struct Arguments {
    root: Option<PathBuf>,
    output: Option<PathBuf>,
    metadata: Option<PathBuf>,
    scan_manifest: Option<PathBuf>,
    validate: Option<PathBuf>,
    source_globs: Vec<String>,
    ignore_globs: Vec<String>,
    safelist: Vec<String>,
    blocklist: Vec<String>,
}

#[derive(Debug)]
struct CliError(String);

impl CliError {
    fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }
}

impl fmt::Display for CliError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for CliError {}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments = Arguments::parse(env::args_os().skip(1))?;
    if let Some(path) = arguments.validate.as_deref() {
        validate_bundle(path, arguments.metadata.as_deref())?;
        return Ok(());
    }
    let root =
        arguments.root.as_deref().ok_or_else(|| CliError::new("style bundle root is required"))?;
    let scan = scan_sources(
        root,
        &arguments.source_globs,
        &arguments.ignore_globs,
        &arguments.safelist,
        &arguments.blocklist,
    )?;
    if let Some(path) = arguments.scan_manifest.as_deref() {
        write_scan_manifest(
            path,
            root,
            &scan,
            &arguments.source_globs,
            &arguments.ignore_globs,
            &arguments.safelist,
            &arguments.blocklist,
        )?;
    }
    let Some(output) = arguments.output.as_deref() else {
        return Ok(());
    };
    let (bytes, bundle) = build_bundle(&scan)?;
    write_atomic(output, &bytes)?;
    if let Some(path) = arguments.metadata.as_deref() {
        write_bundle_metadata(path, &bundle, bytes.len())?;
    }
    Ok(())
}

impl Arguments {
    fn parse<I>(arguments: I) -> Result<Self, CliError>
    where
        I: IntoIterator<Item = std::ffi::OsString>,
    {
        let mut result = Self {
            root: None,
            output: None,
            metadata: None,
            scan_manifest: None,
            validate: None,
            source_globs: Vec::new(),
            ignore_globs: Vec::new(),
            safelist: Vec::new(),
            blocklist: Vec::new(),
        };
        let mut arguments = arguments.into_iter();
        while let Some(argument) = arguments.next() {
            let argument = argument
                .into_string()
                .map_err(|_| CliError::new("style bundle argument is not valid UTF-8"))?;
            match argument.as_str() {
                "--root" => {
                    result.root = Some(PathBuf::from(next_argument(&mut arguments, "--root")?));
                }
                "--output" => {
                    result.output = Some(PathBuf::from(next_argument(&mut arguments, "--output")?));
                }
                "--metadata" => {
                    result.metadata =
                        Some(PathBuf::from(next_argument(&mut arguments, "--metadata")?));
                }
                "--scan-manifest" => {
                    result.scan_manifest =
                        Some(PathBuf::from(next_argument(&mut arguments, "--scan-manifest")?));
                }
                "--validate" => {
                    result.validate =
                        Some(PathBuf::from(next_argument(&mut arguments, "--validate")?));
                }
                "--source-glob" => result.source_globs.push(next_utf8_argument(
                    &mut arguments,
                    "--source-glob",
                    "style bundle glob",
                )?),
                "--ignore-glob" => result.ignore_globs.push(next_utf8_argument(
                    &mut arguments,
                    "--ignore-glob",
                    "style bundle glob",
                )?),
                "--safelist" => result.safelist.push(next_utf8_argument(
                    &mut arguments,
                    "--safelist",
                    "style bundle safelist entry",
                )?),
                "--blocklist" => result.blocklist.push(next_utf8_argument(
                    &mut arguments,
                    "--blocklist",
                    "style bundle blocklist pattern",
                )?),
                "--help" | "-h" => {
                    return Err(CliError::new(
                        "usage: sytui-style-bundle --root PATH [--output PATH] [--scan-manifest PATH] [--metadata PATH] [--source-glob GLOB] [--ignore-glob GLOB] [--safelist TOKEN] [--blocklist PATTERN] | --validate PATH [--metadata PATH]",
                    ));
                }
                other => {
                    return Err(CliError::new(format!("unknown style bundle argument: {other}")));
                }
            }
        }
        if result.validate.is_some() && result.root.is_some() {
            return Err(CliError::new("style bundle validation does not accept --root"));
        }
        if result.validate.is_none() && result.root.is_none() {
            return Err(CliError::new("style bundle root is required"));
        }
        Ok(result)
    }
}

fn next_argument<I>(arguments: &mut I, name: &str) -> Result<std::ffi::OsString, CliError>
where
    I: Iterator<Item = std::ffi::OsString>,
{
    arguments.next().ok_or_else(|| CliError::new(format!("{name} requires a value")))
}

fn next_utf8_argument<I>(arguments: &mut I, name: &str, label: &str) -> Result<String, CliError>
where
    I: Iterator<Item = std::ffi::OsString>,
{
    next_argument(arguments, name)?
        .into_string()
        .map_err(|_| CliError::new(format!("{label} is not valid UTF-8")))
}

fn scan_sources(
    root: &Path,
    source_globs: &[String],
    ignore_globs: &[String],
    safelist: &[String],
    blocklist: &[String],
) -> Result<SourceScanResult, CliError> {
    let options = SourceScannerOptions::default()
        .with_source_globs(source_globs.iter().cloned())
        .with_ignore_globs(ignore_globs.iter().cloned())
        .with_safelist(safelist.iter().cloned())
        .with_blocklist(blocklist.iter().cloned());
    SourceScanner::new(options).scan(root).map_err(|error| CliError::new(error.to_string()))
}

fn build_bundle(scan: &SourceScanResult) -> Result<(Vec<u8>, StyleBundle), CliError> {
    let catalog = canonical_style_catalog().map_err(|error| {
        CliError::new(format!("canonical style catalog is unavailable: {error}"))
    })?;
    let theme = StyleTheme::new();
    let bundle = StyleBundle::from_source_scan(catalog, &theme, scan)
        .map_err(|error| CliError::new(error.to_string()))?;
    let bytes = bundle.canonical_bytes().map_err(|error| CliError::new(error.to_string()))?;
    let admitted = StyleBundle::from_bytes(&bytes).map_err(|error| {
        CliError::new(format!("generated style bundle failed validation: {error}"))
    })?;
    admitted.validate_against(catalog).map_err(|error| {
        CliError::new(format!("generated style bundle failed catalog admission: {error}"))
    })?;
    Ok((bytes, admitted))
}

fn validate_bundle(path: &Path, metadata_path: Option<&Path>) -> Result<(), CliError> {
    let file_metadata = fs::symlink_metadata(path).map_err(|error| {
        CliError::new(format!("could not inspect style bundle {}: {error}", path.display()))
    })?;
    if !file_metadata.is_file() || file_metadata.file_type().is_symlink() {
        return Err(CliError::new("style bundle must be a regular file"));
    }
    if file_metadata.len() > u64::try_from(MAX_STYLE_BUNDLE_BYTES).unwrap_or(u64::MAX) {
        return Err(CliError::new("style bundle exceeds its byte limit"));
    }
    let bytes = fs::read(path).map_err(|error| {
        CliError::new(format!("could not read style bundle {}: {error}", path.display()))
    })?;
    if bytes.len() > MAX_STYLE_BUNDLE_BYTES {
        return Err(CliError::new("style bundle exceeds its byte limit"));
    }
    let bundle =
        StyleBundle::from_bytes(&bytes).map_err(|error| CliError::new(error.to_string()))?;
    let catalog = canonical_style_catalog().map_err(|error| {
        CliError::new(format!("canonical style catalog is unavailable: {error}"))
    })?;
    bundle.validate_against(catalog).map_err(|error| CliError::new(error.to_string()))?;
    if let Some(path) = metadata_path {
        write_bundle_metadata(path, &bundle, bytes.len())?;
    }
    Ok(())
}

fn write_scan_manifest(
    path: &Path,
    root: &Path,
    scan: &SourceScanResult,
    source_globs: &[String],
    ignore_globs: &[String],
    safelist: &[String],
    blocklist: &[String],
) -> Result<(), CliError> {
    let mut output =
        String::from("{\"format\":\"sytui.style-scan\",\"version\":1,\"inputIdentity\":\"");
    output.push_str(&format!("{:016x}", scan.input_identity()));
    output.push_str("\",\"dependencyIdentity\":\"");
    output.push_str(&format!(
        "{:016x}",
        dependency_identity(root, source_globs, ignore_globs, safelist, blocklist)?
    ));
    output.push_str("\",\"files\":[");
    for (index, file) in scan.files().iter().enumerate() {
        if index > 0 {
            output.push(',');
        }
        output.push_str("{\"path\":");
        output.push_str(&json_string(file.identity()));
        output.push_str(",\"bytes\":");
        output.push_str(&file.bytes().to_string());
        output.push_str(",\"digest\":\"");
        output.push_str(&format!("{:016x}", file.digest()));
        output.push_str("\"}");
    }
    output.push_str("],\"candidates\":");
    output.push_str(&scan.candidates().len().to_string());
    output.push_str(",\"diagnostics\":");
    output.push_str(&scan.diagnostics().len().to_string());
    output.push_str(",\"candidateRecords\":[");
    for (index, candidate) in scan.candidates().iter().enumerate() {
        if index > 0 {
            output.push(',');
        }
        output.push_str("{\"file\":");
        output.push_str(&json_string(candidate.file()));
        output.push_str(",\"span\":[");
        output.push_str(&candidate.span().start().to_string());
        output.push(',');
        output.push_str(&candidate.span().end().to_string());
        output.push_str("],\"source\":");
        output.push_str(&json_string(candidate.source()));
        output.push_str(",\"kind\":");
        output.push_str(&json_string(candidate_kind(candidate.kind())));
        output.push('}');
    }
    output.push_str("],\"dynamicSlots\":[");
    for (index, slot) in scan.dynamic_slots().iter().enumerate() {
        if index > 0 {
            output.push(',');
        }
        output.push_str("{\"file\":");
        output.push_str(&json_string(slot.file()));
        output.push_str(",\"span\":[");
        output.push_str(&slot.span().start().to_string());
        output.push(',');
        output.push_str(&slot.span().end().to_string());
        output.push_str("],\"source\":");
        output.push_str(&json_string(slot.source()));
        output.push('}');
    }
    output.push_str("],\"diagnosticRecords\":[");
    for (index, diagnostic) in scan.diagnostics().iter().enumerate() {
        if index > 0 {
            output.push(',');
        }
        output.push_str("{\"kind\":");
        output.push_str(&json_string(diagnostic_kind(diagnostic.kind())));
        output.push_str(",\"message\":");
        output.push_str(&json_string(diagnostic.message()));
        if let Some(file) = diagnostic.file() {
            output.push_str(",\"file\":");
            output.push_str(&json_string(file));
        }
        if let Some(span) = diagnostic.span() {
            output.push_str(",\"span\":[");
            output.push_str(&span.start().to_string());
            output.push(',');
            output.push_str(&span.end().to_string());
            output.push(']');
        }
        output.push('}');
    }
    output.push(']');
    output.push_str("}\n");
    write_atomic(path, output.as_bytes())
}

const fn candidate_kind(kind: SourceCandidateKind) -> &'static str {
    match kind {
        SourceCandidateKind::String => "string",
        SourceCandidateKind::Text => "text",
        SourceCandidateKind::Safelist => "safelist",
    }
}

const fn diagnostic_kind(kind: SourceDiagnosticKind) -> &'static str {
    match kind {
        SourceDiagnosticKind::FileTooLarge => "file-too-large",
        SourceDiagnosticKind::InvalidUtf8 => "invalid-utf8",
        SourceDiagnosticKind::TooManyCandidates => "too-many-candidates",
        SourceDiagnosticKind::TokenTooLong => "token-too-long",
        SourceDiagnosticKind::IncompleteString => "incomplete-string",
        SourceDiagnosticKind::ConstructedFragment => "constructed-fragment",
        SourceDiagnosticKind::EmptyGlob => "empty-glob",
        SourceDiagnosticKind::InvalidRoot => "invalid-root",
        SourceDiagnosticKind::ScanLimitExceeded => "scan-limit-exceeded",
    }
}

fn dependency_identity(
    root: &Path,
    source_globs: &[String],
    ignore_globs: &[String],
    safelist: &[String],
    blocklist: &[String],
) -> Result<u64, CliError> {
    let mut digest = 14_695_981_039_346_656_037_u64;
    for relative in ["Cargo.toml", "Cargo.lock", "package-lock.json", "rust-toolchain.toml"] {
        digest = update_digest(digest, relative.as_bytes());
        digest = update_digest(digest, &[0]);
        let path = root.join(relative);
        match fs::metadata(&path) {
            Ok(metadata) if metadata.is_file() => {
                if metadata.len() > 1_048_576 {
                    return Err(CliError::new(format!(
                        "style bundle dependency input exceeds its byte limit: {}",
                        path.display()
                    )));
                }
                let bytes = fs::read(&path).map_err(|error| CliError::new(error.to_string()))?;
                if bytes.len() > 1_048_576 {
                    return Err(CliError::new(format!(
                        "style bundle dependency input changed beyond its byte limit: {}",
                        path.display()
                    )));
                }
                digest = update_digest(digest, &bytes);
            }
            Ok(_) => {
                return Err(CliError::new(format!(
                    "style bundle dependency is not a file: {}",
                    path.display()
                )));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                digest = update_digest(digest, &[0xff]);
            }
            Err(error) => return Err(CliError::new(error.to_string())),
        }
        digest = update_digest(digest, &[0]);
    }
    for (name, values) in [
        ("source", source_globs),
        ("ignore", ignore_globs),
        ("safelist", safelist),
        ("blocklist", blocklist),
    ] {
        digest = update_digest(digest, name.as_bytes());
        digest = update_digest(digest, &[0]);
        for value in values {
            digest = update_digest(digest, value.as_bytes());
            digest = update_digest(digest, &[0]);
        }
        digest = update_digest(digest, &[0xff]);
    }
    Ok(if digest == 0 { 1 } else { digest })
}

fn update_digest(mut digest: u64, bytes: &[u8]) -> u64 {
    for byte in bytes {
        digest = (digest ^ u64::from(*byte)).wrapping_mul(1_099_511_628_211);
    }
    digest
}

fn write_bundle_metadata(path: &Path, bundle: &StyleBundle, bytes: usize) -> Result<(), CliError> {
    let mut output = String::from("{\"format\":\"sytui.style-bundle\",\"revision\":\"");
    output.push_str(&bundle.revision().to_string());
    output.push_str("\",\"bytes\":");
    output.push_str(&bytes.to_string());
    output.push_str(",\"inputIdentity\":\"");
    output.push_str(&format!("{:016x}", bundle.input_identity().digest()));
    output.push_str("\"}\n");
    write_atomic(path, output.as_bytes())
}

fn json_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                output.push_str(&format!("\\u{:04x}", u32::from(character)));
            }
            character => output.push(character),
        }
    }
    output.push('"');
    output
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), CliError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| CliError::new(error.to_string()))?;
    }
    let file_name = path.file_name().and_then(|name| name.to_str()).unwrap_or("style-bundle");
    let temporary = path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()));
    fs::write(&temporary, bytes).map_err(|error| CliError::new(error.to_string()))?;
    fs::rename(&temporary, path).map_err(|error| CliError::new(error.to_string()))?;
    Ok(())
}
