//! Real POSIX PTY coverage for the interactive runner boundary.

#![cfg(unix)]
#![expect(
    clippy::disallowed_methods,
    reason = "The real PTY integration test must control process stdio, environment, and deadlines."
)]

use std::cell::RefCell;
use std::error::Error;
use std::fs::{File, OpenOptions};
use std::io::{self, BufRead, BufReader, IsTerminal, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::rc::Rc;
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread;
use std::time::{Duration, Instant};

use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
use rustix::io::{FdFlags, fcntl_getfd, fcntl_setfd};
use rustix::process::{Pid, Signal, WaitOptions, kill_process, waitpid};
use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
use rustix::stdio::dup2_stdout;
use rustix::termios::{Winsize, tcsetwinsize};
use sytui_protocol::{CallbackToken, CommandOutcome, SemanticEvent};
use sytui_runner::{Runner, RunnerConfig, RunnerError};
use sytui_terminal::{
    AssembledInput, InputEvent, LifecycleState, PhysicalTerminalIo, PhysicalTerminalPlatform,
    RestoreIntent,
};

const STATUS_READY: &str = "ready\n";
const STATUS_DONE: &str = "done\n";
const STATUS_ERROR: &str = "error\n";
const STATUS_MAX_BYTES: usize = 128;
const CHILD_WAIT: Duration = Duration::from_secs(5);

#[test]
#[ignore = "requires a real interactive POSIX PTY"]
fn physical_runner_opens_renders_routes_and_restores_after_peer_eof() -> Result<(), Box<dyn Error>>
{
    if std::env::var_os("SYTUI_RUNNER_PTY_CHILD").is_some() {
        return run_physical_child();
    }
    run_physical_peer_closure()
}

fn run_physical_child() -> Result<(), Box<dyn Error>> {
    let mut status = StatusWriter::from_environment()?;
    let result = run_physical_child_inner(&mut status);
    if result.is_ok() {
        status.send(STATUS_DONE)?;
    } else {
        let detail = result
            .as_ref()
            .err()
            .map_or_else(|| STATUS_ERROR.to_owned(), |error| format!("error:{error}\n"));
        let detail = if detail.len() <= STATUS_MAX_BYTES {
            detail
        } else {
            let mut bounded = detail.chars().take(STATUS_MAX_BYTES - 1).collect::<String>();
            bounded.push('\n');
            bounded
        };
        let _ = status.send(&detail);
    }
    result
}

fn run_physical_child_inner(status: &mut StatusWriter) -> Result<(), Box<dyn Error>> {
    if !io::stdin().is_terminal() || !io::stdout().is_terminal() {
        return Err(Box::new(RunnerError::Physical(
            sytui_terminal::TerminalAdapterError::NotTerminal,
        )));
    }

    let mut runner = Runner::<PhysicalTerminalIo, PhysicalTerminalPlatform>::open_physical(
        RunnerConfig::default(),
    )?;
    if runner.terminal().state() != LifecycleState::Active
        || runner.terminal().restore_intent()
            != (RestoreIntent {
                raw_mode: true,
                alternate_screen: true,
                synchronized_output: false,
                cursor_hidden: false,
            })
    {
        return Err(io::Error::other("PTY runner did not acquire its terminal modes").into());
    }

    let (root, label) = {
        let mut ui = runner.ui()?;
        let mut transaction = ui.transaction()?;
        let root = transaction.root()?;
        let label = transaction.text(root, "pty runner")?;
        transaction.commit()?;
        (root, label)
    };
    let rendered = runner.step_at(0)?;
    if rendered.output_frames() == 0 || rendered.output_bytes() == 0 {
        return Err(io::Error::other("PTY runner did not render initial frame").into());
    }

    {
        let mut ui = runner.ui()?;
        let mut transaction = ui.transaction()?;
        transaction.remove(root, label)?;
        transaction.commit()?;
    }
    let cleared = runner.step_at(1)?;
    if cleared.output_frames() == 0 || !runner.terminal().restore_intent().cursor_hidden {
        return Err(io::Error::other("PTY runner did not clear initial frame").into());
    }

    let token = CallbackToken::new(889).map_err(sytui_protocol::ProtocolError::from)?;
    let commands = Rc::new(RefCell::new(Vec::new()));
    let received = Rc::clone(&commands);
    let _callback = runner.dispatcher().register_with_token(token, move |event| {
        if let SemanticEvent::Command { command, .. } = event {
            received.borrow_mut().push(command.as_str().to_owned());
        }
    })?;
    if !runner.route_command(token, "quit", CommandOutcome::Accepted)?.is_dispatched()
        || commands.borrow().as_slice() != ["quit"]
    {
        return Err(io::Error::other("PTY runner did not dispatch command").into());
    }

    status.send(STATUS_READY)?;
    let mut eof = None;
    for at_ms in 2..=101 {
        let step = runner.step_at(at_ms)?;
        if step.exit_requested() {
            eof = Some(step);
            break;
        }
        thread::sleep(Duration::from_millis(1));
    }
    let eof = eof.ok_or_else(|| io::Error::new(io::ErrorKind::TimedOut, "PTY EOF not observed"))?;
    if !eof.exit_requested()
        || !eof
            .inputs()
            .iter()
            .any(|input| matches!(input, AssembledInput::Terminal { event: InputEvent::Eof, .. }))
    {
        return Err(io::Error::other("PTY runner reported incomplete EOF").into());
    }

    // The test harness reports its result on stdout after this function returns. Keep that
    // report off the closed PTY while the runner's drop guard finishes terminal cleanup.
    let dev_null = OpenOptions::new().write(true).open("/dev/null")?;
    dup2_stdout(&dev_null)?;
    Ok(())
}

fn run_physical_peer_closure() -> Result<(), Box<dyn Error>> {
    let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
    let flags = fcntl_getfd(&master)?;
    fcntl_setfd(&master, flags | FdFlags::CLOEXEC)?;
    grantpt(&master)?;
    unlockpt(&master)?;
    let slave_name = ptsname(&master, Vec::new())?;
    let slave_path = slave_name.to_str().map_err(|_| io::Error::other("PTY path is not UTF-8"))?;
    let slave = OpenOptions::new().read(true).write(true).open(slave_path)?;
    tcsetwinsize(&slave, Winsize { ws_row: 24, ws_col: 80, ws_xpixel: 0, ws_ypixel: 0 })?;

    let status_path = StatusSocketPath::new();
    let _ = std::fs::remove_file(&status_path.0);
    let status_listener = UnixListener::bind(&status_path.0)?;
    status_listener.set_nonblocking(true)?;

    let master = File::from(master);
    let mut master_flags = fcntl_getfl(&master)?;
    master_flags.insert(OFlags::NONBLOCK);
    fcntl_setfl(&master, master_flags)?;
    let (pty_stop_tx, pty_reader) = start_pty_drain(master);

    let slave_output = slave.try_clone()?;
    let mut child = match Command::new(std::env::current_exe()?)
        .arg("physical_runner_opens_renders_routes_and_restores_after_peer_eof")
        .arg("--ignored")
        .arg("--nocapture")
        .env("SYTUI_RUNNER_PTY_CHILD", "1")
        .env("SYTUI_RUNNER_STATUS_SOCKET", &status_path.0)
        .env("TERM", "xterm-256color")
        .env_remove("NO_COLOR")
        .stdin(Stdio::from(slave))
        .stdout(Stdio::from(slave_output))
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            let _ = stop_pty(&pty_stop_tx, pty_reader);
            return Err(error.into());
        }
    };

    let status_reader = match accept_status(&status_listener, &mut child) {
        Ok(reader) => reader,
        Err(error) => {
            let _ = stop_child(&mut child);
            let _ = stop_pty(&pty_stop_tx, pty_reader);
            return Err(error.into());
        }
    };
    drop(status_listener);
    if let Err(error) = status_reader.set_nonblocking(false) {
        let _ = stop_child(&mut child);
        let _ = stop_pty(&pty_stop_tx, pty_reader);
        return Err(error.into());
    }
    let (status_tx, status_rx) = mpsc::channel();
    let status_thread = thread::spawn(move || read_status(status_reader, &status_tx));

    let mut status_log = String::new();
    if !receive_ready(&status_rx, &mut status_log) {
        stop_child(&mut child)?;
        stop_pty(&pty_stop_tx, pty_reader)?;
        let _ = status_thread.join();
        return Err(
            io::Error::other(format!("PTY child did not become ready: {status_log}")).into()
        );
    }

    // Dropping every master handle is the real peer-closure path for the child PTY.
    stop_pty(&pty_stop_tx, pty_reader)?;
    let status = match wait_child(&mut child, &status_rx, &mut status_log) {
        Ok(status) => status,
        Err(error) => {
            let _ = status_thread.join();
            return Err(error.into());
        }
    };
    status_thread.join().map_err(|_| io::Error::other("status reader panicked"))?;
    if !status.exited() || status.exit_status() != Some(0) || !status_log.contains(STATUS_DONE) {
        return Err(
            io::Error::other(format!("PTY child failed: {status:?}; status={status_log}")).into()
        );
    }
    Ok(())
}

