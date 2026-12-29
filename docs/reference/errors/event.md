# EVENT errors

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_event_invalid_input"></a>`SYTUI_EVENT_INVALID_INPUT` | … must be a positive safe integer no greater than … | The semantic event decoder received something other than a byte buffer, or a limit option that is not a positive integer. Pass the Uint8Array from the native session unchanged, and use positive integer limits. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_invalid_magic"></a>`SYTUI_EVENT_INVALID_MAGIC` | event batch magic is invalid | The event buffer does not start with the expected header. Do not modify event buffers; match the native addon and package versions. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_invalid_utf8"></a>`SYTUI_EVENT_INVALID_UTF8` | text is not valid UTF-8 | An event string is not valid UTF-8. Report it; it means the native addon produced a corrupt buffer. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_invalid_value"></a>`SYTUI_EVENT_INVALID_VALUE` |  | An event field holds a value outside its allowed range. Match the native addon and package versions. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_limit_exceeded"></a>`SYTUI_EVENT_LIMIT_EXCEEDED` | text bytes limit exceeded: … > … | An event buffer is larger than the decoder's limit. Drain events more often; report it if it persists. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_revision_unsupported"></a>`SYTUI_EVENT_REVISION_UNSUPPORTED` | protocol revision ….… is not supported | The event buffer uses a revision this package cannot decode. Install matching package and native addon versions. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_trailing_bytes"></a>`SYTUI_EVENT_TRAILING_BYTES` | event batch has … trailing bytes at offset … | Extra bytes follow a complete event buffer. Pass exactly one event buffer; match the addon and package versions. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_truncated"></a>`SYTUI_EVENT_TRUNCATED` | event batch is truncated at …: need … bytes, have … | The event buffer ends before the event is complete. Pass the whole buffer; match the addon and package versions. | `packages/sytui/src/host/event-decoder.ts` |
| <a id="sytui_event_unknown_event"></a>`SYTUI_EVENT_UNKNOWN_EVENT` | semantic event tag … is unknown | The buffer holds an event kind this package does not know. Install matching package and native addon versions. | `packages/sytui/src/host/event-decoder.ts` |
