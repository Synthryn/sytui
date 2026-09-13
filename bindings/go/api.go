package sytui

import (
	"errors"
	"fmt"
)

const (
	// ABIMajor is the major C ABI revision.
	ABIMajor uint16 = 0
	// ABIMinMinor is the oldest C ABI minor revision accepted by the runtime.
	ABIMinMinor uint16 = 3
	// ABIMinor is the current C ABI minor revision.
	ABIMinor uint16 = 5
	// MaxBatchBytes is the maximum encoded mutation batch accepted by Rust.
	MaxBatchBytes uint64 = NativeWireMaxBatchBytes
)

// Version identifies a C ABI revision.
type Version struct {
	Major uint16
	Minor uint16
}

// CurrentVersion is the version negotiated by NewRuntime when no version is
// supplied.
var CurrentVersion = Version{Major: ABIMajor, Minor: ABIMinor}

// Status is a status returned by a C ABI operation.
type Status uint32

const (
	StatusOK                  Status = 0
	StatusInvalidArgument     Status = 1
	StatusInvalidHandle       Status = 2
	StatusIncompatibleVersion Status = 3
	StatusInvalidBuffer       Status = 4
	StatusProtocolError       Status = 5
	StatusRuntimeError        Status = 6
	StatusQueueFull           Status = 7
	StatusAllocationFailed    Status = 8
	StatusInternalError       Status = 9
	StatusPanic               Status = 10
)

var (
	// ErrClosed is returned by Is when a native owner has already been closed.
	ErrClosed = errors.New("sytui: owner is closed")
	// ErrInvalidLimit identifies a caller-supplied limit outside the C ABI
	// range.
	ErrInvalidLimit = errors.New("sytui: invalid limit")
	// ErrTransactionExhausted identifies a session that has no remaining
	// monotonic transaction identity.
	ErrTransactionExhausted = errors.New("sytui: transaction identity exhausted")
)

var statusNames = map[Status]string{
	StatusOK:                  "ok",
	StatusInvalidArgument:     "invalid argument",
	StatusInvalidHandle:       "invalid handle",
	StatusIncompatibleVersion: "incompatible version",
	StatusInvalidBuffer:       "invalid buffer",
	StatusProtocolError:       "protocol error",
	StatusRuntimeError:        "runtime error",
	StatusQueueFull:           "queue full",
	StatusAllocationFailed:    "allocation failed",
	StatusInternalError:       "internal error",
	StatusPanic:               "panic contained",
}

// Error is the fixed-width error payload returned by the C ABI.
type Error struct {
	Code     Status
	Detail   uint64
	Expected uint64
	Actual   uint64
}

func (e *Error) Error() string {
	if e == nil {
		return "sytui: native error"
	}
	name, ok := statusNames[e.Code]
	if !ok {
		name = fmt.Sprintf("status %d", e.Code)
	}
	if e.Detail != 0 || e.Expected != 0 || e.Actual != 0 {
		return fmt.Sprintf("sytui: %s (detail=%d expected=%d actual=%d)", name, e.Detail, e.Expected, e.Actual)
	}
	return "sytui: " + name
}

func (e *Error) Is(target error) bool {
	return target == ErrClosed && e != nil && e.Code == StatusInvalidHandle
}

func invalidLimit(actual, maximum uint64) error {
	return &Error{Code: StatusInvalidArgument, Expected: maximum, Actual: actual}
}

// CommitReceipt acknowledges one submitted mutation batch.
type CommitReceipt struct {
	Accepted    bool
	Woke        bool
	Queued      uint32
	Transaction uint64
}

// CommitEvent describes one completed native commit.
type CommitEvent struct {
	Transaction uint64
	NodeCount   uint64
	Revision    uint64
	Columns     uint16
	Rows        uint16
	Noop        bool
	OutputBytes uint64
}

// Output is one Rust-owned output chunk copied into Go memory before return.
type Output struct {
	Bytes       []byte
	Transaction uint64
	Offset      uint64
	Total       uint64
}

