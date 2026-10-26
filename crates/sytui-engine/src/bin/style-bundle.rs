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

#[path = "../file_identity.rs"]
mod file_identity;

#[derive(Debug)]
struct Arguments {
    root: Option<PathBuf>,
    output: Option<PathBuf>,
    metadata: Option<PathBuf>,
    scan_manifest: Option<PathBuf>,
    source_profile: Option<String>,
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
    if arguments.source_profile.as_deref() == Some("sdk-style-v1")
        && arguments.output.is_some()
        && arguments.scan_manifest.is_none()
    {
        return Err(Box::new(CliError::new(
            "selected style bundle --output requires --scan-manifest",
        )));
    }
    let root =
        arguments.root.as_deref().ok_or_else(|| CliError::new("style bundle root is required"))?;
    let scan = scan_sources(
        root,
        &arguments.source_globs,
        &arguments.ignore_globs,
        &arguments.safelist,
        &arguments.blocklist,
        arguments.source_profile.as_deref() == Some("sdk-style-v1"),
    )?;
    let selected = scan.selected_admission_attempts().is_some();
    let incomplete = selected && !scan.selected_complete();
    if let Some(path) = arguments
        .scan_manifest
        .as_deref()
        .filter(|_| !selected || incomplete || arguments.output.is_none())
    {
        let mut error_path = path.as_os_str().to_os_string();
        error_path.push(".error.json");
        let error_path = PathBuf::from(error_path);
        write_scan_manifest(
            if incomplete { &error_path } else { path },
            root,
            &scan,
            &arguments.source_globs,
            &arguments.ignore_globs,
            &arguments.safelist,
            &arguments.blocklist,
        )?;
    }
    if incomplete {
        return Err(Box::new(CliError::new("selected style source scan is incomplete")));
    }
    let Some(output) = arguments.output.as_deref() else {
        return Ok(());
    };
    let (bytes, bundle) = build_bundle(&scan)?;
    let selected_manifest = if selected && arguments.scan_manifest.is_some() {
        Some(scan_manifest_json(
            root,
            &scan,
            &arguments.source_globs,
            &arguments.ignore_globs,
            &arguments.safelist,
            &arguments.blocklist,
        )?)
    } else {
        None
    };
    if selected {
        let metadata =
            arguments.metadata.as_ref().map(|_| bundle_metadata_json(&bundle, bytes.len()));
        let mut artifacts = vec![(output, bytes.as_slice())];
        if let (Some(path), Some(metadata)) = (arguments.metadata.as_deref(), metadata.as_ref()) {
            artifacts.push((path, metadata.as_bytes()));
        }
        if let (Some(path), Some(manifest)) =
            (arguments.scan_manifest.as_deref(), selected_manifest.as_ref())
        {
            artifacts.push((path, manifest.as_bytes()));
        }
        publish_selected_artifacts(&artifacts)?;
    } else {
        write_atomic(output, &bytes)?;
        if let Some(path) = arguments.metadata.as_deref() {
            write_bundle_metadata(path, &bundle, bytes.len())?;
        }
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
            source_profile: None,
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
                "--source-profile" => {
                    if result.source_profile.is_some() {
                        return Err(CliError::new("style bundle source profile was repeated"));
                    }
                    let profile = next_utf8_argument(
                        &mut arguments,
                        "--source-profile",
                        "style bundle source profile",
                    )?;
                    if !matches!(profile.as_str(), "lexical-v1" | "sdk-style-v1") {
                        return Err(CliError::new("unknown style bundle source profile"));
                    }
                    result.source_profile = Some(profile);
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
                        "usage: sytui-style-bundle --root PATH [--output PATH] [--scan-manifest PATH] [--metadata PATH] [--source-glob GLOB] [--ignore-glob GLOB] [--safelist TOKEN] [--blocklist PATTERN] [--source-profile lexical-v1|sdk-style-v1] | --validate PATH [--metadata PATH]",
                    ));
                }
                other => {
                    return Err(CliError::new(format!("unknown style bundle argument: {other}")));
                }
            }
        }
        if result.validate.is_some() && result.source_profile.is_some() {
            return Err(CliError::new("style bundle validation does not accept --source-profile"));
        }
        if result.validate.is_some() && result.root.is_some() {
            return Err(CliError::new("style bundle validation does not accept --root"));
        }
        if result.validate.is_none() && result.root.is_none() {
            return Err(CliError::new("style bundle root is required"));
        }
        if result.source_profile.as_deref() == Some("sdk-style-v1") {
            let paths: Vec<_> = [&result.output, &result.metadata, &result.scan_manifest]
                .into_iter()
                .flatten()
                .collect();
            if paths.iter().enumerate().any(|(index, path)| paths[index + 1..].contains(path)) {
                return Err(CliError::new("selected style outputs must use distinct paths"));
            }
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
    selected: bool,
) -> Result<SourceScanResult, CliError> {
    let options = SourceScannerOptions::default()
        .with_source_globs(source_globs.iter().cloned())
        .with_ignore_globs(ignore_globs.iter().cloned())
        .with_safelist(safelist.iter().cloned())
        .with_blocklist(blocklist.iter().cloned());
    if selected {
        StyleBundle::scan_sdk_sources(root, options)
            .map_err(|error| CliError::new(error.to_string()))
    } else {
        SourceScanner::new(options).scan(root).map_err(|error| CliError::new(error.to_string()))
    }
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
    let output = scan_manifest_json(root, scan, source_globs, ignore_globs, safelist, blocklist)?;
    let selected = scan.selected_admission_attempts().is_some();
    if selected && !scan.selected_complete() {
        use std::io::Write;
        let mut file =
            fs::OpenOptions::new().write(true).create_new(true).open(path).map_err(|error| {
                CliError::new(format!(
                    "selected scan is incomplete; error manifest could not be created: {error}"
                ))
            })?;
        file.write_all(output.as_bytes()).map_err(|error| {
            CliError::new(format!(
                "selected scan is incomplete; error manifest could not be written: {error}"
            ))
        })
    } else if selected {
        publish_selected_artifacts(&[(path, output.as_bytes())])
    } else {
        write_atomic(path, output.as_bytes())
    }
}

