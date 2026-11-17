use super::{DirectPhysicalIo, DirectPhysicalOutput, same_tty_device};
use std::fs::File;
use std::io::Read;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use sytui_terminal::TerminalIo;

const CHILD_MARKER: &str = "SYTUI_TEST_DIRECT_PHYSICAL_CHILD";
const FRAME: &[u8] = b"SYTUI-1717-frame";

#[test]
fn direct_physical_output_uses_verified_nonblocking_tty() -> Result<(), Box<dyn std::error::Error>>
{
    use rustix::fs::{Mode, OFlags, open};
    use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};

    let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
    grantpt(&master)?;
    unlockpt(&master)?;
    let slave_name = ptsname(&master, Vec::new())?;
    let slave = File::from(open(&slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())?);
    let child_stdout = slave.try_clone()?;
    let mut child = Command::new(std::env::current_exe()?)
        .args([
            "--exact",
            "terminal::io::direct_physical_tests::direct_physical_output_child",
            "--quiet",
        ])
        .env(CHILD_MARKER, "1")
        .stdin(Stdio::null())
        .stdout(Stdio::from(child_stdout))
        .stderr(Stdio::piped())
        .spawn()?;

    let status = wait_bounded(&mut child)?;
    let mut stderr = String::new();
    let mut child_stderr = child
        .stderr
        .take()
        .ok_or_else(|| std::io::Error::other("child stderr was not captured"))?;
    child_stderr.read_to_string(&mut stderr)?;
    assert!(status.success(), "PTY child failed: {stderr}");

    let mut master = File::from(master);
    let mut output = [0; 16 * 1024];
    let count = master.read(&mut output)?;
    assert!(
        output[..count].windows(FRAME.len()).any(|window| window == FRAME),
        "PTY output ({} bytes): {:?}",
        count,
        &output[..count.min(128)]
    );
    Ok(())
}

