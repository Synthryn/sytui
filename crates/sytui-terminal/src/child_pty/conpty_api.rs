//! The Win32 calls behind the `ConPTY` spawner. Every `unsafe` block of the Windows child is here;
//! what leaves this file owns its handle and closes it on drop.
//!
//! No handle made here is inheritable, and no child is started with inheritance on.

#![expect(
    unsafe_code,
    reason = "ConPTY, job objects and CreateProcessW have no safe binding here."
)]

use std::ffi::{OsString, c_void};
use std::io::{self, PipeReader, PipeWriter};
use std::mem::transmute;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::ptr::{null, null_mut, without_provenance};
use std::sync::OnceLock;

use windows_sys::Win32::Foundation::{HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Console::{COORD, HPCON};
use windows_sys::Win32::System::JobObjects::{
    CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_BASIC_LIMIT_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
use windows_sys::Win32::System::Pipes::{CreatePipe, PeekNamedPipe};
use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
use windows_sys::Win32::System::Threading::{
    CREATE_UNICODE_ENVIRONMENT, CreateProcessW, DeleteProcThreadAttributeList,
    EXTENDED_STARTUPINFO_PRESENT, GetExitCodeProcess, InitializeProcThreadAttributeList,
    LPPROC_THREAD_ATTRIBUTE_LIST, PROC_THREAD_ATTRIBUTE_JOB_LIST,
    PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, PROCESS_INFORMATION, STARTF_USESTDHANDLES, STARTUPINFOEXW,
    STARTUPINFOW, UpdateProcThreadAttribute, WaitForSingleObject,
};

use crate::TerminalSize;

/// How much a pipe holds before its writer waits; the reader looks every 10 ms.
const PIPE_BYTES: u32 = 64 * 1024;

type CreatePseudoConsole = unsafe extern "system" fn(COORD, HANDLE, HANDLE, u32, *mut HPCON) -> i32;
type ResizePseudoConsole = unsafe extern "system" fn(HPCON, COORD) -> i32;
type ClosePseudoConsole = unsafe extern "system" fn(HPCON);
type Procedure = unsafe extern "system" fn() -> isize;

/// The pseudo console functions of this Windows. They are looked up, not linked: a module that
/// links them does not load at all before Windows 10 version 1809.
#[derive(Clone, Copy)]
pub(super) struct ConptyApi {
    create: CreatePseudoConsole,
    resize: ResizePseudoConsole,
    close: ClosePseudoConsole,
}

impl ConptyApi {
    /// The functions, or `None` on a Windows without them.
    pub(super) fn load() -> Option<Self> {
        static API: OnceLock<Option<ConptyApi>> = OnceLock::new();
        *API.get_or_init(|| {
            // SAFETY: the name ends in a NUL. Every process keeps kernel32 loaded until it ends, so
            // the handle and the functions found through it stay valid.
            let kernel = unsafe { GetModuleHandleA(c"kernel32.dll".as_ptr().cast()) };
            if kernel.is_null() {
                return None;
            }
            // SAFETY: `kernel` is the module above and the name ends in a NUL.
            let find =
                |name: &std::ffi::CStr| unsafe { GetProcAddress(kernel, name.as_ptr().cast()) };
            let create = find(c"CreatePseudoConsole")?;
            let resize = find(c"ResizePseudoConsole")?;
            let close = find(c"ClosePseudoConsole")?;
            // SAFETY: each type is the documented signature of the function of that name.
            Some(unsafe {
                Self {
                    create: transmute::<Procedure, CreatePseudoConsole>(create),
                    resize: transmute::<Procedure, ResizePseudoConsole>(resize),
                    close: transmute::<Procedure, ClosePseudoConsole>(close),
                }
            })
        })
    }

    /// Opens a console of `size` that reads `input` and draws to `output`.
    ///
    /// The console keeps duplicates of both ends. Ours are closed on return, so each pipe breaks
    /// when the console goes.
    pub(super) fn open(
        self,
        size: TerminalSize,
        input: PipeReader,
        output: PipeWriter,
    ) -> io::Result<PseudoConsole> {
        let mut handle: HPCON = 0;
        let size = coordinates(size)?;
        // SAFETY: both pipe ends are open for the whole call and `handle` is writable.
        let result = unsafe {
            (self.create)(size, input.as_raw_handle(), output.as_raw_handle(), 0, &raw mut handle)
        };
        drop((input, output));
        succeeded(result)?;
        Ok(PseudoConsole { handle, api: self })
    }
}

/// An open pseudo console.
///
/// Dropping it closes it: its programs get `CTRL_CLOSE_EVENT` and the output pipe ends. Before
/// Windows 11 24H2 the drop waits until the last output is read or its pipe is closed.
pub(super) struct PseudoConsole {
    handle: HPCON,
    api: ConptyApi,
}

impl PseudoConsole {
    pub(super) fn resize(&self, size: TerminalSize) -> io::Result<()> {
        let size = coordinates(size)?;
        // SAFETY: the console is open until `self` is dropped.
        succeeded(unsafe { (self.api.resize)(self.handle, size) })
    }
}

impl Drop for PseudoConsole {
    fn drop(&mut self) {
        // SAFETY: the console is open, and nothing can use it after this.
        unsafe { (self.api.close)(self.handle) };
    }
}

fn coordinates(size: TerminalSize) -> io::Result<COORD> {
    let coordinate = |cells: u16| i16::try_from(cells).map_err(|_| io::ErrorKind::InvalidInput);
    Ok(COORD { X: coordinate(size.columns)?, Y: coordinate(size.rows)? })
}

/// The Win32 code sits in the low half of a failed `HRESULT`.
fn succeeded(result: i32) -> io::Result<()> {
    if result < 0 { Err(io::Error::from_raw_os_error(result & 0xffff)) } else { Ok(()) }
}

/// The error of the last call when `result` is Win32's zero for "failed".
fn nonzero(result: i32) -> io::Result<()> {
    if result == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

/// The size of `T` as Win32 structures and calls state it.
fn byte_count<T>() -> io::Result<u32> {
    u32::try_from(size_of::<T>()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
}

/// A pipe roomier than the one `std` opens, whose 4 KiB would slow a child that writes a lot.
pub(super) fn pipe() -> io::Result<(PipeReader, PipeWriter)> {
    let (mut reader, mut writer): (HANDLE, HANDLE) = (null_mut(), null_mut());
    // SAFETY: both places are writable; without attributes the handles are not inheritable.
    nonzero(unsafe { CreatePipe(&raw mut reader, &raw mut writer, null(), PIPE_BYTES) })?;
    // SAFETY: the call succeeded, so both handles are open and belong to nobody else.
    let (reader, writer) =
        unsafe { (OwnedHandle::from_raw_handle(reader), OwnedHandle::from_raw_handle(writer)) };
    Ok((reader.into(), writer.into()))
}

/// How many bytes `pipe` holds, without waiting for any. `BrokenPipe` once it is empty and closed.
pub(super) fn waiting_bytes(pipe: &PipeReader) -> io::Result<u32> {
    let mut waiting = 0;
    // SAFETY: the pipe is open, no data is asked for, and `waiting` is writable.
    nonzero(unsafe {
        PeekNamedPipe(pipe.as_raw_handle(), null_mut(), 0, null_mut(), &raw mut waiting, null_mut())
    })?;
    Ok(waiting)
}

/// The folder of the system's own programs, asked of Windows and not of the environment.
pub(super) fn system_directory() -> io::Result<PathBuf> {
    let mut buffer = [0_u16; 1024];
    // SAFETY: the buffer is writable for the 1024 units stated.
    let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), 1024) };
    let path = usize::try_from(length).ok().filter(|length| *length > 0);
    let path = path.and_then(|length| buffer.get(..length));
    path.map_or_else(
        || Err(io::Error::from(io::ErrorKind::NotFound)),
        |path| Ok(PathBuf::from(OsString::from_wide(path))),
    )
}

/// A set of processes that ends with this value: the system kills whoever is left in it, and
/// everything they started, when its only handle closes. That also holds when this process dies.
pub(super) struct Job(OwnedHandle);

impl Job {
    pub(super) fn new() -> io::Result<Self> {
        // SAFETY: no attributes and no name: a private job with a handle that is not inheritable.
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: the handle was just created and belongs to nobody else.
        let job = Self(unsafe { OwnedHandle::from_raw_handle(handle) });
        let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
            BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
                LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
                ..Default::default()
            },
            ..Default::default()
        };
        let bytes = byte_count::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()?;
        // SAFETY: `limits` is the structure this information class names, `bytes` long.
        nonzero(unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                bytes,
            )
        })?;
        Ok(job)
    }
}

