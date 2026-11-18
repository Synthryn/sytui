use std::{cell::RefCell, rc::Rc};

use sytui_protocol::{
    BoundedText, KeyPhase, Modifiers, NodeGeneration, NodeId, PointerButton, PointerId,
    PointerPhase, SessionId,
};

use super::*;

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn text(value: &str) -> Result<BoundedText, CallbackRegistryError> {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
        .map_err(|_| CallbackRegistryError::InvalidInput("test text is out of bounds"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn token(value: u64) -> Result<CallbackToken, CallbackRegistryError> {
    CallbackToken::new(value)
        .map_err(|_| CallbackRegistryError::InvalidInput("test token must be non-zero"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn sequence(value: u64) -> Result<EventSequence, CallbackRegistryError> {
    EventSequence::new(value)
        .map_err(|_| CallbackRegistryError::InvalidInput("test sequence must be non-zero"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn target(session: u64, node: u64) -> Result<HostHandle, CallbackRegistryError> {
    Ok(HostHandle::new(
        SessionId::new(session).map_err(|_| CallbackRegistryError::InvalidInput("test session"))?,
        NodeId::new(node).map_err(|_| CallbackRegistryError::InvalidInput("test node"))?,
        NodeGeneration::new(1)
            .map_err(|_| CallbackRegistryError::InvalidInput("test generation"))?,
    ))
}

fn key(
    seq: u64,
    target: Option<HostHandle>,
    token: Option<CallbackToken>,
) -> Result<SemanticEvent, CallbackRegistryError> {
    Ok(SemanticEvent::Key {
        sequence: sequence(seq)?,
        target,
        token,
        key: text("Enter")?,
        text: None,
        modifiers: Modifiers::empty(),
        phase: KeyPhase::Press,
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn pointer(seq: u64, target: HostHandle) -> Result<SemanticEvent, CallbackRegistryError> {
    Ok(SemanticEvent::Pointer {
        sequence: sequence(seq)?,
        target: Some(target),
        pointer: PointerId::new(2)
            .map_err(|_| CallbackRegistryError::InvalidInput("test pointer"))?,
        phase: PointerPhase::Release,
        button: PointerButton::Primary,
        column: 1,
        row: 1,
        delta_column: 0,
        delta_row: 0,
        modifiers: Modifiers::empty(),
    })
}

#[test]
fn key_and_command_tokens_share_one_owner_callback() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let calls = Rc::new(RefCell::new(Vec::new()));
    let observed = Rc::clone(&calls);
    let callback_token = token(7)?;
    let handle = dispatcher.register_with_token(callback_token, move |event| {
        observed.borrow_mut().push(event.kind());
    })?;

    let key_receipt = dispatcher.dispatch_event(key(1, None, Some(callback_token))?)?;
    assert!(key_receipt.is_dispatched());
    assert_eq!(key_receipt.registration(), Some(handle.registration()));
    assert_eq!(key_receipt.target(), None);
    let command = SemanticEvent::Command {
        sequence: sequence(2)?,
        target: None,
        token: callback_token,
        command: text("button.activate")?,
        outcome: CommandOutcome::Accepted,
    };
    assert!(dispatcher.dispatch_event(command)?.is_dispatched());
    assert_eq!(&*calls.borrow(), &[EventKind::Key, EventKind::Command]);
    Ok(())
}

#[test]
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn pointer_and_focus_target_bindings_route_in_order() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let calls = Rc::new(RefCell::new(Vec::new()));
    let observed = Rc::clone(&calls);
    let target = target(1, 4)?;
    let handle = dispatcher.register_for_target(target, move |event| {
        observed.borrow_mut().push(event.kind());
    })?;
    let callback_token = handle.token();
    let key = key(1, Some(target), Some(callback_token))?;
    let pointer = SemanticEvent::Pointer {
        sequence: sequence(2)?,
        target: Some(target),
        pointer: PointerId::new(2)
            .map_err(|_| CallbackRegistryError::InvalidInput("test pointer"))?,
        phase: PointerPhase::Release,
        button: PointerButton::Primary,
        column: 1,
        row: 1,
        delta_column: 0,
        delta_row: 0,
        modifiers: Modifiers::empty(),
    };
    let focus =
        SemanticEvent::Focus { sequence: sequence(3)?, target: Some(target), focused: true };
    let command = SemanticEvent::Command {
        sequence: sequence(4)?,
        target: Some(target),
        token: callback_token,
        command: text("button.activate")?,
        outcome: CommandOutcome::Accepted,
    };
    let report = dispatcher.dispatch_events([key, pointer, focus, command])?;
    assert_eq!(report.accepted, 4);
    assert_eq!(report.dispatched, 4);
    assert_eq!(
        &*calls.borrow(),
        &[EventKind::Key, EventKind::Pointer, EventKind::Focus, EventKind::Command]
    );
    Ok(())
}

#[test]
fn replacement_invalidates_old_handle_and_removes_old_queue() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let calls = Rc::new(RefCell::new(Vec::new()));
    let old_calls = Rc::clone(&calls);
    let callback_token = token(8)?;
    let old_handle = dispatcher.register_with_token(callback_token, move |_| {
        old_calls.borrow_mut().push(1_u8);
    })?;
    dispatcher.enqueue(key(1, None, Some(callback_token))?)?;
    let new_calls = Rc::clone(&calls);
    let _new_handle = dispatcher.callbacks().replace(callback_token, move |_| {
        new_calls.borrow_mut().push(2_u8);
    })?;
    assert!(!old_handle.is_active());
    assert_eq!(dispatcher.callbacks().pending(), 0);
    assert_eq!(dispatcher.dispatch()?.dispatched, 0);
    assert!(dispatcher.dispatch_event(key(2, None, Some(callback_token))?)?.is_dispatched());
    assert_eq!(&*calls.borrow(), &[2]);
    Ok(())
}

#[test]
fn staged_replacement_keeps_old_callback_until_commit() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let calls = Rc::new(RefCell::new(Vec::new()));
    let old_calls = Rc::clone(&calls);
    let old_token = token(12)?;
    let new_token = token(13)?;
    let old_handle = dispatcher.register_with_token(old_token, move |_| {
        old_calls.borrow_mut().push(1_u8);
    })?;
    let new_calls = Rc::clone(&calls);
    let reservation =
        dispatcher.callbacks().stage_replacement(old_token, new_token, move |_| {
            new_calls.borrow_mut().push(2_u8);
        })?;
    assert!(old_handle.is_active());
    assert!(reservation.is_active());
    assert!(dispatcher.dispatch_event(key(1, None, Some(old_token))?)?.is_dispatched());
    let new_handle = reservation.commit()?;
    assert!(!old_handle.is_active());
    assert!(!reservation.is_active());
    assert!(dispatcher.dispatch_event(key(2, None, Some(new_token))?)?.is_dispatched());
    assert_eq!(&*calls.borrow(), &[1, 2]);
    drop(new_handle);
    Ok(())
}

#[test]
fn in_flight_registration_ownership_blocks_explicit_automatic_and_target_reentry()
-> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(1, 4, 1))?;
    let target = target(1, 14)?;
    let nested = dispatcher.clone();
    let errors = Rc::new(RefCell::new(Vec::new()));
    let observed = Rc::clone(&errors);
    let callback_token = token(1)?;
    let handle = dispatcher.register_binding(
        crate::CallbackBinding::new(crate::ViewId::from_handle(target), callback_token),
        move |_| {
            let explicit = nested.register_with_token(callback_token, |_| {});
            observed.borrow_mut().push(explicit.expect_err("in-flight token must be owned"));
            let automatic = nested.register_callback(|_| {});
            observed
                .borrow_mut()
                .push(automatic.expect_err("callback bound must include in-flight"));
            let target = nested.register_for_target(target, |_| {});
            observed.borrow_mut().push(target.expect_err("target must remain owned in-flight"));
        },
    )?;
    assert!(
        dispatcher.dispatch_event(key(1, Some(target), Some(callback_token))?)?.is_dispatched()
    );
    assert!(handle.is_active());
    assert_eq!(
        &*errors.borrow(),
        &[
            CallbackRegistryError::DuplicateToken(callback_token),
            CallbackRegistryError::CallbackLimitExceeded { maximum: 1 },
            CallbackRegistryError::TargetAlreadyRegistered(target),
        ]
    );
    Ok(())
}

#[test]
fn oversized_batch_is_atomic_without_unbounded_staging() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 2, 2))?;
    let first = token(21)?;
    let second = token(22)?;
    let _first_handle = dispatcher.register_with_token(first, |_| {})?;
    let _second_handle = dispatcher.register_with_token(second, |_| {})?;
    let events =
        [key(1, None, Some(first))?, key(2, None, Some(second))?, key(3, None, Some(first))?];
    assert!(matches!(
        dispatcher.enqueue_events(events),
        Err(CallbackRegistryError::PendingLimitExceeded { maximum: 2 })
    ));
    assert_eq!(dispatcher.callbacks().pending(), 0);
    Ok(())
}

#[test]
fn lazy_iterator_may_read_the_registry_while_events_are_admitted()
-> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 2, 2))?;
    let callback = token(31)?;
    let _handle = dispatcher.register_with_token(callback, |_| {})?;
    let registry = dispatcher.callbacks().clone();
    let mut remaining = 2_u64;
    let observed_pending = Rc::new(RefCell::new(Vec::new()));
    let lazy = std::iter::from_fn({
        let observed_pending = Rc::clone(&observed_pending);
        move || {
            observed_pending.borrow_mut().push(registry.pending());
            if remaining == 0 {
                return None;
            }
            remaining -= 1;
            key(remaining + 1, None, Some(callback)).ok()
        }
    });

    let admitted = dispatcher.enqueue_events(lazy)?;
    assert_eq!(admitted.accepted, 2);
    assert_eq!(*observed_pending.borrow(), [0, 0, 0], "nothing is committed mid-iteration");
    assert_eq!(dispatcher.callbacks().pending(), 2);
    Ok(())
}

