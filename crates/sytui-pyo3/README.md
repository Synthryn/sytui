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
