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
	"errors"
	"runtime"
)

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

// NewSession opens a session on runtime. It is a convenience equivalent to
// Runtime.OpenSession.
func NewSession(runtimeOwner *Runtime, dimensions ...uint16) (*Session, error) {
	if runtimeOwner == nil {
		return nil, &Error{Code: StatusInvalidHandle}
	}
	return runtimeOwner.OpenSession(dimensions...)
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
