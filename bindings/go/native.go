package sytui

/*
#cgo CFLAGS: -I${SRCDIR}/../../crates/sytui-cabi/include
#cgo LDFLAGS: -L${SRCDIR}/../../target/debug -lsytui_cabi
#cgo darwin LDFLAGS: -Wl,-rpath,${SRCDIR}/../../target/debug
#cgo linux LDFLAGS: -Wl,-rpath,${SRCDIR}/../../target/debug
#include "sytui_cabi.h"
*/
import "C"

import (
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"sync"
	"sync/atomic"
	"unsafe"
)

func statusError(status C.SytuiStatus, value C.SytuiError) error {
	code := Status(value.code)
	if code == StatusOK {
		code = Status(status)
	}
	if code == StatusOK {
		return nil
	}
	return &Error{
		Code:     code,
		Detail:   uint64(value.detail),
		Expected: uint64(value.expected),
		Actual:   uint64(value.actual),
	}
}

func cVersion(value Version) C.SytuiVersion {
	return C.SytuiVersion{major: C.uint16_t(value.Major), minor: C.uint16_t(value.Minor)}
}

// Runtime owns one Rust runtime allocation. It is safe to close a Runtime
// concurrently with OpenSession; operations already admitted to Rust retain
// their own native references.
type Runtime struct {
	mu  sync.Mutex
	ptr *C.SytuiRuntime
}

// NewRuntime negotiates the current ABI revision and creates a runtime. Pass
// one Version to request a specific compatible revision; omitting it uses
// CurrentVersion.
func NewRuntime(requested ...Version) (*Runtime, error) {
	version := CurrentVersion
	if len(requested) > 1 {
		return nil, invalidLimit(uint64(len(requested)), 1)
	}
	if len(requested) == 1 {
		version = requested[0]
	}
	var negotiated C.SytuiVersion
	var value C.SytuiError
	status := C.sytui_abi_negotiate(cVersion(version), &negotiated, &value)
	if err := statusError(status, value); err != nil {
		return nil, err
	}
	var ptr *C.SytuiRuntime
	value = C.SytuiError{}
	status = C.sytui_runtime_create(negotiated, &ptr, &value)
	if err := statusError(status, value); err != nil {
		return nil, err
	}
	if ptr == nil {
		return nil, &Error{Code: StatusInternalError}
	}
	runtimeOwner := &Runtime{ptr: ptr}
	runtime.SetFinalizer(runtimeOwner, (*Runtime).finalize)
	return runtimeOwner, nil
}

func (r *Runtime) finalize() {
	_ = r.Close()
}

// Close releases the native runtime. It is idempotent. Sessions opened before
// the call remain valid because the C ABI keeps their Rust runtime reference.
func (r *Runtime) Close() error {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ptr == nil {
		return nil
	}
	var value C.SytuiError
	ptr := r.ptr
	status := C.sytui_runtime_release(&ptr, &value)
	if err := statusError(status, value); err != nil {
		return err
	}
	r.ptr = nil
	runtime.SetFinalizer(r, nil)
	return nil
}

// Release is an alias for Close for callers that use C-style ownership names.
func (r *Runtime) Release() error { return r.Close() }

// OpenSession creates a headless session. With no dimensions it uses 80x24;
// otherwise exactly two non-zero dimensions are required.
func (r *Runtime) OpenSession(dimensions ...uint16) (*Session, error) {
	if r == nil {
		return nil, &Error{Code: StatusInvalidHandle}
	}
	columns, rows, err := sessionDimensions(dimensions)
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.ptr == nil {
		return nil, &Error{Code: StatusInvalidHandle}
	}
	var sessionPtr *C.SytuiSession
	var value C.SytuiError
	status := C.sytui_runtime_open_session_with_size(
		r.ptr,
		C.uint16_t(columns),
		C.uint16_t(rows),
		&sessionPtr,
		&value,
	)
	if err := statusError(status, value); err != nil {
		return nil, err
	}
	if sessionPtr == nil {
		return nil, &Error{Code: StatusInternalError}
	}
	callbacks, callbackErr := NewCallbackRegistry()
	if callbackErr != nil {
		var cleanup C.SytuiError
		cleanupStatus := C.sytui_session_release(&sessionPtr, &cleanup)
		if cleanupError := statusError(cleanupStatus, cleanup); cleanupError != nil {
			return nil, errors.Join(callbackErr, cleanupError)
		}
		return nil, callbackErr
	}
	session := &Session{ptr: sessionPtr, callbacks: callbacks}
	runtime.SetFinalizer(session, (*Session).finalize)
	return session, nil
}