#[expect(
    clippy::disallowed_methods,
    reason = "The test-only subprocess marker distinguishes this helper from the parent test."
)]
#[expect(
    clippy::exit,
    reason = "The helper exits before libtest writes to the deliberately full PTY."
)]
#[test]
fn direct_physical_output_child() {
    if crate::config::test_variable(CHILD_MARKER).is_none() {
        return;
    }

    match verify_and_fill_tty_output() {
        Ok(()) => std::process::exit(0),
        Err(error) => {
            let message = format!("{error}\n");
            #[expect(
                clippy::let_underscore_must_use,
                reason = "test diagnostic on stderr; a failed write has no recovery path"
            )]
            let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
            std::process::exit(1);
        }
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "This integration test measures real nonblocking PTY write latency."
)]
fn verify_and_fill_tty_output() -> Result<(), String> {
    use rustix::fs::{AtFlags, FileType, OFlags, fcntl_getfl, fstat, statat};
    use rustix::stdio::stdout;
    use rustix::termios::ttyname;

    let stdout_fd = stdout();
    let flags_before = fcntl_getfl(stdout_fd).map_err(|error| error.to_string())?;
    let stdout_identity = fstat(stdout_fd).map_err(|error| error.to_string())?;
    let tty_name = ttyname(stdout_fd, Vec::new()).map_err(|error| error.to_string())?;
    let path_identity = statat(rustix::fs::CWD, tty_name.as_c_str(), AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| error.to_string())?;

    let mut output = DirectPhysicalIo::new().map_err(|error| error.to_string())?;
    if fcntl_getfl(stdout_fd).map_err(|error| error.to_string())? != flags_before {
        return Err("opening physical output changed stdout flags".to_owned());
    }
    let DirectPhysicalOutput::File(output_file) = &output.output;
    let output_flags = fcntl_getfl(output_file).map_err(|error| error.to_string())?;
    let output_identity = fstat(output_file).map_err(|error| error.to_string())?;
    if !output_flags.contains(OFlags::NONBLOCK)
        || FileType::from_raw_mode(path_identity.st_mode).is_symlink()
        || !same_tty_device(&stdout_identity, &path_identity)
        || !same_tty_device(&stdout_identity, &output_identity)
    {
        return Err("physical output tty identity or flags did not match".to_owned());
    }

    let written = output.write(FRAME).map_err(|error| format!("write frame: {error:?}"))?;
    if written != FRAME.len() {
        return Err("physical output did not write the complete frame".to_owned());
    }
    output.flush().map_err(|error| format!("flush frame: {error:?}"))?;

    #[cfg(target_os = "linux")]
    verify_linux_tty_proxies(&tty_name)
        .map_err(|error| format!("ttyname proxy validation: {error}"))?;

    let start = Instant::now();
    let mut total = 0;
    let chunk = [b'x'; 16 * 1024];
    loop {
        match output.write(&chunk) {
            Ok(0) => return Err("physical output made no progress".to_owned()),
            Ok(count) => {
                total += count;
                if total > 8 * 1024 * 1024 {
                    return Err("unread PTY output did not fill within the bound".to_owned());
                }
            }
            Err(sytui_terminal::TerminalIoError::WouldBlock) => break,
            Err(error) => return Err(format!("filling PTY output: {error:?}")),
        }
    }
    if total == 0 || start.elapsed() > Duration::from_secs(1) {
        return Err("unread PTY output did not return WouldBlock promptly".to_owned());
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn verify_linux_tty_proxies(tty_name: &std::ffi::CStr) -> Result<(), String> {
    use rustix::fs::{AtFlags, Mode, OFlags, open, statat, statfs};
    use rustix::process::{ioctl_tiocsctty, setsid};
    use rustix::stdio::stdout;
    use rustix::termios::ttyname;

    setsid().map_err(|error| error.to_string())?;
    ioctl_tiocsctty(stdout()).map_err(|error| error.to_string())?;
    let proxy = open(c"/dev/tty", OFlags::WRONLY | OFlags::NOCTTY, Mode::empty())
        .map_err(|error| error.to_string())?;
    let name = ttyname(&proxy, Vec::new()).map_err(|error| error.to_string())?;
    if name.as_bytes() != b"/dev/tty" {
        return Err(format!("expected /dev/tty proxy, got {name:?}"));
    }
    let error = match super::open_nonblocking_tty_output(&proxy) {
        Ok(_) => return Err("controlling-terminal proxy was accepted".to_owned()),
        Err(error) => error,
    };
    if error.kind() != std::io::ErrorKind::Unsupported
        || error.to_string() != "physical stdout resolved to the controlling-terminal proxy"
    {
        return Err(format!("unexpected proxy rejection: {error}"));
    }

    let ptmx_path = c"/dev/pts/ptmx";
    if super::verify_linux_pty_slave(
        ptmx_path,
        &statat(rustix::fs::CWD, ptmx_path, AtFlags::empty()).map_err(|error| error.to_string())?,
        &statfs(ptmx_path).map_err(|error| error.to_string())?,
    )
    .is_ok()
    {
        return Err("devpts ptmx clone path was accepted".to_owned());
    }

    let ptmx_metadata = statat(rustix::fs::CWD, c"/dev/pts/ptmx", AtFlags::empty())
        .map_err(|error| error.to_string())?;
    let ptmx_filesystem = statfs(c"/dev/pts/ptmx").map_err(|error| error.to_string())?;
    if super::verify_linux_pty_slave(tty_name, &ptmx_metadata, &ptmx_filesystem).is_ok() {
        return Err("devpts ptmx clone metadata passed under the numeric slave path".to_owned());
    }
    Ok(())
}

#[expect(
    clippy::disallowed_methods,
    reason = "The subprocess timeout prevents a blocking PTY regression from hanging tests."
)]
fn wait_bounded(child: &mut Child) -> std::io::Result<std::process::ExitStatus> {
    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        if started.elapsed() >= Duration::from_secs(4) {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = child.kill();
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "PTY child did not finish with bounded output",
            ));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}