fn scan_manifest_json(
    root: &Path,
    scan: &SourceScanResult,
    source_globs: &[String],
    ignore_globs: &[String],
    safelist: &[String],
    blocklist: &[String],
) -> Result<String, CliError> {
    let selected = scan.selected_admission_attempts().is_some();
    let mut output = scan_manifest_prefix(scan)?;
    output.push_str(&format!("{:016x}", scan.input_identity()));
    output.push_str("\",\"dependencyIdentity\":\"");
    output.push_str(&format!(
        "{:016x}",
        selected_dependency_identity(root, source_globs, ignore_globs, safelist, blocklist, scan)?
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
        check_scan_manifest_bytes(&output, selected)?;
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
        check_scan_manifest_bytes(&output, selected)?;
    }
    if selected {
        output.push_str("],\"constructedRecords\":[");
        for (index, fragment) in scan.constructed_fragments().iter().enumerate() {
            if index > 0 {
                output.push(',');
            }
            output.push_str(&format!(
                "{{\"file\":{},\"span\":[{},{}]}}",
                json_string(fragment.file()),
                fragment.span().start(),
                fragment.span().end()
            ));
            check_scan_manifest_bytes(&output, selected)?;
        }
    }
    output.push_str("],\"diagnosticRecords\":[");
    append_scan_diagnostics(&mut output, scan, selected)?;
    output.push(']');
    output.push_str("}\n");
    if selected && output.len() > 8 * 1024 * 1024 {
        return Err(CliError::new("selected style scan manifest exceeds its byte limit"));
    }
    Ok(output)
}

fn append_scan_diagnostics(
    output: &mut String,
    scan: &SourceScanResult,
    selected: bool,
) -> Result<(), CliError> {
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
        if selected {
            output.push_str(",\"impact\":");
            output.push_str(&json_string(if diagnostic.prevents_completion() {
                "incomplete"
            } else {
                "informational"
            }));
        }
        output.push('}');
        check_scan_manifest_bytes(output, selected)?;
        if selected && output.len() > 8 * 1024 * 1024 {
            return Err(CliError::new("selected style scan manifest exceeds its byte limit"));
        }
    }
    Ok(())
}

fn scan_manifest_prefix(scan: &SourceScanResult) -> Result<String, CliError> {
    let selected = scan.selected_admission_attempts().is_some();
    let mut output = if selected {
        format!(
            "{{\"format\":\"sytui.style-scan\",\"version\":3,\"contractRevision\":\"{SELECTED_CONTRACT_REVISION}\",\"contractDigest\":\"{SELECTED_CONTRACT_DIGEST}\",\"selection\":{},\"implementationIdentity\":\"{:016x}\",\"coverage\":{{\"complete\":{},\"files\":{},\"sourceBytes\":{}}},\"work\":{{\"admissionAttempts\":{},\"admissionBytes\":{},\"rejected\":{},\"ordinaryRejections\":{}}},\"rejectedFiles\":[",
            selection_json()?,
            scan.selected_implementation_identity()
                .ok_or_else(|| CliError::new("selected scan accounting is missing"))?,
            scan.selected_complete(),
            scan.files().len(),
            scan.files().iter().map(sytui_engine::SourceFile::bytes).sum::<usize>(),
            scan.selected_admission_attempts()
                .ok_or_else(|| CliError::new("selected scan accounting is missing"))?,
            scan.selected_admission_bytes()
                .ok_or_else(|| CliError::new("selected scan accounting is missing"))?,
            scan.selected_rejections()
                .ok_or_else(|| CliError::new("selected scan accounting is missing"))?,
            ordinary_rejections_json(scan)
        )
    } else {
        String::from("{\"format\":\"sytui.style-scan\",\"version\":1,\"inputIdentity\":\"")
    };
    if selected {
        for (index, (path, bytes, read, reason)) in scan.rejected_files().enumerate() {
            if index > 0 {
                output.push(',');
            }
            output.push_str(&format!(
                "{{\"path\":{},\"observedBytes\":\"{bytes}\",\"readBytes\":{read},\"reason\":{}}}",
                json_string(path),
                json_string(reason)
            ));
        }
        output.push_str("],\"inputIdentity\":\"");
    }
    Ok(output)
}

fn ordinary_rejections_json(scan: &SourceScanResult) -> String {
    let mut output = String::from("[");
    for (index, (stage, code, count, overlong_count)) in
        scan.selected_ordinary_rejections().enumerate()
    {
        if index > 0 {
            output.push(',');
        }
        output.push_str(&format!(
            "{{\"stage\":{},\"code\":{},\"count\":{count},\"overlongCount\":{overlong_count}}}",
            json_string(stage),
            json_string(code)
        ));
    }
    output.push(']');
    output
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
    frame: &[u8],
) -> Result<u64, CliError> {
    let mut digest = update_digest(14_695_981_039_346_656_037_u64, frame);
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
    write_atomic(path, bundle_metadata_json(bundle, bytes).as_bytes())
}

