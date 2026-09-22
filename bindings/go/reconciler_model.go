package sytui

import (
	"errors"
)

// NodeKind is the host kind understood by the small Go proof reconciler.
// Layout, style, and semantic projection remain Rust-owned.
type NodeKind string

const (
	KindView        NodeKind = "view"
	KindText        NodeKind = "text"
	KindInput       NodeKind = "input"
	KindCustomPaint NodeKind = "custom-paint"
)

var (
	ErrReconcilerClosed = errors.New("sytui: reconciler is closed")
	ErrDuplicateKey     = errors.New("sytui: duplicate sibling key")
	ErrInvalidNode      = errors.New("sytui: invalid node")
	ErrDraftLimit       = errors.New("sytui: reconciliation draft limit exceeded")
	ErrNoSession        = errors.New("sytui: reconciler has no session")
	ErrSessionBound     = errors.New("sytui: session-bound reconciler requires Submit")
	ErrPreparedStale    = errors.New("sytui: prepared reconciliation is stale")
)

// Node is the intentionally small, host-neutral tree accepted by Reconciler.
// CallbackToken is looked up by CallbackRegistry after an event batch is
// drained; no Go function crosses the C boundary.
type Node struct {
	Kind          NodeKind
	Key           string
	Text          string
	StyleClasses  string
	Properties    map[string]PropertyValue
	Styles        map[string]PropertyValue
	Children      []Node
	Component     string
	CallbackToken uint64
	ForceCell     bool
	CustomPaint   *CustomPaintNode
}

// View creates a view node with unkeyed children.
func View(children ...Node) Node { return Node{Kind: KindView, Children: children} }

// KeyedView creates a view node with a stable sibling key.
func KeyedView(key string, children ...Node) Node {
	return Node{Kind: KindView, Key: key, Children: children}
}

// Text creates a text node.
func Text(value string) Node { return Node{Kind: KindText, Text: value} }

// KeyedText creates a text node with a stable sibling key.
func KeyedText(key, value string) Node {
	return Node{Kind: KindText, Key: key, Text: value}
}

// Input creates a text-backed input node. Input editing and layout stay in
// the native runtime; this helper only gives the reconciler a stable host kind.
func Input(value string) Node { return Node{Kind: KindInput, Text: value} }

// KeyedInput creates a text-backed input node with a stable sibling key.
func KeyedInput(key, value string) Node {
	return Node{Kind: KindInput, Key: key, Text: value}
}

// CustomPaint creates a typed custom-paint host node. The value is encoded by
// the native tag-19 operation; rendering remains Rust-owned.
func CustomPaint(value CustomPaintNode) Node {
	return Node{Kind: KindCustomPaint, CustomPaint: &value}
}

// ForcedCell retains a custom-paint host node and uses the cell fallback from
// that same typed declaration. It does not duplicate fallback data in Go.
func ForcedCell(value CustomPaintNode) Node {
	return Node{Kind: KindCustomPaint, ForceCell: true, CustomPaint: &value}
}

// CustomPaintColor is an RGBA color in a typed custom-paint declaration.
type CustomPaintColor struct {
	Red, Green, Blue, Alpha uint8
}

// CustomPaintPoint is a signed point in custom-paint coordinates.
type CustomPaintPoint struct{ X, Y int32 }

// CustomPaintRect is a bounded output rectangle.
type CustomPaintRect struct {
	X, Y          int32
	Width, Height uint32
}

// CustomPaintPathCommandKind identifies one path command.
type CustomPaintPathCommandKind string

const (
	PathMoveTo  CustomPaintPathCommandKind = "move-to"
	PathLineTo  CustomPaintPathCommandKind = "line-to"
	PathQuadTo  CustomPaintPathCommandKind = "quad-to"
	PathCubicTo CustomPaintPathCommandKind = "cubic-to"
	PathClose   CustomPaintPathCommandKind = "close"
)

// CustomPaintPathCommand is a typed path command. Fields not used by Kind are
// ignored during encoding.
type CustomPaintPathCommand struct {
	Kind               CustomPaintPathCommandKind
	Point, Control, To CustomPaintPoint
	ControlA, ControlB CustomPaintPoint
}

// CustomPaintPayloadKind identifies one custom-paint payload schema.
type CustomPaintPayloadKind string

const (
	PaintSolid CustomPaintPayloadKind = "solid"
	PaintText  CustomPaintPayloadKind = "text"
	PaintPath  CustomPaintPayloadKind = "path"
)

