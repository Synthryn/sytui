import unittest

from sytui_reconciler import (
    Element,
    Handle,
    Reconciler,
    ReconcilerError,
    State,
    component,
    key_event_batch,
    small_scene,
    text,
    view,
)
from sytui_reconciler.wire import (
    NATIVE_WIRE_EVENT_MAGIC,
    NATIVE_WIRE_MUTATION_MAGIC,
    NATIVE_WIRE_MUTATION_TAGS,
)

try:
    import sytui as _native
except ImportError:
    _native = None


class _CallbackHandle:
    def __init__(self, token):
        self.token = token
        self.cancelled = False

    def cancel(self):
        self.cancelled = True


class _Callbacks:
    def __init__(self):
        self.registered = []

    def register_with_token(self, token, callback, target):
        handle = _CallbackHandle(token)
        self.registered.append((token, callback, target, handle))
        return handle


class _Session:
    def __init__(self):
        self.callbacks = _Callbacks()
        self.batches = []

    def session_id(self):
        return 7

    def submit(self, batch):
        self.batches.append(batch)

    def close(self):
        return None


class ReconcilerTests(unittest.TestCase):
    def test_keyed_updates_reuse_handles_and_submit_coarse_batches(self):
        session = _Session()
        reconciler = Reconciler(session)
        first = reconciler.reconcile(view(text("A", key="a"), text("B", key="b")))
        second = reconciler.reconcile(view(text("B", key="b"), text("A2", key="a")))

        self.assertEqual(len(session.batches), 2)
        self.assertEqual(first.handles["root/key:a"].node, 2)
        self.assertEqual(second.handles["root/key:b"].node, 3)
        self.assertEqual(second.handles["root/key:a"].node, 2)
        self.assertEqual([operation["kind"] for operation in second.operations], ["set-text", "insert-before", "commit"])
        self.assertEqual(second.batch[0:4], NATIVE_WIRE_MUTATION_MAGIC)

    def test_keyed_kind_replacement_deletes_the_old_native_handle(self):
        reconciler = Reconciler(session_id=7)
        first = reconciler.reconcile(view(text("A", key="item")))
        second = reconciler.reconcile(view(view(text("B"), key="item")))

        self.assertNotEqual(first.handles["root/key:item"], second.handles["root/key:item"])
        self.assertEqual(second.operations[0], {"kind": "delete", "handle": first.handles["root/key:item"]})

    def test_component_state_and_callback_drive_the_same_fixture(self):
        session = _Session()
        state = State("ready")

        @component
        def Status(props):
            return text(props["value"], className="fg-text bg-canvas")

        reconciler = Reconciler(session)
        first = reconciler.render(Status, {"value": state.value})
        reconciler.bind_callback("root", lambda event: None)
        state.set("updated")
        second = reconciler.render(Status, {"value": state.value})

        self.assertEqual(first.handles["root"].node, second.handles["root"].node)
        self.assertEqual(second.operations[-1]["kind"], "commit")
        self.assertEqual(session.callbacks.registered[0][0], 1)

    def test_fixture_keyboard_event_and_forced_cell_are_bounded_wire_values(self):
        reconciler = Reconciler(session_id=7)
        result = reconciler.reconcile(small_scene(forced=True))
        target = result.handles["root/key:paint"]
        event = key_event_batch(7, target, 1)

        self.assertEqual(event[:4], NATIVE_WIRE_EVENT_MAGIC)
        self.assertEqual(event[8:10], b"\x01\x00")
        self.assertIn(bytes((NATIVE_WIRE_MUTATION_TAGS["setCustomPaint"],)), result.batch)

    def test_invalid_custom_paint_fails_closed_without_submitting(self):
        session = _Session()
        reconciler = Reconciler(session)
        with self.assertRaises(ReconcilerError):
            reconciler.reconcile(Element("custom-paint", {"customPaint": {}}))
        self.assertEqual(session.batches, [])

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_session_accepts_fixture_and_dispatches_keyboard(self):
        session = _native.create_session(80, 24)
        calls = []
        reconciler = Reconciler(session)
        reconciler.bind_callback("root", calls.append)
        result = reconciler.reconcile(small_scene(forced=True))
        token = next(operation["token"] for operation in result.operations if operation["kind"] == "callback-token")
        session.callbacks.dispatch_events(key_event_batch(result.handles["root"].session, result.handles["root"], token))

        self.assertEqual(len(session.drain_events()), 1)
        output = session.drain_output()
        self.assertIn(b"P", output)
        self.assertIn(b"Y", output)
        self.assertEqual(len(calls), 1)
        session.close()


if __name__ == "__main__":
    unittest.main()
