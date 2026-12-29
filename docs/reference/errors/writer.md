# WRITER errors

| Code | Message | Cause and fix | Source |
| --- | --- | --- | --- |
| <a id="sytui_writer_closed"></a>`SYTUI_WRITER_CLOSED` | closed writer | The terminal writer was used after it closed. Create a new writer. | `packages/sytui/src/host/writer.ts` |
| <a id="sytui_writer_desynchronized"></a>`SYTUI_WRITER_DESYNCHRONIZED` | ordinary output while desynchronized | The writer cannot tell what the terminal has received. Rebuild and write a complete frame. | `packages/sytui/src/host/writer.ts` |
| <a id="sytui_writer_failed"></a>`SYTUI_WRITER_FAILED` | failed writer | Writing to the output stream failed. Check that the stream is open and writable. | `packages/sytui/src/host/writer.ts` |
| <a id="sytui_writer_invalid_result"></a>`SYTUI_WRITER_INVALID_RESULT` | invalid transaction ID | The writer got a result or argument it cannot use: a bad sink result, transaction id or queue limit, or `recover` when no recovery is pending. Read the message and correct the sink or the call. | `packages/sytui/src/host/writer.ts` |
| <a id="sytui_writer_queue_limit"></a>`SYTUI_WRITER_QUEUE_LIMIT` | writer queue capacity | Too many bytes are queued for writing. Slow down rendering, or wait for drain. | `packages/sytui/src/host/writer.ts` |
| <a id="sytui_writer_sink_failure"></a>`SYTUI_WRITER_SINK_FAILURE` | unknown sink close failure | The output sink threw. Repair the sink. | `packages/sytui/src/host/writer.ts` |
| <a id="sytui_writer_suspended"></a>`SYTUI_WRITER_SUSPENDED` | output while suspended | The writer is suspended and cannot accept output. Resume it first. | `packages/sytui/src/host/writer.ts` |
| <a id="sytui_writer_transaction_limit"></a>`SYTUI_WRITER_TRANSACTION_LIMIT` | … recovery bytes | A write transaction is larger than the limit. Split the output into smaller transactions. | `packages/sytui/src/host/writer.ts` |