func sessionDimensions(dimensions []uint16) (uint16, uint16, error) {
	switch len(dimensions) {
	case 0:
		return 80, 24, nil
	case 2:
		if dimensions[0] == 0 || dimensions[1] == 0 {
			return 0, 0, &Error{Code: StatusInvalidArgument}
		}
		return dimensions[0], dimensions[1], nil
	default:
		return 0, 0, invalidLimit(uint64(len(dimensions)), 2)
	}
}

// NewSession opens a session on runtime. It is a convenience equivalent to
// Runtime.OpenSession.
func NewSession(runtimeOwner *Runtime, dimensions ...uint16) (*Session, error) {
	if runtimeOwner == nil {
		return nil, &Error{Code: StatusInvalidHandle}
	}
	return runtimeOwner.OpenSession(dimensions...)
}

// Session owns one Rust retained scene and its Go callback registry.
type Session struct {
	mu                      sync.Mutex
	ptr                     *C.SytuiSession
	callbacks               *CallbackRegistry
	transactions            atomic.Uint64
	lastAdmittedTransaction uint64
}

func (s *Session) finalize() {
	_ = s.Close()
}

func (s *Session) active() (*C.SytuiSession, error) {
	if s == nil || s.ptr == nil {
		return nil, &Error{Code: StatusInvalidHandle}
	}
	return s.ptr, nil
}

// Close closes and releases the native session and drops all callbacks. It is
// safe to call more than once and may run concurrently with submit/drain.
func (s *Session) Close() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	if s.ptr == nil {
		s.mu.Unlock()
		return nil
	}
	var value C.SytuiError
	status := C.sytui_session_close(s.ptr, &value)
	if err := statusError(status, value); err != nil {
		s.mu.Unlock()
		return err
	}
	ptr := s.ptr
	value = C.SytuiError{}
	status = C.sytui_session_release(&ptr, &value)
	if err := statusError(status, value); err != nil {
		s.mu.Unlock()
		return err
	}
	s.ptr = nil
	callbacks := s.callbacks
	s.mu.Unlock()
	runtime.SetFinalizer(s, nil)
	if callbacks != nil {
		callbacks.Close()
	}
	return nil
}

// Release is an alias for Close.
func (s *Session) Release() error { return s.Close() }

// SessionID returns the protocol identity needed to encode handles in a batch.
func (s *Session) SessionID() (uint64, error) {
	if s == nil {
		return 0, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return 0, err
	}
	var id C.uint64_t
	var value C.SytuiError
	status := C.sytui_session_id(ptr, &id, &value)
	if err := statusError(status, value); err != nil {
		return 0, err
	}
	return uint64(id), nil
}

// ID is an alias for SessionID.
func (s *Session) ID() (uint64, error) { return s.SessionID() }