#[test]
fn registration_removed_by_the_iterator_fails_the_batch_atomically()
-> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 4, 4))?;
    let callback = token(32)?;
    let _handle = dispatcher.register_with_token(callback, |_| {})?;
    let registry = dispatcher.callbacks().clone();
    let mut step = 0_u64;
    let lazy = std::iter::from_fn(move || {
        step += 1;
        match step {
            1 => key(1, None, Some(callback)).ok(),
            2 => {
                assert!(registry.remove(callback));
                None
            }
            _ => None,
        }
    });

    assert!(matches!(
        dispatcher.enqueue_events(lazy),
        Err(CallbackRegistryError::StaleToken(stale)) if stale == callback
    ));
    assert_eq!(dispatcher.callbacks().pending(), 0);
    Ok(())
}

#[test]
fn staged_callback_closures_obey_callback_bound() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(1, 2, 1))?;
    let old_token = token(23)?;
    let new_token = token(24)?;
    let _handle = dispatcher.register_with_token(old_token, |_| {})?;
    assert!(matches!(
        dispatcher.callbacks().stage_replacement(old_token, new_token, |_| {}),
        Err(CallbackRegistryError::CallbackLimitExceeded { maximum: 1 })
    ));
    assert_eq!(dispatcher.callbacks().len(), 1);
    Ok(())
}