fn bundle_metadata_json(bundle: &StyleBundle, bytes: usize) -> String {
    let mut output = String::from("{\"format\":\"sytui.style-bundle\",\"revision\":\"");
    output.push_str(&bundle.revision().to_string());
    output.push_str("\",\"bytes\":");
    output.push_str(&bytes.to_string());
    output.push_str(",\"inputIdentity\":\"");
    output.push_str(&format!("{:016x}", bundle.input_identity().digest()));
    output.push_str("\"}\n");
    output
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

const SELECTED_CONTRACT_REVISION: &str = "0.3";
const SELECTED_CONTRACT_DIGEST: &str =
    "bafcfd74e205b3c941c144daeef3dcc91ec2bf6d496a5d0d7ba161e931189588";

fn selection_json() -> Result<String, CliError> {
    let catalog = canonical_style_catalog().map_err(|error| CliError::new(error.to_string()))?;
    Ok(format!(
        r#"{{"profile":"sdk-style-v1","catalogRevision":"{}","registryRevision":"{}","catalogDigest":"{:016x}","themeIdentity":{{"lineage":"0000000000000000","contentRevision":"0000000000000000"}},"themeGeneration":0,"extensionDigest":"0000000000000000","limits":{{"sourceBytes":16777216,"visitedEntries":65536,"lexicalSteps":67108864,"admissionAttempts":1048576,"admissionBytes":67108864,"lexicalCallDepth":64,"implementationBytes":134217728,"traceRecords":16384,"dynamicSlotBytes":1048576}}}}"#,
        catalog.revision(),
        catalog.registry_revision(),
        catalog.content_digest()
    ))
}

fn selected_dependency_identity(
    root: &Path,
    source: &[String],
    ignore: &[String],
    safelist: &[String],
    blocklist: &[String],
    scan: &SourceScanResult,
) -> Result<u64, CliError> {
    let Some(implementation) = scan.selected_implementation_identity() else {
        return dependency_identity(root, source, ignore, safelist, blocklist, &[]);
    };
    let mut frame = b"sytui.style-source-scan\0".to_vec();
    frame.extend_from_slice(SELECTED_CONTRACT_REVISION.as_bytes());
    frame.extend_from_slice(b"\0sdk-style-v1\0");
    frame.extend_from_slice(SELECTED_CONTRACT_DIGEST.as_bytes());
    frame.extend_from_slice(&implementation.to_le_bytes());
    frame.extend_from_slice(&scan.input_identity().to_le_bytes());
    frame.extend_from_slice(selection_json()?.as_bytes());
    dependency_identity(root, source, ignore, safelist, blocklist, &frame)
}

fn check_scan_manifest_bytes(output: &str, selected: bool) -> Result<(), CliError> {
    if selected && output.len() > 8 * 1024 * 1024 {
        return Err(CliError::new("selected style scan manifest exceeds its byte limit"));
    }
    Ok(())
}

// Parent locks serialize cooperating publishers; readers must wait for successful completion.
const PUBLICATION_LOCK: &str = ".sytui-style-publish.lock";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PublicationPhase {
    NormalizeReady,
    Normalized,
    Locked,
    Staged,
    BeforeBackup,
    BackedUp,
    BeforePublish,
    Published,
    PublishReady,
    BeforeRestore,
    RestoreReady,
    Restored,
    BeforeCleanup,
    BeforeLockRelease,
}

enum PublicationFailure {
    Ordinary(String),
    Uncertain(String),
}

impl From<std::io::Error> for PublicationFailure {
    fn from(error: std::io::Error) -> Self {
        Self::Ordinary(error.to_string())
    }
}

impl PublicationFailure {
    fn message(&self) -> &str {
        match self {
            Self::Ordinary(message) | Self::Uncertain(message) => message,
        }
    }
}

struct EntrySnapshot {
    metadata: fs::Metadata,
    handle: fs::File,
}

fn publication_identity_supported() -> bool {
    #[cfg(unix)]
    {
        file_identity::unix_no_follow_flag() != 0
    }
    #[cfg(windows)]
    {
        true
    }
    #[cfg(all(not(unix), not(windows)))]
    {
        false
    }
}

impl EntrySnapshot {
    fn capture(path: &Path, directory: bool) -> std::io::Result<Self> {
        if !publication_identity_supported() {
            return Err(std::io::Error::other(
                "native no-follow publication identity is unsupported",
            ));
        }
        let expected = fs::symlink_metadata(path)?;
        if expected.file_type().is_symlink()
            || (directory && !expected.is_dir())
            || (!directory && !expected.is_file())
        {
            return Err(std::io::Error::other("publication entry has an unexpected type"));
        }
        let handle = if directory {
            file_identity::open_directory_nofollow(path)?
        } else {
            file_identity::open_file_nofollow(path)?
        };
        let snapshot = Self::from_handle(handle)?;
        if snapshot.metadata.file_type() != expected.file_type() || !snapshot.matches(path)? {
            return Err(std::io::Error::other("publication entry changed while opening"));
        }
        #[cfg(not(windows))]
        if !file_identity::same_file_identity(&expected, &snapshot.metadata) {
            return Err(std::io::Error::other("publication entry changed while opening"));
        }
        Ok(snapshot)
    }

    fn from_handle(handle: fs::File) -> std::io::Result<Self> {
        if !publication_identity_supported() {
            return Err(std::io::Error::other(
                "native no-follow publication identity is unsupported",
            ));
        }
        let metadata = handle.metadata()?;
        if metadata.file_type().is_symlink() || (!metadata.is_file() && !metadata.is_dir()) {
            return Err(std::io::Error::other("publication handle has an unexpected type"));
        }
        Ok(Self { metadata, handle })
    }

    fn matches(&self, path: &Path) -> std::io::Result<bool> {
        let current = match fs::symlink_metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error),
        };
        if current.file_type().is_symlink() || current.file_type() != self.metadata.file_type() {
            return Ok(false);
        }
        #[cfg(windows)]
        {
            file_identity::same_file_identity(path, &current, &self.metadata, &self.handle)
        }
        #[cfg(not(windows))]
        {
            Ok(file_identity::same_file_identity(&self.metadata, &current))
        }
    }

    #[cfg(unix)]
    fn identity_text(&self) -> String {
        use std::os::unix::fs::MetadataExt;
        format!("device={} inode={}", self.metadata.dev(), self.metadata.ino())
    }

    #[cfg(not(unix))]
    fn identity_text(&self) -> std::io::Result<String> {
        #[cfg(windows)]
        {
            Ok(format!("{:?}", file_identity::windows_file_identity(&self.handle)?))
        }
        #[cfg(not(windows))]
        {
            Err(std::io::Error::other("native publication identity is unavailable"))
        }
    }
}

struct OwnedDirectory {
    path: PathBuf,
    snapshot: EntrySnapshot,
}

impl OwnedDirectory {
    fn create(path: PathBuf) -> Result<Self, PublicationFailure> {
        fs::create_dir(&path).map_err(|error| {
            PublicationFailure::Ordinary(format!(
                "cannot acquire publication lock {}: {error}",
                path.display()
            ))
        })?;
        Self::capture_created(path)
    }

    fn capture_created(path: PathBuf) -> Result<Self, PublicationFailure> {
        let snapshot = EntrySnapshot::capture(&path, true).map_err(|error| {
            PublicationFailure::Uncertain(format!(
                "directory identity unavailable; retain {}: {error}",
                path.display()
            ))
        })?;
        Ok(Self { path, snapshot })
    }

    fn verify(&self) -> Result<(), PublicationFailure> {
        match self.snapshot.matches(&self.path) {
            Ok(true) => Ok(()),
            result => Err(PublicationFailure::Uncertain(format!(
                "directory ownership changed at {}: {result:?}",
                self.path.display()
            ))),
        }
    }

