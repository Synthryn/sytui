#[cfg(unix)]
use super::*;

#[cfg(unix)]
#[test]
fn cancellation_after_reap_never_signals_a_reused_process_group() {
    use std::process::Command;

    let child = Command::new("sh").args(["-c", "exit 0"]).spawn().expect("spawn direct child");
    let pid = rustix::process::Pid::from_child(&child);
    let process = PosixChildProcess {
        state: Arc::new(Mutex::new(PosixChildState { child, pid, reaped: false })),
        master: Arc::new(Mutex::new(Some(std::fs::File::open("/dev/null").expect("open test fd")))),
    };
    let killer = process.killer();
    let mut process = process;
    assert_eq!(process.wait().expect("reap child").code, Some(0));
    assert_eq!(
        killer.kill().expect_err("reaped child must not be signaled").kind(),
        io::ErrorKind::NotFound
    );
}