#[test]
fn callback_panic_restores_registration_and_dispatch_guard() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let callback_token = token(25)?;
    let handle = dispatcher.register_with_token(callback_token, |_| {
        std::panic::panic_any("semantic callback panic");
    })?;
    dispatcher.enqueue(key(1, None, Some(callback_token))?)?;
    assert_eq!(dispatcher.dispatch(), Err(CallbackRegistryError::CallbackPanicked));
    assert_eq!(dispatcher.callbacks().pending(), 0);
    assert!(handle.is_active());
    assert!(handle.remove());
    let calls = Rc::new(RefCell::new(0_u8));
    let observed = Rc::clone(&calls);
    let _replacement = dispatcher.register_with_token(callback_token, move |_| {
        *observed.borrow_mut() += 1;
    })?;
    assert!(dispatcher.dispatch_event(key(2, None, Some(callback_token))?)?.is_dispatched());
    assert_eq!(*calls.borrow(), 1);
    Ok(())
}

#[test]
fn in_flight_self_removal_clears_target_replacement_and_queued_work()
-> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let registry = dispatcher.callbacks().clone();
    let target = target(1, 28)?;
    let callback_token = token(28)?;
    let replacement_token = token(29)?;
    let new_calls = Rc::new(RefCell::new(0_u8));
    let observed = Rc::clone(&new_calls);
    let new_handle = Rc::new(RefCell::new(None));
    let retained = Rc::clone(&new_handle);
    let old_handle = dispatcher.register_binding(
        crate::CallbackBinding::new(crate::ViewId::from_handle(target), callback_token),
        move |_| {
            assert!(registry.remove(callback_token));
            let observed = Rc::clone(&observed);
            let registered = registry.register_for_target(target, move |_| {
                *observed.borrow_mut() += 1;
            });
            assert!(registered.is_ok(), "self-removing target can be registered again");
            *retained.borrow_mut() = registered.ok();
        },
    )?;
    let reservation = dispatcher.callbacks().stage_replacement_binding(
        callback_token,
        crate::CallbackBinding::new(crate::ViewId::from_handle(target), replacement_token),
        |_| {},
    )?;
    dispatcher
        .enqueue_events([key(1, Some(target), Some(callback_token))?, pointer(2, target)?])?;

    let report = dispatcher.dispatch()?;
    assert_eq!(report.dispatched, 1);
    assert_eq!(report.stale, 0);
    assert_eq!(report.pending, 0);
    assert!(!old_handle.is_active());
    assert!(!reservation.is_active());
    assert!(new_handle.borrow().is_some());
    assert!(matches!(dispatcher.enqueue(pointer(3, target)?), Ok(DispatchOutcome::Queued { .. })));
    assert_eq!(dispatcher.dispatch()?.dispatched, 1);
    assert_eq!(*new_calls.borrow(), 1);
    Ok(())
}

