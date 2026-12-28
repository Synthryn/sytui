//! POSIX child process spawn: PTY allocation, close-on-exec and nonblocking descriptors.

#[cfg(unix)]
use std::io;
#[cfg(unix)]
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use std::thread;

#[cfg(unix)]
use crate::TerminalSize;

#[cfg(unix)]
use super::io::{
    ChildPtyKiller, ChildPtyParts, ChildPtyProcess, ChildPtyReader, ChildPtyResizer,
    ChildPtySpawner,
};
#[cfg(unix)]
use super::validation::{ChildPtyCommand, ChildPtyError, ChildPtyExit};
#[cfg(unix)]
use super::{CHILD_PTY_HANGUP_CHECKS, CHILD_PTY_POLL_INTERVAL};

#[cfg(all(not(unix), not(windows)))]
pub(super) const fn unsupported_platform_name() -> &'static str {
    "unsupported"
}

#[cfg(windows)]
pub(super) const fn unsupported_platform_name() -> &'static str {
    "windows"
}

/// Variables that name the terminal or multiplexer the host runs in.
#[cfg(unix)]
const HOST_TERMINAL_VARIABLES: [&str; 35] = [
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "LC_TERMINAL",
    "LC_TERMINAL_VERSION",
    "TERM_SESSION_ID",
    "KONSOLE_VERSION",
    "KITTY_LISTEN_ON",
    "KITTY_INSTALLATION_DIR",
    "KITTY_WINDOW_ID",
    "KITTY_PID",
    "KITTY_PUBLIC_KEY",
    "KITTY_SHELL_INTEGRATION",
    "WEZTERM_EXECUTABLE",
    "WEZTERM_PANE",
    "WEZTERM_UNIX_SOCKET",
    "WEZTERM_CONFIG_DIR",
    "WEZTERM_CONFIG_FILE",
    "GHOSTTY_RESOURCES_DIR",
    "GHOSTTY_BIN_DIR",
    "GHOSTTY_SHELL_FEATURES",
    "ITERM_SESSION_ID",
    "WT_SESSION",
    "WT_PROFILE_ID",
    "ALACRITTY_WINDOW_ID",
    "ALACRITTY_SOCKET",
    "VTE_VERSION",
    "TMUX",
    "TMUX_PANE",
    "STY",
    "ZELLIJ",
    "ZELLIJ_SESSION_NAME",
    "REX_BLOCK",
    "REX_SERVER",
    "REX_SESSION",
    "TERMINFO",
];

#[cfg(unix)]
/// Spawner that starts children on a POSIX pseudo-terminal.
#[derive(Clone, Copy, Debug, Default)]
pub struct PosixChildPtySpawner;

#[cfg(unix)]
impl ChildPtySpawner for PosixChildPtySpawner {
    fn spawn(
        &self,
        command: &ChildPtyCommand,
        size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        spawn_posix(command, size)
    }
}

#[cfg(unix)]
#[expect(
    unsafe_code,
    reason = "std::process::Command::pre_exec is the POSIX child-session boundary."
)]
fn spawn_posix(
    command: &ChildPtyCommand,
    size: TerminalSize,
) -> Result<ChildPtyParts, ChildPtyError> {
    use std::fs::File;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    use rustix::fs::{Mode, OFlags, open};
    use rustix::process::{ioctl_tiocsctty, setsid};
    use rustix::pty::{grantpt, ptsname, unlockpt};
    use rustix::termios::{Winsize, tcsetwinsize};

    let master = open_master().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    grantpt(&master).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    unlockpt(&master).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let slave_name =
        ptsname(&master, Vec::new()).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    // The slave is close-on-exec too: the child reaches it only through its standard streams
    // (`dup2` clears the flag on descriptors 0 to 2), never through this original descriptor.
    let slave = open(&slave_name, OFlags::RDWR | OFlags::NOCTTY | OFlags::CLOEXEC, Mode::empty())
        .map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let window = Winsize { ws_row: size.rows, ws_col: size.columns, ws_xpixel: 0, ws_ypixel: 0 };
    tcsetwinsize(&master, window)
        .or_else(|_| tcsetwinsize(&slave, window))
        .map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let slave = File::from(slave);
    let ctty = slave.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let stdin = slave.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let stdout = slave.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let stderr = slave;
    let master = File::from(master);
    let reader = master.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    set_nonblocking(&reader).map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let resize_master = master.try_clone().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let writer = master;

    let mut process = Command::new(&command.executable);
    process.args(&command.args);
    if let Some(cwd) = &command.cwd {
        process.current_dir(cwd);
    }
    // The child sees an xterm-compatible terminal, not the one the host runs in: it must not pick
    // another terminal's protocols (graphics, multiplexer passthrough) from inherited identity.
    for name in HOST_TERMINAL_VARIABLES {
        process.env_remove(name);
    }
    process.env("TERM", "xterm-256color").env("COLORTERM", "truecolor");
    process.stdin(Stdio::from(stdin)).stdout(Stdio::from(stdout)).stderr(Stdio::from(stderr));
    // SAFETY: the closure only invokes async-signal-safe POSIX setup before
    // exec. It owns the cloned slave descriptor and does not touch parent
    // state.
    unsafe {
        process.pre_exec(move || {
            setsid().map_err(io::Error::from)?;
            ioctl_tiocsctty(&ctty).map_err(io::Error::from)?;
            Ok(())
        })
    };
    let child = process.spawn().map_err(|error| ChildPtyError::Spawn(error.kind()))?;
    let pid = rustix::process::Pid::from_child(&child);
    let process = PosixChildProcess {
        state: Arc::new(Mutex::new(PosixChildState { child, pid, reaped: false })),
        master: Arc::new(Mutex::new(Some(resize_master))),
    };
    Ok(ChildPtyParts {
        reader: ChildPtyReader::nonblocking(reader),
        writer: Box::new(writer),
        process: Box::new(process),
    })
}

