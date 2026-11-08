//! Opt-in, file-only structured diagnostics. No terminal input or application values belong here.

use std::fs::OpenOptions;
use std::path::PathBuf;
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
    let Some((level, path)) = configuration(setting, std::process::id())? else {
        return Ok(None);
    };
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file =
        options.open(path).map_err(|error| format!("cannot open SYTUI_LOG file: {error}"))?;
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

fn configuration(setting: &str, pid: u32) -> Result<Option<(LevelFilter, PathBuf)>, String> {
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
        .map_or_else(|| std::env::temp_dir().join(format!("sytui-{pid}.jsonl")), PathBuf::from);
    Ok(Some((level, path)))
}

#[cfg(test)]
mod tests {
    use super::configuration;
    use tracing::level_filters::LevelFilter;

    #[test]
    fn parses_file_and_level_without_touching_terminal() -> Result<(), String> {
        assert_eq!(configuration("", 12)?, None);
        assert_eq!(configuration("off", 12)?, None);
        assert_eq!(
            configuration("debug,file=/tmp/test.jsonl", 12)?,
            Some((LevelFilter::DEBUG, "/tmp/test.jsonl".into()))
        );
        assert!(configuration("not-a-level", 12).is_err());
        assert_eq!(
            configuration("info", 12)?,
            Some((LevelFilter::INFO, std::env::temp_dir().join("sytui-12.jsonl")))
        );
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
