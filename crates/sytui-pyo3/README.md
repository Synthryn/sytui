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