    fn remove(&self) -> Result<(), PublicationFailure> {
        self.verify()?;
        fs::remove_dir(&self.path).map_err(|error| {
            PublicationFailure::Uncertain(format!(
                "cannot release owned directory {}: {error}",
                self.path.display()
            ))
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ArtifactState {
    Staged,
    BackedUp,
    Published,
    Restored,
}

struct StagedArtifact {
    destination: PathBuf,
    directory: OwnedDirectory,
    original: Option<EntrySnapshot>,
    new: Option<EntrySnapshot>,
    state: ArtifactState,
}

fn entry_absent(path: &Path) -> std::io::Result<bool> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Ok(_) => Ok(false),
        Err(error) => Err(error),
    }
}

fn require_absent(path: &Path) -> Result<(), PublicationFailure> {
    match entry_absent(path) {
        Ok(true) => Ok(()),
        result => Err(PublicationFailure::Uncertain(format!(
            "expected absent entry at {}: {result:?}",
            path.display()
        ))),
    }
}

fn require_identity(snapshot: &EntrySnapshot, path: &Path) -> Result<(), PublicationFailure> {
    match snapshot.matches(path) {
        Ok(true) => Ok(()),
        result => Err(PublicationFailure::Uncertain(format!(
            "entry ownership changed at {}: {result:?}",
            path.display()
        ))),
    }
}

fn verify_locks(locks: &[OwnedDirectory]) -> Result<(), PublicationFailure> {
    for lock in locks {
        lock.verify()?;
    }
    Ok(())
}

impl StagedArtifact {
    fn verify_stage(&self) -> Result<(), PublicationFailure> {
        self.directory.verify()?;
        let new_path = self.directory.path.join("new");
        match self.new.as_ref() {
            Some(snapshot) => require_identity(snapshot, &new_path)?,
            None => require_absent(&new_path)?,
        }
        let old_path = self.directory.path.join("old");
        if self.state == ArtifactState::Staged {
            require_absent(&old_path)?;
        } else if let Some(original) = self.original.as_ref() {
            require_identity(original, &old_path)?;
        } else {
            require_absent(&old_path)?;
        }
        for (index, entry) in fs::read_dir(&self.directory.path)
            .map_err(|error| PublicationFailure::Uncertain(error.to_string()))?
            .enumerate()
        {
            let name = entry
                .map_err(|error| PublicationFailure::Uncertain(error.to_string()))?
                .file_name();
            if index >= 2 || (name != "new" && name != "old") {
                return Err(PublicationFailure::Uncertain(format!(
                    "unknown staging entry retained in {}",
                    self.directory.path.display()
                )));
            }
        }
        Ok(())
    }

    fn verify_public(&self) -> Result<(), PublicationFailure> {
        if self.state == ArtifactState::Published {
            let new = self.new.as_ref().ok_or_else(|| {
                PublicationFailure::Uncertain("published identity witness is missing".to_owned())
            })?;
            require_identity(new, &self.destination)
        } else {
            self.verify_original()
        }
    }

    fn verify_original(&self) -> Result<(), PublicationFailure> {
        match self.original.as_ref() {
            Some(original) => require_identity(original, &self.destination),
            None => require_absent(&self.destination),
        }
    }
}

fn recovery_locations(artifacts: &[StagedArtifact], locks: &[OwnedDirectory]) -> String {
    let mut entries = Vec::new();
    for artifact in artifacts {
        #[cfg(unix)]
        let original =
            Ok::<_, std::io::Error>(artifact.original.as_ref().map(EntrySnapshot::identity_text));
        #[cfg(not(unix))]
        let original = artifact.original.as_ref().map(EntrySnapshot::identity_text).transpose();
        let owned_directory = artifact.directory.verify();
        let checked_children = if owned_directory.is_ok() {
            format!(
                "new matches={:?}; old matches={:?}",
                artifact
                    .new
                    .as_ref()
                    .map(|snapshot| snapshot.matches(&artifact.directory.path.join("new"))),
                artifact
                    .original
                    .as_ref()
                    .map(|snapshot| snapshot.matches(&artifact.directory.path.join("old")))
            )
        } else {
            "staging path untrusted; children not inspected".to_owned()
        };
        entries.push(format!("{} => {}; state={:?}; expected original={original:?}; {checked_children}; staging ownership={:?}", artifact.directory.path.display(), artifact.destination.display(), artifact.state, owned_directory.map(|()| "checked").map_err(|error| error.message().to_owned())));
    }
    for lock in locks {
        #[cfg(unix)]
        let identity = Ok::<_, std::io::Error>(lock.snapshot.identity_text());
        #[cfg(not(unix))]
        let identity = lock.snapshot.identity_text();
        entries.push(format!("lock {}; expected {identity:?}", lock.path.display()));
    }
    entries.join("; ")
}

fn cleanup_artifacts(
    artifacts: &[StagedArtifact],
    locks: &[OwnedDirectory],
    hook: &mut impl FnMut(PublicationPhase, &Path, Option<&Path>) -> std::io::Result<()>,
) -> Result<(), PublicationFailure> {
    verify_locks(locks)?;
    for artifact in artifacts {
        hook(
            PublicationPhase::BeforeCleanup,
            &artifact.destination,
            Some(&artifact.directory.path),
        )?;
        artifact.verify_stage()?;
        artifact.verify_public()?;
    }
    for artifact in artifacts {
        verify_locks(locks)?;
        artifact.verify_stage()?;
        artifact.verify_public()?;
        if let Some(new) = artifact.new.as_ref() {
            let path = artifact.directory.path.join("new");
            require_identity(new, &path)?;
            fs::remove_file(path)?;
        }
        if artifact.state != ArtifactState::Staged {
            if let Some(original) = artifact.original.as_ref() {
                let path = artifact.directory.path.join("old");
                require_identity(original, &path)?;
                fs::remove_file(path)?;
            }
        }
        artifact.directory.remove()?;
    }
    Ok(())
}

fn release_locks(
    locks: &[OwnedDirectory],
    hook: &mut impl FnMut(PublicationPhase, &Path, Option<&Path>) -> std::io::Result<()>,
) -> Result<(), PublicationFailure> {
    for lock in locks.iter().rev() {
        hook(PublicationPhase::BeforeLockRelease, &lock.path, None)?;
        lock.remove()?;
    }
    Ok(())
}

fn rollback_artifacts(
    artifacts: &mut [StagedArtifact],
    locks: &[OwnedDirectory],
    hook: &mut impl FnMut(PublicationPhase, &Path, Option<&Path>) -> std::io::Result<()>,
) -> Result<(), PublicationFailure> {
    verify_locks(locks)?;
    for artifact in artifacts.iter_mut().rev() {
        artifact.verify_stage()?;
        if artifact.state == ArtifactState::Published {
            let new = artifact.new.as_ref().ok_or_else(|| {
                PublicationFailure::Uncertain(
                    "published artifact has no identity witness".to_owned(),
                )
            })?;
            require_identity(new, &artifact.destination)?;
            fs::remove_file(&artifact.destination).map_err(|error| {
                PublicationFailure::Uncertain(format!(
                    "cannot remove confirmed owned entry {}: {error}",
                    artifact.destination.display()
                ))
            })?;
            artifact.state = ArtifactState::BackedUp;
        }
        if matches!(artifact.state, ArtifactState::BackedUp | ArtifactState::Published) {
            if let Some(original) = artifact.original.as_ref() {
                hook(
                    PublicationPhase::BeforeRestore,
                    &artifact.destination,
                    Some(&artifact.directory.path),
                )?;
                verify_locks(locks)?;
                artifact.directory.verify()?;
                let old = artifact.directory.path.join("old");
                require_identity(original, &old)?;
                require_absent(&artifact.destination)?;
                hook(
                    PublicationPhase::RestoreReady,
                    &artifact.destination,
                    Some(&artifact.directory.path),
                )?;
                verify_locks(locks)?;
                artifact.directory.verify()?;
                require_identity(original, &old)?;
                fs::hard_link(&old, &artifact.destination).map_err(|error| {
                    PublicationFailure::Ordinary(format!(
                        "no-replace restore to {} failed: {error}",
                        artifact.destination.display()
                    ))
                })?;
                require_identity(original, &artifact.destination)?;
            } else {
                require_absent(&artifact.destination)?;
            }
        } else {
            artifact.verify_original()?;
        }
        if artifact.state != ArtifactState::Staged {
            artifact.state = ArtifactState::Restored;
        }
        hook(PublicationPhase::Restored, &artifact.destination, Some(&artifact.directory.path))?;
    }
    Ok(())
}

fn stage_artifact(
    destination: &Path,
    bytes: &[u8],
    locks: &[OwnedDirectory],
    artifacts: &mut Vec<StagedArtifact>,
) -> Result<(), PublicationFailure> {
    use std::io::Write;
    verify_locks(locks)?;
    let original = if entry_absent(destination)? {
        None
    } else {
        Some(EntrySnapshot::capture(destination, false)?)
    };
    let parent = destination.parent().ok_or_else(|| {
        PublicationFailure::Ordinary("publication destination has no parent".to_owned())
    })?;
    for suffix in 0..128 {
        let mut name = std::ffi::OsString::from(".sytui-style-");
        name.push(destination.file_name().ok_or_else(|| {
            PublicationFailure::Ordinary("publication destination has no filename".to_owned())
        })?);
        name.push(format!("-{}-{suffix}", std::process::id()));
        let path = parent.join(name);
        match fs::create_dir(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(PublicationFailure::Ordinary(format!(
                    "cannot create staging directory {}: {error}",
                    path.display()
                )));
            }
        }
        let directory = OwnedDirectory::capture_created(path)?;
        artifacts.push(StagedArtifact {
            destination: destination.to_owned(),
            directory,
            original,
            new: None,
            state: ArtifactState::Staged,
        });
        let artifact = artifacts
            .last_mut()
            .ok_or_else(|| PublicationFailure::Uncertain("staging state is missing".to_owned()))?;
        let path = artifact.directory.path.join("new");
        let file = fs::OpenOptions::new().read(true).write(true).create_new(true).open(&path)?;
        artifact.new = Some(EntrySnapshot::from_handle(file).map_err(|error| {
            PublicationFailure::Uncertain(format!(
                "created file identity unavailable at {}: {error}",
                path.display()
            ))
        })?);
        let new = artifact.new.as_mut().ok_or_else(|| {
            PublicationFailure::Uncertain("staged file identity is missing".to_owned())
        })?;
        new.handle.write_all(bytes)?;
        new.handle.sync_all()?;
        artifact.verify_stage()?;
        return Ok(());
    }
    Err(PublicationFailure::Ordinary("publication staging capacity exhausted".to_owned()))
}

fn commit_artifacts(
    artifacts: &mut [StagedArtifact],
    locks: &[OwnedDirectory],
    hook: &mut impl FnMut(PublicationPhase, &Path, Option<&Path>) -> std::io::Result<()>,
) -> Result<(), PublicationFailure> {
    for artifact in &mut *artifacts {
        hook(
            PublicationPhase::BeforeBackup,
            &artifact.destination,
            Some(&artifact.directory.path),
        )?;
        verify_locks(locks)?;
        artifact.verify_stage()?;
        artifact.verify_original()?;
        if let Some(original) = artifact.original.as_ref() {
            let old = artifact.directory.path.join("old");
            require_absent(&old)?;
            fs::rename(&artifact.destination, &old).map_err(|error| {
                PublicationFailure::Ordinary(format!(
                    "backup {} into {} failed: {error}",
                    artifact.destination.display(),
                    old.display()
                ))
            })?;
            let observed = hook(
                PublicationPhase::BackedUp,
                &artifact.destination,
                Some(&artifact.directory.path),
            );
            require_identity(original, &old)?;
            artifact.state = ArtifactState::BackedUp;
            observed?;
        }
        hook(
            PublicationPhase::BeforePublish,
            &artifact.destination,
            Some(&artifact.directory.path),
        )?;
        verify_locks(locks)?;
        artifact.verify_stage()?;
        require_absent(&artifact.destination)?;
        let new = artifact.new.as_ref().ok_or_else(|| {
            PublicationFailure::Uncertain("staged file identity is missing".to_owned())
        })?;
        let path = artifact.directory.path.join("new");
        require_identity(new, &path)?;
        hook(
            PublicationPhase::PublishReady,
            &artifact.destination,
            Some(&artifact.directory.path),
        )?;
        verify_locks(locks)?;
        artifact.directory.verify()?;
        require_identity(new, &path)?;
        fs::hard_link(&path, &artifact.destination).map_err(|error| {
            PublicationFailure::Ordinary(format!(
                "no-replace publish to {} failed: {error}",
                artifact.destination.display()
            ))
        })?;
        require_identity(new, &artifact.destination)?;
        artifact.state = ArtifactState::Published;
        hook(PublicationPhase::Published, &artifact.destination, Some(&artifact.directory.path))?;
    }
    verify_locks(locks)?;
    for artifact in artifacts.iter() {
        artifact.verify_stage()?;
        artifact.verify_public()?;
    }
    Ok(())
}

fn publish_selected_artifacts(artifacts: &[(&Path, &[u8])]) -> Result<(), CliError> {
    publish_selected_artifacts_with(artifacts, |_, _, _| Ok(()))
}

fn publish_selected_artifacts_with(
    artifacts: &[(&Path, &[u8])],
    mut hook: impl FnMut(PublicationPhase, &Path, Option<&Path>) -> std::io::Result<()>,
) -> Result<(), CliError> {
    let precommit =
        |message: String| CliError::new(format!("precommit publication failure: {message}"));
    if !publication_identity_supported() {
        return Err(precommit(
            "selected publication requires supported no-follow native file identities".to_owned(),
        ));
    }
    let mut normalized = Vec::new();
    for (path, bytes) in artifacts {
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let name = path
            .file_name()
            .ok_or_else(|| precommit("publication destination has no filename".to_owned()))?;
        fs::create_dir_all(parent).map_err(|error| precommit(error.to_string()))?;
        hook(PublicationPhase::NormalizeReady, path, None)
            .map_err(|error| precommit(error.to_string()))?;
        let destination =
            fs::canonicalize(parent).map_err(|error| precommit(error.to_string()))?.join(name);
        if normalized.iter().any(|(previous, _)| previous == &destination) {
            return Err(precommit(
                "selected style outputs resolve to the same destination".to_owned(),
            ));
        }
        hook(PublicationPhase::Normalized, &destination, None)
            .map_err(|error| precommit(error.to_string()))?;
        normalized.push((destination, *bytes));
    }
    let parents = normalized
        .iter()
        .filter_map(|(path, _)| path.parent().map(Path::to_owned))
        .collect::<std::collections::BTreeSet<_>>();
    let mut locks = Vec::new();
    let mut staged = Vec::new();
    let preparation = (|| {
        for parent in parents {
            let lock = OwnedDirectory::create(parent.join(PUBLICATION_LOCK))?;
            locks.push(lock);
            if let Some(lock) = locks.last() {
                hook(PublicationPhase::Locked, &parent, Some(&lock.path))?;
            }
        }
        verify_locks(&locks)?;
        for (destination, bytes) in &normalized {
            stage_artifact(destination, bytes, &locks, &mut staged)?;
            if let Some(artifact) = staged.last() {
                hook(PublicationPhase::Staged, destination, Some(&artifact.directory.path))?;
            }
        }
        Ok(())
    })();
    let publication = preparation.and_then(|()| commit_artifacts(&mut staged, &locks, &mut hook));
    if let Err(error) = publication {
        if matches!(error, PublicationFailure::Uncertain(_)) {
            return Err(CliError::new(format!(
                "recovery-required: {}; {}",
                error.message(),
                recovery_locations(&staged, &locks)
            )));
        }
        let recovery = rollback_artifacts(&mut staged, &locks, &mut hook)
            .and_then(|()| cleanup_artifacts(&staged, &locks, &mut hook))
            .and_then(|()| release_locks(&locks, &mut hook));
        return match recovery {
            Ok(()) => Err(CliError::new(format!(
                "precommit/restored publication failure: {}",
                error.message()
            ))),
            Err(recovery) => Err(CliError::new(format!(
                "recovery-required: {}; recovery step: {}; {}",
                error.message(),
                recovery.message(),
                recovery_locations(&staged, &locks)
            ))),
        };
    }
    if let Err(error) = cleanup_artifacts(&staged, &locks, &mut hook)
        .and_then(|()| release_locks(&locks, &mut hook))
    {
        return Err(CliError::new(format!(
            "committed-cleanup-failure: {}; {}",
            error.message(),
            recovery_locations(&staged, &locks)
        )));
    }
    Ok(())
}

#[cfg(test)]
mod publication_tests {
    use super::*;

