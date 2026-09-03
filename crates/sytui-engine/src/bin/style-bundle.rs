//! Build-time style extraction entry point.
//!
//! This binary keeps source discovery and utility semantics in the Rust
//! engine.  The TypeScript build invokes it to produce the same canonical
//! bundle that the runtime can validate and consume.

use std::{
    env, fmt, fs,
    path::{Path, PathBuf},
};

use sytui_engine::{
    SourceScanner, SourceScannerOptions, StyleBundle, StyleBundleBuilder,
    StyleBundleSourceProvenance, StyleTheme, canonical_style_catalog, compile_style_program,
    compile_style_utilities,
};

#[derive(Debug)]
struct Arguments {
    root: PathBuf,
    output: PathBuf,
    source_globs: Vec<String>,
    ignore_globs: Vec<String>,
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
    let bytes = build_bundle(&arguments.root, &arguments.source_globs, &arguments.ignore_globs)?;
    write_atomic(&arguments.output, &bytes)?;
    Ok(())
}

impl Arguments {
    fn parse<I>(arguments: I) -> Result<Self, CliError>
    where
        I: IntoIterator<Item = std::ffi::OsString>,
    {
        let mut root = None;
        let mut output = None;
        let mut source_globs = Vec::new();
        let mut ignore_globs = Vec::new();
        let mut arguments = arguments.into_iter();
        while let Some(argument) = arguments.next() {
            let argument = argument
                .into_string()
                .map_err(|_| CliError::new("style bundle argument is not valid UTF-8"))?;
            match argument.as_str() {
                "--root" => {
                    root = Some(PathBuf::from(next_argument(&mut arguments, "--root")?));
                }
                "--output" => {
                    output = Some(PathBuf::from(next_argument(&mut arguments, "--output")?));
                }
                "--source-glob" => {
                    source_globs.push(
                        next_argument(&mut arguments, "--source-glob")?
                            .into_string()
                            .map_err(|_| CliError::new("style bundle glob is not valid UTF-8"))?,
                    );
                }
                "--ignore-glob" => {
                    ignore_globs.push(
                        next_argument(&mut arguments, "--ignore-glob")?
                            .into_string()
                            .map_err(|_| CliError::new("style bundle glob is not valid UTF-8"))?,
                    );
                }
                "--help" | "-h" => {
                    return Err(CliError::new(
                        "usage: sytui-style-bundle --root PATH --output PATH [--source-glob GLOB] [--ignore-glob GLOB]",
                    ));
                }
                other => {
                    return Err(CliError::new(format!("unknown style bundle argument: {other}")));
                }
            }
        }
        let root = root.ok_or_else(|| CliError::new("style bundle root is required"))?;
        let output = output.ok_or_else(|| CliError::new("style bundle output is required"))?;
        Ok(Self { root, output, source_globs, ignore_globs })
    }
}

fn next_argument<I>(arguments: &mut I, name: &str) -> Result<std::ffi::OsString, CliError>
where
    I: Iterator<Item = std::ffi::OsString>,
{
    arguments.next().ok_or_else(|| CliError::new(format!("{name} requires a value")))
}

fn build_bundle(
    root: &Path,
    source_globs: &[String],
    ignore_globs: &[String],
) -> Result<Vec<u8>, CliError> {
    let options = SourceScannerOptions::default()
        .with_source_globs(source_globs.iter().cloned())
        .with_ignore_globs(ignore_globs.iter().cloned());
    let scan =
        SourceScanner::new(options).scan(root).map_err(|error| CliError::new(error.to_string()))?;
    let catalog = canonical_style_catalog().map_err(|error| {
        CliError::new(format!("canonical style catalog is unavailable: {error}"))
    })?;
    let theme = StyleTheme::new();
    let mut builder = StyleBundleBuilder::new(catalog, &theme);
    for diagnostic in scan.diagnostics() {
        builder
            .add_source_diagnostic(diagnostic)
            .map_err(|error| CliError::new(error.to_string()))?;
    }
    for candidate in scan.candidates() {
        let Ok(parsed) = candidate.tokenize() else {
            continue;
        };
        let Ok(compilation) = compile_style_utilities(catalog, &parsed) else {
            continue;
        };
        let Ok(program) = compile_style_program(catalog, &theme, &compilation) else {
            continue;
        };
        let provenance = StyleBundleSourceProvenance::from_candidate(candidate)
            .map_err(|error| CliError::new(error.to_string()))?;
        builder
            .add_program_with_provenance(program, [provenance])
            .map_err(|error| CliError::new(error.to_string()))?;
    }
    let bundle = builder.finish().map_err(|error| CliError::new(error.to_string()))?;
    let bytes = bundle.canonical_bytes().map_err(|error| CliError::new(error.to_string()))?;
    StyleBundle::from_bytes(&bytes).map_err(|error| {
        CliError::new(format!("generated style bundle failed validation: {error}"))
    })?;
    Ok(bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), CliError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| CliError::new(error.to_string()))?;
    }
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, bytes).map_err(|error| CliError::new(error.to_string()))?;
    fs::rename(&temporary, path).map_err(|error| CliError::new(error.to_string()))?;
    Ok(())
}
