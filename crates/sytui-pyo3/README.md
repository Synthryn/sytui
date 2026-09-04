# sytui

Private Python binding for the synchronous SyTUI runtime session.

```python
import sytui

session = sytui.create_session()
receipt = session.submit(encoded_mutation_batch)
session.close()
```

`submit` accepts one complete SyTUI protocol mutation batch as `bytes`,
`bytearray`, or a buffer-protocol object. Use `session.session_id()` when an
encoder needs the protocol identity for its handles. The native runtime owns
scene state and output; Python receives only bounded receipts, events, and
byte buffers.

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

```python
from sytui_reconciler import Reconciler, State, small_scene

state = State("ready")
reconciler = Reconciler(session)
reconciler.reconcile(small_scene(state.value))
```

`sytui_reconciler.SEMANTIC_CONFORMANCE_FIXTURES` is the generated Python
projection of the Rust-owned `accessibility:0.4` role/name/state contract. It
describes framework metadata and retained text channels; it is not a claim that
the terminal provides an OS screen-reader, UIAutomation, AT-SPI, or AccessKit
bridge.
