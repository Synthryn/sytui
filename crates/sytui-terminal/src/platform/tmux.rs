//! Whether tmux carries Kitty graphics to every client that shows this pane.

/// Ask the tmux server named by a `TMUX` value why images could not reach its clients.
///
/// `None` when nothing speaks against it, including when tmux does not answer: the user declared
/// the route, so only a proven obstacle overrules them.
#[cfg(unix)]
#[must_use]
pub fn tmux_graphics_refusal(tmux: &str, pane: Option<&str>) -> Option<&'static str> {
    // `<socket>,<server pid>,<session>`; the socket path may hold commas.
    let socket = tmux.rsplitn(3, ',').nth(2).filter(|socket| !socket.is_empty())?;
    let target: &[&str] = match &pane {
        Some(pane) => &["-t", pane],
        None => &[],
    };
    let mut arguments = vec!["display-message", "-p"];
    arguments.extend(target);
    arguments.extend(["#{allow-passthrough}", ";", "list-clients"]);
    arguments.extend(target);
    arguments.extend(["-F", "#{client_control_mode} #{client_termfeatures} #{client_name}"]);
    refusal(&ask_tmux(socket, &arguments)?, || ask_tmux(socket, &["show-messages", "-T"]))
}

/// What one tmux command prints, or `None` when it fails or takes too long.
#[cfg(unix)]
fn ask_tmux(socket: &str, arguments: &[&str]) -> Option<String> {
    use std::io::Read as _;
    use std::process::{Command, Stdio};

    let mut answer = String::new();
    super::bounded_query_with(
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
                .args(["-S", socket])
                .args(arguments)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .ok()
        },
    )
    .then_some(answer)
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
const MAX_ANSWER_BYTES: u64 = 64 * 1024;

/// The first line is `allow-passthrough`, empty before tmux 3.3, which always forwards. Each
/// further line is one client: its control-mode flag, its terminal features and its name.
///
/// tmux lists the `RGB` feature only for a client whose terminfo entry has no true-colour strings
/// of its own, so for a client without it `capabilities` decides.
#[cfg(unix)]
fn refusal(answer: &str, capabilities: impl FnOnce() -> Option<String>) -> Option<&'static str> {
    let mut lines = answer.lines();
    if lines.next() == Some("off") {
        return Some("tmux allow-passthrough is off");
    }
    let mut without_rgb = Vec::new();
    for client in lines {
        let mut fields = client.splitn(3, ' ');
        let (Some(control_mode), Some(features), Some(name)) =
            (fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        if control_mode == "1" {
            return Some("a tmux control-mode client is attached");
        }
        if !features.is_empty() && !features.split(',').any(|feature| feature == "RGB") {
            without_rgb.push(name);
        }
    }
    if without_rgb.is_empty() {
        return None;
    }
    let capabilities = capabilities()?;
    // Placeholder cells carry the image number as a 24-bit colour.
    without_rgb
        .into_iter()
        .any(|client| lacks_true_colour(&capabilities, client))
        .then_some("a tmux client has no true colour")
}

/// Whether `show-messages -T` lists the `Tc` capability of this client as missing.
#[cfg(unix)]
fn lacks_true_colour(capabilities: &str, client: &str) -> bool {
    let heading = format!(" for {client}, ");
    capabilities
        .lines()
        .skip_while(|line| !(line.starts_with("Terminal ") && line.contains(&heading)))
        .skip(1)
        .take_while(|line| !line.starts_with("Terminal "))
        .any(|line| line.trim_start().ends_with(": Tc: [missing]"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::{refusal, tmux_graphics_refusal};

    /// Recorded from tmux 3.8, shortened to the capabilities that concern colour.
    const CAPABILITIES: &str = "Terminal 0: xterm-256color for /dev/ttys054, flags=0x20:
 202: RGB: [missing]
 231: Tc: [missing]
Terminal 1: xterm-kitty for /dev/ttys053, flags=0x30:
 202: RGB: [missing]
 213: setrgbf: (string) \\033[38:2:%p1%d:%p2%d:%p3%dm
 231: Tc: (flag) true
";
    const FEATURES: &str = "bpaste,ccolour,clipboard,cstyle,focus,title";

    #[test]
    fn only_a_proven_obstacle_refuses_tmux_graphics() {
        let kitty = format!("on\n0 {FEATURES} /dev/ttys053\n");
        let both = format!("{kitty}0 {FEATURES} /dev/ttys054\n");
        for (answer, expected) in [
            ("off\n0 RGB,title a\n", Some("tmux allow-passthrough is off")),
            ("on\n0 RGB,title a\n", None),
            ("all\n0 clipboard,RGB a\n0 RGB b\n", None),
            ("on\n0 RGB a\n1  client-7\n", Some("a tmux control-mode client is attached")),
            // Kitty's own terminfo entry has true colour, so tmux does not list the feature.
            (kitty.as_str(), None),
            (both.as_str(), Some("a tmux client has no true colour")),
            // Gone before the second question.
            ("on\n0 title /dev/ttys9\n", None),
            // Detached, then a tmux without these formats.
            ("on\n", None),
            ("\n  \n", None),
            ("", None),
        ] {
            assert_eq!(refusal(answer, || Some(CAPABILITIES.to_owned())), expected, "{answer:?}");
        }
        assert_eq!(refusal(&both, || None), None, "no answer is no proof");
    }

    #[test]
    fn a_server_that_cannot_answer_does_not_refuse() {
        assert_eq!(tmux_graphics_refusal("x", None), None);
        assert_eq!(tmux_graphics_refusal("/nonexistent/sytui,1,0", Some("%0")), None);
    }
}