    #[test]
    fn selected_report_byte_guard_accepts_exact_boundary_and_rejects_one_over() {
        let mut report = "x".repeat(8 * 1024 * 1024);
        assert!(check_scan_manifest_bytes(&report, true).is_ok());
        report.push('x');
        assert!(check_scan_manifest_bytes(&report, true).is_err());
        assert!(check_scan_manifest_bytes(&report, false).is_ok());
    }

    struct Fixture(PathBuf);
    impl Fixture {
        fn new(name: &str) -> std::io::Result<Self> {
            for suffix in 0..128 {
                let path = env::temp_dir()
                    .join(format!("sytui-publication-{}-{name}-{suffix}", std::process::id()));
                match fs::create_dir(&path) {
                    Ok(()) => return Ok(Self(fs::canonicalize(path)?)),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(error) => return Err(error),
                }
            }
            Err(std::io::Error::other("publication fixture capacity exhausted"))
        }
        fn paths(&self) -> [PathBuf; 3] {
            [self.0.join("bundle.bin"), self.0.join("bundle.json"), self.0.join("scan.json")]
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn artifacts(paths: &[PathBuf]) -> Vec<(&Path, &[u8])> {
        paths.iter().map(|path| (path.as_path(), b"new success".as_slice())).collect()
    }
    fn write_originals(paths: &[PathBuf]) -> std::io::Result<()> {
        for path in paths {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(path, b"old success")?;
        }
        Ok(())
    }
    fn recovery_report(result: &Result<(), CliError>) -> bool {
        result.as_ref().is_err_and(|error| error.to_string().contains("recovery-required"))
    }
    fn checked_old_exists(root: &Path, bytes: &[u8]) -> std::io::Result<bool> {
        for entry in fs::read_dir(root)? {
            let path = entry?.path().join("old");
            if path.is_file() && fs::read(path)? == bytes {
                return Ok(true);
            }
        }
        Ok(false)
    }
    #[cfg(unix)]
    fn symlink_file(source: &Path, destination: &Path) -> std::io::Result<()> {
        std::os::unix::fs::symlink(source, destination)
    }
    #[cfg(windows)]
    fn symlink_file(source: &Path, destination: &Path) -> std::io::Result<()> {
        std::os::windows::fs::symlink_file(source, destination)
    }
    #[cfg(unix)]
    fn symlink_directory(source: &Path, destination: &Path) -> std::io::Result<()> {
        std::os::unix::fs::symlink(source, destination)
    }
    #[cfg(windows)]
    fn symlink_directory(source: &Path, destination: &Path) -> std::io::Result<()> {
        std::os::windows::fs::symlink_dir(source, destination)
    }

    #[test]
    fn metadata_and_manifest_failures_restore_all_originals()
    -> Result<(), Box<dyn std::error::Error>> {
        for failing_index in [1, 2] {
            let fixture = Fixture::new("restore")?;
            let paths = fixture.paths();
            write_originals(&paths)?;
            let result =
                publish_selected_artifacts_with(&artifacts(&paths), |phase, destination, _| {
                    if phase == PublicationPhase::BeforePublish
                        && destination == paths[failing_index]
                    {
                        return Err(std::io::Error::other("injected commit failure"));
                    }
                    Ok(())
                });
            assert!(
                result
                    .as_ref()
                    .is_err_and(|error| error.to_string().contains("precommit/restored"))
            );
            for path in &paths {
                assert_eq!(fs::read(path)?, b"old success");
            }
            assert_eq!(fs::read_dir(&fixture.0)?.count(), paths.len());
        }
        Ok(())
    }

    #[test]
    fn rollback_removes_only_confirmed_new_creations() -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("absent")?;
        let paths = fixture.paths();
        fs::write(&paths[1], b"old success")?;
        let result =
            publish_selected_artifacts_with(&artifacts(&paths[..2]), |phase, destination, _| {
                if phase == PublicationPhase::BeforePublish && destination == paths[1] {
                    return Err(std::io::Error::other("injected failure"));
                }
                Ok(())
            });
        assert!(result.is_err());
        assert!(!paths[0].exists());
        assert_eq!(fs::read(&paths[1])?, b"old success");
        assert_eq!(fs::read_dir(&fixture.0)?.count(), 1);
        Ok(())
    }