// CustomPaintPayload is the typed visual payload carried by tag 19.
type CustomPaintPayload struct {
	Kind     CustomPaintPayloadKind
	Color    CustomPaintColor
	Text     string
	Commands []CustomPaintPathCommand
	Fill     CustomPaintColor
}

// CustomPaintCellFallbackKind identifies one cell fallback payload.
type CustomPaintCellFallbackKind string

const (
	FallbackSolid CustomPaintCellFallbackKind = "solid"
	FallbackText  CustomPaintCellFallbackKind = "text"
)

// CustomPaintCellFallback is the cell-safe fallback retained by a declaration.
type CustomPaintCellFallback struct {
	Kind                   CustomPaintCellFallbackKind
	Color                  CustomPaintColor
	Text                   string
	Foreground, Background CustomPaintColor
}

// CustomPaintFallbackKind identifies a cell fallback or capability requirement.
type CustomPaintFallbackKind string

const (
	PaintFallbackCell        CustomPaintFallbackKind = "cell"
	PaintFallbackUnsupported CustomPaintFallbackKind = "unsupported"
)

// CustomPaintFallback is either a cell fallback or a capability requirement.
type CustomPaintFallback struct {
	Kind       CustomPaintFallbackKind
	Capability string
	Cell       *CustomPaintCellFallback
}

// CustomPaintSemanticRole identifies semantic metadata retained with paint.
type CustomPaintSemanticRole string

const (
	PaintGraphic      CustomPaintSemanticRole = "graphic"
	PaintSemanticText CustomPaintSemanticRole = "text"
	PaintStatus       CustomPaintSemanticRole = "status"
	PaintImage        CustomPaintSemanticRole = "image"
)

// CustomPaintSemantics is semantic metadata independent of visual pixels.
type CustomPaintSemantics struct {
	Role                      CustomPaintSemanticRole
	Label, Value, Description string
	HasValue, HasDescription  bool
}

// CustomPaintNode is the complete typed custom-paint value accepted by the
// native tag-19 operation.
type CustomPaintNode struct {
	ID        string
	Revision  Version
	Payload   CustomPaintPayload
	Bounds    CustomPaintRect
	Clip      *CustomPaintRect
	Damage    CustomPaintRect
	Semantics CustomPaintSemantics
	Fallback  *CustomPaintFallback
}

// State is the small component input used by the proof. Values are copied by
// NewState so component renders cannot mutate caller-owned state accidentally.
type State struct {
	Revision uint64
	Values   map[string]string
}

// Component renders one host-neutral tree from one state snapshot.
type Component struct {
	Name   string
	Render func(State) Node
}

// MutationKind identifies one coarse mutation operation in the native wire.
type MutationKind uint8

const (
	maxStyleParameterSlots      = 64
	maxStyleParameterValueBytes = 4_096
	maxStyleParameterDimension  = 32_768
	maxStyleParameterPercent    = 100_000
	maxStyleParameterFlexWeight = 1_000_000
)

// PropertyValueKind identifies the wire representation of a host property or
// style value.
type PropertyValueKind uint8

const (
	PropertyValueBool PropertyValueKind = iota
	PropertyValueInteger
	PropertyValueText
	PropertyValueBytes
)

// PropertyValue is the bounded typed value carried by property and style
// mutations. Only the field selected by Kind is encoded.
type PropertyValue struct {
	Kind    PropertyValueKind
	Bool    bool
	Integer int64
	Text    string
	Bytes   []byte
}

// MutationValue is one of the protocol-native values accepted by Mutation.
// PropertyValue is used by property/style operations and StyleParameterValue
// is used by set-style-parameter.
type MutationValue interface{ mutationValue() }

func (PropertyValue) mutationValue() {}

func (StyleParameterValue) mutationValue() {}

// StyleParameterID identifies a program-owned style parameter slot.
type StyleParameterID struct {
	Program        uint64
	SlotOwner      uint64
	SlotGeneration uint32
	SlotIndex      uint32
}

// StyleParameterId is kept as a spelling alias for callers that do not use Go
// initialism conventions.
type StyleParameterId = StyleParameterID

// StyleParameterValueKind identifies the wire representation of a style
// parameter value.
type StyleParameterValueKind uint8

const (
	StyleParameterValueBool StyleParameterValueKind = iota
	StyleParameterValueInteger
	StyleParameterValueFixedPoint
	StyleParameterValueFraction
	StyleParameterValueLength
	StyleParameterValueColor
	StyleParameterValueSemanticColor
	StyleParameterValueText
	StyleParameterValueBytes
	StyleParameterValueEnum
)

