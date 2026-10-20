use super::*;
use pyo3::types::{PyBytes, PyDict};
use std::{sync::Mutex, thread};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, EventBatch, EventSequence, HostHandle, KeyPhase,
    Modifiers, NodeGeneration, NodeId, SemanticEvent, SessionId,
};

fn event_batch(events: Vec<SemanticEvent>) -> Vec<u8> {
    EventBatch::new(CURRENT_PROTOCOL_REVISION, events)
        .expect("event batch")
        .encode()
        .expect("encode")
}

fn key(sequence: u64, token: u64) -> SemanticEvent {
    key_with_target(sequence, token, None)
}

fn key_with_target(sequence: u64, token: u64, target: Option<HostHandle>) -> SemanticEvent {
    SemanticEvent::Key {
        sequence: EventSequence::new(sequence).expect("sequence"),
        target,
        token: Some(sytui_protocol::CallbackToken::new(token).expect("token")),
        key: BoundedText::try_from_str("Enter", sytui_protocol::MAX_TEXT_BYTES).expect("key"),
        text: None,
        modifiers: Modifiers::empty(),
        phase: KeyPhase::Press,
    }
}

fn focus(sequence: u64, target: Option<HostHandle>, focused: bool) -> SemanticEvent {
    SemanticEvent::Focus {
        sequence: EventSequence::new(sequence).expect("sequence"),
        target,
        focused,
    }
}

fn target(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

#[test]
fn ordered_dispatch_is_bounded_and_dropped_handles_stop_late_events() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
        let locals = PyDict::new(py);
        py.run(c"calls = []", Some(&locals), None).expect("locals");
        let calls = py.eval(c"calls", Some(&locals), None).expect("calls");
        let callback = py
            .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
            .expect("callback");
        let handle = registry.register(&callback, None).expect("register");
        let bytes = event_batch(vec![key(1, handle.token()), key(2, handle.token())]);
        let report = registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
        assert_eq!(report.accepted, 2);
        assert_eq!(registry.dispatch(None, py).expect("dispatch").dispatched, 1);
        assert_eq!(calls.extract::<Vec<u64>>().expect("calls"), vec![1]);
        assert_eq!(registry.pending().expect("pending"), 1);
        assert!(handle.cancel());
        assert_eq!(registry.pending().expect("pending"), 0);
        assert_eq!(registry.dispatch(None, py).expect("dispatch").dispatched, 0);
    });
}

#[test]
fn retired_target_and_token_are_rejected_by_semantic_callback_dispatch() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let locals = PyDict::new(py);
        py.run(c"calls = []", Some(&locals), None).expect("locals");
        let calls = py.eval(c"calls", Some(&locals), None).expect("calls");
        let old_callback = py
            .eval(c"lambda event: calls.append(('old', event.sequence))", Some(&locals), None)
            .expect("old callback");
        let new_callback = py
            .eval(c"lambda event: calls.append(('new', event.sequence))", Some(&locals), None)
            .expect("new callback");
        let old_target = target(2, 1);
        let new_target = target(3, 1);
        let old_handle =
            registry.register_with_token(7, &old_callback, Some((1, 2, 1))).expect("old callback");
        let queued = event_batch(vec![key_with_target(1, 7, Some(old_target))]);
        assert_eq!(
            registry.enqueue(&PyBytes::new(py, &queued).into_any()).expect("enqueue").accepted,
            1
        );
        assert!(old_handle.cancel());
        assert_eq!(registry.pending().expect("pending"), 0);
        assert_eq!(registry.dispatch(None, py).expect("dispatch").dispatched, 0);
        assert_eq!(
            calls.extract::<Vec<(String, u64)>>().expect("calls"),
            Vec::<(String, u64)>::new()
        );

        let new_handle = registry
            .register_with_token(7, &new_callback, Some((1, 3, 1)))
            .expect("replacement callback");
        let stale = event_batch(vec![key_with_target(2, 7, Some(old_target))]);
        let stale_report = registry
            .dispatch_events(&PyBytes::new(py, &stale).into_any(), None, py)
            .expect("stale dispatch");
        assert_eq!(stale_report.accepted, 0);
        assert_eq!(stale_report.dispatched, 0);
        assert_eq!(stale_report.ignored, 1);

        let fresh = event_batch(vec![key_with_target(3, 7, Some(new_target))]);
        let fresh_report = registry
            .dispatch_events(&PyBytes::new(py, &fresh).into_any(), None, py)
            .expect("fresh dispatch");
        assert_eq!(fresh_report.accepted, 1);
        assert_eq!(fresh_report.dispatched, 1);
        assert_eq!(
            calls.extract::<Vec<(String, u64)>>().expect("calls"),
            vec![(String::from("new"), 3)]
        );
        assert!(new_handle.cancel());
    });
}

