# NAPI errors

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_napi_internal"></a>`SYTUI_NAPI_INTERNAL` | The native addon hit an internal error. Report it with the message; rebuild the addon. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_invalid_input"></a>`SYTUI_NAPI_INVALID_INPUT` | The native addon rejected an argument as malformed. Read the message for the field and correct it. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_invalid_state"></a>`SYTUI_NAPI_INVALID_STATE` | A native addon call was made in a state that does not allow it. Check call order, such as use after close. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_node_limit_exceeded"></a>`SYTUI_NAPI_NODE_LIMIT_EXCEEDED` | The tree has more nodes than the native engine allows. Virtualize long lists or reduce the number of rendered nodes. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_output_recovering"></a>`SYTUI_NAPI_OUTPUT_RECOVERING` | A write to the terminal failed, and the full frame that repairs the screen is not out yet. Nothing to do in an app: SyTUI asks again once the screen is repaired. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_stale_generation"></a>`SYTUI_NAPI_STALE_GENERATION` | A native call used a handle from an earlier tree generation. Use handles from the latest commit. | `crates/sytui-native-session/src/error.rs` |
| <a id="sytui_napi_unsupported"></a>`SYTUI_NAPI_UNSUPPORTED` | The native addon does not support the requested operation. Update the addon, or avoid the feature on this platform. | `crates/sytui-native-session/src/error.rs` |
