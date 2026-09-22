#ifndef SYTUI_CABI_H
#define SYTUI_CABI_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SYTUI_C_ABI_MAJOR UINT16_C(0)
#define SYTUI_C_ABI_MIN_MINOR UINT16_C(3)
#define SYTUI_C_ABI_MINOR UINT16_C(5)
#define SYTUI_MAX_BATCH_BYTES UINT64_C(1048576)
#define SYTUI_MAX_SNAPSHOT_BYTES UINT64_C(1048576)
#define SYTUI_CELL_FRAME_MAJOR UINT16_C(0)
#define SYTUI_CELL_FRAME_MINOR UINT16_C(2)
#define SYTUI_CELL_FRAME_HEADER_BYTES UINT16_C(104)
#define SYTUI_CELL_FRAME_PROFILE_HASH_BYTES UINT16_C(64)
#define SYTUI_CELL_FRAME_DEFAULT_UNICODE_PROFILE_HASH \
    "cd006bbe3a24d5834634e93e0dd679d8f04f050371d7aa8f07e553642d8a9a47"
#define SYTUI_CELL_FRAME_CJK_WIDE_UNICODE_PROFILE_HASH \
    "32bc84e3c54a0541a03eb05769af803f4c2dd17a037fb062341da903aed4793f"
#define SYTUI_C_ABI_MANIFEST_DIGEST "443158dd24cc9971e8be60621b20c9eb96c603ba6c37b46d7b90d416e5457a6c"

typedef uint32_t SytuiStatus;

#define SYTUI_STATUS_OK UINT32_C(0)
#define SYTUI_STATUS_INVALID_ARGUMENT UINT32_C(1)
#define SYTUI_STATUS_INVALID_HANDLE UINT32_C(2)
#define SYTUI_STATUS_INCOMPATIBLE_VERSION UINT32_C(3)
#define SYTUI_STATUS_INVALID_BUFFER UINT32_C(4)
#define SYTUI_STATUS_PROTOCOL_ERROR UINT32_C(5)
#define SYTUI_STATUS_RUNTIME_ERROR UINT32_C(6)
#define SYTUI_STATUS_QUEUE_FULL UINT32_C(7)
#define SYTUI_STATUS_ALLOCATION_FAILED UINT32_C(8)
#define SYTUI_STATUS_INTERNAL_ERROR UINT32_C(9)
#define SYTUI_STATUS_PANIC UINT32_C(10)

/* This pre-1.0 contract may retire incompatible historical minor revisions;
 * callers must negotiate the explicitly supported range. */
typedef struct SytuiVersion {
    uint16_t major;
    uint16_t minor;
} SytuiVersion;

typedef struct SytuiError {
    SytuiStatus code;
    uint32_t reserved;
    uint64_t detail;
    uint64_t expected;
    uint64_t actual;
} SytuiError;

typedef struct SytuiCommitReceipt {
    uint8_t accepted;
    uint8_t woke;
    uint16_t reserved;
    uint32_t queued;
    uint64_t transaction;
} SytuiCommitReceipt;

typedef struct SytuiEvent {
    uint64_t transaction;
    uint64_t node_count;
    uint64_t revision;
    uint16_t columns;
    uint16_t rows;
    uint8_t noop;
    uint8_t reserved;
    uint64_t output_bytes;
} SytuiEvent;

/* Rust-owned result. Do not modify `events` or `len` before release; the
 * returned array remains readable until sytui_event_drain_release clears the
 * descriptor. */
typedef struct SytuiEventDrain {
    SytuiEvent *events;
    uint32_t len;
} SytuiEventDrain;

/* Rust-owned result. Do not modify `bytes` or `len` before release; the
 * returned bytes remain readable until sytui_output_release clears the
 * descriptor. */
typedef struct SytuiOutput {
    uint8_t *bytes;
    uint64_t len;
    uint64_t transaction;
    uint64_t offset;
    uint64_t total;
} SytuiOutput;

/* Rust-owned UTF-8 JSON authority snapshot returned by the read-only
 * observability APIs. Do not modify `bytes` or `len` before release; the
 * returned bytes remain readable until sytui_snapshot_release clears the
 * descriptor. */