    #[test]
    fn a_failed_attempt_never_grants_ownership_of_a_foreign_entry()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("foreign-attempt")?;
        let paths = fixture.paths();
        let result =
            publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, destination, _| {
                if phase == PublicationPhase::BeforePublish {
                    fs::write(destination, b"foreign success")?;
                    return Err(std::io::Error::other("publish did not happen"));
                }
                Ok(())
            });
        assert!(recovery_report(&result));
        assert_eq!(fs::read(&paths[0])?, b"foreign success");
        assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        Ok(())
    }

    #[test]
    fn no_replace_publish_preserves_a_late_foreign_collision()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("publish-collision")?;
        let paths = fixture.paths();
        let result =
            publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, destination, _| {
                if phase == PublicationPhase::PublishReady {
                    fs::write(destination, b"foreign success")?;
                }
                Ok(())
            });
        assert!(recovery_report(&result));
        assert_eq!(fs::read(&paths[0])?, b"foreign success");
        assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        Ok(())
    }

    #[test]
    fn replacement_regular_inode_is_not_mistaken_for_the_original()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("original-identity")?;
        let paths = fixture.paths();
        write_originals(&paths[..1])?;
        let result =
            publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, destination, _| {
                if phase == PublicationPhase::BeforeBackup {
                    fs::rename(destination, fixture.0.join("displaced-original"))?;
                    fs::write(destination, b"old success")?;
                }
                Ok(())
            });
        assert!(recovery_report(&result));
        assert_eq!(fs::read(&paths[0])?, b"old success");
        assert_eq!(fs::read(fixture.0.join("displaced-original"))?, b"old success");
        assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        Ok(())
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn final_component_symlink_is_never_a_normalization_target()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("final-symlink")?;
        let paths = fixture.paths();
        write_originals(&paths[..1])?;
        let target = fixture.0.join("target");
        fs::write(&target, b"target bytes")?;
        let result =
            publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, destination, _| {
                if phase == PublicationPhase::NormalizeReady {
                    fs::rename(destination, fixture.0.join("displaced-original"))?;
                    symlink_file(&target, destination)?;
                }
                Ok(())
            });
        assert!(result.is_err());
        assert_eq!(fs::read(&target)?, b"target bytes");
        assert!(fs::symlink_metadata(&paths[0])?.file_type().is_symlink());
        assert!(!fixture.0.join(PUBLICATION_LOCK).exists());
        Ok(())
    }

    #[test]
    fn rollback_preserves_a_foreign_replacement_of_a_confirmed_publication()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("foreign-rollback")?;
        let paths = fixture.paths();
        write_originals(&paths[..2])?;
        let result =
            publish_selected_artifacts_with(&artifacts(&paths[..2]), |phase, destination, _| {
                if phase == PublicationPhase::Published && destination == paths[0] {
                    fs::rename(destination, fixture.0.join("displaced-new"))?;
                    fs::write(destination, b"foreign success")?;
                }
                if phase == PublicationPhase::BeforePublish && destination == paths[1] {
                    return Err(std::io::Error::other("later publication failure"));
                }
                Ok(())
            });
        assert!(recovery_report(&result));
        assert_eq!(fs::read(&paths[0])?, b"foreign success");
        assert!(checked_old_exists(&fixture.0, b"old success")?);
        assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        Ok(())
    }

    #[test]
    fn no_replace_restore_preserves_a_foreign_collision_and_backup()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("restore-collision")?;
        let paths = fixture.paths();
        write_originals(&paths[..2])?;
        let result =
            publish_selected_artifacts_with(&artifacts(&paths[..2]), |phase, destination, _| {
                if phase == PublicationPhase::BeforePublish && destination == paths[1] {
                    return Err(std::io::Error::other("later failure"));
                }
                if phase == PublicationPhase::RestoreReady && destination == paths[0] {
                    fs::write(destination, b"foreign restore")?;
                }
                Ok(())
            });
        assert!(recovery_report(&result));
        assert_eq!(fs::read(&paths[0])?, b"foreign restore");
        assert!(checked_old_exists(&fixture.0, b"old success")?);
        assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        Ok(())
    }

    #[test]
    fn overlapping_and_reversed_sets_are_serialized_until_release()
    -> Result<(), Box<dyn std::error::Error>> {
        for order in [[0, 1], [1, 0], [1, 2]] {
            let fixture = Fixture::new("overlap")?;
            let paths = fixture.paths();
            write_originals(&paths)?;
            let other = [paths[order[0]].clone(), paths[order[1]].clone()];
            let mut blocked = false;
            publish_selected_artifacts_with(&artifacts(&paths[..2]), |phase, _, _| {
                if phase == PublicationPhase::BeforePublish && !blocked {
                    blocked = true;
                    assert!(publish_selected_artifacts(&artifacts(&other)).is_err());
                    assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
                }
                Ok(())
            })?;
            assert!(blocked);
            assert!(!fixture.0.join(PUBLICATION_LOCK).exists());
            publish_selected_artifacts(&artifacts(&other))?;
            assert!(!fixture.0.join(PUBLICATION_LOCK).exists());
            for path in &paths[..2] {
                assert_eq!(fs::read(path)?, b"new success");
            }
        }
        Ok(())
    }

    #[test]
    fn multiple_parent_lock_collisions_release_only_the_new_callers_locks()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("parents")?;
        let outer = [fixture.0.join("b/one"), fixture.0.join("c/two")];
        let inner = [fixture.0.join("a/one"), fixture.0.join("b/other")];
        write_originals(&outer)?;
        write_originals(&inner)?;
        let mut blocked = false;
        publish_selected_artifacts_with(&artifacts(&outer), |phase, _, _| {
            if phase == PublicationPhase::BeforePublish && !blocked {
                blocked = true;
                assert!(publish_selected_artifacts(&artifacts(&inner)).is_err());
                assert!(!fixture.0.join("a").join(PUBLICATION_LOCK).exists());
                assert!(fixture.0.join("b").join(PUBLICATION_LOCK).is_dir());
                assert!(fixture.0.join("c").join(PUBLICATION_LOCK).is_dir());
            }
            Ok(())
        })?;
        assert!(blocked);
        publish_selected_artifacts(&artifacts(&inner))?;
        for parent in ["a", "b", "c"] {
            assert!(!fixture.0.join(parent).join(PUBLICATION_LOCK).exists());
        }
        Ok(())
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn parent_aliases_share_a_lock_and_preexisting_lock_entries_are_not_stolen()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("parent-alias")?;
        let paths = fixture.paths();
        write_originals(&paths[..1])?;
        let alias = fixture.0.join("alias");
        symlink_directory(&fixture.0, &alias)?;
        let aliased = [alias.join("bundle.bin")];
        let mut blocked = false;
        publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, _, _| {
            if phase == PublicationPhase::BeforePublish && !blocked {
                blocked = true;
                assert!(publish_selected_artifacts(&artifacts(&aliased)).is_err());
            }
            Ok(())
        })?;
        assert!(blocked);
        let target = fixture.0.join("foreign-lock");
        fs::create_dir(&target)?;
        fs::write(target.join("marker"), b"foreign")?;
        symlink_directory(&target, &fixture.0.join(PUBLICATION_LOCK))?;
        assert!(publish_selected_artifacts(&artifacts(&paths[..1])).is_err());
        assert_eq!(fs::read(target.join("marker"))?, b"foreign");
        assert!(fs::symlink_metadata(fixture.0.join(PUBLICATION_LOCK))?.file_type().is_symlink());
        Ok(())
    }

    #[test]
    fn replaced_staging_or_backup_entries_are_retained_not_cleaned()
    -> Result<(), Box<dyn std::error::Error>> {
        for phase_to_replace in
            [PublicationPhase::Staged, PublicationPhase::BackedUp, PublicationPhase::PublishReady]
        {
            let fixture = Fixture::new("stage-identity")?;
            let paths = fixture.paths();
            write_originals(&paths[..1])?;
            let mut replaced_path = None;
            let result =
                publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, _, stage| {
                    if phase == phase_to_replace {
                        if let Some(stage) = stage {
                            let name =
                                if phase == PublicationPhase::BackedUp { "old" } else { "new" };
                            let path = stage.join(name);
                            fs::rename(&path, fixture.0.join("displaced-owned"))?;
                            fs::write(&path, b"foreign staged bytes")?;
                            replaced_path = Some(path);
                        }
                    }
                    Ok(())
                });
            assert!(recovery_report(&result));
            if let Some(path) = replaced_path {
                assert_eq!(fs::read(path)?, b"foreign staged bytes");
            } else {
                return Err(std::io::Error::other("replacement hook did not run").into());
            }
            assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        }
        Ok(())
    }

    #[test]
    fn replaced_lock_directory_is_never_removed() -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("lock-identity")?;
        let paths = fixture.paths();
        write_originals(&paths[..1])?;
        let result = publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, _, lock| {
            if phase == PublicationPhase::Locked {
                if let Some(lock) = lock {
                    fs::rename(lock, fixture.0.join("displaced-lock"))?;
                    fs::create_dir(lock)?;
                    fs::write(lock.join("marker"), b"foreign lock")?;
                }
            }
            Ok(())
        });
        assert!(recovery_report(&result));
        assert_eq!(fs::read(fixture.0.join(PUBLICATION_LOCK).join("marker"))?, b"foreign lock");
        assert_eq!(fs::read(&paths[0])?, b"old success");
        Ok(())
    }

    #[test]
    fn restoration_failure_and_committed_cleanup_failure_have_distinct_outcomes()
    -> Result<(), Box<dyn std::error::Error>> {
        for committed in [false, true] {
            let fixture = Fixture::new("failure-phase")?;
            let paths = fixture.paths();
            write_originals(&paths[..2])?;
            let result = publish_selected_artifacts_with(
                &artifacts(&paths[..2]),
                |phase, destination, _| {
                    if committed && phase == PublicationPhase::BeforeCleanup {
                        return Err(std::io::Error::other("injected cleanup failure"));
                    }
                    if !committed
                        && phase == PublicationPhase::BeforePublish
                        && destination == paths[1]
                    {
                        return Err(std::io::Error::other("injected publication failure"));
                    }
                    if !committed && phase == PublicationPhase::BeforeRestore {
                        return Err(std::io::Error::other("injected restore failure"));
                    }
                    Ok(())
                },
            );
            if committed {
                assert!(
                    result.as_ref().is_err_and(|error| error
                        .to_string()
                        .contains("committed-cleanup-failure"))
                );
                for path in &paths[..2] {
                    assert_eq!(fs::read(path)?, b"new success");
                }
            } else {
                assert!(recovery_report(&result));
            }
            assert!(checked_old_exists(&fixture.0, b"old success")?);
            assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        }
        Ok(())
    }

    #[test]
    fn successful_commit_releases_checked_staging_and_locks()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("success")?;
        let paths = fixture.paths();
        write_originals(&paths)?;
        publish_selected_artifacts(&artifacts(&paths))?;
        for path in &paths {
            assert_eq!(fs::read(path)?, b"new success");
        }
        assert_eq!(fs::read_dir(&fixture.0)?.count(), paths.len());
        let alias = fixture.0.join(".").join("bundle.bin");
        assert!(publish_selected_artifacts(&[(&paths[0], b"one"), (&alias, b"two")]).is_err());
        assert_eq!(fs::read(&paths[0])?, b"new success");
        Ok(())
    }

    #[test]
    fn native_snapshots_accept_hard_links_but_reject_equal_content_replacements()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("native-identities")?;
        let original = fixture.0.join("original");
        let alias = fixture.0.join("alias");
        let other = fixture.0.join("other");
        fs::write(&original, b"same bytes")?;
        fs::hard_link(&original, &alias)?;
        fs::write(&other, b"same bytes")?;
        let snapshot = EntrySnapshot::capture(&original, false)?;
        assert!(snapshot.matches(&alias)?);
        assert!(!snapshot.matches(&other)?);
        fs::remove_file(&original)?;
        fs::write(&original, b"same bytes")?;
        assert!(!snapshot.matches(&original)?);
        assert!(snapshot.matches(&alias)?);
        Ok(())
    }

    #[test]
    fn substituted_staging_directory_is_retained_without_traversal_or_cleanup()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("stage-directory")?;
        let paths = fixture.paths();
        write_originals(&paths[..1])?;
        let mut replaced = None;
        let result = publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, _, stage| {
            if phase == PublicationPhase::Staged {
                if let Some(stage) = stage {
                    fs::rename(stage, fixture.0.join("displaced-stage"))?;
                    fs::create_dir(stage)?;
                    fs::write(stage.join("marker"), b"foreign directory")?;
                    replaced = Some(stage.to_owned());
                }
            }
            Ok(())
        });
        assert!(recovery_report(&result));
        assert!(
            result
                .as_ref()
                .is_err_and(|error| error.to_string().contains("children not inspected"))
        );
        if let Some(stage) = replaced {
            assert_eq!(fs::read(stage.join("marker"))?, b"foreign directory");
        } else {
            return Err(std::io::Error::other("stage replacement did not run").into());
        }
        assert_eq!(fs::read(&paths[0])?, b"old success");
        assert!(fixture.0.join(PUBLICATION_LOCK).is_dir());
        Ok(())
    }

    #[test]
    fn lock_replacement_during_release_is_a_committed_cleanup_failure()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("release-identity")?;
        let paths = fixture.paths();
        write_originals(&paths[..1])?;
        let result = publish_selected_artifacts_with(&artifacts(&paths[..1]), |phase, lock, _| {
            if phase == PublicationPhase::BeforeLockRelease {
                fs::rename(lock, fixture.0.join("displaced-lock"))?;
                fs::create_dir(lock)?;
                fs::write(lock.join("marker"), b"foreign lock")?;
            }
            Ok(())
        });
        assert!(
            result
                .as_ref()
                .is_err_and(|error| error.to_string().contains("committed-cleanup-failure"))
        );
        assert_eq!(fs::read(&paths[0])?, b"new success");
        assert_eq!(fs::read(fixture.0.join(PUBLICATION_LOCK).join("marker"))?, b"foreign lock");
        Ok(())
    }

    #[test]
    fn unknown_preexisting_lock_directory_is_not_aged_or_stolen()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = Fixture::new("unknown-lock")?;
        let paths = fixture.paths();
        write_originals(&paths[..1])?;
        let lock = fixture.0.join(PUBLICATION_LOCK);
        fs::create_dir(&lock)?;
        fs::write(lock.join("marker"), b"foreign lock")?;
        assert!(publish_selected_artifacts(&artifacts(&paths[..1])).is_err());
        assert_eq!(fs::read(&paths[0])?, b"old success");
        assert_eq!(fs::read(lock.join("marker"))?, b"foreign lock");
        Ok(())
    }
}
