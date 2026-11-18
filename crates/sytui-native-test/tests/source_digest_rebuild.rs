use std::error::Error;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

type TestResult<T = ()> = Result<T, Box<dyn Error>>;

const BUILD_SCRIPT: &str = include_str!("../build.rs");

#[test]
fn source_digest_tracks_added_and_removed_files() -> TestResult {
    let temporary = create_temporary_directory()?;
    let result = verify_source_digest_changes(&temporary);
    let cleanup = fs::remove_dir_all(&temporary);
    match (result, cleanup) {
        (Ok(()), Ok(())) => Ok(()),
        (Err(error), Ok(())) => Err(error),
        (Ok(()), Err(error)) => Err(error.into()),
        (Err(error), Err(cleanup_error)) => Err(io::Error::other(format!(
            "{error}; failed to remove temporary fixture: {cleanup_error}"
        ))
        .into()),
    }
}

fn verify_source_digest_changes(temporary: &Path) -> TestResult {
    let workspace = temporary.join("workspace");
    let package = workspace.join("crates/sytui-native-test");
    let target = temporary.join("target");
    create_fixture(&workspace, &package)?;
    generate_lockfile(&workspace, &target)?;

    build(&workspace, &target)?;
    let baseline = source_digest(&target)?;
    let warm_build = build(&workspace, &target)?;
    ensure(
        warm_build.contains("Fresh sytui-native-test"),
        &format!("unchanged build was not fresh:\n{warm_build}"),
    )?;
    let warm_digest = source_digest(&target)?;
    ensure(
        warm_digest == baseline,
        &format!("unchanged build changed the digest: {baseline} -> {warm_digest}"),
    )?;

    let top_level = package.join("src/top-level.fixture");
    fs::write(&top_level, "new top-level source\n")?;
    let top_build = build(&workspace, &target)?;
    let with_top_level = source_digest(&target)?;
    ensure(
        with_top_level != baseline,
        &format!(
            "top-level source addition did not change the digest: {baseline} -> {with_top_level}\n{top_build}"
        ),
    )?;

    let nested = package.join("src/nested/new.fixture");
    fs::write(&nested, "new nested source\n")?;
    let nested_build = build(&workspace, &target)?;
    let with_nested = source_digest(&target)?;
    ensure(
        with_nested != with_top_level,
        &format!(
            "nested source addition did not change the digest: {with_top_level} -> {with_nested}\n{nested_build}"
        ),
    )?;

    fs::remove_file(&top_level)?;
    let top_removal_build = build(&workspace, &target)?;
    let without_top_level = source_digest(&target)?;
    ensure(
        without_top_level != with_nested,
        &format!(
            "top-level source deletion did not change the digest: {with_nested} -> {without_top_level}\n{top_removal_build}"
        ),
    )?;

    fs::remove_file(&nested)?;
    let nested_removal_build = build(&workspace, &target)?;
    let without_nested = source_digest(&target)?;
    ensure(
        without_nested == baseline,
        &format!(
            "nested source deletion did not restore the baseline digest: {baseline} -> {without_nested}\n{nested_removal_build}"
        ),
    )?;

    let final_build = build(&workspace, &target)?;
    ensure(
        final_build.contains("Fresh sytui-native-test"),
        &format!("unchanged final build was not fresh:\n{final_build}"),
    )?;
    Ok(())
}

