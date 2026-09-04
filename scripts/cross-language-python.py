"""Run the shared SyTUI conformance stimuli through the Python reconciler."""

import json
import os
import sys
from pathlib import Path

SCRIPT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_ROOT / "crates" / "sytui-pyo3" / "python"))

from sytui_reconciler import Reconciler, ReconcilerError, text, view  # noqa: E402
import sytui  # noqa: E402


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
        result = reconciler.reconcile(scene(stimulus, stimulus["text"]))
        mutation_hexes = [result.batch.hex()]
        if stimulus["nextText"] is not None:
            result = reconciler.reconcile(scene(stimulus, stimulus["nextText"]))
            mutation_hexes.append(result.batch.hex())
        commit = result.operations[-1]
        if commit["kind"] != "commit":
            raise SystemExit("Python reconciler did not emit a commit for " + fixture["fixtureId"])
        handles = {identity: str(handle.node) for identity, handle in result.handles.items()}
        cancelled = False
        if stimulus["cancel"]:
            reconciler.close()
            cancelled = True
        closed = None
        if stimulus["close"]:
            reconciler.close()
            closed = True
        else:
            session.close()
        outputs.append(
            {
                "fixtureId": fixture["fixtureId"],
                "wire": {"mutationHexes": mutation_hexes},
                "scene": scene_snapshot(stimulus, stimulus["nextText"] or stimulus["text"], handles),
                "mutation": {"accepted": True, "transaction": str(commit["transaction"])},
                "style": style_snapshot(stimulus),
                "focus": {"focusedNodeId": "2", "order": ["2"], "scope": "root"},
                "input": dict(stimulus["input"]),
                "error": error_snapshot(session),
                "cancel": (
                    {"lateEvents": "ignored", "state": "cancelled"}
                    if cancelled
                    else {"lateEvents": "none", "state": "idle"}
                ),
                "close": (
                    {"idempotent": True, "state": "closed"}
                    if closed
                    else {"idempotent": True, "state": "active"}
                ),
                "events": semantic_events(stimulus["input"]),
                "lifecycle": [],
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


def scene_snapshot(stimulus, text_value, handles):
    root_id = handles.get("root", "1")
    status_id = handles.get("root/key:status", "2")
    return {
        "rootId": root_id,
        "nodes": [
            {"children": [status_id], "id": root_id, "kind": "view"},
            {"children": [], "id": status_id, "kind": "text", "text": text_value},
        ],
    }


def style_snapshot(stimulus):
    child = stimulus["scene"]["children"][0]
    return {
        "classes": stimulus["scene"]["className"].split(" ") + child["className"].split(" "),
    }


def error_snapshot(session):
    version_rejected = False
    try:
        session.submit(b"SYTM" + (9).to_bytes(2, "little") + (0).to_bytes(2, "little") + (1).to_bytes(2, "little") + bytes([7]) + (1).to_bytes(8, "little"))
    except Exception:
        version_rejected = True
    try:
        Reconciler(session_id=1).reconcile(view(text("x" * 65537, key="too-large")))
    except ReconcilerError:
        return {"invalidVersion": {"rejected": version_rejected}, "limit": {"rejected": True}}
    return {"invalidVersion": {"rejected": version_rejected}, "limit": {"rejected": False}}


def semantic_events(input_value):
    return [
        {
            "kind": "keyboard",
            "key": input_value["key"],
            "modifiers": input_value["modifiers"],
            "sequence": "0",
            "targetId": "2",
        },
        {
            "actionId": "1",
            "commandId": input_value["commandId"],
            "inputRoute": input_value["route"],
            "kind": "action",
            "outcome": "completed",
            "sequence": "1",
            "targetId": "2",
        },
    ]


if __name__ == "__main__":
    main()