#[test]
fn in_flight_self_removal_before_panic_keeps_target_state_consistent()
-> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let registry = dispatcher.callbacks().clone();
    let target = target(1, 30)?;
    let callback_token = token(30)?;
    let new_calls = Rc::new(RefCell::new(0_u8));
    let observed = Rc::clone(&new_calls);
    let new_handle = Rc::new(RefCell::new(None));
    let retained = Rc::clone(&new_handle);
    let old_handle = dispatcher.register_binding(
        crate::CallbackBinding::new(crate::ViewId::from_handle(target), callback_token),
        move |_| {
            assert!(registry.remove(callback_token));
            let observed = Rc::clone(&observed);
            let registered = registry.register_for_target(target, move |_| {
                *observed.borrow_mut() += 1;
            });
            assert!(registered.is_ok(), "self-removing target can be registered again");
            *retained.borrow_mut() = registered.ok();
            std::panic::panic_any("self-removing callback panic");
        },
    )?;
    dispatcher
        .enqueue_events([key(1, Some(target), Some(callback_token))?, pointer(2, target)?])?;

    assert_eq!(dispatcher.dispatch(), Err(CallbackRegistryError::CallbackPanicked));
    assert_eq!(dispatcher.callbacks().pending(), 0);
    assert!(!old_handle.is_active());
    assert!(new_handle.borrow().is_some());
    assert_eq!(dispatcher.dispatch()?.dispatched, 0);
    assert!(matches!(dispatcher.enqueue(pointer(3, target)?), Ok(DispatchOutcome::Queued { .. })));
    assert_eq!(dispatcher.dispatch()?.dispatched, 1);
    assert_eq!(*new_calls.borrow(), 1);
    Ok(())
}

