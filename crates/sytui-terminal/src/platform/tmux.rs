//! Whether tmux carries Kitty graphics to every client that shows this pane.

/// One client of a tmux server.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TmuxClientDiscards {
    /// When it attached and its name, which another client may take over later.
    pub client: String,
    /// How many bytes tmux has thrown away since then because the terminal was behind.
    pub bytes: u64,
}

/// Ask the tmux server named by a `TMUX` value how much it threw away for each client that shows
/// this pane. `None` when it does not answer.
#[cfg(unix)]
#[must_use]
pub fn tmux_discards(tmux: &str, pane: Option<&str>) -> Option<Vec<TmuxClientDiscards>> {
    let mut arguments = vec!["list-clients"];
    arguments.extend(pane.iter().flat_map(|pane| ["-t", pane]));
    arguments.extend(["-F", "#{client_discarded} #{client_created} #{client_name}"]);
    Some(discards(&ask_tmux(tmux_socket(tmux)?, &arguments)?))
}

/// `None`: tmux does not run on this platform.
#[cfg(not(unix))]
#[must_use]
pub const fn tmux_discards(_tmux: &str, _pane: Option<&str>) -> Option<Vec<TmuxClientDiscards>> {
    None
}

/// A tmux that does not count what it throws away leaves the number out.
#[cfg(unix)]
fn discards(answer: &str) -> Vec<TmuxClientDiscards> {
    answer
        .lines()
        .filter_map(|line| {
            let (bytes, client) = line.split_once(' ')?;
            Some(TmuxClientDiscards { client: client.to_owned(), bytes: bytes.parse().ok()? })
        })
        .collect()
}

/// `<socket>,<server pid>,<session>`; the socket path may hold commas.
#[cfg(unix)]
fn tmux_socket(tmux: &str) -> Option<&str> {
    tmux.rsplitn(3, ',').nth(2).filter(|socket| !socket.is_empty())
}

/// Ask the tmux server named by a `TMUX` value whether images reach the clients that show this
/// pane: `Err` holds what stands in the way.
///
/// `None` when tmux does not answer, shows the pane nowhere, or has not yet given a client time to
/// name itself: the user declared the route, so only a proven obstacle overrules them. The
/// terminals themselves are never asked: tmux types their answer to a graphics question into
/// whichever pane has the focus. It asked each for its name when it attached, and kept the answer.
#[cfg(unix)]
#[must_use]
pub fn tmux_graphics(tmux: &str, pane: Option<&str>) -> Option<Result<(), &'static str>> {
    let socket = tmux_socket(tmux)?;
    let target: &[&str] = match &pane {
        Some(pane) => &["-t", pane],
        None => &[],
    };
    let mut arguments = vec!["display-message", "-p"];
    arguments.extend(target);
    // tmux expands `%s` to the time in seconds.
    arguments.extend(["%s #{version} #{allow-passthrough}", ";", "list-clients"]);
    arguments.extend(target);
    arguments.extend([
        "-F",
        "#{client_control_mode} #{client_termfeatures} #{client_name} #{client_created} \
         #{client_termname} #{client_termtype}",
    ]);
    carries_graphics(&ask_tmux(socket, &arguments)?, || ask_tmux(socket, &["show-messages", "-T"]))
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
pub const fn tmux_graphics(_tmux: &str, _pane: Option<&str>) -> Option<Result<(), &'static str>> {
    None
}

#[cfg(unix)]
const QUERY_TIMEOUT_MICROS: u64 = 250_000;
#[cfg(unix)]
const MAX_ANSWER_BYTES: u64 = 64 * 1024;

/// How long a client may take to answer tmux's question for its name.
#[cfg(unix)]
const NAME_WAIT_SECONDS: u64 = 2;

/// The names of terminals that show no Unicode placeholders. tmux inside tmux drops the images.
#[cfg(unix)]
const WITHOUT_PLACEHOLDERS: [&str; 10] = [
    "XTerm(",
    "VTE(",
    "foot(",
    "mlterm(",
    "xterm.js(",
    "WezTerm",
    "Konsole",
    "mintty",
    "contour",
    "tmux ",
];

