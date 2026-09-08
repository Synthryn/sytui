"""Run the shared SyTUI conformance stimuli through the Python reconciler."""

import json
import os
import struct
from pathlib import Path

import sytui
from sytui_reconciler import Reconciler, ReconcilerError, key_event_batch, text, view
from sytui_reconciler.reconciler import Handle, _encode_batch
from sytui_reconciler.wire import (
    NATIVE_WIRE_EVENT_MAGIC,
    NATIVE_WIRE_LIMITS,
    NATIVE_WIRE_PROTOCOL_REVISION,
    NATIVE_WIRE_REVISION,
    NATIVE_WIRE_SPEC_REVISION,
)


def main():
    corpus_path = os.environ.get("SYTUI_CONFORMANCE_CORPUS")
    if corpus_path is None:
        raise SystemExit("SYTUI_CONFORMANCE_CORPUS is required")
    corpus = json.loads(Path(corpus_path).read_text(encoding="utf-8"))
    stimulus_defaults = corpus["stimulusDefaults"]
    outputs = []

    for fixture in corpus["fixtures"]:
        stimulus = {**stimulus_defaults, **fixture["stimulus"]}
        session = sytui.create_session(80, 24)
        reconciler = Reconciler(session)
        callback_events = []
        reconciler.bind_callback("root/key:status", lambda event: callback_events.append(event.as_dict()))
        result = reconciler.reconcile(scene(stimulus, stimulus["text"]))
        reconciliations = [result]
        mutation_hexes = [result.batch.hex()]
        if stimulus["nextText"] is not None:
            result = reconciler.reconcile(scene(stimulus, stimulus["nextText"]))
            reconciliations.append(result)
            mutation_hexes.append(result.batch.hex())
        commit = result.operations[-1]
        if commit["kind"] != "commit":
            raise SystemExit("Python reconciler did not emit a commit for " + fixture["fixtureId"])
        handles = {identity: str(handle.node) for identity, handle in result.handles.items()}
        if os.environ.get("SYTUI_CONFORMANCE_DROP_HANDLE") == "status":
            handles.pop("root/key:status", None)
        status_handle = result.handles["root/key:status"]
        token = 1
        session.dispatch_events(event_batch(status_handle, token, stimulus["input"]["commandId"]))
        events = event_snapshot(callback_events)
        if stimulus["cancel"]:
            if not reconciler.unbind_callback("root/key:status"):
                raise SystemExit("Python callback cancellation did not remove the registered handle")
        late = session.callbacks.enqueue_events(key_event_batch(session.session_id(), status_handle, token))
        cancelled = late.ignored > 0
        cancel = {
            "lateEvents": "ignored" if cancelled else "accepted",
            "state": "cancelled" if cancelled else "active",
        }
        session.close()
        first_closed = session.closed
        session.close()
        close = {"idempotent": first_closed == session.closed, "state": "closed" if session.closed else "open"}
        outputs.append(
            {
                "fixtureId": fixture["fixtureId"],
                "wire": {"mutationHexes": mutation_hexes},
                "scene": scene_snapshot(result.root, handles),
                "mutation": {"accepted": True, "transaction": str(commit["transaction"])},
                "style": style_snapshot(reconciliations),
                "unsupported": {
                    "focus": "focus routing is owned by Rust; Python exposes no focus API",
                    "input": "input dispatch is owned by Rust; Python exposes no input API",
                },
                "events": events,
                "cancel": cancel,
                "close": close,
                "error": error_snapshot(stimulus),
                "semanticSnapshot": unsupported_artifact(
                    "Python reconciler exposes no accessibility snapshot API"
                ),
                "version": wire_version(),
                "limits": dict(NATIVE_WIRE_LIMITS),
            }
        )

    print(json.dumps({"adapterId": "python", "language": "python", "fixtures": outputs}, separators=(",", ":")))


def scene(stimulus, text_value):
    child = stimulus["scene"]["children"][0]
    return view(
        text(text_value, key=child["key"], className=child["className"]),
        key=stimulus["scene"]["key"],
        className=stimulus["scene"]["className"],
    )


def scene_snapshot(root, handles):
    if root.kind != "view" or len(root.children) != 1 or root.children[0].kind != "text":
        raise SystemExit("Python reconciler returned an unexpected retained root")
    text_value = root.children[0].props.get("text")
    if not isinstance(text_value, str):
        raise SystemExit("Python reconciler returned text without a string value")
    root_id = required_handle(handles, "root")
    status_id = required_handle(handles, "root/key:status")
    return {
        "rootId": root_id,
        "nodes": [
            {"children": [status_id], "id": root_id, "kind": "view"},
            {"children": [], "id": status_id, "kind": "text", "text": text_value},
        ],
    }


