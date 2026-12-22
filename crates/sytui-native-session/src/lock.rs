//! Poison-recovering mutex access: the worker, restoration and output paths must keep running
//! after a panic elsewhere, or the terminal is left in raw mode.

use std::sync::{Mutex, MutexGuard, PoisonError};

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