/// What `CreateProcessW` is told. Every text ends in a NUL and holds no other, apart from the
/// environment block, whose end is an empty string.
pub(super) struct Launch {
    pub(super) program: Vec<u16>,
    pub(super) command_line: Vec<u16>,
    pub(super) environment: Vec<u16>,
    pub(super) directory: Option<Vec<u16>>,
}

/// Room for the two attributes of [`start`], freed on drop.
struct AttributeList(Vec<usize>);

impl AttributeList {
    const ATTRIBUTES: u32 = 2;

    fn new() -> io::Result<Self> {
        let mut bytes = 0;
        // SAFETY: without a list the call only reports, as a failure, how many bytes one needs.
        unsafe {
            InitializeProcThreadAttributeList(null_mut(), Self::ATTRIBUTES, 0, &raw mut bytes)
        };
        let mut memory = vec![0_usize; bytes.div_ceil(size_of::<usize>())];
        // SAFETY: `memory` is writable, aligned for pointers and at least `bytes` long.
        nonzero(unsafe {
            InitializeProcThreadAttributeList(
                memory.as_mut_ptr().cast(),
                Self::ATTRIBUTES,
                0,
                &raw mut bytes,
            )
        })?;
        Ok(Self(memory))
    }

    fn as_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
        self.0.as_mut_ptr().cast()
    }
}