/// Opens a terminal master that is close-on-exec from the start where the platform allows it, so a
/// child that another thread starts at the same moment cannot inherit it.
#[cfg(target_vendor = "apple")]
fn open_master() -> io::Result<rustix::fd::OwnedFd> {
    use rustix::fs::{Mode, OFlags, open};

    // `posix_openpt` takes no close-on-exec flag here; opening the device it opens does.
    let flags = OFlags::RDWR | OFlags::NOCTTY | OFlags::CLOEXEC;
    Ok(open("/dev/ptmx", flags, Mode::empty())?)
}

#[cfg(any(
    target_os = "linux",
    target_os = "android",
    target_os = "freebsd",
    target_os = "netbsd"
))]
fn open_master() -> io::Result<rustix::fd::OwnedFd> {
    use rustix::pty::{OpenptFlags, openpt};

    Ok(openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY | OpenptFlags::CLOEXEC)?)
}

#[cfg(all(
    unix,
    not(any(
        target_vendor = "apple",
        target_os = "linux",
        target_os = "android",
        target_os = "freebsd",
        target_os = "netbsd"
    ))
))]
fn open_master() -> io::Result<rustix::fd::OwnedFd> {
    use rustix::pty::{OpenptFlags, openpt};

    let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
    mark_cloexec(&master)?;
    Ok(master)
}

#[cfg(all(
    unix,
    not(any(
        target_vendor = "apple",
        target_os = "linux",
        target_os = "android",
        target_os = "freebsd",
        target_os = "netbsd"
    ))
))]
fn mark_cloexec<Fd: rustix::fd::AsFd>(fd: Fd) -> io::Result<()> {
    let mut flags = rustix::io::fcntl_getfd(&fd)?;
    flags.insert(rustix::io::FdFlags::CLOEXEC);
    Ok(rustix::io::fcntl_setfd(&fd, flags)?)
}

#[cfg(unix)]
fn set_nonblocking<Fd: rustix::fd::AsFd>(fd: Fd) -> io::Result<()> {
    let mut flags = rustix::fs::fcntl_getfl(&fd)?;
    flags.insert(rustix::fs::OFlags::NONBLOCK);
    Ok(rustix::fs::fcntl_setfl(&fd, flags)?)
}

#[cfg(unix)]
pub(super) type PosixMaster = Arc<Mutex<Option<std::fs::File>>>;

#[cfg(unix)]
#[derive(Debug)]
pub(super) struct PosixChildProcess {
    pub(super) state: Arc<Mutex<PosixChildState>>,
    /// The PTY master the resizer writes to; the killer closes it so a child blocked on unread tty
    /// output can finish exiting.
    pub(super) master: PosixMaster,
}

#[cfg(unix)]
#[derive(Debug)]
pub(super) struct PosixChildState {
    pub(super) child: std::process::Child,
    pub(super) pid: rustix::process::Pid,
    pub(super) reaped: bool,
}

#[cfg(unix)]
impl ChildPtyProcess for PosixChildProcess {
    fn try_wait(&mut self) -> io::Result<Option<ChildPtyExit>> {
        use std::os::unix::process::ExitStatusExt;

        let mut state = self
            .state
            .lock()
            .map_err(|_| io::Error::other("child PTY process state lock poisoned"))?;
        if state.reaped {
            return Err(io::Error::from(io::ErrorKind::NotFound));
        }
        let status = match state.child.try_wait() {
            Ok(status) => status,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => return Ok(None),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                state.reaped = true;
                return Err(error);
            }
            Err(error) => return Err(error),
        };
        let Some(status) = status else { return Ok(None) };
        state.reaped = true;
        let pid = state.pid;
        drop(state);
        // Descendants the leader left behind die with it; the leader's own death is the event.
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort sweep; a failure leaves nothing the caller can act on"
        )]
        let _ = terminate_group(pid);
        Ok(Some(ChildPtyExit { code: status.code(), signal: status.signal() }))
    }

    fn wait(&mut self) -> io::Result<ChildPtyExit> {
        loop {
            if let Some(exit) = self.try_wait()? {
                return Ok(exit);
            }
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
    }

    fn killer(&self) -> Box<dyn ChildPtyKiller> {
        Box::new(PosixChildKiller {
            state: Arc::clone(&self.state),
            master: Arc::clone(&self.master),
        })
    }

    fn resizer(&self) -> Box<dyn ChildPtyResizer> {
        Box::new(PosixChildPtyResizer { master: Arc::clone(&self.master) })
    }
}