/// One attached client, as `list-clients` prints it.
#[cfg(unix)]
struct Client<'a> {
    control_mode: bool,
    features: &'a str,
    name: &'a str,
    created: Option<u64>,
    term: &'a str,
    /// What the terminal answered to the version question; empty for one that did not.
    terminal: &'a str,
}

#[cfg(unix)]
impl<'a> Client<'a> {
    fn parse(line: &'a str) -> Option<Self> {
        let mut fields = line.splitn(6, ' ');
        Some(Self {
            control_mode: fields.next()? == "1",
            features: fields.next()?,
            name: fields.next()?,
            created: fields.next()?.parse().ok(),
            term: fields.next()?,
            terminal: fields.next()?,
        })
    }

    /// Kitty and Ghostty name themselves, so a client that did not is another terminal.
    fn stayed_silent(&self) -> bool {
        self.terminal.is_empty() && !matches!(self.term, "xterm-kitty" | "xterm-ghostty")
    }
}

/// The first line is the time, the tmux version and `allow-passthrough`, which is empty before tmux
/// 3.3, which always forwards. Each further line is one client.
///
/// tmux lists the `RGB` feature only for a client whose terminfo entry has no true-colour strings
/// of its own, so for a client without it `capabilities` decides.
#[cfg(unix)]
fn carries_graphics(
    answer: &str,
    capabilities: impl FnOnce() -> Option<String>,
) -> Option<Result<(), &'static str>> {
    let mut lines = answer.lines();
    let mut server = lines.next()?.splitn(3, ' ');
    let now = server.next()?.parse::<u64>().ok();
    let names_clients = asks_clients_for_names(server.next()?);
    if server.next() == Some("off") {
        return Some(Err("tmux allow-passthrough is off"));
    }
    let clients = lines.filter_map(Client::parse).collect::<Vec<_>>();
    let mut settled = !clients.is_empty();
    for client in &clients {
        if client.control_mode {
            return Some(Err("a tmux control-mode client is attached"));
        }
        if WITHOUT_PLACEHOLDERS.iter().any(|name| client.terminal.starts_with(name)) {
            return Some(Err("a terminal around tmux shows no Kitty placeholders"));
        }
        if names_clients && client.stayed_silent() {
            let age = now.zip(client.created).map(|(now, created)| now.saturating_sub(created));
            if age.is_some_and(|age| age >= NAME_WAIT_SECONDS) {
                return Some(Err("a terminal around tmux is not known to show images"));
            }
            settled = false;
        }
    }
    let without_rgb = clients
        .iter()
        .filter(|client| {
            !client.features.is_empty()
                && !client.features.split(',').any(|feature| feature == "RGB")
        })
        .collect::<Vec<_>>();
    if !without_rgb.is_empty() {
        let capabilities = capabilities()?;
        // Placeholder cells carry the image number as a 24-bit colour.
        if without_rgb.iter().any(|client| lacks_true_colour(&capabilities, client.name)) {
            return Some(Err("a tmux client has no true colour"));
        }
    }
    settled.then_some(Ok(()))
}

