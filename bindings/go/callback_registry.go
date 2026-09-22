package sytui

import (
	"errors"
	"fmt"
	"runtime"
)

// NewCallbackRegistry creates a bounded callback registry.
func NewCallbackRegistry(options ...CallbackOptions) (*CallbackRegistry, error) {
	if len(options) > 1 {
		return nil, fmt.Errorf("%w: one options value is allowed", ErrInvalidLimit)
	}
	var selected CallbackOptions
	if len(options) == 1 {
		selected = options[0]
	}
	selected, err := normalizeCallbackOptions(selected)
	if err != nil {
		return nil, err
	}
	return &CallbackRegistry{
		entries:        make(map[uint64]*callbackEntry),
		nextToken:      1,
		maxCallbacks:   selected.MaxCallbacks,
		maxPending:     selected.MaxPending,
		maxPerDispatch: selected.MaxPerDispatch,
		wake:           make(chan struct{}, 1),
		dispatchWake:   make(chan struct{}, 1),
	}, nil
}

// NewRegistry is an alias for NewCallbackRegistry.
func NewRegistry(options ...CallbackOptions) (*CallbackRegistry, error) {
	return NewCallbackRegistry(options...)
}

// Register adds a callback and returns an opaque cancellation handle. An
// optional target restricts delivery to one generation-checked node.
func (r *CallbackRegistry) Register(callback Callback, target ...*Target) (*CallbackHandle, error) {
	return r.register(0, callback, target...)
}

// RegisterCallback is an explicit alias for Register.
func (r *CallbackRegistry) RegisterCallback(callback Callback, target ...*Target) (*CallbackHandle, error) {
	return r.Register(callback, target...)
}

// RegisterWithToken registers a callback under a token already embedded in a
// mutation tree.
func (r *CallbackRegistry) RegisterWithToken(token uint64, callback Callback, target ...*Target) (*CallbackHandle, error) {
	return r.register(token, callback, target...)
}

func (r *CallbackRegistry) register(token uint64, callback Callback, target ...*Target) (*CallbackHandle, error) {
	if callback == nil {
		return nil, ErrNilCallback
	}
	selectedTarget, err := cloneTarget(target)
	if err != nil {
		return nil, err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return nil, ErrCallbackClosed
	}
	if token == 0 {
		token = r.allocateTokenLocked()
		if token == 0 {
			return nil, errors.New("sytui: callback token space is exhausted")
		}
	}
	if _, exists := r.entries[token]; exists {
		return nil, fmt.Errorf("sytui: callback token %d is already registered", token)
	}
	if len(r.entries) >= r.maxCallbacks {
		return nil, fmt.Errorf("%w: callback registry limit %d was exceeded", ErrInvalidLimit, r.maxCallbacks)
	}
	entry := &callbackEntry{token: token, callback: callback, target: selectedTarget}
	r.entries[token] = entry
	handle := &CallbackHandle{registry: r, entry: entry, token: token}
	runtime.SetFinalizer(handle, (*CallbackHandle).finalize)
	return handle, nil
}

func (r *CallbackRegistry) allocateTokenLocked() uint64 {
	start := r.nextToken
	if start == 0 {
		start = 1
	}
	token := start
	for {
		if token != 0 {
			if _, exists := r.entries[token]; !exists {
				r.nextToken = token + 1
				if r.nextToken == 0 {
					r.nextToken = 1
				}
				return token
			}
		}
		token++
		if token == 0 {
			token = 1
		}
		if token == start {
			return 0
		}
	}
}

// Pending returns the number of queued callback events.
func (r *CallbackRegistry) Pending() int {
	if r == nil {
		return 0
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.queue)
}

// Size returns the number of registered callbacks.
func (r *CallbackRegistry) Size() int {
	if r == nil {
		return 0
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.entries)
}

// Closed reports whether Close has been called.
func (r *CallbackRegistry) Closed() bool {
	if r == nil {
		return true
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closed
}

// LastError returns the latest recovered callback panic, if any.
func (r *CallbackRegistry) LastError() string {
	if r == nil {
		return ""
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.lastError
}

// ClearError forgets the latest recovered callback panic.
func (r *CallbackRegistry) ClearError() {
	if r == nil {
		return
	}
	r.mu.Lock()
	r.lastError = ""
	r.mu.Unlock()
}