// StyleParameterLengthKind identifies one canonical layout length form.
type StyleParameterLengthKind uint8

const (
	StyleParameterLengthAuto StyleParameterLengthKind = iota
	StyleParameterLengthFixed
	StyleParameterLengthPercent
	StyleParameterLengthFlex
)

// StyleParameterLength is the length payload of a style parameter value.
type StyleParameterLength struct {
	Kind   StyleParameterLengthKind
	Value  uint32
	Grow   uint32
	Shrink uint32
}

// StyleParameterSemanticColorKind identifies a terminal default or theme
// token semantic color.
type StyleParameterSemanticColorKind uint8

const (
	StyleParameterSemanticColorDefault StyleParameterSemanticColorKind = iota
	StyleParameterSemanticColorToken
)

// StyleParameterSemanticColor is the semantic-color payload of a style
// parameter value.
type StyleParameterSemanticColor struct {
	Kind  StyleParameterSemanticColorKind
	Token string
}

// StyleParameterValue is the complete typed value accepted by tag 17. Only
// the fields selected by Kind are encoded.
type StyleParameterValue struct {
	Kind StyleParameterValueKind

	Bool        bool
	Integer     int64
	Raw         int64
	Scale       uint8
	Numerator   int64
	Denominator uint64

	Length StyleParameterLength

	Red, Green, Blue, Alpha uint8

	SemanticColor StyleParameterSemanticColor
	Text          string
	Bytes         []byte
	Enum          string
}

// Mutation is the bounded public mutation contract. Property and style
// operations use Name and a PropertyValue in Value; text edits use Offset,
// Length, and Text; style-parameter updates use Parameter and a
// StyleParameterValue in Value.
type Mutation struct {
	Kind         MutationKind
	Handle       Handle
	Parent       Handle
	Child        Handle
	Before       Handle
	Name         string
	Value        MutationValue
	Text         string
	Offset       uint32
	Length       uint32
	StyleClasses string
	Parameter    StyleParameterID
	Token        uint64
	Transaction  uint64
	CustomPaint  *CustomPaintNode
}

// MutationBatch is a revisioned, atomic native mutation batch.
type MutationBatch struct {
	Revision   Version
	Operations []Mutation
}

// Handle identifies one retained host node in the native wire.
type Handle struct {
	Session    uint64
	Node       uint64
	Generation uint64
}

// HostHandle is the descriptive alias used by callers that prefer protocol
// terminology.
type HostHandle = Handle

// ReconcileStats reports one bounded tree walk and mutation emission.
type ReconcileStats struct {
	Visited         int
	Reused          int
	Created         int
	Updated         int
	Removed         int
	DraftLookups    int
	Reconciliations uint64
}

// ReconcileResult is one atomic mutation batch plus its current keyed handles.
type ReconcileResult struct {
	Batch       MutationBatch
	Encoded     []byte
	Bytes       []byte
	Handles     map[string]Handle
	Transaction uint64
	Stats       ReconcileStats
}

// ReconcilerOptions bounds the proof and optionally attaches a native session.
type ReconcilerOptions struct {
	Session   *Session
	SessionID uint64
	MaxNodes  int
	MaxDrafts int
	Callbacks *CallbackRegistry
}

type retainedNode struct {
	handle        Handle
	kind          NodeKind
	component     string
	text          string
	styleClasses  string
	properties    map[string]PropertyValue
	styles        map[string]PropertyValue
	callbackToken uint64
	customPaint   *CustomPaintNode
	forceCell     bool
	parent        string
	children      []string
}

type reconcilerCallback struct {
	identity string
	handle   *CallbackHandle
	target   *Target
}

type preparedReconcile struct {
	records         map[string]retainedNode
	order           []string
	nextNode        uint64
	nextGeneration  uint64
	nextTransaction uint64
	transaction     uint64
	stats           ReconcileStats
	batch           MutationBatch
	handles         map[string]Handle
	encoded         []byte
}

// Reconciler keeps Go-side keyed identity and emits only coarse Rust-owned
// host mutations. It is deliberately not a second layout or style engine.
type Reconciler struct {
	session          *Session
	sessionID        uint64
	maxNodes         int
	maxDrafts        int
	callbacks        *CallbackRegistry
	ownsCallbacks    bool
	callbackBindings map[string]*reconcilerCallback
	records          map[string]retainedNode
	order            []string
	nextNode         uint64
	nextGeneration   uint64
	nextTransaction  uint64
	disposed         bool
	disposal         *ReconcileResult
	pending          *preparedReconcile
	lastStats        ReconcileStats
}