#[test]
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn staged_replacement_preserves_same_target_binding() -> Result<(), CallbackRegistryError> {
    let dispatcher = SemanticDispatcher::new();
    let target = target(1, 26)?;
    let calls = Rc::new(RefCell::new(Vec::new()));
    let old_calls = Rc::clone(&calls);
    let old_handle = dispatcher.register_for_target(target, move |_| {
        old_calls.borrow_mut().push(1_u8);
    })?;
    let new_token = token(27)?;
    let new_calls = Rc::clone(&calls);
    let replacement = dispatcher.callbacks().stage_replacement_binding(
        old_handle.token(),
        crate::CallbackBinding::new(crate::ViewId::from_handle(target), new_token),
        move |_| {
            new_calls.borrow_mut().push(2_u8);
        },
    )?;
    let _new_handle = replacement.commit()?;
    let pointer = SemanticEvent::Pointer {
        sequence: sequence(1)?,
        target: Some(target),
        pointer: PointerId::new(3)
            .map_err(|_| CallbackRegistryError::InvalidInput("test pointer"))?,
        phase: PointerPhase::Release,
        button: PointerButton::Primary,
        column: 1,
        row: 1,
        delta_column: 0,
        delta_row: 0,
        modifiers: Modifiers::empty(),
    };
    assert!(dispatcher.dispatch_event(pointer)?.is_dispatched());
    assert_eq!(&*calls.borrow(), &[2]);
    Ok(())
}

#[test]
fn bounded_pending_events_and_reentrant_dispatch_are_rejected() -> Result<(), CallbackRegistryError>
{
    let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 1, 1))?;
    let callback_token = token(9)?;
    let nested = dispatcher.clone();
    let _handle = dispatcher.register_with_token(callback_token, move |_| {
        assert_eq!(nested.dispatch(), Err(CallbackRegistryError::Reentrant));
    })?;
    dispatcher.enqueue(key(1, None, Some(callback_token))?)?;
    assert!(matches!(
        dispatcher.enqueue(key(2, None, Some(callback_token))?),
        Err(CallbackRegistryError::PendingLimitExceeded { maximum: 1 })
    ));
    assert_eq!(dispatcher.dispatch()?.dispatched, 1);
    Ok(())
}

#[test]
fn per_dispatch_bound_cannot_exceed_pending_bound() {
    assert!(matches!(
        CallbackRegistry::with_limits(CallbackLimits::new(2, 1, 2)),
        Err(CallbackRegistryError::InvalidLimit { name: "max_per_dispatch", value: 2, maximum: 1 })
    ));
}

#[test]
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn stale_and_foreign_token_targets_fail_before_callback_invocation()
-> Result<(), CallbackRegistryError> {
    let session =
        SessionId::new(10).map_err(|_| CallbackRegistryError::InvalidInput("test session"))?;
    let dispatcher = SemanticDispatcher::for_session(session);
    let callback_token = token(10)?;
    let _handle = dispatcher.register_with_token(callback_token, |_| {})?;
    let foreign = target(11, 1)?;
    assert!(matches!(
        dispatcher.enqueue(key(1, Some(foreign), Some(callback_token))?),
        Err(CallbackRegistryError::ForeignSession { .. })
    ));
    let stale = token(11)?;
    assert!(matches!(
        dispatcher.enqueue(key(2, None, Some(stale))?),
        Err(CallbackRegistryError::StaleToken(_))
    ));
    Ok(())
}