typedef struct SytuiSnapshot {
    uint8_t *bytes;
    uint64_t len;
} SytuiSnapshot;

typedef struct SytuiRuntime SytuiRuntime;
typedef struct SytuiSession SytuiSession;

/* Pointer and concurrency requirements apply to every API call:
 * - Each non-null pointer argument must reference properly aligned, valid
 *   storage of its declared type for the duration of the call; input-buffer
 *   pointers must reference readable bytes for their declared length.
 * - Do not modify input-buffer bytes while a call uses them. Each input byte
 *   range must be disjoint from every writable argument.
 * - Writable pointer arguments, including optional error storage, output
 *   storage, and caller-owned handle pointer slots, must not overlap one
 *   another or the storage of any runtime or session handle passed to or
 *   consumed by the call. While a call is active, do not modify its input bytes
 *   or access its writable storage through another reference.
 * - True write-only output arguments need not be initialized before the call.
 *   Owner pointer output slots are input/output storage, not write-only: the
 *   `out` slots passed to `sytui_runtime_create`, `sytui_runtime_open_session`,
 *   and `sytui_runtime_open_session_with_size` must be initialized to NULL.
 *   The `runtime` slot passed to `sytui_runtime_release` and `session` slot
 *   passed to `sytui_session_release` must be initialized to NULL or a live
 *   owner pointer returned by the matching create/open function.
 * - A runtime or session handle used by an operation must remain allocated
 *   until that operation returns. Its matching release call consumes the
 *   handle. Do not release a handle while another call is using it, or
 *   concurrently modify a caller-owned handle pointer slot.
 *
 * Concurrent operations on the same live session are synchronized and
 * supported when each call follows these storage requirements. Releasing a
 * handle concurrently with a call using it is not supported. The Rust
 * declarations are unsafe for Rust callers for these reasons; C callers must
 * uphold the same preconditions. */

/* The error pointer is optional. A non-null pointer is overwritten on every
 * call and contains only fixed-width fields. */
SytuiStatus sytui_abi_version(SytuiVersion *out, SytuiError *error);
SytuiStatus sytui_abi_negotiate(
    SytuiVersion requested,
    SytuiVersion *out,
    SytuiError *error
);
const char *sytui_status_message(SytuiStatus status);
const uint8_t *sytui_status_message_bytes(SytuiStatus status, uint32_t *length);

SytuiStatus sytui_runtime_create(
    SytuiVersion requested,
    SytuiRuntime **out,
    SytuiError *error
);
SytuiStatus sytui_runtime_release(SytuiRuntime **runtime, SytuiError *error);

SytuiStatus sytui_runtime_open_session(
    SytuiRuntime *runtime,
    SytuiSession **out,
    SytuiError *error
);
SytuiStatus sytui_runtime_open_session_with_size(
    SytuiRuntime *runtime,
    uint16_t columns,
    uint16_t rows,
    SytuiSession **out,
    SytuiError *error
);
/* Returns the runtime-created protocol session ID used in batch handles. */
SytuiStatus sytui_session_id(
    SytuiSession *session,
    uint64_t *out,
    SytuiError *error
);
SytuiStatus sytui_session_close(SytuiSession *session, SytuiError *error);
SytuiStatus sytui_session_release(SytuiSession **session, SytuiError *error);

/* `batch` is borrowed for the duration of this synchronous call. */
SytuiStatus sytui_session_submit(
    SytuiSession *session,
    const uint8_t *batch,
    uint64_t batch_len,
    SytuiCommitReceipt *out,
    SytuiError *error
);

/* Return the latest Rust-owned retained scene, focus, semantic, input, and
 * dispatcher-event snapshot as bounded UTF-8 JSON. The descriptor remains
 * valid until sytui_snapshot_release. */
SytuiStatus sytui_session_snapshot(
    SytuiSession *session,
    SytuiSnapshot *out,
    SytuiError *error
);

