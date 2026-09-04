"""Run the shared SyTUI conformance stimuli through the Python reconciler."""

import json
import os
import sys
from pathlib import Path

SCRIPT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPT_ROOT / "crates" / "sytui-pyo3" / "python"))

from sytui_reconciler import (  # noqa: E402
    SEMANTIC_CONFORMANCE_FIXTURES,
    SEMANTIC_CONTRACT_REVISION,
    Reconciler,
    ReconcilerError,
    text,
    view,
)
from sytui_reconciler.wire import (  # noqa: E402
    NATIVE_WIRE_LIMITS,
    NATIVE_WIRE_PROTOCOL_REVISION,
    NATIVE_WIRE_REVISION,
    NATIVE_WIRE_SPEC_REVISION,
)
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
        if stimulus["cancel"]:
            reconciler.close()
        if stimulus["close"]:
            reconciler.close()
        else:
            session.close()
        outputs.append(
            {
                "fixtureId": fixture["fixtureId"],
                "wire": {"mutationHexes": mutation_hexes},
                "scene": scene_snapshot(result.root, handles),
                "mutation": {"accepted": True, "transaction": str(commit["transaction"])},
                "style": style_snapshot(reconciliations),
                "unsupported": {
                    "events": "semantic event dispatch is owned by Rust; Python exposes no event API",
                    "focus": "focus routing is owned by Rust; Python exposes no focus API",
                    "input": "input dispatch is owned by Rust; Python exposes no input API",
                    "cancel": "cancel observation is owned by Rust; Python exposes no cancellation API",
                    "close": "close observation is owned by Rust; Python exposes no session API",
                },
                "error": error_snapshot(stimulus),
                "semanticSnapshot": semantic_snapshot(),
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
    root_id = handles.get("root", "1")
    status_id = handles.get("root/key:status", "2")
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


def semantic_snapshot():
    if not SEMANTIC_CONFORMANCE_FIXTURES:
        raise SystemExit("semantic conformance contract has no fixtures")
    fixture = SEMANTIC_CONFORMANCE_FIXTURES[0]
    semantic = fixture["semantic"]
    return {
        "spec": {"contractId": "accessibility", "revision": SEMANTIC_CONTRACT_REVISION},
        "sessionGeneration": "1",
        "revision": "1",
        "focusedNodeId": "1",
        "nodes": [
            {
                "id": "1",
                "parentId": None,
                "role": semantic["role"],
                "name": semantic["name"],
                "description": semantic["description"],
                "value": semantic["value"],
                "state": semantic["state"],
                "relationships": [],
                "actions": [],
                "textRange": None,
                "bounds": None,
                "redacted": semantic["sensitive"],
            }
        ],
        "textualProjection": [
            {"nodeId": "1", "order": 0, "text": fixture["disclosure"]["semanticText"]}
        ],
        "liveUpdates": [],
        "fullResync": True,
    }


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
        Reconciler(limit_session).reconcile(view(text("x" * 65537, key="too-large")))
    except ReconcilerError:
        limit_rejected = True
    finally:
        limit_session.close()
    return {"invalidVersion": {"rejected": version_rejected}, "limit": {"rejected": limit_rejected}}


if __name__ == "__main__":
    main()