impl Drop for AttributeList {
    fn drop(&mut self) {
        // SAFETY: `new` returns only lists that were initialised, and this one is not used again.
        unsafe { DeleteProcThreadAttributeList(self.as_ptr()) };
    }
}

/// Starts a program on `console` as a member of `job` from its first instruction, so nothing it
/// starts can be outside.
pub(super) fn start(
    launch: &mut Launch,
    console: &PseudoConsole,
    job: &Job,
) -> io::Result<OwnedHandle> {
    let jobs: [HANDLE; 1] = [job.0.as_raw_handle()];
    // The console is the attribute's value itself; the jobs are pointed to.
    let console_value = without_provenance::<c_void>(console.handle.cast_unsigned());
    let mut attributes = AttributeList::new()?;
    for (attribute, value, bytes) in [
        (PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, console_value, size_of::<HPCON>()),
        (PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_ptr().cast(), size_of_val(&jobs)),
    ] {
        let attribute = usize::try_from(attribute).map_err(io::Error::other)?;
        // SAFETY: the list has room for both attributes, each value is of the documented kind and
        // size, and `jobs` and the console outlive the list, which only `CreateProcessW` reads.
        nonzero(unsafe {
            UpdateProcThreadAttribute(
                attributes.as_ptr(),
                0,
                attribute,
                value,
                bytes,
                null_mut(),
                null(),
            )
        })?;
    }
    let startup = STARTUPINFOEXW {
        StartupInfo: STARTUPINFOW {
            cb: byte_count::<STARTUPINFOEXW>()?,
            // With no handles named here the child would get this process's redirected streams
            // instead of its console.
            dwFlags: STARTF_USESTDHANDLES,
            ..Default::default()
        },
        lpAttributeList: attributes.as_ptr(),
    };
    let mut process = PROCESS_INFORMATION::default();
    // SAFETY: every text ends as `Launch` promises, the command line is writable, the flags say
    // that the environment is UTF-16 and that `startup` is the extended form, and all of it lives
    // until the call returns. Inheritance is off.
    nonzero(unsafe {
        CreateProcessW(
            launch.program.as_ptr(),
            launch.command_line.as_mut_ptr(),
            null(),
            null(),
            0,
            EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
            launch.environment.as_ptr().cast(),
            launch.directory.as_ref().map_or(null(), Vec::as_ptr),
            (&raw const startup).cast(),
            &raw mut process,
        )
    })?;
    // SAFETY: the call succeeded, so both handles are open and belong to nobody else.
    let (child, thread) = unsafe {
        (
            OwnedHandle::from_raw_handle(process.hProcess),
            OwnedHandle::from_raw_handle(process.hThread),
        )
    };
    drop(thread);
    Ok(child)
}

/// The exit code of `process`, or `None` while it runs.
pub(super) fn exit_code(process: &OwnedHandle) -> io::Result<Option<i32>> {
    // A running process also has a code (259), which an ended one may return, so ask for the end.
    // SAFETY: the handle is open; a wait of 0 ms returns at once.
    match unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } {
        WAIT_TIMEOUT => return Ok(None),
        WAIT_OBJECT_0 => {}
        _ => return Err(io::Error::last_os_error()),
    }
    let mut code = 0_u32;
    // SAFETY: the handle is open and `code` is writable.
    nonzero(unsafe { GetExitCodeProcess(process.as_raw_handle(), &raw mut code) })?;
    Ok(Some(code.cast_signed()))
}
