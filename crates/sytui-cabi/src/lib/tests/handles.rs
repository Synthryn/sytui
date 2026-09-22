use super::common::*;
use super::*;

#[test]
fn submit_and_release_drains_have_one_owner() {
    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: All output/error pointers reference local storage and owner
    // pointers are used only while live.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }
    let mut session_id = 0_u64;
    // SAFETY: The session pointer was returned by
    // sytui_runtime_open_session and remains live until the release call
    // at the end of this test; ID storage is a writable local.
    assert_eq!(unsafe { sytui_session_id(session, &mut session_id, &mut error) }, SYTUI_STATUS_OK);
    let session_id = SessionId::new(session_id).unwrap_or_else(|_| unreachable!());
    let mut receipt = SytuiCommitReceipt::default();
    let batch = batch(session_id);
    // SAFETY: `session` is live; the encoded batch remains alive for the
    // synchronous call; receipt and error are writable locals.
    assert_eq!(
        unsafe {
            sytui_session_submit(
                session,
                batch.as_ptr(),
                u64::try_from(batch.len()).unwrap_or(0),
                &mut receipt,
                &mut error,
            )
        },
        SYTUI_STATUS_OK
    );
    assert_eq!(receipt.accepted, 1);
    let mut events = SytuiEventDrain::default();
    // SAFETY: `session` is live and descriptors/errors are local storage.
    assert_eq!(
        unsafe { sytui_session_drain_events(session, 8, &mut events, &mut error) },
        SYTUI_STATUS_OK
    );
    assert_eq!(events.len, 1);
    // SAFETY: The descriptor was returned by the preceding drain and is
    // released exactly once.
    assert_eq!(unsafe { sytui_event_drain_release(&mut events, &mut error) }, SYTUI_STATUS_OK);
    assert!(events.events.is_null());
    let mut output = SytuiOutput::default();
    // SAFETY: `session` is live and descriptors/errors are local storage.
    assert_eq!(
        unsafe { sytui_session_drain_output(session, u64::MAX, &mut output, &mut error) },
        SYTUI_STATUS_OK
    );
    assert!(output.len > 0);
    // SAFETY: The descriptor was returned by the preceding drain and is
    // released exactly once.
    assert_eq!(unsafe { sytui_output_release(&mut output, &mut error) }, SYTUI_STATUS_OK);
    assert!(output.bytes.is_null());
    // SAFETY: Both slots contain owners returned by this crate.
    unsafe {
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }
}
#[test]
fn ffi_contains_panics() {
    let mut error = std::mem::MaybeUninit::<SytuiError>::uninit();
    let status = ffi(Some(&mut error), || std::panic::panic_any("test panic"));
    assert_eq!(status, SYTUI_STATUS_PANIC);
    // SAFETY: `ffi` writes a complete SytuiError to its error slot.
    assert_eq!(unsafe { error.assume_init() }.code, SYTUI_STATUS_PANIC);
}
#[test]
fn close_failure_and_panic_are_shared_and_retryable() {
    use std::sync::atomic::{AtomicPtr, Ordering};
    use std::sync::{Arc, Barrier};

    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: Output and error pointers refer to local storage, and the
    // owner remains allocated until all close attempts finish.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }
    // SAFETY: `session` was returned by the preceding open call and
    // remains allocated until the final release below.
    let owner = unsafe { &*session };
    let shared_session = Arc::new(AtomicPtr::new(session));
    let entered = Arc::new(Barrier::new(2));
    let waiter_ready = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let failure = Failure::new(SYTUI_STATUS_INTERNAL_ERROR);
    *owner.close.waiter_hook.lock().unwrap_or_else(|_| unreachable!()) =
        Some(Arc::clone(&waiter_ready));

    let outcomes = std::thread::scope(|scope| {
        let first_session = Arc::clone(&shared_session);
        let first_entered = Arc::clone(&entered);
        let first_release = Arc::clone(&release);
        let first = scope.spawn(move || {
            // SAFETY: The session owner remains allocated until the
            // enclosing test releases it after all workers return.
            let owner = unsafe { &*first_session.load(Ordering::Acquire) };
            close_session_with(owner, || {
                first_entered.wait();
                first_release.wait();
                Err(failure)
            })
        });

        entered.wait();
        let second_session = Arc::clone(&shared_session);
        let second = scope.spawn(move || {
            // SAFETY: The session owner remains allocated until the
            // enclosing test releases it after all workers return.
            let owner = unsafe { &*second_session.load(Ordering::Acquire) };
            close_session_with(owner, || {
                std::panic::panic_any("a waiter must not start a second close")
            })
        });
        waiter_ready.wait();
        release.wait();
        (
            first.join().unwrap_or_else(|_| unreachable!()),
            second.join().unwrap_or_else(|_| unreachable!()),
        )
    });
    assert_eq!(outcomes.0, Err(failure));
    assert_eq!(outcomes.1, Err(failure));
    let mut session_id = 0_u64;
    // SAFETY: The failed close leaves the live owner available for a
    // retry, and the output/error pointers refer to local storage.
    assert_eq!(unsafe { sytui_session_id(session, &mut session_id, &mut error) }, SYTUI_STATUS_OK);

    let panic = close_session_with(owner, || std::panic::panic_any("injected close panic"));
    assert_eq!(panic, Err(Failure::new(SYTUI_STATUS_PANIC)));
    let runtime_state = Arc::clone(&owner.runtime);
    let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _guard = runtime_state.lock().unwrap_or_else(|_| unreachable!());
        std::panic::panic_any("injected runtime lock panic");
    }));
    assert!(poisoned.is_err());
    // SAFETY: The slot contains the owner returned by the open call and
    // remains non-null because the injected close attempts failed.
    unsafe {
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }
    assert!(session.is_null());
}
#[test]
fn concurrent_close_is_idempotent_and_stales_the_session() {
    use std::sync::atomic::{AtomicPtr, Ordering};
    use std::sync::{Arc, Barrier};

    let mut runtime = ptr::null_mut();
    let mut session = ptr::null_mut();
    let mut error = SytuiError::default();
    // SAFETY: Output and error pointers refer to local storage, and the
    // runtime/session pointers remain allocated until all workers finish.
    unsafe {
        assert_eq!(
            sytui_runtime_create(SYTUI_C_ABI_VERSION, &mut runtime, &mut error),
            SYTUI_STATUS_OK
        );
        assert_eq!(sytui_runtime_open_session(runtime, &mut session, &mut error), SYTUI_STATUS_OK);
    }

    let shared_session = Arc::new(AtomicPtr::new(session));
    let barrier = Arc::new(Barrier::new(9));
    let statuses = std::thread::scope(|scope| {
        #[expect(
            clippy::needless_collect,
            reason = "Workers must be retained until the main thread releases the start barrier."
        )]
        let workers = (0..8)
            .map(|_| {
                let barrier = Arc::clone(&barrier);
                let shared_session = Arc::clone(&shared_session);
                scope.spawn(move || {
                    barrier.wait();
                    let mut error = SytuiError::default();
                    // SAFETY: The session owner remains allocated until
                    // this worker and every sibling have returned. The
                    // close operation is designed to be idempotent.
                    unsafe {
                        sytui_session_close(shared_session.load(Ordering::Acquire), &mut error)
                    }
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap_or_else(|_| unreachable!()))
            .collect::<Vec<_>>()
    });
    assert!(statuses.iter().all(|status| *status == SYTUI_STATUS_OK));

    let mut session_id = 0_u64;
    // SAFETY: The session owner is still allocated, but close has made its
    // runtime handle stale.
    assert_eq!(
        unsafe { sytui_session_id(session, &mut session_id, &mut error) },
        SYTUI_STATUS_INVALID_HANDLE
    );
    // SAFETY: The slot contains the owner returned by the open call.
    unsafe {
        assert_eq!(sytui_session_release(&mut session, &mut error), SYTUI_STATUS_OK);
        assert_eq!(sytui_runtime_release(&mut runtime, &mut error), SYTUI_STATUS_OK);
    }
}
