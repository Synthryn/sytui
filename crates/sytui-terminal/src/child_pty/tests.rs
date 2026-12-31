use super::*;
pub(crate) use crate::TerminalSize;
use std::collections::VecDeque;
use std::io;
use std::sync::Barrier;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;

mod support;
pub(crate) use support::*;

pub(super) use super::TEST_CONSTRUCTION_SERIAL_HELD;
#[cfg(unix)]
pub(super) use super::process::{PosixChildProcess, PosixChildState};
pub(super) use super::shutdown::{
    MAX_PENDING_CONSTRUCTION_CLEANUP, pending_construction_cleanup_len,
    prune_pending_construction_cleanup,
};
pub(super) use super::{CHILD_PTY_POLL_INTERVAL, hold_test_construction_serial};

mod command_line;
mod console_records;
mod construction;
mod environment;
mod input;
mod output;
mod process;
mod queued_writer;
mod reader;
mod replies;
