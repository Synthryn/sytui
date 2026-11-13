//! Opt-in, file-only structured diagnostics. No terminal input or application values belong here.

use std::ffi::OsString;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use tracing::level_filters::LevelFilter;
use tracing_appender::non_blocking::WorkerGuard;

static LOGGER: LazyLock<Result<Option<WorkerGuard>, String>> = LazyLock::new(create_logger);

/// Initialise once without making diagnostic I/O a session-startup dependency.
/// Configuration/open/subscriber errors remain available through this result, never stderr.
pub fn initialize() -> &'static Result<Option<WorkerGuard>, String> {
    &LOGGER
}

#[expect(
    clippy::disallowed_methods,
    reason = "SYTUI_LOG is the opt-in diagnostics boundary, read once before any session or terminal exists."
)]
fn create_logger() -> Result<Option<WorkerGuard>, String> {
    let Some(setting) = std::env::var_os("SYTUI_LOG") else { return Ok(None) };
    let setting = setting.to_str().ok_or("SYTUI_LOG must be UTF-8")?;
    let directory = default_log_directory(
        std::env::var_os("XDG_STATE_HOME"),
        std::env::var_os("HOME"),
        cfg!(target_os = "macos"),
    )
    .filter(|directory| create_private_directory(directory))
    .unwrap_or_else(std::env::temp_dir);
    let Some((level, path)) = configuration(setting, std::process::id(), &directory)? else {
        return Ok(None);
    };
    let file =
        open_log_file(&path).map_err(|error| format!("cannot open SYTUI_LOG file: {error}"))?;
    let (writer, guard) = tracing_appender::non_blocking(file);
    tracing_subscriber::fmt()
        .json()
        .flatten_event(true)
        .with_target(false)
        .with_ansi(false)
        .with_max_level(level)
        .with_writer(writer)
        .try_init()
        .map_err(|error| format!("cannot install SYTUI_LOG subscriber: {error}"))?;
    Ok(Some(guard))
}

/// The directory of the default log file: the user's own state directory, never the shared
/// temp directory, where another user could plant the file name. The JavaScript logger
/// resolves the same directory from the same inputs.
fn default_log_directory(
    state_home: Option<OsString>,
    home: Option<OsString>,
    macos: bool,
) -> Option<PathBuf> {
    if let Some(state_home) = state_home.filter(|value| !value.is_empty()) {
        return Some(PathBuf::from(state_home).join("sytui"));
    }
    let home = PathBuf::from(home.filter(|value| !value.is_empty())?);
    Some(if macos {
        home.join("Library").join("Logs").join("sytui")
    } else {
        home.join(".local").join("state").join("sytui")
    })
}

fn create_private_directory(directory: &Path) -> bool {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(directory).is_ok()
}

/// Opens for append, creating the file for its owner only. A link at the path is refused: the
/// records must not land in a file someone else chose.
#[cfg(unix)]
fn open_log_file(path: &Path) -> std::io::Result<File> {
    use rustix::fs::{Mode, OFlags};
    let descriptor = rustix::fs::open(
        path,
        OFlags::WRONLY | OFlags::APPEND | OFlags::CREATE | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )?;
    Ok(File::from(descriptor))
}

#[cfg(not(unix))]
fn open_log_file(path: &Path) -> std::io::Result<File> {
    std::fs::OpenOptions::new().create(true).append(true).open(path)
}

fn configuration(
    setting: &str,
    pid: u32,
    default_directory: &Path,
) -> Result<Option<(LevelFilter, PathBuf)>, String> {
    if setting.is_empty() || setting == "off" {
        return Ok(None);
    }
    let mut parts = setting.splitn(2, ",file=");
    let level = parts
        .next()
        .ok_or("missing SYTUI_LOG level")?
        .parse::<LevelFilter>()
        .map_err(|error| format!("invalid SYTUI_LOG level: {error}"))?;
    let path = parts
        .next()
        .filter(|path| !path.is_empty())
        .map_or_else(|| default_directory.join(format!("sytui-{pid}.jsonl")), PathBuf::from);
    Ok(Some((level, path)))
}