/// Whether this tmux asks every client for its name and version, as 3.3 and newer do.
#[cfg(unix)]
fn asks_clients_for_names(version: &str) -> bool {
    let mut parts = version
        .trim_start_matches("next-")
        .split(|character: char| !character.is_ascii_digit())
        .map(str::parse::<u32>);
    matches!((parts.next(), parts.next()), (Some(Ok(major)), Some(Ok(minor))) if (major, minor) >= (3, 3))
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
    use super::{TmuxClientDiscards, carries_graphics, discards, tmux_graphics};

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

    fn answer(passthrough: &str, clients: &[&str]) -> String {
        format!("1798574056 3.8a {passthrough}\n{}\n", clients.join("\n"))
    }

    #[test]
    fn only_a_proven_obstacle_refuses_tmux_graphics() {
        let kitty = format!("0 {FEATURES} /dev/ttys053 1798574000 xterm-kitty kitty(0.49.0)");
        let plain = format!("0 {FEATURES} /dev/ttys054 1798574000 xterm-256color ghostty 1.2.0");
        let gone = "0 title /dev/ttys9 1798574000 xterm-kitty kitty(0.49.0)";
        let rgb = "0 RGB,title a 1798574000 xterm-kitty kitty(0.49.0)";
        let control = "1  client-7 1798574000  ";
        for (passthrough, clients, expected) in [
            ("off", &[rgb][..], Some(Err("tmux allow-passthrough is off"))),
            ("on", &[rgb], Some(Ok(()))),
            ("all", &[rgb, rgb], Some(Ok(()))),
            ("", &[rgb], Some(Ok(()))),
            ("on", &[rgb, control], Some(Err("a tmux control-mode client is attached"))),
            // Kitty's own terminfo entry has true colour, so tmux does not list the feature.
            ("on", &[kitty.as_str()], Some(Ok(()))),
            (
                "on",
                &[kitty.as_str(), plain.as_str()],
                Some(Err("a tmux client has no true colour")),
            ),
            // Gone before the second question.
            ("on", &[gone], Some(Ok(()))),
            // Detached: no terminal is there to judge.
            ("on", &[], None),
        ] {
            let answer = answer(passthrough, clients);
            let judged = carries_graphics(&answer, || Some(CAPABILITIES.to_owned()));
            assert_eq!(judged, expected, "{answer:?}");
        }
        for unreadable in ["", "\n  \n", "\n", "1798574056"] {
            assert_eq!(carries_graphics(unreadable, || None), None, "{unreadable:?}");
        }
        let both = answer("on", &[kitty.as_str(), plain.as_str()]);
        assert_eq!(carries_graphics(&both, || None), None, "no answer is no proof");
    }

    #[test]
    fn a_client_is_judged_by_the_name_it_gave_tmux() {
        const PLAIN: &str = "a terminal around tmux shows no Kitty placeholders";
        const SILENT: &str = "a terminal around tmux is not known to show images";
        // Recorded from tmux 3.8a: the time, then when the client attached.
        for (version, attached, term, name, expected) in [
            ("3.8a", 0, "xterm-256color", "kitty(0.42.0)", Some(Ok(()))),
            ("3.8a", 60, "xterm-ghostty", "ghostty 1.4.1-dev+0000000", Some(Ok(()))),
            ("3.8a", 60, "xterm-kitty", "", Some(Ok(()))),
            ("3.8a", 0, "xterm-256color", "XTerm(390)", Some(Err(PLAIN))),
            ("3.8a", 60, "xterm-256color", "tmux 3.4", Some(Err(PLAIN))),
            ("3.8a", 60, "xterm-256color", "", Some(Err(SILENT))),
            ("next-3.9", 2, "alacritty", "", Some(Err(SILENT))),
            // Still on its way.
            ("3.8a", 1, "alacritty", "", None),
            // Unknown terminals stay with what the user declared.
            ("3.8a", 60, "xterm-256color", "Newterm 1.0", Some(Ok(()))),
            // These never asked, or do not say.
            ("3.2", 60, "alacritty", "", Some(Ok(()))),
            ("master", 60, "alacritty", "", Some(Ok(()))),
        ] {
            let created = 1_798_574_056 - attached;
            let answer = format!(
                "1798574056 {version} all\n0 RGB,title /dev/ttys1 {created} {term} {name}\n"
            );
            assert_eq!(carries_graphics(&answer, || None), expected, "{answer:?}");
        }
    }

    #[test]
    fn the_discards_of_each_client_are_read_where_tmux_counts_them() {
        let client = |client: &str, bytes| TmuxClientDiscards { client: client.to_owned(), bytes };
        assert_eq!(
            discards("24782 1798574000 /dev/ttys053\n0 1798574001 /dev/ttys054\n"),
            [client("1798574000 /dev/ttys053", 24_782), client("1798574001 /dev/ttys054", 0)]
        );
        assert_eq!(discards(" 1798574000 /dev/ttys053\n"), []);
    }

    #[test]
    fn a_server_that_cannot_answer_does_not_refuse() {
        assert_eq!(tmux_graphics("x", None), None);
        assert_eq!(tmux_graphics("/nonexistent/sytui,1,0", Some("%0")), None);
    }
}