#[test]
fn focus_fans_out_to_untargeted_and_matching_target_callbacks() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(8, 8, 8).expect("registry");
        let locals = PyDict::new(py);
        py.run(c"calls = []", Some(&locals), None).expect("calls");
        let calls = py.eval(c"calls", Some(&locals), None).expect("calls value");
        let untargeted = py
            .eval(c"lambda event: calls.append('untargeted')", Some(&locals), None)
            .expect("untargeted callback");
        let first_target = py
            .eval(c"lambda event: calls.append('first-target')", Some(&locals), None)
            .expect("first target callback");
        let second_target = py
            .eval(c"lambda event: calls.append('second-target')", Some(&locals), None)
            .expect("second target callback");
        let focus_target = target(2, 1);
        let untargeted_handle =
            registry.register_with_token(1, &untargeted, None).expect("untargeted");
        let first_handle =
            registry.register_with_token(2, &first_target, Some((1, 2, 1))).expect("first target");
        let second_handle = registry
            .register_with_token(3, &second_target, Some((1, 2, 1)))
            .expect("second target");

        let matching = event_batch(vec![focus(1, Some(focus_target), true)]);
        let report = registry
            .dispatch_events(&PyBytes::new(py, &matching).into_any(), None, py)
            .expect("matching focus");
        assert_eq!(report.accepted, 3);
        assert_eq!(report.dispatched, 3);
        assert_eq!(
            calls.extract::<Vec<String>>().expect("calls"),
            vec!["untargeted", "first-target", "second-target"]
        );

        let other = event_batch(vec![focus(2, Some(target(3, 1)), true)]);
        let report = registry
            .dispatch_events(&PyBytes::new(py, &other).into_any(), None, py)
            .expect("other focus");
        assert_eq!(report.accepted, 1);
        assert_eq!(report.dispatched, 1);
        assert_eq!(
            calls.extract::<Vec<String>>().expect("calls"),
            vec!["untargeted", "first-target", "second-target", "untargeted"]
        );

        let cancelled = event_batch(vec![focus(3, Some(focus_target), true)]);
        assert_eq!(
            registry
                .enqueue(&PyBytes::new(py, &cancelled).into_any())
                .expect("cancelled focus enqueue")
                .accepted,
            3
        );
        assert!(first_handle.cancel());
        let report = registry.dispatch(None, py).expect("cancelled focus dispatch");
        assert_eq!(report.dispatched, 2);
        assert_eq!(
            calls.extract::<Vec<String>>().expect("calls"),
            vec![
                "untargeted",
                "first-target",
                "second-target",
                "untargeted",
                "untargeted",
                "second-target",
            ]
        );
        assert!(untargeted_handle.cancel());
        assert!(second_handle.cancel());
    });
}

#[test]
fn asyncio_wake_dispatches_in_order_on_the_running_loop() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(c"calls = []", Some(&locals), None).expect("calls");
        let callback = py
            .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
            .expect("callback");
        let handle = registry.register(&callback, None).expect("register");
        let bytes = event_batch(vec![key(1, handle.token()), key(2, handle.token())]);
        locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
        py.run(
                c"import asyncio\nasync def main():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    await asyncio.sleep(0)\n    await asyncio.sleep(0)\nasyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("asyncio dispatch");
        let calls = py
            .eval(c"calls", Some(&locals), None)
            .expect("calls value")
            .extract::<Vec<u64>>()
            .expect("calls");
        assert_eq!(calls, vec![1, 2]);
        assert!(registry.disable_asyncio(py).expect("disable"));
    });
}