/* Route one bounded UTF-8 key through the Rust semantic dispatcher and return
 * the resulting authority snapshot. `key` is borrowed for this call. The
 * modifier bits are SHIFT=1, ALT=2, CONTROL=4, META=8. */
SytuiStatus sytui_session_dispatch_key(
    SytuiSession *session,
    const uint8_t *key,
    uint64_t key_len,
    uint16_t modifiers,
    SytuiSnapshot *out,
    SytuiError *error
);
/* Route one generation-scoped focus transition through the Rust semantic
 * dispatcher. A focused target requires a live enabled focusable node and its
 * current generation. A blur may pass zero node and generation to clear the
 * current target. */
SytuiStatus sytui_session_dispatch_focus(
    SytuiSession *session,
    uint64_t node,
    uint64_t generation,
    uint8_t focused,
    SytuiSnapshot *out,
    SytuiError *error
);

/* `frame` is borrowed for the duration of this synchronous call. The
 * bounded SYTC frame header is: magic[4], revision major/minor (u16 LE),
 * transaction (u64 LE), scene revision (u64 LE), columns/rows (u16 LE),
 * cursor present (u8), cursor column/row (u16 LE), cursor visible (u8),
 * cursor shape (u8), reserved (u8), Unicode profile hash (64 lowercase
 * ASCII bytes), and row-major cell count (u32 LE).
 * Cell records contain kind/width (u8; empty=0, head=1, continuation=2),
 * foreground/background/attributes (u64 LE), text length (u32 LE), and UTF-8
 * text. The profile hash selects one exact pinned SyTUI Unicode profile;
 * unknown hashes are rejected. Rust queues complete panel frames but does not
 * interpret tcell widget semantics. */
SytuiStatus sytui_session_submit_cell_frame(
    SytuiSession *session,
    const uint8_t *frame,
    uint64_t frame_len,
    SytuiCommitReceipt *out,
    SytuiError *error
);
SytuiStatus sytui_session_drain_cell_frame(
    SytuiSession *session,
    SytuiOutput *out,
    SytuiError *error
);

/* The returned event array is Rust-owned until sytui_event_drain_release. */
SytuiStatus sytui_session_drain_events(
    SytuiSession *session,
    uint32_t maximum,
    SytuiEventDrain *out,
    SytuiError *error
);
SytuiStatus sytui_event_drain_release(SytuiEventDrain *drain, SytuiError *error);

/* The returned output bytes are Rust-owned until sytui_output_release. */
SytuiStatus sytui_session_drain_output(
    SytuiSession *session,
    uint64_t maximum,
    SytuiOutput *out,
    SytuiError *error
);
SytuiStatus sytui_output_release(SytuiOutput *output, SytuiError *error);
SytuiStatus sytui_snapshot_release(SytuiSnapshot *snapshot, SytuiError *error);

SytuiStatus sytui_error_clear(SytuiError *error);

#if defined(__cplusplus)
static_assert(sizeof(SytuiVersion) == 4, "SytuiVersion ABI drift");
static_assert(sizeof(SytuiError) == 32, "SytuiError ABI drift");
static_assert(sizeof(SytuiCommitReceipt) == 16, "SytuiCommitReceipt ABI drift");
static_assert(sizeof(SytuiEvent) == 40, "SytuiEvent ABI drift");
static_assert(sizeof(SytuiOutput) == 40, "SytuiOutput ABI drift");
static_assert(sizeof(SytuiSnapshot) == 16, "SytuiSnapshot ABI drift");
#else
_Static_assert(sizeof(SytuiVersion) == 4, "SytuiVersion ABI drift");
_Static_assert(sizeof(SytuiError) == 32, "SytuiError ABI drift");
_Static_assert(sizeof(SytuiCommitReceipt) == 16, "SytuiCommitReceipt ABI drift");
_Static_assert(sizeof(SytuiEvent) == 40, "SytuiEvent ABI drift");
_Static_assert(sizeof(SytuiOutput) == 40, "SytuiOutput ABI drift");
_Static_assert(sizeof(SytuiSnapshot) == 16, "SytuiSnapshot ABI drift");
#endif

#ifdef __cplusplus
}
#endif

#endif
