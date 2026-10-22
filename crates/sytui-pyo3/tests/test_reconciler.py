import re
import unittest

from sytui_reconciler import (
    Element,
    Handle,
    Reconciler,
    ReconcilerError,
    State,
    command_event_batch,
    component,
    create_component_reconciler,
    focus_event_batch,
    input,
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
    def __init__(self, token, registry):
        self.token = token
        self.registry = registry
        self.cancelled = False

    def cancel(self):
        self.cancelled = True
        self.registry.registered[:] = [entry for entry in self.registry.registered if entry[3] is not self]


class _Callbacks:
    def __init__(self):
        self.registered = []
        self.handles = []
        self.attempts = 0
        self.fail_on_attempt = None

    def register_with_token(self, token, callback, target):
        self.attempts += 1
        if self.attempts == self.fail_on_attempt:
            raise RuntimeError("callback registration failed on attempt %d" % self.attempts)
        handle = _CallbackHandle(token, self)
        self.registered.append((token, callback, target, handle))
        self.handles.append(handle)
        return handle


class _Session:
    def __init__(self, fail_submit=False, callbacks=None):
        self.callbacks = _Callbacks() if callbacks is None else callbacks
        self.batches = []
        self.fail_submit = fail_submit

    def session_id(self):
        return 7

    def submit(self, batch):
        if self.fail_submit:
            raise RuntimeError("submit failed")
        self.batches.append(batch)

    def close(self):
        return None


class ReconcilerTests(unittest.TestCase):
    def test_explicit_zero_session_id_is_rejected_by_constructor_and_factory(self):
        for session in (None, _Session()):
            for create in (Reconciler, create_component_reconciler):
                with self.subTest(session=session is not None, create=create.__name__):
                    with self.assertRaisesRegex(ReconcilerError, "session id must be a non-zero uint64"):
                        create(session=session, session_id=0)

    def test_omitted_and_positive_session_ids_keep_their_existing_behavior(self):
        cases = (
            (Reconciler(), 1),
            (Reconciler(_Session()), 7),
            (Reconciler(session_id=9), 9),
            (Reconciler(_Session(), session_id=9), 9),
        )
        for reconciler, expected in cases:
            with self.subTest(expected=expected):
                self.assertEqual(reconciler.reconcile(text("A")).handles["root"].session, expected)

    def test_keyed_updates_reuse_handles_and_submit_coarse_batches(self):
        session = _Session()
        reconciler = Reconciler(session)
        first = reconciler.reconcile(view(text("A", key="a"), text("B", key="b")))
        second = reconciler.reconcile(view(text("B", key="b"), text("A2", key="a")))

        self.assertEqual(len(session.batches), 2)
        self.assertEqual(first.handles["root/key:a"].node, 2)
        self.assertEqual(second.handles["root/key:b"].node, 3)
        self.assertEqual(second.handles["root/key:a"].node, 2)
        self.assertEqual([operation["kind"] for operation in second.operations], ["set-text", "append", "commit"])
        self.assertEqual(second.batch[0:4], NATIVE_WIRE_MUTATION_MAGIC)

    def test_input_helper_matches_direct_element_and_uses_input_lowering(self):
        element = input("Search", key="query", placeholder="Search")
        direct = Element("input", {"value": "Search", "placeholder": "Search"}, (), "query")
        self.assertEqual(element, direct)
        self.assertEqual(input(42).props["value"], "42")

        result = Reconciler(session_id=7).reconcile(view(element))
        direct_result = Reconciler(session_id=7).reconcile(view(direct))
        self.assertEqual(result.operations, direct_result.operations)

        handle = result.handles["root/key:query"]
        self.assertIn(
            {
                "kind": "create-text",
                "handle": handle,
                "parent": result.handles["root"],
                "text": "Search",
            },
            result.operations,
        )
        self.assertTrue(
            any(
                operation["kind"] == "set-property" and operation["name"] == "placeholder"
                for operation in result.operations
            )
        )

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

    def test_new_nodes_are_attached_once_by_create_operations(self):
        result = Reconciler(session_id=7).reconcile(view(text("A", key="a")))

        self.assertEqual([operation["kind"] for operation in result.operations], ["create-root", "create-text", "commit"])

    def test_middle_insertion_keeps_native_order(self):
        session = _Session()
        reconciler = Reconciler(session)
        reconciler.reconcile(view(text("A", key="a"), text("C", key="c")))
        result = reconciler.reconcile(view(text("A", key="a"), text("B", key="b"), text("C", key="c")))

        self.assertEqual([operation["kind"] for operation in result.operations], ["create-text", "append", "commit"])

    def test_scalar_properties_and_structured_styles_emit_native_mutations(self):
        result = Reconciler(session_id=7).reconcile(
            view(
                enabled=True,
                count=2,
                style={
                    "layout": {"direction": "row", "gap": 2, "width": {"kind": "cells", "value": 10}},
                    "paint": {"emphasis": ["bold", "underline"], "foreground": "accent"},
                    "interaction": {"focusable": True},
                    "glyphProfile": "ascii",
                },
            )
        )

        self.assertEqual(
            [operation["kind"] for operation in result.operations],
            ["create-root", "set-property", "set-property", "set-style", "set-style", "set-style", "set-style", "set-style", "set-style", "set-style", "commit"],
        )
        self.assertEqual(
            [(operation["kind"], operation["name"], operation["value"]) for operation in result.operations[1:-1]],
            [
                ("set-property", "count", {"kind": "integer", "value": 2}),
                ("set-property", "enabled", {"kind": "bool", "value": True}),
                ("set-style", "direction", {"kind": "text", "value": "row"}),
                ("set-style", "emphasis", {"kind": "text", "value": "bold underline"}),
                ("set-style", "focusable", {"kind": "bool", "value": True}),
                ("set-style", "foreground", {"kind": "text", "value": "accent"}),
                ("set-style", "gap", {"kind": "integer", "value": 2}),
                ("set-style", "glyphProfile", {"kind": "text", "value": "ascii"}),
                ("set-style", "width", {"kind": "text", "value": "cells:10"}),
            ],
        )
        self.assertIn(bytes((NATIVE_WIRE_MUTATION_TAGS["setProperty"],)), result.batch)
        self.assertIn(bytes((NATIVE_WIRE_MUTATION_TAGS["setStyle"],)), result.batch)

    def test_semantics_and_keyboard_bindings_emit_rust_owned_properties(self):
        result = Reconciler(session_id=7).reconcile(
            text(
                "ready",
                style={"interaction": {"focusable": True}},
                bindings=[
                    {
                        "actionId": "1",
                        "commandId": "shell.activate",
                        "keyboardRoutes": [{"keys": ["Enter"]}],
                    }
                ],
                semantics={"role": "button", "name": "ready", "value": "ready"},
            )
        )

        properties = {
            operation["name"]: operation["value"]["value"]
            for operation in result.operations
            if operation["kind"] == "set-property"
        }
        self.assertEqual(
            properties,
            {
                "actionId": "1",
                "commandId": "shell.activate",
                "inputKey": "Enter",
                "inputRoute": "keyboard",
                "semanticName": "ready",
                "semanticRole": "button",
                "semanticValue": "ready",
            },
        )

    def test_scalar_and_style_changes_emit_set_and_remove_deltas(self):
        reconciler = Reconciler(session_id=7)
        first = reconciler.reconcile(
            view(
                enabled=True,
                count=2,
                style={"layout": {"direction": "row", "gap": 2}, "paint": {"foreground": "accent"}},
            )
        )
        second = reconciler.reconcile(
            view(enabled=False, style={"layout": {"direction": "column"}})
        )

        self.assertEqual(second.handles["root"], first.handles["root"])
        self.assertEqual(
            [(operation["kind"], operation["name"]) for operation in second.operations[:-1]],
            [
                ("remove-property", "count"),
                ("set-property", "enabled"),
                ("remove-style", "foreground"),
                ("remove-style", "gap"),
                ("set-style", "direction"),
            ],
        )

    def test_malformed_or_unknown_properties_and_styles_fail_closed(self):
        cases = (
            (view(value=[]), "property value"),
            (view(style={"layout": {"unknown": 1}}), "style.layout key unknown"),
            (view(style={"layout": {"width": {"kind": "pixels", "value": 1}}}), "kind is unknown"),
            (view(style={"layout": {"direction": "diagonal"}}), "must be one of"),
            (view(style={"interaction": {"pointerEvents": "capture"}}), "must be one of"),
            (view(style={"paint": {"gradient": {}}}), "style.paint key gradient is unknown"),
            (view(style={"paint": {"truncate": "yes"}}), "truncate must be boolean"),
        )
        for element, message in cases:
            with self.subTest(message=message), self.assertRaisesRegex(ReconcilerError, message):
                Reconciler(session_id=7).reconcile(element)

    def test_callback_registration_is_rolled_back_when_submit_fails(self):
        session = _Session(fail_submit=True)
        reconciler = Reconciler(session)
        reconciler.bind_callback("root", lambda event: None)
        with self.assertRaisesRegex(RuntimeError, "submit failed"):
            reconciler.reconcile(small_scene())
        self.assertEqual(session.callbacks.registered, [])
        self.assertEqual(len(session.callbacks.handles), 1)
        self.assertTrue(session.callbacks.handles[0].cancelled)

        session.fail_submit = False
        result = reconciler.reconcile(small_scene())
        self.assertEqual(result.handles["root"].node, 1)
        self.assertEqual(len(session.callbacks.registered), 1)

    def test_retired_callback_finalizer_cannot_overwrite_nested_reconcile(self):
        state = {}
        reconciler = Reconciler()

        class OldCallback:
            def __call__(self, event):
                return None

            def __del__(self):
                if state.get("armed"):
                    state["armed"] = False
                    state["nested"] = reconciler.reconcile(text("nested"))

        old_callback = OldCallback()
        reconciler.bind_callback("root", old_callback)
        first = reconciler.reconcile(text("initial"))
        del old_callback
        reconciler.bind_callback("root", lambda event: None)

        state["armed"] = True
        outer = reconciler.reconcile(view(text("outer")))
        nested = state["nested"]
        following = reconciler.reconcile(text("nested"))

        self.assertEqual([op["token"] for op in first.operations if op["kind"] == "callback-token"], [1])
        self.assertEqual([op["token"] for op in outer.operations if op["kind"] == "callback-token"], [2])
        self.assertEqual([op["token"] for op in nested.operations if op["kind"] == "callback-token"], [3])
        self.assertFalse(any(op["kind"] == "callback-token" for op in following.operations))

    def test_removed_callback_finalizer_cannot_overwrite_nested_reconcile(self):
        state = {}
        reconciler = Reconciler()

        class OldCallback:
            def __call__(self, event):
                return None

            def __del__(self):
                if state.get("armed"):
                    state["armed"] = False
                    state["nested"] = reconciler.reconcile(view(text("nested", key="item")))

        old_callback = OldCallback()
        reconciler.bind_callback("root/key:item", old_callback)
        reconciler.reconcile(view(text("initial", key="item")))
        del old_callback
        reconciler.bind_callback("root/key:item", lambda event: None)

        state["armed"] = True
        reconciler.reconcile(view())
        nested = state["nested"]
        following = reconciler.reconcile(view(text("nested", key="item")))

        self.assertEqual([op["token"] for op in nested.operations if op["kind"] == "callback-token"], [2])
        self.assertFalse(any(op["kind"] == "callback-token" for op in following.operations))

    def test_unbind_callback_finalizer_cannot_overwrite_nested_reconcile(self):
        state = {}
        reconciler = Reconciler()
        replacement = lambda event: None

        class OldCallback:
            def __call__(self, event):
                return None

            def __del__(self):
                if state.get("armed"):
                    state["armed"] = False
                    reconciler.bind_callback("root", replacement)
                    state["nested"] = reconciler.reconcile(text("initial"))

        old_callback = OldCallback()
        reconciler.bind_callback("root", old_callback)
        reconciler.reconcile(text("initial"))
        del old_callback

        state["armed"] = True
        self.assertFalse(reconciler.unbind_callback("root"))
        nested = state["nested"]
        following = reconciler.reconcile(text("initial"))

        self.assertEqual([op["token"] for op in nested.operations if op["kind"] == "callback-token"], [2])
        self.assertFalse(any(op["kind"] == "callback-token" for op in following.operations))

    def test_callback_registration_rolls_back_when_second_registration_fails(self):
        session = _Session()
        session.callbacks.fail_on_attempt = 2
        reconciler = Reconciler(session)
        reconciler.bind_callback("root", lambda event: None)
        reconciler.bind_callback("root/key:item", lambda event: None)

        with self.assertRaisesRegex(RuntimeError, "attempt 2"):
            reconciler.reconcile(view(text("A", key="item")))

        self.assertEqual(session.batches, [])
        self.assertEqual(session.callbacks.registered, [])
        self.assertEqual(len(session.callbacks.handles), 1)
        self.assertTrue(session.callbacks.handles[0].cancelled)
        self.assertEqual(reconciler._records, {})
        self.assertEqual(reconciler._callback_tokens, {})
        self.assertEqual(reconciler._callback_handles, {})
        self.assertEqual(reconciler._next_node, 1)
        self.assertEqual(reconciler._next_generation, 1)
        self.assertEqual(reconciler._next_transaction, 1)
        self.assertEqual(reconciler._next_callback, 1)

        session.callbacks.fail_on_attempt = None
        result = reconciler.reconcile(view(text("A", key="item")))
        self.assertEqual(
            [operation["token"] for operation in result.operations if operation["kind"] == "callback-token"],
            [1, 2],
        )
        self.assertEqual(len(session.batches), 1)

        old_handles = dict(reconciler._callback_handles)
        old_tokens = dict(reconciler._callback_tokens)
        old_records = dict(reconciler._records)
        reconciler.bind_callback("root", lambda event: None)
        reconciler.bind_callback("root/key:item", lambda event: None)
        session.callbacks.fail_on_attempt = session.callbacks.attempts + 2
        with self.assertRaisesRegex(RuntimeError, "attempt 6"):
            reconciler.reconcile(view(text("B", key="item")))
        self.assertEqual(len(session.batches), 1)
        self.assertEqual(reconciler._callback_handles, old_handles)
        self.assertEqual(reconciler._callback_tokens, old_tokens)
        self.assertEqual(reconciler._records, old_records)
        self.assertTrue(all(not handle.cancelled for handle in old_handles.values()))

    def test_callback_retargets_replaced_generations_and_cancels_removed_nodes(self):
        session = _Session()
        reconciler = Reconciler(session)
        reconciler.bind_callback("root/key:item", lambda event: None)
        first = reconciler.reconcile(view(text("A", key="item")))
        old_handle = session.callbacks.registered[-1][3]
        second = reconciler.reconcile(view(view(text("B"), key="item")))
        new_handle = session.callbacks.registered[-1][3]

        self.assertTrue(old_handle.cancelled)
        self.assertNotEqual(first.handles["root/key:item"], second.handles["root/key:item"])
        self.assertEqual(session.callbacks.registered[-1][2], (7, 3, 3))
        reconciler.reconcile(view())
        self.assertTrue(new_handle.cancelled)

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_registry_replaces_at_exact_capacity_transactionally(self):
        registry = _native.CallbackRegistry(1, 4, 4)
        session = _Session(callbacks=registry)
        reconciler = Reconciler(session)
        old_callback = lambda event: None
        new_callback = lambda event: None
        reconciler.bind_callback("root", old_callback)
        first = reconciler.reconcile(text("old"))
        old_handle = reconciler._callback_handles["root"]
        self.assertEqual(registry.size, 1)

        reconciler.bind_callback("root", new_callback)
        session.fail_submit = True
        with self.assertRaisesRegex(RuntimeError, "submit failed"):
            reconciler.reconcile(view(text("new")))
        self.assertEqual(registry.size, 1)
        self.assertFalse(old_handle.disposed)
        self.assertEqual(reconciler._callback_tokens["root"], 1)

        session.fail_submit = False
        second = reconciler.reconcile(view(text("new")))
        new_handle = reconciler._callback_handles["root"]
        self.assertEqual(registry.size, 1)
        self.assertTrue(old_handle.disposed)
        self.assertFalse(new_handle.disposed)
        self.assertNotEqual(first.handles["root"], second.handles["root"])
        self.assertEqual(reconciler._callback_tokens["root"], 2)

    def test_oversized_aggregate_text_rolls_back_allocation(self):
        session = _Session()
        reconciler = Reconciler(session)
        reconciler.bind_callback("root", lambda event: None)
        oversized = view(text("a" * 65536, key="a"), text("b", key="b"))
        with self.assertRaisesRegex(ReconcilerError, "aggregate"):
            reconciler.reconcile(oversized)
        self.assertEqual(session.batches, [])
        self.assertEqual(session.callbacks.registered, [])
        result = reconciler.reconcile(view(text("ok", key="ok")))
        self.assertEqual(result.handles["root/key:ok"].node, 2)

    def test_custom_paint_is_deeply_snapshotted(self):
        paint = {
            "id": "python.forced-cell",
            "revision": {"major": 0, "minor": 1},
            "payload": {"kind": "text", "text": "PY"},
            "bounds": {"x": 0, "y": 0, "width": 2, "height": 1},
            "clip": None,
            "damage": {"x": 0, "y": 0, "width": 2, "height": 1},
            "semantics": {"role": "text", "label": "forced", "value": None, "description": None},
            "fallback": {"kind": "cell", "cell": {"kind": "text", "text": "PY", "foreground": {"red": 255, "green": 255, "blue": 255, "alpha": 255}, "background": {"red": 0, "green": 0, "blue": 0, "alpha": 255}}},
        }
        element = Element("custom-paint", {"customPaint": paint})
        paint["payload"]["text"] = "MUTATED"
        reconciler = Reconciler(session_id=7)
        first = reconciler.reconcile(element)
        second = reconciler.reconcile(element)

        self.assertEqual(first.operations[1]["value"]["payload"]["text"], "PY")
        self.assertEqual([operation["kind"] for operation in second.operations], ["commit"])

    def test_fixture_keyboard_event_and_forced_cell_are_bounded_wire_values(self):
        reconciler = Reconciler(session_id=7)
        result = reconciler.reconcile(small_scene(forced=True))
        target = result.handles["root/key:paint"]
        event = key_event_batch(7, target, 1)

        self.assertEqual(event[:4], NATIVE_WIRE_EVENT_MAGIC)
        self.assertEqual(event[8:10], b"\x01\x00")
        self.assertIn(bytes((NATIVE_WIRE_MUTATION_TAGS["setCustomPaint"],)), result.batch)
        self.assertEqual(
            [operation["kind"] for operation in result.operations if operation["kind"] == "create-text"],
            ["create-text"],
        )

    def test_fixture_keyboard_event_can_exercise_revisioned_modifier_masks(self):
        target = Reconciler(session_id=7).reconcile(small_scene()).handles["root/key:status"]
        current = key_event_batch(7, target, 1, modifiers=0x30)
        self.assertEqual(current[6:8], b"\x05\x00")
        self.assertEqual(current[-3:-1], b"\x30\x00")

        legacy = key_event_batch(7, target, 1, modifiers=0x30, revision={"major": 0, "minor": 4})
        self.assertEqual(legacy[6:8], b"\x04\x00")

    def test_invalid_custom_paint_fails_closed_without_submitting(self):
        session = _Session()
        reconciler = Reconciler(session)
        with self.assertRaises(ReconcilerError):
            reconciler.reconcile(Element("custom-paint", {"customPaint": {}}))
        self.assertEqual(session.batches, [])

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_session_accepts_input_helper(self):
        session = _native.create_session(80, 24)
        result = Reconciler(session).reconcile(view(input("Search", key="query")))

        self.assertTrue(result.receipt.accepted)
        snapshot = session.snapshot()
        self.assertIsNotNone(snapshot)
        self.assertTrue(
            any(
                node["kind"] == "text" and node.get("text") == "Search"
                for node in snapshot["scene"]["nodes"]
            )
        )
        session.close()

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_session_accepts_fixture_and_dispatches_keyboard(self):
        session = _native.create_session(80, 24)
        calls = []
        reconciler = Reconciler(session)
        reconciler.bind_callback("root", calls.append)
        result = reconciler.reconcile(small_scene(forced=True))
        self.assertTrue(result.receipt.accepted)
        self.assertEqual(result.receipt.transaction, 1)
        token = next(operation["token"] for operation in result.operations if operation["kind"] == "callback-token")
        session.callbacks.dispatch_events(key_event_batch(result.handles["root"].session, result.handles["root"], token))

        self.assertEqual(len(session.drain_events()), 1)
        self.assertTrue(session.drain_output())
        self.assertEqual(len(calls), 1)
        session.close()
        self.assertTrue(session.closed)

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_snapshot_reports_rust_focus_and_semantic_state(self):
        session = _native.create_session(80, 24)
        reconciler = Reconciler(session)
        reconciler.bind_callback("root/key:status", lambda event: None)
        result = reconciler.reconcile(
            view(
                text(
                    "😀",
                    key="status",
                    style={"interaction": {"focusable": True}},
                    bindings=[
                        {
                            "actionId": "1",
                            "commandId": "shell.activate",
                            "keyboardRoutes": [{"keys": ["Enter"]}],
                        }
                    ],
                    semantics={"role": "button", "name": "😀", "value": "😀"},
                ),
                key="root",
            )
        )
        target = result.handles["root/key:status"]
        token = next(operation["token"] for operation in result.operations if operation["kind"] == "callback-token")
        session.callbacks.dispatch_events(focus_event_batch(session.session_id(), target))
        session.callbacks.dispatch_events(key_event_batch(session.session_id(), target, token))

        snapshot = session.snapshot()
        self.assertIsNotNone(snapshot)
        self.assertEqual(
            snapshot["semanticSnapshot"]["spec"],
            {"contractId": "accessibility", "revision": "0.5"},
        )
        self.assertEqual(snapshot["focus"], {"focusedNodeId": "2", "order": ["2"], "scope": "root"})
        semantic = snapshot["semanticSnapshot"]["nodes"][0]
        self.assertEqual(semantic["role"], "button")
        self.assertEqual(semantic["textRange"], {"start": 0, "end": 2})
        self.assertEqual(snapshot["semanticSnapshot"]["focusedNodeId"], "2")
        self.assertEqual(snapshot["events"][0]["modifiers"], [])
        session.close()

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_focus_state_is_not_inferred_and_rebinds_to_current_revision(self):
        session = _native.create_session(80, 24)
        reconciler = Reconciler(session)
        reconciler.bind_callback("root/key:first", lambda event: None)
        reconciler.bind_callback("root/key:second", lambda event: None)

        def scene(first_text, second=True):
            children = [
                text(
                    first_text,
                    key="first",
                    style={"interaction": {"focusable": True}},
                    semantics={"role": "button", "name": first_text, "value": first_text},
                )
            ]
            if second:
                children.append(
                    text(
                        "B",
                        key="second",
                        style={"interaction": {"focusable": True}},
                        semantics={"role": "button", "name": "B", "value": "B"},
                    )
                )
            return view(*children, key="root")

        first = reconciler.reconcile(scene("A"))
        before_focus = session.snapshot()
        self.assertIsNotNone(before_focus)
        self.assertIsNone(before_focus["focus"]["focusedNodeId"])
        self.assertIsNone(before_focus["semanticSnapshot"]["focusedNodeId"])

        second_target = first.handles["root/key:second"]
        session.callbacks.dispatch_events(focus_event_batch(session.session_id(), second_target))
        focused = session.snapshot()
        self.assertEqual(focused["focus"], {"focusedNodeId": "3", "order": ["2", "3"], "scope": "root"})
        self.assertEqual(focused["semanticSnapshot"]["focusedNodeId"], "3")

        reconciler.reconcile(scene("A2"))
        rebound = session.snapshot()
        self.assertEqual(rebound["semanticSnapshot"]["revision"], "2")
        self.assertEqual(rebound["focus"]["focusedNodeId"], "3")
        self.assertEqual(rebound["semanticSnapshot"]["focusedNodeId"], "3")

        reconciler.reconcile(scene("A3", second=False))
        removed = session.snapshot()
        self.assertIsNone(removed["focus"]["focusedNodeId"])
        self.assertIsNone(removed["semanticSnapshot"]["focusedNodeId"])
        session.close()

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_input_sequence_is_monotonic_across_focus_key_action_and_blur(self):
        session = _native.create_session(80, 24)
        calls = []
        reconciler = Reconciler(session)
        reconciler.bind_callback("root/key:status", calls.append)
        result = reconciler.reconcile(
            view(
                text(
                    "ready",
                    key="status",
                    style={"interaction": {"focusable": True}},
                    bindings=[
                        {
                            "actionId": "1",
                            "commandId": "shell.activate",
                            "keyboardRoutes": [{"keys": ["Enter"]}],
                        }
                    ],
                    semantics={"role": "button", "name": "ready", "value": "ready"},
                ),
                key="root",
            )
        )
        target = result.handles["root/key:status"]
        token = next(operation["token"] for operation in result.operations if operation["kind"] == "callback-token")
        session.dispatch_events(focus_event_batch(session.session_id(), target))
        session.dispatch_events(key_event_batch(session.session_id(), target, token))
        session.dispatch_events(
            command_event_batch(session.session_id(), target, token, "shell.activate")
        )
        action_snapshot = session.snapshot()
        session.dispatch_events(focus_event_batch(session.session_id(), target, focused=False))
        blur_snapshot = session.snapshot()
        session.dispatch_events(focus_event_batch(session.session_id(), target))

        self.assertEqual([event.sequence for event in calls], [1, 2, 3, 4, 5])
        self.assertEqual([event.kind for event in calls], ["focus", "key", "command", "focus", "focus"])
        self.assertEqual(action_snapshot["events"][0]["sequence"], "3")
        self.assertIsNone(blur_snapshot["focus"]["focusedNodeId"])
        self.assertIsNone(blur_snapshot["semanticSnapshot"]["focusedNodeId"])
        self.assertEqual(session.snapshot()["focus"]["focusedNodeId"], "2")
        session.close()

    @unittest.skipUnless(_native is not None, "build the PyO3 wheel for native smoke")
    def test_native_middle_insertion_preserves_exact_cell_order(self):
        session = _native.create_session(80, 24)
        reconciler = Reconciler(session)
        reconciler.reconcile(view(text("A", key="a"), text("C", key="c")))
        session.drain_events()
        session.drain_output()
        reconciler.reconcile(view(text("A", key="a"), text("B", key="b"), text("C", key="c")))

        self.assertEqual(len(session.drain_events()), 1)
        output = re.sub(rb"\x1b\[[0-9;?]*[ -/]*[@-~]", b"", session.drain_output())
        self.assertEqual(output, b"BC")
        session.close()


if __name__ == "__main__":
    unittest.main()