#[test]
fn asyncio_schedule_requires_a_running_loop() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
        let error = registry.schedule_asyncio(None, py).expect_err("missing loop");
        assert!(error.to_string().contains("no running event loop"));
        assert!(!registry.asyncio_enabled().expect("enabled"));
    });
}

#[test]
fn asyncio_rejects_a_foreign_running_loop() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(
                c"import asyncio\nclass ForeignLoop:\n    def is_running(self): return True\n    def is_closed(self): return False\nasync def main():\n    try:\n        registry.enable_asyncio(ForeignLoop())\n    except Exception as error:\n        return str(error)\n    else:\n        return 'accepted'\nmessage = asyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("foreign loop check");
        let message = locals
            .get_item("message")
            .expect("message lookup")
            .expect("message value")
            .extract::<String>()
            .expect("message");
        assert!(message.contains("not the current running loop"));
        assert!(!registry.asyncio_enabled().expect("enabled"));
    });
}

#[test]
fn asyncio_wake_from_another_thread_uses_the_owner_loop() {
    Python::initialize();
    let worker_slot = Arc::new(Mutex::new(None));
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(
            c"import threading\nready = threading.Event()\ndone = threading.Event()\ncalls = []",
            Some(&locals),
            None,
        )
        .expect("threading setup");
        let callback = py
            .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
            .expect("callback");
        let handle = registry.register(&callback, None).expect("register");
        let bytes = event_batch(vec![key(3, handle.token())]);
        let ready = locals.get_item("ready").expect("ready lookup").expect("ready value").unbind();
        let done = locals.get_item("done").expect("done lookup").expect("done value").unbind();
        let worker_state = Arc::clone(&registry.state);
        let worker_bytes = PyBytes::new(py, &bytes).unbind();
        let worker = thread::spawn(move || {
            Python::attach(|py| {
                let ready_in_time = ready
                    .bind(py)
                    .call_method1("wait", (2.0,))
                    .and_then(|result| result.extract::<bool>())
                    .expect("worker ready wait");
                assert!(ready_in_time, "owner loop did not release the producer within 2 seconds");
                let worker_registry = CallbackRegistry::from_state(worker_state);
                worker_registry
                    .enqueue_object(worker_bytes.bind(py).as_any())
                    .expect("worker enqueue");
                done.bind(py).call_method0("set").expect("worker done");
            });
        });
        *worker_slot.lock().expect("worker slot") = Some(worker);
        locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
        py.run(
            c"import asyncio\nasync def wait_for_producer():\n    while not done.is_set():\n        await asyncio.sleep(0)\nasync def main():\n    registry.enable_asyncio()\n    ready.set()\n    try:\n        await asyncio.wait_for(wait_for_producer(), timeout=2.0)\n    except asyncio.TimeoutError as error:\n        raise AssertionError('callback producer did not finish within 2 seconds') from error\n    await asyncio.sleep(0)\nasyncio.run(main())",
            Some(&locals),
            None,
        )
        .expect("cross-thread dispatch");
        let calls = py
            .eval(c"calls", Some(&locals), None)
            .expect("calls value")
            .extract::<Vec<u64>>()
            .expect("calls");
        assert_eq!(calls, vec![3]);
    });
    worker_slot.lock().expect("worker slot").take().expect("worker").join().expect("worker join");
}