#[cfg(test)]
mod tests {
    use super::{configuration, default_log_directory, open_log_file};
    use std::path::{Path, PathBuf};
    use tracing::level_filters::LevelFilter;

    #[test]
    fn parses_file_and_level_without_touching_terminal() -> Result<(), String> {
        let directory = Path::new("/state/sytui");
        assert_eq!(configuration("", 12, directory)?, None);
        assert_eq!(configuration("off", 12, directory)?, None);
        assert_eq!(
            configuration("debug,file=/tmp/test.jsonl", 12, directory)?,
            Some((LevelFilter::DEBUG, "/tmp/test.jsonl".into()))
        );
        assert!(configuration("not-a-level", 12, directory).is_err());
        assert_eq!(
            configuration("info", 12, directory)?,
            Some((LevelFilter::INFO, "/state/sytui/sytui-12.jsonl".into()))
        );
        Ok(())
    }

    #[test]
    fn the_default_directory_is_the_users_own_state_directory() {
        let home = || Some("/home/ada".into());
        assert_eq!(
            default_log_directory(Some("/xdg".into()), home(), false),
            Some(PathBuf::from("/xdg/sytui"))
        );
        assert_eq!(
            default_log_directory(Some("".into()), home(), false),
            Some(PathBuf::from("/home/ada/.local/state/sytui"))
        );
        assert_eq!(
            default_log_directory(None, home(), true),
            Some(PathBuf::from("/home/ada/Library/Logs/sytui"))
        );
        assert_eq!(default_log_directory(None, None, false), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_at_the_log_path_is_refused_and_its_target_untouched()
    -> Result<(), Box<dyn std::error::Error>> {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        let directory =
            std::env::temp_dir().join(format!("sytui-logging-link-{}", std::process::id()));
        std::fs::create_dir_all(&directory)?;
        let target = directory.join("victim.txt");
        std::fs::write(&target, "kept")?;
        let link = directory.join("sytui-1.jsonl");
        std::os::unix::fs::symlink(&target, &link)?;
        let refused = open_log_file(&link).is_err();
        let plain = directory.join("sytui-2.jsonl");
        let mut file = open_log_file(&plain)?;
        file.write_all(b"one\n")?;
        open_log_file(&plain)?.write_all(b"two\n")?;
        let mode = std::fs::metadata(&plain)?.permissions().mode() & 0o777;
        let appended = std::fs::read_to_string(&plain)?;
        let victim = std::fs::read_to_string(&target)?;
        std::fs::remove_dir_all(&directory)?;
        assert!(refused, "a symbolic link is not followed");
        assert_eq!(victim, "kept");
        assert_eq!(appended, "one\ntwo\n");
        assert_eq!(mode, 0o600);
        Ok(())
    }

    #[test]
    fn writes_filtered_jsonl_to_a_non_blocking_file() -> Result<(), Box<dyn std::error::Error>> {
        let path =
            std::env::temp_dir().join(format!("sytui-logging-test-{}.jsonl", std::process::id()));
        let file = std::fs::File::create(&path)?;
        let (writer, guard) = tracing_appender::non_blocking(file);
        let subscriber = tracing_subscriber::fmt()
            .json()
            .flatten_event(true)
            .with_ansi(false)
            .with_max_level(LevelFilter::INFO)
            .with_writer(writer)
            .finish();
        tracing::subscriber::with_default(subscriber, || {
            tracing::info!(event = "sytui.frame.commit", layout_micros = 17);
            tracing::debug!(event = "sytui.filtered");
        });
        drop(guard);
        let output = std::fs::read_to_string(&path)?;
        std::fs::remove_file(path)?;
        assert_eq!(output.lines().count(), 1);
        assert!(output.contains("\"event\":\"sytui.frame.commit\""));
        assert!(output.contains("\"layout_micros\":17"));
        assert!(!output.contains("sytui.filtered"));
        Ok(())
    }
}