fn start_pty_drain(master: File) -> (Sender<()>, thread::JoinHandle<()>) {
    let (stop_tx, stop_rx) = mpsc::channel();
    let reader = thread::spawn(move || drain_pty(master, &stop_rx));
    (stop_tx, reader)
}

fn drain_pty(mut master: File, stop_rx: &Receiver<()>) {
    let mut buffer = [0; 4096];
    loop {
        match master.read(&mut buffer) {
            Ok(0) => break,
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                if stop_rx.recv_timeout(Duration::from_millis(10)).is_ok() {
                    break;
                }
            }
            Err(_) => break,
        }
    }
}

fn accept_status(
    listener: &UnixListener,
    child: &mut std::process::Child,
) -> io::Result<UnixStream> {
    let deadline = Instant::now() + CHILD_WAIT;
    loop {
        match listener.accept() {
            Ok((stream, _)) => return Ok(stream),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                if let Some(status) = waitpid(Some(Pid::from_child(child)), WaitOptions::NOHANG)? {
                    return Err(io::Error::other(format!(
                        "PTY child exited before status: {status:?}"
                    )));
                }
                if Instant::now() >= deadline {
                    stop_child(child)?;
                    return Err(io::Error::new(
                        io::ErrorKind::TimedOut,
                        "PTY child did not connect status channel",
                    ));
                }
                thread::sleep(Duration::from_millis(10));
            }
            Err(error) => return Err(error),
        }
    }
}