#[test]
fn asyncio_close_from_a_producer_thread_marshals_wake_cancellation() {
    Python::initialize();
    let worker_slot = Arc::new(Mutex::new(None));
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(
            c"import threading\nready = threading.Event()\ndone = threading.Event()\ncalls = []",
            Some(&locals),
            None,
        )
        .expect("threading setup");
        let callback = py
            .eval(c"lambda event: calls.append(done.is_set())", Some(&locals), None)
            .expect("callback");
        let handle = registry.register(&callback, None).expect("register");
        let bytes = event_batch(vec![key(6, handle.token())]);
        let ready = locals.get_item("ready").expect("ready lookup").expect("ready value").unbind();
        let done = locals.get_item("done").expect("done lookup").expect("done value").unbind();
        let worker_registry = registry_object.clone_ref(py);
        let worker = thread::spawn(move || {
            Python::attach(|py| {
                let ready_in_time = ready
                    .bind(py)
                    .call_method1("wait", (2.0,))
                    .and_then(|result| result.extract::<bool>())
                    .expect("worker ready wait");
                assert!(ready_in_time, "owner loop did not release the producer within 2 seconds");
                worker_registry.bind(py).call_method0("close").expect("worker close");
                done.bind(py).call_method0("set").expect("worker done");
            });
        });
        *worker_slot.lock().expect("worker slot") = Some(worker);
        locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
        py.run(
            c"import asyncio\nasync def wait_for_producer():\n    while not done.is_set():\n        await asyncio.sleep(0)\nasync def main():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    ready.set()\n    try:\n        await asyncio.wait_for(wait_for_producer(), timeout=2.0)\n    except asyncio.TimeoutError as error:\n        raise AssertionError('callback close producer did not finish within 2 seconds') from error\n    await asyncio.sleep(0)\nasyncio.run(main())",
            Some(&locals),
            None,
        )
        .expect("producer close");
        let calls = py
            .eval(c"calls", Some(&locals), None)
            .expect("calls value")
            .extract::<Vec<bool>>()
            .expect("calls");
        assert!(
            matches!(calls.as_slice(), [] | [false]),
            "callback ran after producer-side close: {calls:?}"
        );
        assert!(registry.closed().expect("closed"));
    });
    worker_slot.lock().expect("worker slot").take().expect("worker").join().expect("worker join");
}

#[test]
fn asyncio_disable_cancels_a_queued_wake_but_sync_drain_still_works() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(c"calls = []", Some(&locals), None).expect("calls");
        let callback = py
            .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
            .expect("callback");
        let handle = registry.register(&callback, None).expect("register");
        let bytes = event_batch(vec![key(4, handle.token())]);
        locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
        py.run(
                c"import asyncio\nasync def main():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    registry.disable_asyncio()\n    await asyncio.sleep(0)\nasyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("cancel wake");
        let calls = py
            .eval(c"calls", Some(&locals), None)
            .expect("calls value")
            .extract::<Vec<u64>>()
            .expect("calls");
        assert!(calls.is_empty());
        assert_eq!(registry.dispatch(None, py).expect("sync drain").dispatched, 1);
        let calls = py
            .eval(c"calls", Some(&locals), None)
            .expect("calls value")
            .extract::<Vec<u64>>()
            .expect("calls");
        assert_eq!(calls, vec![4]);
    });
}

#[test]
fn asyncio_loop_close_discards_the_wake_without_a_late_callback() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(c"calls = []", Some(&locals), None).expect("calls");
        let callback = py
            .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
            .expect("callback");
        let handle = registry.register(&callback, None).expect("register");
        let bytes = event_batch(vec![key(5, handle.token())]);
        locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
        py.run(
                c"import asyncio\nloop = asyncio.new_event_loop()\nasyncio.set_event_loop(loop)\nasync def arm():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    loop.stop()\nloop.create_task(arm())\nloop.run_forever()\nloop.close()",
                Some(&locals),
                None,
            )
            .expect("loop close");
        let calls = py
            .eval(c"calls", Some(&locals), None)
            .expect("calls value")
            .extract::<Vec<u64>>()
            .expect("calls");
        assert!(calls.is_empty());
        assert!(registry.disable_asyncio(py).expect("disable"));
        registry.close(py);
        assert_eq!(registry.pending().expect("closed pending"), 0);
    });
}

#[test]
fn callback_exceptions_are_isolated_and_close_releases_entries() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let failing = py
            .eval(c"lambda event: (_ for _ in ()).throw(ValueError('boom'))", None, None)
            .expect("callback");
        let handle = registry.register(&failing, None).expect("register");
        let bytes = event_batch(vec![key(1, handle.token())]);
        registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
        let report = registry.dispatch(None, py).expect("dispatch");
        assert_eq!(report.errors, 1);
        assert!(registry.last_error().expect("error").is_some());
        registry.close(py);
        assert!(handle.disposed());
        assert_eq!(registry.size().expect("size"), 0);
        assert_eq!(registry.pending().expect("pending"), 0);
    });
}

