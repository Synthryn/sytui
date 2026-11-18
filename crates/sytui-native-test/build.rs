use std::error::Error;
use std::fs::{self, File};
use std::io::{self, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use sha2::{Digest, Sha256};

const SOURCE_ROOTS: [&str; 40] = [
    "Cargo.toml",
    "build.rs",
    "src",
    "../../Cargo.toml",
    "../../Cargo.lock",
    "../sytui-engine-core/Cargo.toml",
    "../sytui-engine-core/src",
    "../sytui-engine-css/Cargo.toml",
    "../sytui-engine-css/src",
    "../sytui-engine-text/Cargo.toml",
    "../sytui-engine-text/src",
    "../sytui-engine-layout/Cargo.toml",
    "../sytui-engine-layout/src",
    "../sytui-engine-paint/Cargo.toml",
    "../sytui-engine-paint/src",
    "../sytui-engine-graphics/Cargo.toml",
    "../sytui-engine-graphics/src",
    "../sytui-engine-style/Cargo.toml",
    "../sytui-engine-style/src",
    "../sytui-engine-style-runtime/Cargo.toml",
    "../sytui-engine-style-runtime/src",
    "../sytui-engine-inspection/Cargo.toml",
    "../sytui-engine-inspection/src",
    "../sytui-engine-grid/Cargo.toml",
    "../sytui-engine-grid/src",
    "../sytui-engine-frame/Cargo.toml",
    "../sytui-engine-frame/src",
    "../sytui-engine-tree/Cargo.toml",
    "../sytui-engine-tree/src",
    "../sytui-engine-runtime/Cargo.toml",
    "../sytui-engine-runtime/src",
    "../sytui-engine/Cargo.toml",
    "../sytui-engine/src",
    "../sytui-frontend/Cargo.toml",
    "../sytui-frontend/src",
    "../sytui-native-session/Cargo.toml",
    "../sytui-native-session/src",
    "../sytui-protocol/Cargo.toml",
    "../sytui-protocol/src",
    "../sytui-terminal",
];

fn main() -> Result<(), Box<dyn Error>> {
    let (manifest_dir, target, profile) = cargo_environment()?;
    let root = Path::new(&manifest_dir);
    let mut sources = Vec::new();
    let mut source_directories = Vec::new();
    for relative in SOURCE_ROOTS {
        collect_sources(root, Path::new(relative), &mut sources, &mut source_directories)?;
    }
    sources.sort();
    source_directories.sort();
    source_directories.dedup();
    // File watches miss additions and removals within the declared roots.
    for relative in source_directories {
        println!("cargo:rerun-if-changed={}", relative.display());
    }
    let mut source = Sha256::new();
    for relative in sources {
        println!("cargo:rerun-if-changed={}", relative.display());
        source.update(relative.to_string_lossy().as_bytes());
        source.update([0]);
        source.update(fs::read(root.join(&relative))?);
    }
    let source_digest = hex(&source.finalize());
    let rustc = compiler_path()?;
    let compiler_version = String::from_utf8(
        checked_output(Command::new(&rustc).arg("--version"), "rustc version")?.stdout,
    )?
    .trim()
    .to_owned();
    let compiler_digest = file_digest(&rustc)?;
    println!("cargo:rustc-env=SYTUI_NATIVE_TEST_SOURCE_DIGEST={source_digest}");
    println!("cargo:rustc-env=SYTUI_NATIVE_TEST_COMPILER_VERSION={compiler_version}");
    println!("cargo:rustc-env=SYTUI_NATIVE_TEST_COMPILER_DIGEST={compiler_digest}");
    println!("cargo:rustc-env=SYTUI_NATIVE_TEST_TARGET={target}");
    println!("cargo:rustc-env=SYTUI_NATIVE_TEST_PROFILE={profile}");
    Ok(())
}

#[expect(
    clippy::disallowed_methods,
    reason = "Cargo supplies the manifest directory, target and profile to the build-script boundary at run time; a compile-time manifest path breaks when a shared target reuses the script from another checkout."
)]
fn cargo_environment() -> Result<(String, String, String), std::env::VarError> {
    Ok((std::env::var("CARGO_MANIFEST_DIR")?, std::env::var("TARGET")?, std::env::var("PROFILE")?))
}

fn collect_sources(
    root: &Path,
    relative: &Path,
    output: &mut Vec<PathBuf>,
    directories: &mut Vec<PathBuf>,
) -> io::Result<()> {
    let path = root.join(relative);
    if path.is_file() {
        output.push(relative.to_path_buf());
        return Ok(());
    }
    directories.push(relative.to_path_buf());
    let mut entries = fs::read_dir(&path)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(std::fs::DirEntry::file_name);
    for entry in entries {
        let child = relative.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            collect_sources(root, &child, output, directories)?;
        } else if entry.file_type()?.is_file() {
            output.push(child);
        }
    }
    Ok(())
}

fn compiler_path() -> io::Result<PathBuf> {
    let configured = PathBuf::from(option_env!("RUSTC").unwrap_or("rustc"));
    if configured.components().count() > 1 {
        return fs::canonicalize(configured);
    }
    let sysroot = String::from_utf8(
        checked_output(Command::new(&configured).args(["--print", "sysroot"]), "rustc sysroot")?
            .stdout,
    )
    .map_err(io::Error::other)?;
    fs::canonicalize(Path::new(sysroot.trim()).join("bin").join("rustc"))
}

fn checked_output(command: &mut Command, label: &str) -> io::Result<Output> {
    let output = command.output()?;
    if output.status.success() {
        Ok(output)
    } else {
        Err(io::Error::other(format!("{label} command failed: {}", output.status)))
    }
}

fn file_digest(path: &Path) -> io::Result<String> {
    let file = File::open(path)?;
    let before = file.metadata()?;
    if !before.is_file() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "rustc is not a regular file"));
    }
    let mut digest = Sha256::new();
    let mut reader = BufReader::new(file);
    let mut buffer = [0_u8; 16 * 1024];
    let mut bytes = 0_u64;
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        bytes = bytes
            .checked_add(u64::try_from(read).map_err(io::Error::other)?)
            .ok_or_else(|| io::Error::other("rustc executable size overflowed"))?;
        digest.update(&buffer[..read]);
    }
    let after = reader.get_ref().metadata()?;
    if bytes != before.len()
        || before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "rustc executable changed while hashing",
        ));
    }
    Ok(hex(&digest.finalize()))
}

fn hex(bytes: &[u8]) -> String {
    const TABLE: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        output.push(char::from(TABLE[usize::from(byte >> 4)]));
        output.push(char::from(TABLE[usize::from(byte & 0x0f)]));
    }
    output
}
