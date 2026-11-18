use std::io::Write;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().map_err(|_| std::io::ErrorKind::Other)?.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Run `emit` and return the JSON log lines it wrote at `info` and above.
pub(crate) fn records(emit: impl FnOnce()) -> std::io::Result<Vec<String>> {
    records_at(tracing::Level::INFO, emit)
}

/// Run `emit` and return the JSON log lines it wrote at `level` and above.
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(crate) fn records_at(
    level: tracing::Level,
    emit: impl FnOnce(),
) -> std::io::Result<Vec<String>> {
    let captured = Captured::default();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt()
        .json()
        .flatten_event(true)
        .with_ansi(false)
        .with_max_level(level)
        .with_writer(move || writer.clone())
        .finish();
    tracing::subscriber::with_default(subscriber, emit);
    let bytes = captured.0.lock().map_err(|_| std::io::ErrorKind::Other)?.clone();
    Ok(String::from_utf8_lossy(&bytes).lines().map(str::to_owned).collect())
}