#[test]
fn callback_finalizers_reenter_after_registry_unlock_and_duplicate_tokens_fail() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(c"events = []\nclass Finalizer:\n    def __call__(self, event):\n        pass\n    def __del__(self):\n        events.append(registry.unregister(token))", Some(&locals), None)
                .expect("finalizer class");
        let callback = py.eval(c"Finalizer()", Some(&locals), None).expect("callback");
        let handle =
            registry.register_with_token(9, &callback, None).expect("explicit registration");
        assert!(registry.register_with_token(9, &callback, None).is_err());
        locals.set_item("token", handle.token()).expect("token local");
        drop(callback);
        assert!(registry.unregister(handle.token()));

        let callback = py.eval(c"Finalizer()", Some(&locals), None).expect("callback");
        let handle =
            registry.register_with_token(10, &callback, None).expect("second registration");
        locals.set_item("token", handle.token()).expect("token local");
        drop(callback);
        registry.close(py);

        let events = locals
            .get_item("events")
            .expect("events lookup")
            .expect("events value")
            .extract::<Vec<bool>>()
            .expect("events");
        assert_eq!(events, vec![false, false]);
    });
}

#[test]
fn stale_handle_cannot_remove_a_re_registered_token() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let locals = PyDict::new(py);
        py.run(c"calls = []", Some(&locals), None).expect("calls");
        let old_callback = py
            .eval(c"lambda event: calls.append('old')", Some(&locals), None)
            .expect("old callback");
        let old = registry.register_with_token(9, &old_callback, None).expect("old registration");
        assert!(registry.unregister(old.token()));

        let new_callback = py
            .eval(c"lambda event: calls.append('new')", Some(&locals), None)
            .expect("new callback");
        let new = registry.register_with_token(9, &new_callback, None).expect("new registration");
        assert!(old.is_disposed());
        assert!(!new.is_disposed());
        assert!(!old.dispose());
        drop(old);
        assert_eq!(registry.size().expect("size"), 1);

        let bytes = event_batch(vec![key(1, new.token())]);
        registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
        registry.dispatch(None, py).expect("dispatch");
        let calls = py
            .eval(c"calls", Some(&locals), None)
            .expect("calls value")
            .extract::<Vec<String>>()
            .expect("calls");
        assert_eq!(calls, vec!["new"]);
    });
}

#[test]
fn staged_replacement_keeps_exact_capacity_and_supports_rollback() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(1, 4, 4).expect("registry");
        let locals = PyDict::new(py);
        py.run(c"calls = []", Some(&locals), None).expect("calls");
        let old_callback = py
            .eval(c"lambda event: calls.append('old')", Some(&locals), None)
            .expect("old callback");
        let old = registry.register_with_token(1, &old_callback, None).expect("old");
        let new_callback = py
            .eval(c"lambda event: calls.append('new')", Some(&locals), None)
            .expect("new callback");
        let reservation =
            registry.stage_replacement_inner(1, 2, &new_callback, None).expect("stage replacement");
        assert_eq!(registry.size().expect("size"), 1);
        assert!(!old.is_disposed());
        assert!(reservation.dispose_inner());
        assert!(!old.is_disposed());
        assert_eq!(registry.size().expect("size after rollback"), 1);

        let reservation = registry
            .stage_replacement_inner(1, 2, &new_callback, None)
            .expect("stage replacement retry");
        let new = reservation.commit_inner().expect("commit replacement");
        assert_eq!(registry.size().expect("size after commit"), 1);
        assert!(old.is_disposed());
        assert!(!old.dispose());
        assert!(!new.is_disposed());
        let bytes = event_batch(vec![key(1, old.token()), key(2, new.token())]);
        registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
        registry.dispatch(None, py).expect("dispatch");
        let calls = locals
            .get_item("calls")
            .expect("calls lookup")
            .expect("calls value")
            .extract::<Vec<String>>()
            .expect("calls");
        assert_eq!(calls, vec!["new"]);
    });
}

