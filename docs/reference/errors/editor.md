# EDITOR errors

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_editor_adapter_closed"></a>`SYTUI_EDITOR_ADAPTER_CLOSED` | sytui external editor adapter is closed | The external editor adapter was used after it closed. Create a fresh editor adapter before starting another handoff. | `packages/sytui/src/adapters-internals.ts` |
| <a id="sytui_editor_busy"></a>`SYTUI_EDITOR_BUSY` | sytui external editor already has an active handoff | An external editor handoff is already running. Wait for the active handoff to finish before retrying. | `packages/sytui/src/adapters.ts` |
| <a id="sytui_editor_handoff_failed"></a>`SYTUI_EDITOR_HANDOFF_FAILED` |  | The caller-owned editor bridge threw or returned a bad result. Repair the editor bridge and retry. | `packages/sytui/src/adapters-internals.ts` |
| <a id="sytui_editor_handoff_invalid"></a>`SYTUI_EDITOR_HANDOFF_INVALID` | sytui external editor handoff is invalid | provide a caller-owned editor handoff function | `packages/sytui/src/adapters.ts` |
| <a id="sytui_editor_request_invalid"></a>`SYTUI_EDITOR_REQUEST_INVALID` | sytui external editor request is invalid | The editor request has an unbounded path, invalid text, or unknown mode. Use a bounded path, well-formed content and a supported mode. | `packages/sytui/src/adapters-internals.ts` |
| <a id="sytui_editor_signal_invalid"></a>`SYTUI_EDITOR_SIGNAL_INVALID` | sytui external editor signal is invalid | provide a standard AbortSignal or omit the signal | `packages/sytui/src/adapters.ts` |
| <a id="sytui_editor_timeout"></a>`SYTUI_EDITOR_TIMEOUT` | sytui external editor handoff timed out | The editor handoff did not finish within its timeout. Finish or cancel the editor session, then retry. | `packages/sytui/src/adapters.ts` |
| <a id="sytui_editor_timeout_invalid"></a>`SYTUI_EDITOR_TIMEOUT_INVALID` | sytui external editor timeout is invalid | The editor timeout is not a valid number of milliseconds. Use a whole number of milliseconds within the documented maximum. | `packages/sytui/src/adapters-internals.ts` |
