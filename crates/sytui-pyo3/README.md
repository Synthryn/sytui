# sytui

Private Python binding for the synchronous SyTUI runtime session.

```python
import sytui

session = sytui.create_session()
receipt = session.submit(encoded_mutation_batch)
authority = session.snapshot()  # Rust-owned scene, focus, input, and semantics
session.close()
```

The `pyproject.toml` build uses Maturin. When building the extension directly
with Cargo, set `PYO3_BUILD_EXTENSION_MODULE=1` so the module resolves Python
API symbols from the running interpreter instead of linking `libpython`. Do
not rename the output of a plain `cargo build` to `.so`; it uses embedding mode.

```sh
PYO3_BUILD_EXTENSION_MODULE=1 cargo build --manifest-path crates/sytui-pyo3/Cargo.toml --locked
```

Do not set this variable for the embedded Rust test harness; run
`cargo test -p sytui-pyo3 --locked` with the default build mode.

`Session.submit()` is the canonical name; `submit_batch()` remains an alias.
Use `session.callbacks` as the canonical registry accessor;
`session.callback_registry()` accesses the same underlying registry.

`submit` accepts one complete SyTUI protocol mutation batch as `bytes`,
`bytearray`, or a buffer-protocol object. Use `session.session_id()` when an
encoder needs the protocol identity for its handles. The native runtime owns
scene state and output; Python receives only bounded receipts, events,
snapshots, and byte buffers. `snapshot()` returns `None` before the first
commit and otherwise returns the latest Rust-owned retained scene, focus order,
input receipts, semantic snapshot, and routed events.
The native semantic snapshot uses the canonical `accessibility:0.5` identity;
the generated role-policy vocabulary is a separate `0.4` projection.

Semantic input batches can be routed through the Python-owned callback
registry. Registration returns an opaque token handle; callbacks run only
when `dispatch_events` or `dispatch_callbacks` is called on the thread that
created the registry.

```python
registry = session.callbacks
handle = registry.register(on_event)
registry.dispatch_events(encoded_events)
handle.cancel()  # also removes queued events for this token
registry.close()
```

An optional asyncio wake path schedules the same bounded FIFO drain on a
running loop. The loop thread remains the only callback thread; producers may
enqueue from another Python thread. `disable_asyncio()` cancels a queued wake,
and omitting it leaves the synchronous `dispatch`/`drain` path unchanged.

```python
import asyncio

async def consume():
    registry.enable_asyncio()
    registry.enqueue(encoded_events)
    await asyncio.sleep(0)  # the scheduled bounded drain runs here
    registry.disable_asyncio()
```

The optional `sytui_reconciler` package is a small authoring proof. Components,
state, and callbacks stay in Python; reconciliation emits the same bounded
mutation bytes consumed by the native session. Layout, styles, input routing,
and cell/frame behavior remain Rust-owned:

Use `Element` and `Reconciler` as the canonical public type names. `Node` is a
compatibility alias for `Element`, and `IncrementalComponentReconciler` is a
compatibility alias for `Reconciler`.

```python
from sytui_reconciler import Reconciler, State, input, small_scene, text, view

state = State("ready")
reconciler = Reconciler(session)
reconciler.reconcile(small_scene(state.value))
```

The reconciler lowers bounded scalar props and structured style maps into the
native property/style mutations. Use `input(value, key=None, **props)` for the
existing input-kind text lowering; direct `Element("input", {"value": ...})`
construction remains supported. Scalar props may be `None`, booleans, signed
64-bit integers, or text; supported `style.layout`, `style.paint`, and
`style.interaction` fields are validated and flattened, while unknown keys and
malformed values fail before submission:

```python
reconciler.reconcile(
    view(
        text("Ready"),
        input("Search", key="query", placeholder="Search"),
        enabled=True,
        style={
            "layout": {"direction": "row", "gap": 1},
            "paint": {"foreground": "accent"},
            "interaction": {"focusable": True},
        },
    )
)
```

The reconciler's style key and enum admission is generated from the canonical
StyleIR catalog and core scene schema. Run
`node scripts/generate-python-style-schema.mjs --check` to verify the checked-in
Python projection is fresh; Rust remains responsible for style resolution.

`sytui_reconciler.SEMANTIC_CONFORMANCE_FIXTURES` is the generated Python
projection of the Rust-owned `accessibility:0.4` role/name/state contract. It
describes framework metadata and retained text channels; it is not a claim that
the terminal provides an OS screen-reader, UIAutomation, AT-SPI, or AccessKit
bridge.