fn create_fixture(workspace: &Path, package: &Path) -> io::Result<()> {
    write_file(
        &workspace.join("Cargo.toml"),
        "[workspace]\nmembers = [\"crates/sytui-native-test\"]\nresolver = \"3\"\n",
    )?;
    write_file(
        &package.join("Cargo.toml"),
        "[package]\nname = \"sytui-native-test\"\nversion = \"0.0.0\"\nedition = \"2024\"\nbuild = \"build.rs\"\n\n[build-dependencies]\nsha2 = { version = \"=0.11.1\", default-features = false }\n",
    )?;
    write_file(&package.join("build.rs"), BUILD_SCRIPT)?;
    write_file(
        &package.join("src/main.rs"),
        "fn main() { println!(\"{}\", env!(\"SYTUI_NATIVE_TEST_SOURCE_DIGEST\")); }\n",
    )?;
    write_file(&package.join("src/nested/base.fixture"), "existing nested source\n")?;

    for name in [
        "sytui-engine",
        "sytui-engine-core",
        "sytui-engine-css",
        "sytui-engine-text",
        "sytui-engine-layout",
        "sytui-engine-paint",
        "sytui-engine-graphics",
        "sytui-engine-style",
        "sytui-engine-style-runtime",
        "sytui-engine-inspection",
        "sytui-engine-grid",
        "sytui-engine-frame",
        "sytui-engine-tree",
        "sytui-engine-runtime",
        "sytui-frontend",
        "sytui-native-session",
        "sytui-protocol",
        "sytui-terminal",
    ] {
        let sibling = workspace.join("crates").join(name);
        write_file(
            &sibling.join("Cargo.toml"),
            &format!(
                "[package]\nname = \"fixture-{name}\"\nversion = \"0.0.0\"\nedition = \"2024\"\n"
            ),
        )?;
        write_file(&sibling.join("src/lib.rs"), "// source root fixture\n")?;
    }
    Ok(())
}

fn write_file(path: &Path, contents: &str) -> io::Result<()> {
    let parent =
        path.parent().ok_or_else(|| io::Error::other("fixture file has no parent directory"))?;
    fs::create_dir_all(parent)?;
    fs::write(path, contents)
}

fn create_temporary_directory() -> io::Result<PathBuf> {
    let temporary = std::env::temp_dir();
    for attempt in 0..100 {
        let path =
            temporary.join(format!("sytui-native-source-digest-{}-{attempt}", std::process::id()));
        match fs::create_dir(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::AlreadyExists,
        "unable to reserve temporary source-digest fixture directory",
    ))
}

fn generate_lockfile(workspace: &Path, target: &Path) -> TestResult {
    let mut command = cargo_command(workspace, target);
    command.args(["generate-lockfile", "--offline"]);
    run_cargo(command, "offline lockfile generation")?;
    Ok(())
}

fn build(workspace: &Path, target: &Path) -> TestResult<String> {
    let mut command = cargo_command(workspace, target);
    command.args([
        "build",
        "--package",
        "sytui-native-test",
        "--offline",
        "--locked",
        "--jobs",
        "1",
        "-vv",
    ]);
    run_cargo(command, "offline locked fixture build")
}

fn cargo_command(workspace: &Path, target: &Path) -> Command {
    let cargo = option_env!("CARGO").unwrap_or("cargo");
    let mut command = Command::new(cargo);
    command
        .current_dir(workspace)
        .env("CARGO_TARGET_DIR", target)
        .env("CARGO_NET_OFFLINE", "true")
        .env("CARGO_BUILD_JOBS", "1")
        .env("CARGO_INCREMENTAL", "0");
    command
}

fn run_cargo(mut command: Command, label: &str) -> TestResult<String> {
    let command_debug = format!("{command:?}");
    let output = command.output().map_err(|error| {
        io::Error::other(format!("{label} could not start {command_debug}: {error}"))
    })?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(io::Error::other(format!(
            "{label} failed with {}\nstdout:\n{}\nstderr:\n{}",
            output.status, stdout, stderr
        ))
        .into());
    }
    Ok(format!("{stdout}{stderr}"))
}

fn source_digest(target: &Path) -> TestResult<String> {
    let executable =
        target.join("debug").join(format!("sytui-native-test{}", std::env::consts::EXE_SUFFIX));
    let output: Output = Command::new(&executable).output().map_err(|error| {
        io::Error::other(format!(
            "could not start fixture executable {}: {error}",
            executable.display()
        ))
    })?;
    if !output.status.success() {
        return Err(io::Error::other(format!(
            "fixture executable failed with {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr)
        ))
        .into());
    }
    let digest = String::from_utf8(output.stdout)?.trim().to_owned();
    ensure(
        digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit()),
        &format!("fixture emitted invalid source digest: {digest}"),
    )?;
    Ok(digest)
}

fn ensure(condition: bool, message: &str) -> io::Result<()> {
    if condition { Ok(()) } else { Err(io::Error::other(message.to_owned())) }
}
