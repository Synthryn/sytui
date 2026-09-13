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
        reconciler.bind_callback("root/key:status", lambda event: None)
        result = reconciler.reconcile(scene(stimulus, stimulus["text"]))
        mutation_hexes = [result.batch.hex()]
        if stimulus["nextText"] is not None:
            result = reconciler.reconcile(scene(stimulus, stimulus["nextText"]))
            mutation_hexes.append(result.batch.hex())
        commit = result.operations[-1]
        if commit["kind"] != "commit":
            raise SystemExit("Python reconciler did not emit a commit for " + fixture["fixtureId"])
        receipt = result.receipt
        if receipt is None or not receipt.accepted or str(receipt.transaction) != str(commit["transaction"]):
            raise SystemExit("Python session returned an invalid Rust commit receipt")
        handles = {identity: str(handle.node) for identity, handle in result.handles.items()}
        if os.environ.get("SYTUI_CONFORMANCE_DROP_HANDLE") == "status":
            handles.pop("root/key:status", None)
        status_handle = result.handles["root/key:status"]
        token = 1
        session.dispatch_events(
            event_batch(
                status_handle,
                token,
                stimulus["input"]["commandId"],
                stimulus["input"]["key"],
            )
        )
        authority = session.snapshot()
        if authority is None:
            raise SystemExit("Python session omitted its Rust observables snapshot")
        required_handle(handles, "root/key:status")
        if stimulus["cancel"] and not reconciler.unbind_callback("root/key:status"):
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
                "scene": authority["scene"],
                "mutation": {"accepted": receipt.accepted, "transaction": str(receipt.transaction)},
                "style": authority["style"],
                "unsupported": {},
                "focus": authority["focus"],
                "input": authority["input"],
                "events": authority["events"],
                "cancel": cancel,
                "close": close,
                "error": error_snapshot(stimulus),
                "semanticSnapshot": authority["semanticSnapshot"],
                "version": wire_version(),
                "limits": dict(NATIVE_WIRE_LIMITS),
            }
        )

    print(json.dumps({"adapterId": "python", "language": "python", "fixtures": outputs}, separators=(",", ":")))


def scene(stimulus, text_value):
    child = stimulus["scene"]["children"][0]
    input_spec = stimulus["input"]
    return view(
        text(
            text_value,
            key=child["key"],
            className=child["className"],
            style={"interaction": {"focusable": True}},
            bindings=[
                {
                    "actionId": "1",
                    "commandId": input_spec["commandId"],
                    "keyboardRoutes": [{"keys": [input_spec["key"]]}],
                }
            ],
            semantics={
                "role": child["semanticRole"],
                "name": text_value,
                "value": text_value,
            },
        ),
        key=stimulus["scene"]["key"],
        className=stimulus["scene"]["className"],
    )


def required_handle(handles, identity):
    value = handles.get(identity)
    if not isinstance(value, str):
        raise SystemExit("Python reconciler omitted retained handle " + identity)
    return value


def event_batch(handle, token, command, key_name):
    key = key_event_batch(handle.session, handle, token, key=key_name)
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
    body.extend(bytes((4,)))
    body.extend(struct.pack("<Q", 3))
    body.extend(bytes((1,)))
    body.extend(target)
    body.extend(bytes((1,)))
    revision = NATIVE_WIRE_PROTOCOL_REVISION
    return (
        NATIVE_WIRE_EVENT_MAGIC
        + int(revision["major"]).to_bytes(2, "little")
        + int(revision["minor"]).to_bytes(2, "little")
        + (3).to_bytes(2, "little")
        + body
    )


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
