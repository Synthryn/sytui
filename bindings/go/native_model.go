package sytui

/*
#include "sytui_cabi.h"
*/
import "C"

import (
	"encoding/json"
	"fmt"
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

// Session owns one Rust retained scene and its Go callback registry.
type Session struct {
	mu                      sync.Mutex
	ptr                     *C.SytuiSession
	callbacks               *CallbackRegistry
	transactions            atomic.Uint64
	lastAdmittedTransaction uint64
}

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
