//! Mutex access that survives poisoning.
//!
//! Every mutex in this crate guards plain session data that is only ever
//! mutated through short, non-panicking critical sections (`panic = "deny"`).
//! A poisoned lock therefore means some thread panicked elsewhere, and the
//! worker, restoration and output paths must still run so the terminal is
//! restored and the failure is reported. Recovering the guard keeps them
//! alive where skipping would leave the terminal in raw mode.

use std::sync::{Mutex, MutexGuard, PoisonError};

pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
