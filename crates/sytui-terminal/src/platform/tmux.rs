//! Whether tmux carries Kitty graphics to every client that shows this pane.

/// Ask the tmux server named by a `TMUX` value why images could not reach its clients.
///
/// `None` when nothing speaks against it, including when tmux does not answer: the user declared
/// the route, so only a proven obstacle overrules them.
#[cfg(unix)]
#[must_use]
pub fn tmux_graphics_refusal(tmux: &str, pane: Option<&str>) -> Option<&'static str> {
    use std::io::Read as _;
    use std::process::{Command, Stdio};

    // `<socket>,<server pid>,<session>`; the socket path may hold commas.
    let socket = tmux.rsplitn(3, ',').nth(2).filter(|socket| !socket.is_empty())?;
    let target: &[&str] = match &pane {
        Some(pane) => &["-t", pane],
        None => &[],
    };
    let mut answer = String::new();
    let answered = super::bounded_query_with(
        &super::terminfo_clock(),
        QUERY_TIMEOUT_MICROS,
        super::wait_for_terminfo_query,
        |child| {
            let status = child.try_wait()?;
            if status.is_some_and(|status| status.success())
                && let Some(output) = child.stdout.take()
            {
                output.take(MAX_ANSWER_BYTES).read_to_string(&mut answer)?;
            }
            Ok(status)
        },
        super::prepare_terminfo_reaper,
        || {
            Command::new("tmux")
                .args(["-S", socket, "display-message", "-p"])
                .args(target)
                .args(["#{allow-passthrough}", ";", "list-clients"])
                .args(target)
                .args(["-F", "#{client_control_mode} #{client_termfeatures}"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()
        },
    );
    if answered { refusal(&answer) } else { None }
}

/// `None`: tmux does not run on this platform.
#[cfg(not(unix))]
#[must_use]
pub const fn tmux_graphics_refusal(_tmux: &str, _pane: Option<&str>) -> Option<&'static str> {
    None
}

#[cfg(unix)]
const QUERY_TIMEOUT_MICROS: u64 = 250_000;
#[cfg(unix)]
const MAX_ANSWER_BYTES: u64 = 16 * 1024;

/// The first line is `allow-passthrough`, empty before tmux 3.3, which always forwards. Each
/// further line is one client: its control-mode flag and its terminal features.
#[cfg(unix)]
fn refusal(answer: &str) -> Option<&'static str> {
    let mut lines = answer.lines();
    if lines.next() == Some("off") {
        return Some("tmux allow-passthrough is off");
    }
    lines.find_map(|client| {
        let (control_mode, features) = client.split_once(' ')?;
        if control_mode == "1" {
            Some("a tmux control-mode client is attached")
        } else if !features.is_empty() && !features.split(',').any(|feature| feature == "RGB") {
            // Placeholder cells carry the image number as a 24-bit colour.
            Some("a tmux client lacks the RGB terminal feature")
        } else {
            None
        }
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::{refusal, tmux_graphics_refusal};

    #[test]
    fn only_a_proven_obstacle_refuses_tmux_graphics() {
        for (answer, expected) in [
            ("off\n0 RGB,title\n", Some("tmux allow-passthrough is off")),
            ("on\n0 RGB,title\n", None),
            ("all\n0 clipboard,RGB\n0 RGB\n", None),
            ("on\n0 RGB\n1 \n", Some("a tmux control-mode client is attached")),
            ("on\n0 RGB\n0 title\n", Some("a tmux client lacks the RGB terminal feature")),
            // Detached, then a tmux without these formats.
            ("on\n", None),
            ("\n \n", None),
            ("", None),
        ] {
            assert_eq!(refusal(answer), expected, "{answer:?}");
        }
    }

    #[test]
    fn a_server_that_cannot_answer_does_not_refuse() {
        assert_eq!(tmux_graphics_refusal("x", None), None);
        assert_eq!(tmux_graphics_refusal("/nonexistent/sytui,1,0", Some("%0")), None);
    }
}
