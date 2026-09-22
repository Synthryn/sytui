package sytui

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
)

const (
	MaxCallbacks        = 4_096
	MaxPendingCallbacks = 4_096
	DefaultMaxDispatch  = 32
)

var (
	ErrCallbackClosed = errors.New("sytui: callback registry is closed")
	ErrDispatchActive = errors.New("sytui: callback dispatch is already active")
	ErrWorkerStarted  = errors.New("sytui: callback worker is already started")
	ErrNilCallback    = errors.New("sytui: callback must not be nil")
)

// Callback is invoked for a key or command event admitted by a registry.
type Callback func(Event)

// CallbackOptions bounds callback registration, queued work, and one dispatch
// turn. Zero values select the documented defaults.
type CallbackOptions struct {
	MaxCallbacks   int
	MaxPending     int
	MaxPerDispatch int
}

type callbackEntry struct {
	token         uint64
	callback      Callback
	target        *Target
	targetVersion uint64
	cancelled     atomic.Bool
	invoke        sync.Mutex
}

type callbackWork struct {
	entry         *callbackEntry
	event         Event
	targetVersion uint64
}

// DispatchReport describes one bounded enqueue or dispatch operation.
type DispatchReport struct {
	Accepted   int
	Queued     int
	Dropped    int
	Ignored    int
	Dispatched int
	Errors     int
	Pending    int
	LastError  string
}

// CallbackRegistry owns callbacks and a bounded event queue. Token plus entry
// identity is the Go-side equivalent of a cgo.Handle; the C ABI never receives
// a Go pointer because callbacks are dispatched after event bytes are drained.
type CallbackRegistry struct {
	mu             sync.Mutex
	entries        map[uint64]*callbackEntry
	queue          []callbackWork
	nextToken      uint64
	maxCallbacks   int
	maxPending     int
	maxPerDispatch int
	closed         bool
	dispatching    bool
	lastError      string
	wake           chan struct{}
	dispatchWake   chan struct{}
	workerStarted  bool
	workerDone     chan struct{}
	workerCancel   context.CancelFunc
}

// CallbackHandle identifies one registration. Disposing a stale handle never
// removes a newer registration that reused the same token.
type CallbackHandle struct {
	registry *CallbackRegistry
	entry    *callbackEntry
	token    uint64
}