// AuthoritySnapshot is the read-only Rust authority after a committed scene
// or input dispatch. The Go binding does not derive these values locally.
type AuthoritySnapshot struct {
	Scene            SceneSnapshot    `json:"scene"`
	Style            StyleSnapshot    `json:"style"`
	Focus            FocusSnapshot    `json:"focus"`
	Input            *InputSnapshot   `json:"input"`
	SemanticSnapshot SemanticSnapshot `json:"semanticSnapshot"`
	Events           []EventSnapshot  `json:"events"`
}

type SceneSnapshot struct {
	RootID string              `json:"rootId"`
	Nodes  []SceneNodeSnapshot `json:"nodes"`
}

type SceneNodeSnapshot struct {
	ID       string   `json:"id"`
	Kind     string   `json:"kind"`
	Children []string `json:"children"`
	Text     *string  `json:"text,omitempty"`
}

type StyleSnapshot struct {
	Classes []string `json:"classes"`
}

type FocusSnapshot struct {
	FocusedNodeID *string  `json:"focusedNodeId"`
	Order         []string `json:"order"`
	Scope         string   `json:"scope"`
}

type InputSnapshot struct {
	CommandID string   `json:"commandId"`
	Key       string   `json:"key"`
	Modifiers []string `json:"modifiers"`
	Outcome   string   `json:"outcome"`
	Route     string   `json:"route"`
}

type SemanticSnapshot struct {
	Spec              SemanticSpec             `json:"spec"`
	SessionGeneration string                   `json:"sessionGeneration"`
	Revision          string                   `json:"revision"`
	FocusedNodeID     *string                  `json:"focusedNodeId"`
	Nodes             []SemanticNodeSnapshot   `json:"nodes"`
	TextualProjection []SemanticTextProjection `json:"textualProjection"`
	LiveUpdates       []SemanticLiveUpdate     `json:"liveUpdates"`
	FullResync        bool                     `json:"fullResync"`
}

type SemanticSpec struct {
	ContractID string `json:"contractId"`
	Revision   string `json:"revision"`
}

type SemanticNodeSnapshot struct {
	Actions       []string              `json:"actions"`
	Bounds        any                   `json:"bounds"`
	Description   *string               `json:"description"`
	ID            string                `json:"id"`
	Name          string                `json:"name"`
	ParentID      *string               `json:"parentId"`
	Redacted      bool                  `json:"redacted"`
	Relationships []string              `json:"relationships"`
	Role          string                `json:"role"`
	State         SemanticStateSnapshot `json:"state"`
	TextRange     *SemanticTextRange    `json:"textRange"`
	Value         *string               `json:"value"`
}

type SemanticStateSnapshot struct {
	Checked  *bool `json:"checked"`
	Disabled bool  `json:"disabled"`
	Expanded *bool `json:"expanded"`
	Selected bool  `json:"selected"`
}

type SemanticTextRange struct {
	Start uint32 `json:"start"`
	End   uint32 `json:"end"`
}

type SemanticTextProjection struct {
	NodeID string `json:"nodeId"`
	Order  uint32 `json:"order"`
	Text   string `json:"text"`
}

type SemanticLiveUpdate struct {
	NodeID     string `json:"nodeId"`
	Politeness string `json:"politeness"`
	Text       string `json:"text"`
}

type EventSnapshot struct {
	Kind       string   `json:"kind"`
	Key        string   `json:"key,omitempty"`
	Modifiers  []string `json:"modifiers,omitempty"`
	Sequence   string   `json:"sequence"`
	TargetID   string   `json:"targetId,omitempty"`
	ActionID   string   `json:"actionId,omitempty"`
	CommandID  string   `json:"commandId,omitempty"`
	InputRoute string   `json:"inputRoute,omitempty"`
	Outcome    string   `json:"outcome,omitempty"`
}
