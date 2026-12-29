# INPUT errors

| Code | Cause and fix | Source |
| --- | --- | --- |
| <a id="sytui_input_invalid_timestamp"></a>`SYTUI_INPUT_INVALID_TIMESTAMP` | An input event carried a timestamp that is not monotonic or not finite. Feed input with a monotonic clock in milliseconds. | `crates/sytui-native-session/src/session/input/names.rs` |
| <a id="sytui_input_limit_exceeded"></a>`SYTUI_INPUT_LIMIT_EXCEEDED` | Input data exceeded a parser limit (sequence length or queue size). Feed input in smaller chunks. | `crates/sytui-native-session/src/session/input/names.rs` |
| <a id="sytui_input_malformed_control"></a>`SYTUI_INPUT_MALFORMED_CONTROL` | The input stream contains a malformed control sequence. Check the terminal or pipe feeding input; the sequence was dropped. | `crates/sytui-native-session/src/session/input/names.rs` |
| <a id="sytui_input_malformed_utf8"></a>`SYTUI_INPUT_MALFORMED_UTF8` | The input stream contains invalid UTF-8. Check the terminal encoding; the bad bytes produce no text. | `crates/sytui-native-session/src/session/input/names.rs` |
| <a id="sytui_input_route_tail_quarantined"></a>`SYTUI_INPUT_ROUTE_TAIL_QUARANTINED` | Input from an earlier route was set aside after the route changed. None needed; re-send the input if it was meant for the new route. | `crates/sytui-native-session/src/session/input/names.rs` |
| <a id="sytui_input_sequence_timeout"></a>`SYTUI_INPUT_SEQUENCE_TIMEOUT` | An escape sequence started but did not finish in time. Raise the keymap sequence timeout or check the terminal's key encoding. | `crates/sytui-native-session/src/session/input/names.rs` |
| <a id="sytui_input_truncated"></a>`SYTUI_INPUT_TRUNCATED` | The input stream ended in the middle of a sequence. Feed complete sequences; check the terminal or pipe. | `crates/sytui-native-session/src/session/input/names.rs` |