#[test]
fn nested_dispatch_is_rejected_without_resetting_the_outer_budget() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
        let registry_object =
            Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                .expect("registry object");
        let locals = PyDict::new(py);
        locals.set_item("registry", &registry_object).expect("registry local");
        py.run(c"calls = []\ndef callback(event):\n    try:\n        registry.dispatch()\n    except Exception as error:\n        calls.append(type(error).__name__)", Some(&locals), None)
                .expect("nested callback");
        let callback = py.eval(c"callback", Some(&locals), None).expect("callback");
        let handle = registry.register(&callback, None).expect("register");
        let bytes = event_batch(vec![key(1, handle.token()), key(2, handle.token())]);
        registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
        let report = registry.dispatch(None, py).expect("dispatch");
        assert_eq!(report.dispatched, 1);
        assert_eq!(registry.pending().expect("pending"), 1);
        let calls = locals
            .get_item("calls")
            .expect("calls lookup")
            .expect("calls value")
            .extract::<Vec<String>>()
            .expect("calls");
        assert_eq!(calls, vec!["SytuiError"]);
    });
}

#[test]
fn coroutine_callbacks_are_rejected_or_closed_without_asyncio() {
    Python::initialize();
    Python::attach(|py| {
        let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
        let locals = PyDict::new(py);
        py.run(c"async def async_function(event):\n    return None\nclass AsyncCallable:\n    async def __call__(self, event):\n        return None\nclosed = []\nclass Awaitable:\n    def __await__(self):\n        yield None\n    def close(self):\n        closed.append(True)\nclass ReturnsAwaitable:\n    def __call__(self, event):\n        return Awaitable()", Some(&locals), None)
                .expect("async definitions");
        let async_function =
            py.eval(c"async_function", Some(&locals), None).expect("async function");
        assert!(registry.register(&async_function, None).is_err());

        let callback = py.eval(c"AsyncCallable()", Some(&locals), None).expect("async callable");
        let handle = registry.register(&callback, None).expect("async callable registration");
        let bytes = event_batch(vec![key(1, handle.token())]);
        registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
        let report = registry.dispatch(None, py).expect("dispatch");
        assert_eq!(report.errors, 1);

        let callback =
            py.eval(c"ReturnsAwaitable()", Some(&locals), None).expect("awaitable callback");
        let handle = registry.register(&callback, None).expect("awaitable registration");
        let bytes = event_batch(vec![key(2, handle.token())]);
        registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
        let report = registry.dispatch(None, py).expect("dispatch");
        assert_eq!(report.errors, 1);
        let closed = py
            .eval(c"closed", Some(&locals), None)
            .expect("closed value")
            .extract::<Vec<bool>>()
            .expect("closed");
        assert_eq!(closed, vec![true]);
    });
}

#[test]
fn session_and_registry_callback_cycles_are_collectable() {
    Python::initialize();
    Python::attach(|py| {
        let session =
            Py::new(py, crate::Session::create(80, 24).expect("session")).expect("session object");
        let locals = PyDict::new(py);
        locals.set_item("session", &session).expect("session local");
        py.run(c"import gc, weakref\ndef make_callback(owner):\n    def callback(event):\n        return owner\n    return callback\ncallback = make_callback(session)\ncallback_ref = weakref.ref(callback)\nhandle = session.register_callback(callback)\ndel callback", Some(&locals), None)
                .expect("session cycle");
        drop(session);
        py.run(c"del session\ndel handle\ngc.collect()\nsession_callback_collected = callback_ref() is None", Some(&locals), None)
                .expect("collect session cycle");
        assert!(
            locals
                .get_item("session_callback_collected")
                .expect("session cycle result")
                .expect("session cycle value")
                .extract::<bool>()
                .expect("session cycle bool")
        );

        let registry = Py::new(py, CallbackRegistry::new(4, 4, 4).expect("registry"))
            .expect("registry object");
        locals.set_item("registry", &registry).expect("registry local");
        py.run(c"callback = make_callback(registry)\ncallback_ref = weakref.ref(callback)\nhandle = registry.register(callback)\ndel callback", Some(&locals), None)
                .expect("registry cycle");
        drop(registry);
        py.run(c"del registry\ndel handle\ngc.collect()\nregistry_callback_collected = callback_ref() is None", Some(&locals), None)
                .expect("collect registry cycle");
        assert!(
            locals
                .get_item("registry_callback_collected")
                .expect("registry cycle result")
                .expect("registry cycle value")
                .extract::<bool>()
                .expect("registry cycle bool")
        );
    });
}
