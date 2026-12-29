# SESSION errors

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_session_closed"></a>`SYTUI_SESSION_CLOSED` | closed session without a close report | The terminal session was used after it closed. Open a new session. | `packages/sytui/src/host/session-lifecycle.ts` |
| <a id="sytui_session_invalid_state"></a>`SYTUI_SESSION_INVALID_STATE` | configured parser does not expose … | A session call was made in a state that does not allow it, or the parser lacks a needed feature. Check call order; configure a parser that supports the feature. | `packages/sytui/src/host/session-dispatch.ts` |
| <a id="sytui_session_open_failure"></a>`SYTUI_SESSION_OPEN_FAILURE` |  | The terminal session could not be opened. Check the terminal, parser and writer options. | `packages/sytui/src/host/session-validation.ts` |
| <a id="sytui_session_recovery_required"></a>`SYTUI_SESSION_RECOVERY_REQUIRED` | incremental output while a full frame is required | Output was invalidated or is uncertain and needs a full frame. Rebuild and submit a complete frame. | `packages/sytui/src/host/session-dispatch.ts` |
| <a id="sytui_session_restore_failure"></a>`SYTUI_SESSION_RESTORE_FAILURE` |  | Restoring terminal modes at session close failed. Run `reset` in the terminal. | `packages/sytui/src/host/host-node-teardown.ts` |
| <a id="sytui_session_route_mismatch"></a>`SYTUI_SESSION_ROUTE_MISMATCH` | invalid route generation | A session call used a route that is not the session's route, or a route generation that is empty or too long. Use the route of the current session. | `packages/sytui/src/host/session-validation.ts` |
| <a id="sytui_session_write_failure"></a>`SYTUI_SESSION_WRITE_FAILURE` | missing output identity | The session could not write output: the output stream failed, or the output is missing ids or has the wrong payload type. Check that the stream is writable and the output has the declared fields. | `packages/sytui/src/host/session-validation.ts` |