// Snapshot copies the latest Rust-owned authority snapshot into Go memory.
// Scene, focus, semantic, input, and event values are all produced by Rust;
// this method only decodes the bounded JSON transport.
func (s *Session) Snapshot() (AuthoritySnapshot, error) {
	if s == nil {
		return AuthoritySnapshot{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return AuthoritySnapshot{}, err
	}
	var snapshot C.SytuiSnapshot
	var value C.SytuiError
	status := C.sytui_session_snapshot(ptr, &snapshot, &value)
	if err := statusError(status, value); err != nil {
		return AuthoritySnapshot{}, err
	}
	result, copyErr := copySnapshot(snapshot)
	releaseErr := releaseSnapshot(&snapshot)
	if copyErr != nil {
		return AuthoritySnapshot{}, copyErr
	}
	if releaseErr != nil {
		return AuthoritySnapshot{}, releaseErr
	}
	return result, nil
}

// DispatchKey routes one key through Rust's semantic dispatcher and returns
// the resulting authority snapshot. Modifiers use the names shift, alt,
// control, meta, super, and hyper.
func (s *Session) DispatchKey(key string, modifiers []string) (AuthoritySnapshot, error) {
	if len(key) == 0 || len(key) > NativeWireMaxTextBytes {
		return AuthoritySnapshot{}, fmt.Errorf("sytui: key length is outside the native limit")
	}
	bits, err := modifierBits(modifiers)
	if err != nil {
		return AuthoritySnapshot{}, err
	}
	if s == nil {
		return AuthoritySnapshot{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return AuthoritySnapshot{}, err
	}
	var snapshot C.SytuiSnapshot
	var value C.SytuiError
	keyBytes := []byte(key)
	status := C.sytui_session_dispatch_key(
		ptr,
		bytesPointer(keyBytes),
		C.uint64_t(len(keyBytes)),
		C.uint16_t(bits),
		&snapshot,
		&value,
	)
	runtime.KeepAlive(keyBytes)
	if err := statusError(status, value); err != nil {
		return AuthoritySnapshot{}, err
	}
	result, copyErr := copySnapshot(snapshot)
	releaseErr := releaseSnapshot(&snapshot)
	if copyErr != nil {
		return AuthoritySnapshot{}, copyErr
	}
	if releaseErr != nil {
		return AuthoritySnapshot{}, releaseErr
	}
	return result, nil
}

// DispatchFocus routes one generation-scoped focus transition through Rust's
// semantic dispatcher and returns the resulting authority snapshot. A blur
// may pass node and generation as zero to clear the current focus.
func (s *Session) DispatchFocus(node, generation uint64, focused bool) (AuthoritySnapshot, error) {
	if s == nil {
		return AuthoritySnapshot{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return AuthoritySnapshot{}, err
	}
	var snapshot C.SytuiSnapshot
	var value C.SytuiError
	status := C.sytui_session_dispatch_focus(
		ptr,
		C.uint64_t(node),
		C.uint64_t(generation),
		C.uint8_t(boolByte(focused)),
		&snapshot,
		&value,
	)
	if err := statusError(status, value); err != nil {
		return AuthoritySnapshot{}, err
	}
	result, copyErr := copySnapshot(snapshot)
	releaseErr := releaseSnapshot(&snapshot)
	if copyErr != nil {
		return AuthoritySnapshot{}, copyErr
	}
	if releaseErr != nil {
		return AuthoritySnapshot{}, releaseErr
	}
	return result, nil
}

func modifierBits(modifiers []string) (uint16, error) {
	var bits uint16
	for _, modifier := range modifiers {
		var bit uint16
		switch modifier {
		case "shift":
			bit = 1
		case "alt":
			bit = 2
		case "control", "ctrl":
			bit = 4
		case "meta":
			bit = 8
		case "super":
			bit = ModifierSuper
		case "hyper":
			bit = ModifierHyper
		default:
			return 0, fmt.Errorf("sytui: unsupported modifier %q", modifier)
		}
		if bits&bit != 0 {
			return 0, fmt.Errorf("sytui: duplicate modifier %q", modifier)
		}
		bits |= bit
	}
	return bits, nil
}

func copySnapshot(snapshot C.SytuiSnapshot) (AuthoritySnapshot, error) {
	if uint64(snapshot.len) > uint64(maxInt()) || snapshot.len == 0 || snapshot.bytes == nil {
		return AuthoritySnapshot{}, &Error{Code: StatusInternalError}
	}
	bytes := unsafe.Slice((*byte)(unsafe.Pointer(snapshot.bytes)), int(snapshot.len))
	var result AuthoritySnapshot
	if err := json.Unmarshal(bytes, &result); err != nil {
		return AuthoritySnapshot{}, fmt.Errorf("sytui: decode native snapshot: %w", err)
	}
	return result, nil
}

func releaseSnapshot(snapshot *C.SytuiSnapshot) error {
	var value C.SytuiError
	status := C.sytui_snapshot_release(snapshot, &value)
	return statusError(status, value)
}

func bytesPointer(bytes []byte) *C.uint8_t {
	if len(bytes) == 0 {
		return nil
	}
	return (*C.uint8_t)(unsafe.Pointer(&bytes[0]))
}

func (s *Session) allocateTransaction() (uint64, error) {
	if s == nil {
		return 0, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.active(); err != nil {
		return 0, err
	}
	return s.nextTransactionLocked()
}

func (s *Session) nextTransactionLocked() (uint64, error) {
	current := s.transactions.Load()
	if current == ^uint64(0) {
		return 0, ErrTransactionExhausted
	}
	next := current + 1
	s.transactions.Store(next)
	return next, nil
}

func (s *Session) observeTransactionLocked(transaction uint64) {
	s.reserveTransactionLocked(transaction)
	if transaction > s.lastAdmittedTransaction {
		s.lastAdmittedTransaction = transaction
	}
}

func (s *Session) reserveTransactionLocked(transaction uint64) {
	if transaction == 0 {
		return
	}
	for {
		current := s.transactions.Load()
		if transaction <= current || s.transactions.CompareAndSwap(current, transaction) {
			return
		}
	}
}

// Submit submits one complete encoded semantic mutation batch. The byte slice
// is borrowed only for the duration of this call.
func (s *Session) Submit(batch []byte) (CommitReceipt, error) {
	if uint64(len(batch)) > MaxBatchBytes {
		return CommitReceipt{}, invalidLimit(uint64(len(batch)), MaxBatchBytes)
	}
	if s == nil {
		return CommitReceipt{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.submitLocked(batch, false)
}

// submitLocked crosses the C ABI while the session lock is held. Callers must
// hold s.mu so transaction allocation and native admission stay one ordered
// operation.
func (s *Session) submitLocked(bytes []byte, cellFrame bool) (CommitReceipt, error) {
	ptr, err := s.active()
	if err != nil {
		return CommitReceipt{}, err
	}
	var receipt C.SytuiCommitReceipt
	var value C.SytuiError
	var status C.SytuiStatus
	if cellFrame {
		status = C.sytui_session_submit_cell_frame(
			ptr,
			bytesPointer(bytes),
			C.uint64_t(len(bytes)),
			&receipt,
			&value,
		)
	} else {
		status = C.sytui_session_submit(
			ptr,
			bytesPointer(bytes),
			C.uint64_t(len(bytes)),
			&receipt,
			&value,
		)
	}
	runtime.KeepAlive(bytes)
	if err := statusError(status, value); err != nil {
		return CommitReceipt{}, err
	}
	s.observeTransactionLocked(uint64(receipt.transaction))
	return CommitReceipt{
		Accepted:    receipt.accepted != 0,
		Woke:        receipt.woke != 0,
		Queued:      uint32(receipt.queued),
		Transaction: uint64(receipt.transaction),
	}, nil
}

// submitBuilt admits a transaction built under the session lock. A non-zero
// reserved identity is reused only when it is still the session baseline;
// otherwise the prepared payload is rebased to the next identity before the
// native call. The builder must not call back into this session.
func (s *Session) submitBuilt(reserved uint64, cellFrame bool, build func(uint64) ([]byte, error)) (CommitReceipt, error) {
	if s == nil {
		return CommitReceipt{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, err := s.active(); err != nil {
		return CommitReceipt{}, err
	}
	transaction := reserved
	if transaction == 0 || transaction != s.transactions.Load() || transaction <= s.lastAdmittedTransaction {
		var err error
		transaction, err = s.nextTransactionLocked()
		if err != nil {
			return CommitReceipt{}, err
		}
	}
	bytes, err := build(transaction)
	if err != nil {
		return CommitReceipt{}, err
	}
	maximum := MaxBatchBytes
	if cellFrame {
		maximum = MaxCellFrameBytes
	}
	if uint64(len(bytes)) > maximum {
		return CommitReceipt{}, invalidLimit(uint64(len(bytes)), maximum)
	}
	return s.submitLocked(bytes, cellFrame)
}

// SubmitCellFrame submits one complete external cell-frame snapshot. The
// frame bytes are borrowed only for the duration of this call and cross cgo
// once as one coarse buffer.
func (s *Session) SubmitCellFrame(frame []byte) (CommitReceipt, error) {
	if uint64(len(frame)) > MaxCellFrameBytes {
		return CommitReceipt{}, invalidLimit(uint64(len(frame)), MaxCellFrameBytes)
	}
	if s == nil {
		return CommitReceipt{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.submitLocked(frame, true)
}

// SubmitBatch is an explicit alias for Submit.
func (s *Session) SubmitBatch(batch []byte) (CommitReceipt, error) { return s.Submit(batch) }

// DrainEvents copies at most maximum completed commit events. With no limit it
// drains the largest value accepted by the C ABI.
func (s *Session) DrainEvents(maximum ...uint32) ([]CommitEvent, error) {
	max, err := optionalUint32Limit(maximum)
	if err != nil {
		return nil, err
	}
	if s == nil {
		return nil, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return nil, err
	}
	var drain C.SytuiEventDrain
	var value C.SytuiError
	status := C.sytui_session_drain_events(ptr, C.uint32_t(max), &drain, &value)
	if err := statusError(status, value); err != nil {
		return nil, err
	}
	events, copyErr := copyCommitEvents(drain)
	releaseErr := releaseEventDrain(&drain)
	if copyErr != nil {
		return nil, copyErr
	}
	if releaseErr != nil {
		return nil, releaseErr
	}
	return events, nil
}

func copyCommitEvents(drain C.SytuiEventDrain) ([]CommitEvent, error) {
	if drain.len == 0 {
		if drain.events != nil {
			return nil, &Error{Code: StatusInternalError}
		}
		return []CommitEvent{}, nil
	}
	if drain.events == nil {
		return nil, &Error{Code: StatusInternalError}
	}
	if uint64(drain.len) > uint64(maxInt()) {
		return nil, &Error{Code: StatusInternalError}
	}
	values := unsafe.Slice((*C.SytuiEvent)(unsafe.Pointer(drain.events)), int(drain.len))
	events := make([]CommitEvent, len(values))
	for index, value := range values {
		events[index] = CommitEvent{
			Transaction: uint64(value.transaction),
			NodeCount:   uint64(value.node_count),
			Revision:    uint64(value.revision),
			Columns:     uint16(value.columns),
			Rows:        uint16(value.rows),
			Noop:        value.noop != 0,
			OutputBytes: uint64(value.output_bytes),
		}
	}
	return events, nil
}

func releaseEventDrain(drain *C.SytuiEventDrain) error {
	var value C.SytuiError
	status := C.sytui_event_drain_release(drain, &value)
	return statusError(status, value)
}

// DrainOutput copies at most maximum output bytes and preserves transaction
// provenance. With no limit it uses the largest uint64 accepted by the C ABI.
func (s *Session) DrainOutput(maximum ...uint64) (Output, error) {
	max, err := optionalUint64Limit(maximum)
	if err != nil {
		return Output{}, err
	}
	if s == nil {
		return Output{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return Output{}, err
	}
	var output C.SytuiOutput
	var value C.SytuiError
	status := C.sytui_session_drain_output(ptr, C.uint64_t(max), &output, &value)
	if err := statusError(status, value); err != nil {
		return Output{}, err
	}
	result, copyErr := copyOutput(output)
	releaseErr := releaseOutput(&output)
	if copyErr != nil {
		return Output{}, copyErr
	}
	if releaseErr != nil {
		return Output{}, releaseErr
	}
	return result, nil
}

// DrainCellFrame copies the latest retained external cell frame and releases
// its Rust-owned storage before returning.
func (s *Session) DrainCellFrame() (Output, error) {
	if s == nil {
		return Output{}, &Error{Code: StatusInvalidHandle}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	ptr, err := s.active()
	if err != nil {
		return Output{}, err
	}
	var output C.SytuiOutput
	var value C.SytuiError
	status := C.sytui_session_drain_cell_frame(ptr, &output, &value)
	if err := statusError(status, value); err != nil {
		return Output{}, err
	}
	result, copyErr := copyOutput(output)
	releaseErr := releaseOutput(&output)
	if copyErr != nil {
		return Output{}, copyErr
	}
	if releaseErr != nil {
		return Output{}, releaseErr
	}
	return result, nil
}

func copyOutput(output C.SytuiOutput) (Output, error) {
	if uint64(output.len) > uint64(maxInt()) {
		return Output{}, &Error{Code: StatusInternalError}
	}
	if output.len != 0 && output.bytes == nil {
		return Output{}, &Error{Code: StatusInternalError}
	}
	bytes := make([]byte, int(output.len))
	if len(bytes) > 0 {
		copy(bytes, unsafe.Slice((*byte)(unsafe.Pointer(output.bytes)), len(bytes)))
	}
	return Output{
		Bytes:       bytes,
		Transaction: uint64(output.transaction),
		Offset:      uint64(output.offset),
		Total:       uint64(output.total),
	}, nil
}

func releaseOutput(output *C.SytuiOutput) error {
	var value C.SytuiError
	status := C.sytui_output_release(output, &value)
	return statusError(status, value)
}

// Callbacks returns the Go-owned callback registry associated with the session.
func (s *Session) Callbacks() *CallbackRegistry {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.callbacks
}

// CallbackRegistry returns the session callback registry. It is an explicit
// spelling of Callbacks for callers that prefer noun-like accessors.
func (s *Session) CallbackRegistry() *CallbackRegistry { return s.Callbacks() }

func optionalUint32Limit(values []uint32) (uint32, error) {
	if len(values) > 1 {
		return 0, invalidLimit(uint64(len(values)), 1)
	}
	if len(values) == 0 {
		return ^uint32(0), nil
	}
	return values[0], nil
}

func optionalUint64Limit(values []uint64) (uint64, error) {
	if len(values) > 1 {
		return 0, invalidLimit(uint64(len(values)), 1)
	}
	if len(values) == 0 {
		return uint64(maxInt()), nil
	}
	return values[0], nil
}

func maxInt() int {
	return int(^uint(0) >> 1)
}