fn read_status(mut reader: UnixStream, sender: &Sender<String>) {
    let mut reader = BufReader::new(&mut reader);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) if line.len() <= STATUS_MAX_BYTES => {
                if sender.send(line.clone()).is_err() {
                    break;
                }
            }
            Ok(_) | Err(_) => break,
        }
    }
}

fn receive_ready(receiver: &Receiver<String>, status_log: &mut String) -> bool {
    let deadline = Instant::now() + CHILD_WAIT;
    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        match receiver.recv_timeout(remaining) {
            Ok(status) => {
                status_log.push_str(&status);
                if status == STATUS_READY {
                    return true;
                }
                if status == STATUS_ERROR || status.starts_with("error:") {
                    return false;
                }
            }
            Err(_) => return false,
        }
    }
    false
}

fn wait_child(
    child: &mut std::process::Child,
    receiver: &Receiver<String>,
    status_log: &mut String,
) -> io::Result<rustix::process::WaitStatus> {
    let deadline = Instant::now() + CHILD_WAIT;
    loop {
        while let Ok(status) = receiver.try_recv() {
            status_log.push_str(&status);
        }
        if let Some((_, status)) = waitpid(Some(Pid::from_child(child)), WaitOptions::NOHANG)? {
            while let Ok(status) = receiver.try_recv() {
                status_log.push_str(&status);
            }
            return Ok(status);
        }
        if Instant::now() >= deadline {
            stop_child(child)?;
            return Err(io::Error::new(io::ErrorKind::TimedOut, "PTY child did not exit"));
        }
        thread::sleep(Duration::from_millis(10));
    }
}

fn stop_child(child: &mut std::process::Child) -> io::Result<()> {
    let pid = Pid::from_child(child);
    let _ = kill_process(pid, Signal::KILL);
    let _ = waitpid(Some(pid), WaitOptions::empty())?;
    Ok(())
}

fn stop_pty(stop_tx: &Sender<()>, reader: thread::JoinHandle<()>) -> io::Result<()> {
    stop_tx.send(()).map_err(|_| io::Error::other("PTY reader stopped"))?;
    reader.join().map_err(|_| io::Error::other("PTY reader panicked"))
}

struct StatusWriter {
    stream: UnixStream,
}

impl StatusWriter {
    fn from_environment() -> io::Result<Self> {
        let path = std::env::var_os("SYTUI_RUNNER_STATUS_SOCKET")
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "status socket missing"))?;
        Ok(Self { stream: UnixStream::connect(path)? })
    }

    fn send(&mut self, status: &str) -> io::Result<()> {
        if status.len() > STATUS_MAX_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "status is too large"));
        }
        self.stream.write_all(status.as_bytes())?;
        self.stream.flush()
    }
}

struct StatusSocketPath(PathBuf);

impl StatusSocketPath {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("sytui-runner-status-{}.sock", std::process::id())))
    }
}

impl Drop for StatusSocketPath {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}