#[cfg(unix)]
#[derive(Debug)]
struct PosixChildPtyResizer {
    master: PosixMaster,
}

#[cfg(unix)]
impl ChildPtyResizer for PosixChildPtyResizer {
    fn resize(&self, size: TerminalSize) -> io::Result<()> {
        use rustix::termios::{Winsize, tcsetwinsize};

        let window =
            Winsize { ws_row: size.rows, ws_col: size.columns, ws_xpixel: 0, ws_ypixel: 0 };
        let master = self.master.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let master = master.as_ref().ok_or_else(|| io::Error::from(io::ErrorKind::BrokenPipe))?;
        tcsetwinsize(master, window).map_err(io::Error::from)
    }
}

#[cfg(unix)]
#[derive(Debug)]
struct PosixChildKiller {
    state: Arc<Mutex<PosixChildState>>,
    master: PosixMaster,
}

#[cfg(unix)]
impl ChildPtyKiller for PosixChildKiller {
    fn kill(&self) -> io::Result<()> {
        let pid = {
            let state = self
                .state
                .lock()
                .map_err(|_| io::Error::other("child PTY process state lock poisoned"))?;
            if state.reaped {
                return Err(io::Error::from(io::ErrorKind::NotFound));
            }
            state.pid
        };
        // Unread tty output keeps an exiting session leader waiting on the master; closing the last
        // master descriptor (the reader's and writer's are released by the owner) lets it finish.
        drop(self.master.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take());
        terminate_group(pid).map_err(io::Error::from)
    }
}

/// Ends every process of the child's group: SIGHUP, then SIGKILL once the grace period lapses.
///
/// The caller is the thread that closes or collects a terminal, so it waits a moment only; a group
/// that is still there is left to a detached shell. Unlike a thread of this process, that shell
/// still kills a stubborn group when the process ends right after the close.
///
/// shortcut: the delayed kill names the group by number, so a group that empties and whose number
/// is reused within the grace period would be hit; a supervisor that holds the group would end that.
///
/// The group id is the leader's pid, which the kernel does not reuse while any member lives, so a
/// sweep right after the leader is reaped cannot reach a stranger. An empty group is success.
#[cfg(unix)]
fn terminate_group(pid: rustix::process::Pid) -> Result<(), rustix::io::Errno> {
    use rustix::process::{Signal, kill_process_group, test_kill_process_group};

    let gone = |result: Result<(), rustix::io::Errno>| match result {
        // macOS answers EPERM for a group that holds only zombies; there is nothing left to signal.
        Err(rustix::io::Errno::SRCH | rustix::io::Errno::PERM) => Ok(true),
        Ok(()) => Ok(false),
        Err(error) => Err(error),
    };
    if gone(kill_process_group(pid, Signal::HUP))? {
        return Ok(());
    }
    thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    if gone(test_kill_process_group(pid))? || kill_group_later(pid).is_ok() {
        return Ok(());
    }
    // No shell to hand over to: wait out the grace period here.
    for _ in 0..CHILD_PTY_HANGUP_CHECKS {
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        if gone(test_kill_process_group(pid))? {
            return Ok(());
        }
    }
    gone(kill_process_group(pid, Signal::KILL)).map(|_| ())
}

/// Starts the delayed SIGKILL of group `pid`. The outer shell returns at once and is reaped here;
/// its background job belongs to the system from then on.
#[cfg(unix)]
fn kill_group_later(pid: rustix::process::Pid) -> io::Result<()> {
    use std::os::unix::process::CommandExt;

    let grace = CHILD_PTY_POLL_INTERVAL.saturating_mul(CHILD_PTY_HANGUP_CHECKS);
    let status = std::process::Command::new("/bin/sh")
        .arg("-c")
        .arg(format!(
            "(sleep {}; kill -9 -{}) >/dev/null 2>&1 &",
            grace.as_secs_f32(),
            pid.as_raw_nonzero()
        ))
        .current_dir("/")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        // Signals sent to this process's group must not cancel the kill.
        .process_group(0)
        .status()?;
    if status.success() { Ok(()) } else { Err(io::Error::other("delayed kill not started")) }
}