def style_snapshot(reconciliations):
    return {
        "classes": [
            token
            for reconciliation in reconciliations
            for operation in reconciliation.operations
            if operation["kind"] == "set-style-classes"
            for token in operation["source"].split()
        ],
    }


def required_handle(handles, identity):
    value = handles.get(identity)
    if not isinstance(value, str):
        raise SystemExit("Python reconciler omitted retained handle " + identity)
    return value


def unsupported_artifact(reason):
    return {"unsupported": True, "reason": reason}


def event_batch(handle, token, command):
    key = key_event_batch(handle.session, handle, token)
    body = bytearray(key[10:])
    target = struct.pack("<QQQ", handle.session, handle.node, handle.generation)
    encoded_command = command.encode("utf-8")
    body.extend(bytes((5,)))
    body.extend(struct.pack("<Q", 2))
    body.extend(bytes((1,)))
    body.extend(target)
    body.extend(struct.pack("<Q", token))
    body.extend(struct.pack("<I", len(encoded_command)))
    body.extend(encoded_command)
    body.extend(bytes((0,)))
    revision = NATIVE_WIRE_PROTOCOL_REVISION
    return (
        NATIVE_WIRE_EVENT_MAGIC
        + int(revision["major"]).to_bytes(2, "little")
        + int(revision["minor"]).to_bytes(2, "little")
        + (2).to_bytes(2, "little")
        + body
    )


def event_snapshot(events):
    snapshot = []
    for event in events:
        target = event.get("target")
        target_id = str(target[1]) if target is not None else "0"
        if event["kind"] == "key":
            snapshot.append(
                {
                    "kind": "keyboard",
                    "key": event["key"],
                    "modifiers": event["modifiers"],
                    "sequence": str(event["sequence"]),
                    "targetId": target_id,
                }
            )
        elif event["kind"] == "command":
            snapshot.append(
                {
                    "actionId": str(event["token"]),
                    "commandId": event["command"],
                    "inputRoute": "keyboard",
                    "kind": "action",
                    "outcome": "completed" if event["outcome"] == "accepted" else event["outcome"],
                    "sequence": str(event["sequence"]),
                    "targetId": target_id,
                }
            )
    return snapshot


def wire_version():
    return {
        "nativeWire": NATIVE_WIRE_REVISION,
        "specRevision": NATIVE_WIRE_SPEC_REVISION,
        "protocol": dict(NATIVE_WIRE_PROTOCOL_REVISION),
    }


def error_snapshot(stimulus):
    invalid_version = stimulus["invalidVersion"]
    version_session = sytui.create_session(80, 24)
    version_rejected = False
    try:
        batch = (
            b"SYTM"
            + int(invalid_version["major"]).to_bytes(2, "little")
            + int(invalid_version["minor"]).to_bytes(2, "little")
            + (1).to_bytes(2, "little")
            + bytes([7])
            + (1).to_bytes(8, "little")
        )
        version_session.submit(batch)
    except sytui.SytuiError as error:
        message = str(error)
        expected_message = (
            f"runtime.protocol: revision {invalid_version['major']}.{invalid_version['minor']}"
            f" is not supported by {NATIVE_WIRE_PROTOCOL_REVISION['major']}."
            f"{NATIVE_WIRE_PROTOCOL_REVISION['minor']}"
        )
        if message != expected_message:
            raise SystemExit("Python revision rejection did not use the stable protocol error")
        version_rejected = True
    except Exception as error:
        raise SystemExit("Python revision probe raised an unexpected exception") from error
    finally:
        version_session.close()

    limit_session = sytui.create_session(80, 24)
    limit_rejected = False
    try:
        _encode_batch(limit_operations(stimulus["limit"]["maxRecords"]))
    except ReconcilerError:
        limit_rejected = True
    finally:
        limit_session.close()
    return {"invalidVersion": {"rejected": version_rejected}, "limit": {"rejected": limit_rejected}}


def limit_operations(max_records):
    if not isinstance(max_records, int) or max_records < 1:
        raise SystemExit("Python limit probe received an invalid record count")
    operations = [
        {"kind": "create-root", "handle": Handle(1, index + 1, 1)}
        for index in range(max_records - 1)
    ]
    operations.append({"kind": "commit", "transaction": 1})
    return operations


if __name__ == "__main__":
    main()
