package sytui

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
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

// NewState creates a deterministic component state snapshot.
func NewState(revision uint64, values map[string]string) State {
	copyValues := make(map[string]string, len(values))
	for key, value := range values {
		copyValues[key] = value
	}
	return State{Revision: revision, Values: copyValues}
}

// Get returns a state value and whether it was present.
func (s State) Get(key string) (string, bool) {
	value, ok := s.Values[key]
	return value, ok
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

func (PropertyValue) mutationValue()       {}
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

// EncodeMutationBatch validates and encodes the bounded native mutation wire.
func EncodeMutationBatch(batch MutationBatch) ([]byte, error) {
	if batch.Revision.Major != ProtocolMajor || batch.Revision.Minor > ProtocolMinor {
		return nil, fmt.Errorf("%w: mutation protocol revision %d.%d", ErrInvalidNode, batch.Revision.Major, batch.Revision.Minor)
	}
	if len(batch.Operations) == 0 || len(batch.Operations) > NativeWireMaxRecords {
		return nil, fmt.Errorf("%w: mutation record count must be between 1 and %d", ErrInvalidNode, NativeWireMaxRecords)
	}
	commits := 0
	textBytes := 0
	for index, operation := range batch.Operations {
		if operation.Kind == MutationTagCommit {
			commits++
			if index != len(batch.Operations)-1 || operation.Transaction == 0 {
				return nil, fmt.Errorf("%w: commit must be the final operation with a non-zero transaction", ErrInvalidNode)
			}
			continue
		}
		if err := validateMutation(batch.Revision, operation); err != nil {
			return nil, err
		}
		textBytes += len(operation.Text)
		switch operation.Kind {
		case MutationTagSetProperty, MutationTagSetStyle:
			value, ok := operation.Value.(PropertyValue)
			if ok {
				textBytes += len(operation.Name) + propertyValueTextBytes(value)
			}
		case MutationTagRemoveProperty, MutationTagRemoveStyle:
			textBytes += len(operation.Name)
		case MutationTagSetStyleParameter:
			value, ok := operation.Value.(StyleParameterValue)
			if ok {
				textBytes += styleParameterValueTextBytes(value)
			}
		}
		if operation.Kind == MutationTagSetStyleClasses {
			textBytes += len(operation.StyleClasses)
		}
		if operation.Kind == MutationTagSetCustomPaint && operation.CustomPaint != nil {
			textBytes += customPaintTextBytes(*operation.CustomPaint)
		}
		if textBytes > NativeWireMaxTextBytes {
			return nil, fmt.Errorf("%w: mutation text exceeds %d bytes", ErrInvalidNode, NativeWireMaxTextBytes)
		}
	}
	if commits != 1 {
		return nil, fmt.Errorf("%w: mutation batch must contain one final commit", ErrInvalidNode)
	}

	var encoded bytes.Buffer
	encoded.Grow(MutationHeaderBytes + len(batch.Operations)*25)
	encoded.WriteString(MutationMagic)
	putU16(&encoded, batch.Revision.Major)
	putU16(&encoded, batch.Revision.Minor)
	putU16(&encoded, uint16(len(batch.Operations)))
	for _, operation := range batch.Operations {
		encodeMutation(&encoded, operation)
	}
	if uint64(encoded.Len()) > MaxBatchBytes {
		return nil, invalidLimit(uint64(encoded.Len()), MaxBatchBytes)
	}
	return encoded.Bytes(), nil
}

// EncodeMutations is a convenience wrapper for the current protocol revision.
func EncodeMutations(operations []Mutation) ([]byte, error) {
	return EncodeMutationBatch(MutationBatch{Revision: NativeProtocolVersion, Operations: operations})
}

func validateMutation(revision Version, operation Mutation) error {
	switch operation.Kind {
	case MutationTagCreateRoot, MutationTagDelete:
		return validateHandle(operation.Handle)
	case MutationTagCreateView:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateHandle(operation.Parent)
	case MutationTagCreateText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		return validateText(operation.Text)
	case MutationTagSetText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateText(operation.Text)
	case MutationTagSetStyleClasses:
		if revision.Minor < 3 {
			return fmt.Errorf("%w: set-style-classes requires mutation protocol revision 0.3 or newer", ErrInvalidNode)
		}
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateText(operation.StyleClasses)
	case MutationTagAppend, MutationTagRemove:
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		return validateHandle(operation.Child)
	case MutationTagCallback:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.Token == 0 {
			return fmt.Errorf("%w: callback token must be non-zero", ErrInvalidNode)
		}
		return nil
	case MutationTagInsertBefore:
		if err := validateHandle(operation.Parent); err != nil {
			return err
		}
		if err := validateHandle(operation.Child); err != nil {
			return err
		}
		return validateHandle(operation.Before)
	case MutationTagSetProperty, MutationTagSetStyle:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if err := validateMutationName(operation.Name); err != nil {
			return err
		}
		value, ok := operation.Value.(PropertyValue)
		if !ok {
			return fmt.Errorf("%w: property and style values must use PropertyValue", ErrInvalidNode)
		}
		return validatePropertyValue(value)
	case MutationTagRemoveProperty, MutationTagRemoveStyle:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		return validateMutationName(operation.Name)
	case MutationTagInsertText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.Text == "" {
			return fmt.Errorf("%w: inserted text must not be empty", ErrInvalidNode)
		}
		return validateText(operation.Text)
	case MutationTagDeleteText:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.Length == 0 {
			return fmt.Errorf("%w: deleted text length must be non-zero", ErrInvalidNode)
		}
		return nil
	case MutationTagSetStyleParameter:
		if revision.Minor < 2 {
			return fmt.Errorf("%w: set-style-parameter requires mutation protocol revision 0.2 or newer", ErrInvalidNode)
		}
		if err := validateStyleParameterID(operation.Parameter); err != nil {
			return err
		}
		value, ok := operation.Value.(StyleParameterValue)
		if !ok {
			return fmt.Errorf("%w: style parameter values must use StyleParameterValue", ErrInvalidNode)
		}
		return validateStyleParameterValue(value)
	case MutationTagSetCustomPaint:
		if err := validateHandle(operation.Handle); err != nil {
			return err
		}
		if operation.CustomPaint == nil {
			return nil
		}
		return validateCustomPaint(*operation.CustomPaint)
	default:
		return fmt.Errorf("%w: unknown mutation tag %d", ErrInvalidNode, operation.Kind)
	}
}

func validateMutationName(value string) error {
	if value == "" {
		return fmt.Errorf("%w: mutation name must not be empty", ErrInvalidNode)
	}
	return validateText(value)
}

func validatePropertyValue(value PropertyValue) error {
	switch value.Kind {
	case PropertyValueBool, PropertyValueInteger:
		return nil
	case PropertyValueText:
		return validateText(value.Text)
	case PropertyValueBytes:
		if len(value.Bytes) > NativeWireMaxTextBytes {
			return fmt.Errorf("%w: property bytes exceed %d bytes", ErrInvalidNode, NativeWireMaxTextBytes)
		}
		return nil
	default:
		return fmt.Errorf("%w: property value kind %d is invalid", ErrInvalidNode, value.Kind)
	}
}

func validateNodeValues(values map[string]PropertyValue) error {
	for name, value := range values {
		if err := validateMutationName(name); err != nil {
			return err
		}
		if err := validatePropertyValue(value); err != nil {
			return err
		}
	}
	return nil
}

func clonePropertyValues(values map[string]PropertyValue) map[string]PropertyValue {
	if len(values) == 0 {
		return nil
	}
	copyValues := make(map[string]PropertyValue, len(values))
	for name, value := range values {
		copyValue := value
		copyValue.Bytes = append([]byte(nil), value.Bytes...)
		copyValues[name] = copyValue
	}
	return copyValues
}

func sortedPropertyNames(values map[string]PropertyValue) []string {
	names := make([]string, 0, len(values))
	for name := range values {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func propertyValueTextBytes(value PropertyValue) int {
	switch value.Kind {
	case PropertyValueText:
		return len(value.Text)
	case PropertyValueBytes:
		return len(value.Bytes)
	default:
		return 0
	}
}

func validateStyleParameterID(parameter StyleParameterID) error {
	if parameter.Program == 0 || parameter.SlotOwner == 0 {
		return fmt.Errorf("%w: style parameter program and slot owner must be non-zero", ErrInvalidNode)
	}
	if parameter.SlotIndex >= maxStyleParameterSlots {
		return fmt.Errorf("%w: style parameter slot index must be less than %d", ErrInvalidNode, maxStyleParameterSlots)
	}
	return nil
}

func validateStyleParameterValue(value StyleParameterValue) error {
	switch value.Kind {
	case StyleParameterValueBool, StyleParameterValueInteger:
		return nil
	case StyleParameterValueFixedPoint:
		return nil
	case StyleParameterValueFraction:
		if value.Denominator == 0 {
			return fmt.Errorf("%w: style parameter fraction denominator must be non-zero", ErrInvalidNode)
		}
		return nil
	case StyleParameterValueLength:
		switch value.Length.Kind {
		case StyleParameterLengthAuto:
			return nil
		case StyleParameterLengthFixed:
			if value.Length.Value > maxStyleParameterDimension {
				return fmt.Errorf("%w: style parameter fixed length exceeds %d", ErrInvalidNode, maxStyleParameterDimension)
			}
		case StyleParameterLengthPercent:
			if value.Length.Value > maxStyleParameterPercent {
				return fmt.Errorf("%w: style parameter percentage exceeds %d", ErrInvalidNode, maxStyleParameterPercent)
			}
		case StyleParameterLengthFlex:
			if value.Length.Grow > maxStyleParameterFlexWeight || value.Length.Shrink > maxStyleParameterFlexWeight {
				return fmt.Errorf("%w: style parameter flex weight exceeds %d", ErrInvalidNode, maxStyleParameterFlexWeight)
			}
		default:
			return fmt.Errorf("%w: style parameter length kind %d is invalid", ErrInvalidNode, value.Length.Kind)
		}
		return nil
	case StyleParameterValueColor:
		return nil
	case StyleParameterValueSemanticColor:
		switch value.SemanticColor.Kind {
		case StyleParameterSemanticColorDefault:
			return nil
		case StyleParameterSemanticColorToken:
			if value.SemanticColor.Token == "" {
				return fmt.Errorf("%w: style parameter semantic-color token must not be empty", ErrInvalidNode)
			}
			return validateStyleParameterText(value.SemanticColor.Token)
		default:
			return fmt.Errorf("%w: style parameter semantic-color kind %d is invalid", ErrInvalidNode, value.SemanticColor.Kind)
		}
	case StyleParameterValueText:
		return validateStyleParameterText(value.Text)
	case StyleParameterValueBytes:
		if len(value.Bytes) > maxStyleParameterValueBytes {
			return fmt.Errorf("%w: style parameter bytes exceed %d bytes", ErrInvalidNode, maxStyleParameterValueBytes)
		}
		return nil
	case StyleParameterValueEnum:
		if value.Enum == "" {
			return fmt.Errorf("%w: style parameter enum must not be empty", ErrInvalidNode)
		}
		return validateStyleParameterText(value.Enum)
	default:
		return fmt.Errorf("%w: style parameter value kind %d is invalid", ErrInvalidNode, value.Kind)
	}
}

func validateStyleParameterText(value string) error {
	if len(value) > maxStyleParameterValueBytes {
		return fmt.Errorf("%w: style parameter text exceeds %d bytes", ErrInvalidNode, maxStyleParameterValueBytes)
	}
	if !utf8.ValidString(value) {
		return fmt.Errorf("%w: style parameter text must be valid UTF-8", ErrInvalidNode)
	}
	return nil
}

func styleParameterValueTextBytes(value StyleParameterValue) int {
	switch value.Kind {
	case StyleParameterValueSemanticColor:
		if value.SemanticColor.Kind == StyleParameterSemanticColorToken {
			return len(value.SemanticColor.Token)
		}
	case StyleParameterValueText:
		return len(value.Text)
	case StyleParameterValueBytes:
		return len(value.Bytes)
	case StyleParameterValueEnum:
		return len(value.Enum)
	}
	return 0
}

func validateHandle(handle Handle) error {
	if handle.Session == 0 || handle.Node == 0 || handle.Generation == 0 {
		return fmt.Errorf("%w: handles must contain non-zero uint64 values", ErrInvalidNode)
	}
	return nil
}

func validateText(value string) error {
	if len(value) > NativeWireMaxTextBytes {
		return fmt.Errorf("%w: text exceeds %d bytes", ErrInvalidNode, NativeWireMaxTextBytes)
	}
	if !utf8.ValidString(value) {
		return fmt.Errorf("%w: text must be valid UTF-8", ErrInvalidNode)
	}
	return nil
}

func validateCustomPaint(value CustomPaintNode) error {
	if value.ID == "" || len(value.ID) > 128 || !validCustomPaintID(value.ID) {
		return fmt.Errorf("%w: custom-paint ID is invalid", ErrInvalidNode)
	}
	if value.Revision.Major != 0 || value.Revision.Minor > 1 {
		return fmt.Errorf("%w: custom-paint revision is unsupported", ErrInvalidNode)
	}
	if err := validateCustomRect(value.Bounds); err != nil {
		return err
	}
	if value.Clip != nil {
		if err := validateCustomRect(*value.Clip); err != nil {
			return err
		}
	}
	if err := validateCustomRect(value.Damage); err != nil {
		return err
	}
	if err := validateCustomPayload(value.Payload, value.Bounds); err != nil {
		return err
	}
	if err := validateCustomSemantics(value.Semantics); err != nil {
		return err
	}
	if value.Fallback == nil {
		return fmt.Errorf("%w: custom-paint fallback is required", ErrInvalidNode)
	}
	if err := validateCustomFallback(*value.Fallback); err != nil {
		return err
	}
	visible := value.Bounds
	if value.Clip != nil {
		var ok bool
		visible, ok = intersectCustomRect(value.Bounds, *value.Clip)
		if !ok {
			return nil
		}
	}
	if !containsCustomRect(value.Damage, visible) {
		return fmt.Errorf("%w: custom-paint damage does not contain visible bounds", ErrInvalidNode)
	}
	return nil
}

func validCustomPaintID(value string) bool {
	for _, character := range value {
		if (character >= 'a' && character <= 'z') || (character >= 'A' && character <= 'Z') ||
			(character >= '0' && character <= '9') || strings.ContainsRune("._:/-", character) {
			continue
		}
		return false
	}
	return true
}

func validateCustomRect(rect CustomPaintRect) error {
	if rect.Width == 0 || rect.Height == 0 || rect.Width > 32_768 || rect.Height > 32_768 {
		return fmt.Errorf("%w: custom-paint rectangle is outside bounds", ErrInvalidNode)
	}
	if absInt64(int64(rect.X)) > 32_768 || absInt64(int64(rect.Y)) > 32_768 ||
		absInt64(int64(rect.X)+int64(rect.Width)) > 32_768 || absInt64(int64(rect.Y)+int64(rect.Height)) > 32_768 {
		return fmt.Errorf("%w: custom-paint rectangle is outside bounds", ErrInvalidNode)
	}
	return nil
}

func absInt64(value int64) int64 {
	if value < 0 {
		return -value
	}
	return value
}

func validateCustomPayload(payload CustomPaintPayload, bounds CustomPaintRect) error {
	switch payload.Kind {
	case PaintSolid:
		return nil
	case PaintText:
		return validateCustomText(payload.Text, 4_096, false)
	case PaintPath:
		if len(payload.Commands) == 0 || len(payload.Commands) > 4_096 {
			return fmt.Errorf("%w: custom-paint path command count is invalid", ErrInvalidNode)
		}
		hasCursor, hasSegment := false, false
		for _, command := range payload.Commands {
			points := []CustomPaintPoint{}
			switch command.Kind {
			case PathMoveTo:
				points = []CustomPaintPoint{command.Point}
				hasCursor = true
			case PathLineTo:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint line precedes move", ErrInvalidNode)
				}
				points = []CustomPaintPoint{command.Point}
				hasSegment = true
			case PathQuadTo:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint quad precedes move", ErrInvalidNode)
				}
				points = []CustomPaintPoint{command.Control, command.To}
				hasSegment = true
			case PathCubicTo:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint cubic precedes move", ErrInvalidNode)
				}
				points = []CustomPaintPoint{command.ControlA, command.ControlB, command.To}
				hasSegment = true
			case PathClose:
				if !hasCursor {
					return fmt.Errorf("%w: custom-paint close precedes move", ErrInvalidNode)
				}
				hasCursor = false
			default:
				return fmt.Errorf("%w: custom-paint path command is invalid", ErrInvalidNode)
			}
			for _, point := range points {
				if !pointInCustomRect(point, bounds) {
					return fmt.Errorf("%w: custom-paint path point is outside bounds", ErrInvalidNode)
				}
			}
		}
		if !hasSegment {
			return fmt.Errorf("%w: custom-paint path has no drawable segment", ErrInvalidNode)
		}
		return nil
	default:
		return fmt.Errorf("%w: custom-paint payload kind is invalid", ErrInvalidNode)
	}
}

func validateCustomText(value string, maximum int, allowEmpty bool) error {
	if !utf8.ValidString(value) || (!allowEmpty && value == "") || len(value) > maximum {
		return fmt.Errorf("%w: custom-paint text is invalid", ErrInvalidNode)
	}
	for _, character := range value {
		if unicode.IsControl(character) {
			return fmt.Errorf("%w: custom-paint text contains a control character", ErrInvalidNode)
		}
	}
	return nil
}

func validateCustomSemantics(semantics CustomPaintSemantics) error {
	switch semantics.Role {
	case PaintGraphic, PaintSemanticText, PaintStatus, PaintImage:
	default:
		return fmt.Errorf("%w: custom-paint semantic role is invalid", ErrInvalidNode)
	}
	if err := validateCustomText(semantics.Label, 4_096, false); err != nil {
		return err
	}
	if semantics.HasValue {
		if err := validateCustomText(semantics.Value, 4_096, false); err != nil {
			return err
		}
	}
	if semantics.HasDescription {
		if err := validateCustomText(semantics.Description, 4_096, false); err != nil {
			return err
		}
	}
	if len(semantics.Label)+boolTextBytes(semantics.HasValue, semantics.Value)+boolTextBytes(semantics.HasDescription, semantics.Description) > 16_384 {
		return fmt.Errorf("%w: custom-paint semantics exceed their limit", ErrInvalidNode)
	}
	return nil
}

func boolTextBytes(present bool, value string) int {
	if !present {
		return 0
	}
	return len(value)
}

func validateCustomFallback(fallback CustomPaintFallback) error {
	switch fallback.Kind {
	case PaintFallbackUnsupported:
		if fallback.Capability != "kitty" {
			return fmt.Errorf("%w: custom-paint capability is invalid", ErrInvalidNode)
		}
		return nil
	case PaintFallbackCell:
		if fallback.Cell == nil {
			return fmt.Errorf("%w: custom-paint cell fallback is missing", ErrInvalidNode)
		}
		switch fallback.Cell.Kind {
		case FallbackSolid:
			return nil
		case FallbackText:
			return validateCustomText(fallback.Cell.Text, 4_096, false)
		default:
			return fmt.Errorf("%w: custom-paint cell fallback kind is invalid", ErrInvalidNode)
		}
	default:
		return fmt.Errorf("%w: custom-paint fallback kind is invalid", ErrInvalidNode)
	}
}

func pointInCustomRect(point CustomPaintPoint, rect CustomPaintRect) bool {
	return int64(point.X) >= int64(rect.X) && int64(point.X) <= int64(rect.X)+int64(rect.Width) &&
		int64(point.Y) >= int64(rect.Y) && int64(point.Y) <= int64(rect.Y)+int64(rect.Height)
}

func intersectCustomRect(left, right CustomPaintRect) (CustomPaintRect, bool) {
	x, y := maxInt32(left.X, right.X), maxInt32(left.Y, right.Y)
	endX, endY := minInt64(int64(left.X)+int64(left.Width), int64(right.X)+int64(right.Width)), minInt64(int64(left.Y)+int64(left.Height), int64(right.Y)+int64(right.Height))
	if int64(x) >= endX || int64(y) >= endY {
		return CustomPaintRect{}, false
	}
	return CustomPaintRect{X: x, Y: y, Width: uint32(endX - int64(x)), Height: uint32(endY - int64(y))}, true
}

func containsCustomRect(outer, inner CustomPaintRect) bool {
	return int64(outer.X) <= int64(inner.X) && int64(outer.Y) <= int64(inner.Y) &&
		int64(outer.X)+int64(outer.Width) >= int64(inner.X)+int64(inner.Width) &&
		int64(outer.Y)+int64(outer.Height) >= int64(inner.Y)+int64(inner.Height)
}

func maxInt32(left, right int32) int32 {
	if left > right {
		return left
	}
	return right
}

func minInt64(left, right int64) int64 {
	if left < right {
		return left
	}
	return right
}

func customPaintTextBytes(value CustomPaintNode) int {
	textBytes := len(value.ID)
	if value.Payload.Kind == PaintText {
		textBytes += len(value.Payload.Text)
	}
	textBytes += len(value.Semantics.Label)
	if value.Semantics.HasValue {
		textBytes += len(value.Semantics.Value)
	}
	if value.Semantics.HasDescription {
		textBytes += len(value.Semantics.Description)
	}
	if value.Fallback != nil && value.Fallback.Kind == PaintFallbackCell && value.Fallback.Cell != nil && value.Fallback.Cell.Kind == FallbackText {
		textBytes += len(value.Fallback.Cell.Text)
	}
	return textBytes
}

func putU16(buffer *bytes.Buffer, value uint16) {
	var encoded [2]byte
	binary.LittleEndian.PutUint16(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putU32(buffer *bytes.Buffer, value uint32) {
	var encoded [4]byte
	binary.LittleEndian.PutUint32(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putU64(buffer *bytes.Buffer, value uint64) {
	var encoded [8]byte
	binary.LittleEndian.PutUint64(encoded[:], value)
	_, _ = buffer.Write(encoded[:])
}

func putHandle(buffer *bytes.Buffer, handle Handle) {
	putU64(buffer, handle.Session)
	putU64(buffer, handle.Node)
	putU64(buffer, handle.Generation)
}

func putText(buffer *bytes.Buffer, value string) {
	putU32(buffer, uint32(len(value)))
	_, _ = buffer.WriteString(value)
}

func putCustomColor(buffer *bytes.Buffer, color CustomPaintColor) {
	_ = buffer.WriteByte(color.Red)
	_ = buffer.WriteByte(color.Green)
	_ = buffer.WriteByte(color.Blue)
	_ = buffer.WriteByte(color.Alpha)
}

func putCustomPoint(buffer *bytes.Buffer, point CustomPaintPoint) {
	putU32(buffer, uint32(point.X))
	putU32(buffer, uint32(point.Y))
}

func putCustomRect(buffer *bytes.Buffer, rect CustomPaintRect) {
	putU32(buffer, uint32(rect.X))
	putU32(buffer, uint32(rect.Y))
	putU32(buffer, rect.Width)
	putU32(buffer, rect.Height)
}

func encodeCustomPaint(buffer *bytes.Buffer, value CustomPaintNode) {
	putText(buffer, value.ID)
	putU16(buffer, value.Revision.Major)
	putU16(buffer, value.Revision.Minor)
	switch value.Payload.Kind {
	case PaintSolid:
		_ = buffer.WriteByte(0)
		putCustomColor(buffer, value.Payload.Color)
	case PaintText:
		_ = buffer.WriteByte(1)
		putText(buffer, value.Payload.Text)
	case PaintPath:
		_ = buffer.WriteByte(2)
		putU32(buffer, uint32(len(value.Payload.Commands)))
		for _, command := range value.Payload.Commands {
			switch command.Kind {
			case PathMoveTo:
				_ = buffer.WriteByte(0)
				putCustomPoint(buffer, command.Point)
			case PathLineTo:
				_ = buffer.WriteByte(1)
				putCustomPoint(buffer, command.Point)
			case PathQuadTo:
				_ = buffer.WriteByte(2)
				putCustomPoint(buffer, command.Control)
				putCustomPoint(buffer, command.To)
			case PathCubicTo:
				_ = buffer.WriteByte(3)
				putCustomPoint(buffer, command.ControlA)
				putCustomPoint(buffer, command.ControlB)
				putCustomPoint(buffer, command.To)
			case PathClose:
				_ = buffer.WriteByte(4)
			}
		}
		putCustomColor(buffer, value.Payload.Fill)
	}
	putCustomRect(buffer, value.Bounds)
	if value.Clip == nil {
		_ = buffer.WriteByte(OptionAbsent)
	} else {
		_ = buffer.WriteByte(OptionPresent)
		putCustomRect(buffer, *value.Clip)
	}
	putCustomRect(buffer, value.Damage)
	_ = buffer.WriteByte(customSemanticRoleTag(value.Semantics.Role))
	putText(buffer, value.Semantics.Label)
	if value.Semantics.HasValue {
		_ = buffer.WriteByte(OptionPresent)
		putText(buffer, value.Semantics.Value)
	} else {
		_ = buffer.WriteByte(OptionAbsent)
	}
	if value.Semantics.HasDescription {
		_ = buffer.WriteByte(OptionPresent)
		putText(buffer, value.Semantics.Description)
	} else {
		_ = buffer.WriteByte(OptionAbsent)
	}
	if value.Fallback == nil {
		_ = buffer.WriteByte(0)
	} else if value.Fallback.Kind == PaintFallbackUnsupported {
		_ = buffer.WriteByte(2)
		_ = buffer.WriteByte(0)
	} else {
		_ = buffer.WriteByte(1)
		if value.Fallback.Cell.Kind == FallbackSolid {
			_ = buffer.WriteByte(0)
			putCustomColor(buffer, value.Fallback.Cell.Color)
		} else {
			_ = buffer.WriteByte(1)
			putText(buffer, value.Fallback.Cell.Text)
			putCustomColor(buffer, value.Fallback.Cell.Foreground)
			putCustomColor(buffer, value.Fallback.Cell.Background)
		}
	}
}

func customSemanticRoleTag(role CustomPaintSemanticRole) byte {
	switch role {
	case PaintGraphic:
		return 0
	case PaintSemanticText:
		return 1
	case PaintStatus:
		return 2
	default:
		return 3
	}
}

func encodeMutation(buffer *bytes.Buffer, operation Mutation) {
	buffer.WriteByte(byte(operation.Kind))
	switch operation.Kind {
	case MutationTagCreateRoot, MutationTagDelete:
		putHandle(buffer, operation.Handle)
	case MutationTagCreateView:
		putHandle(buffer, operation.Handle)
		putHandle(buffer, operation.Parent)
	case MutationTagCreateText:
		putHandle(buffer, operation.Handle)
		putHandle(buffer, operation.Parent)
		putText(buffer, operation.Text)
	case MutationTagSetText:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.Text)
	case MutationTagAppend, MutationTagRemove:
		putHandle(buffer, operation.Parent)
		putHandle(buffer, operation.Child)
	case MutationTagCallback:
		putHandle(buffer, operation.Handle)
		putU64(buffer, operation.Token)
	case MutationTagInsertBefore:
		putHandle(buffer, operation.Parent)
		putHandle(buffer, operation.Child)
		putHandle(buffer, operation.Before)
	case MutationTagSetProperty, MutationTagSetStyle:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.Name)
		putPropertyValue(buffer, operation.Value.(PropertyValue))
	case MutationTagRemoveProperty, MutationTagRemoveStyle:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.Name)
	case MutationTagInsertText:
		putHandle(buffer, operation.Handle)
		putU32(buffer, operation.Offset)
		putText(buffer, operation.Text)
	case MutationTagDeleteText:
		putHandle(buffer, operation.Handle)
		putU32(buffer, operation.Offset)
		putU32(buffer, operation.Length)
	case MutationTagSetStyleParameter:
		putStyleParameterID(buffer, operation.Parameter)
		putStyleParameterValue(buffer, operation.Value.(StyleParameterValue))
	case MutationTagSetStyleClasses:
		putHandle(buffer, operation.Handle)
		putText(buffer, operation.StyleClasses)
	case MutationTagSetCustomPaint:
		putHandle(buffer, operation.Handle)
		if operation.CustomPaint == nil {
			buffer.WriteByte(OptionAbsent)
			break
		}
		buffer.WriteByte(OptionPresent)
		encodeCustomPaint(buffer, *operation.CustomPaint)
	case MutationTagCommit:
		putU64(buffer, operation.Transaction)
	}
}

func putPropertyValue(buffer *bytes.Buffer, value PropertyValue) {
	_ = buffer.WriteByte(byte(value.Kind))
	switch value.Kind {
	case PropertyValueBool:
		if value.Bool {
			_ = buffer.WriteByte(1)
		} else {
			_ = buffer.WriteByte(0)
		}
	case PropertyValueInteger:
		putU64(buffer, uint64(value.Integer))
	case PropertyValueText:
		putText(buffer, value.Text)
	case PropertyValueBytes:
		putU32(buffer, uint32(len(value.Bytes)))
		_, _ = buffer.Write(value.Bytes)
	}
}

func putStyleParameterID(buffer *bytes.Buffer, parameter StyleParameterID) {
	putU64(buffer, parameter.Program)
	putU64(buffer, parameter.SlotOwner)
	putU32(buffer, parameter.SlotGeneration)
	putU32(buffer, parameter.SlotIndex)
}

func putStyleParameterValue(buffer *bytes.Buffer, value StyleParameterValue) {
	_ = buffer.WriteByte(byte(value.Kind))
	switch value.Kind {
	case StyleParameterValueBool:
		if value.Bool {
			_ = buffer.WriteByte(1)
		} else {
			_ = buffer.WriteByte(0)
		}
	case StyleParameterValueInteger:
		putU64(buffer, uint64(value.Integer))
	case StyleParameterValueFixedPoint:
		putU64(buffer, uint64(value.Raw))
		_ = buffer.WriteByte(value.Scale)
	case StyleParameterValueFraction:
		putU64(buffer, uint64(value.Numerator))
		putU64(buffer, value.Denominator)
	case StyleParameterValueLength:
		_ = buffer.WriteByte(byte(value.Length.Kind))
		switch value.Length.Kind {
		case StyleParameterLengthFixed, StyleParameterLengthPercent:
			putU32(buffer, value.Length.Value)
		case StyleParameterLengthFlex:
			putU32(buffer, value.Length.Grow)
			putU32(buffer, value.Length.Shrink)
		}
	case StyleParameterValueColor:
		_ = buffer.WriteByte(value.Red)
		_ = buffer.WriteByte(value.Green)
		_ = buffer.WriteByte(value.Blue)
		_ = buffer.WriteByte(value.Alpha)
	case StyleParameterValueSemanticColor:
		_ = buffer.WriteByte(byte(value.SemanticColor.Kind))
		if value.SemanticColor.Kind == StyleParameterSemanticColorToken {
			putText(buffer, value.SemanticColor.Token)
		}
	case StyleParameterValueText:
		putText(buffer, value.Text)
	case StyleParameterValueBytes:
		putU32(buffer, uint32(len(value.Bytes)))
		_, _ = buffer.Write(value.Bytes)
	case StyleParameterValueEnum:
		putText(buffer, value.Enum)
	}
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

// NewReconciler creates a pure Go reconciler. Use NewReconcilerForSession when
// batches should be submitted through the cgo session.
func NewReconciler(options ...ReconcilerOptions) (*Reconciler, error) {
	return newReconciler(nil, options...)
}

// NewReconcilerForSession creates a reconciler that can submit its batches to
// the supplied native session.
func NewReconcilerForSession(session *Session, options ...ReconcilerOptions) (*Reconciler, error) {
	return newReconciler(session, options...)
}

func newReconciler(session *Session, options ...ReconcilerOptions) (*Reconciler, error) {
	if len(options) > 1 {
		return nil, fmt.Errorf("%w: one options value is allowed", ErrInvalidNode)
	}
	var selected ReconcilerOptions
	if len(options) == 1 {
		selected = options[0]
	}
	if selected.Session != nil && session != nil && selected.Session != session {
		return nil, fmt.Errorf("%w: session was supplied twice", ErrInvalidNode)
	}
	if session == nil {
		session = selected.Session
	}
	sessionID := selected.SessionID
	if session != nil {
		var err error
		actualID, err := session.SessionID()
		if err != nil {
			return nil, err
		}
		if sessionID != 0 && sessionID != actualID {
			return nil, fmt.Errorf("%w: session ID %d does not match native session %d", ErrInvalidNode, sessionID, actualID)
		}
		sessionID = actualID
	}
	if sessionID == 0 {
		sessionID = 1
	}
	maxNodes := selected.MaxNodes
	if maxNodes == 0 {
		maxNodes = 65_536
	}
	maxDrafts := selected.MaxDrafts
	if maxDrafts == 0 {
		maxDrafts = maxNodes
	}
	if maxNodes < 1 || maxNodes > 65_536 || maxDrafts < 1 || maxDrafts > 65_536 {
		return nil, fmt.Errorf("%w: node and draft limits must be between 1 and 65536", ErrInvalidNode)
	}
	callbacks := selected.Callbacks
	ownsCallbacks := false
	if callbacks == nil {
		if session != nil {
			callbacks = session.Callbacks()
		}
		if callbacks == nil {
			var err error
			callbacks, err = NewCallbackRegistry()
			if err != nil {
				return nil, err
			}
			ownsCallbacks = true
		}
	}
	return &Reconciler{
		session:          session,
		sessionID:        sessionID,
		maxNodes:         maxNodes,
		maxDrafts:        maxDrafts,
		callbacks:        callbacks,
		ownsCallbacks:    ownsCallbacks,
		callbackBindings: make(map[string]*reconcilerCallback),
		records:          make(map[string]retainedNode),
		nextNode:         1,
		nextGeneration:   1,
		nextTransaction:  1,
	}, nil
}

// Callbacks returns the registry used for input event delivery.
func (r *Reconciler) Callbacks() *CallbackRegistry {
	if r == nil {
		return nil
	}
	return r.callbacks
}

// RegisterCallback binds a callback to a reconciler identity. The binding is
// retargeted only after its generation is acknowledged by the native session.
func (r *Reconciler) RegisterCallback(identity string, callback Callback) (*CallbackHandle, error) {
	if r == nil || r.disposed {
		return nil, ErrReconcilerClosed
	}
	if identity == "" {
		return nil, fmt.Errorf("%w: callback identity must not be empty", ErrInvalidNode)
	}
	if _, exists := r.callbackBindings[identity]; exists {
		return nil, fmt.Errorf("%w: callback identity %q is already registered", ErrInvalidNode, identity)
	}
	handle, err := r.callbacks.Register(callback)
	if err != nil {
		return nil, err
	}
	binding := &reconcilerCallback{identity: identity, handle: handle}
	r.callbackBindings[identity] = binding
	if record, exists := r.records[identity]; exists {
		target := targetForHandle(record.handle)
		if !handle.Retarget(target) {
			delete(r.callbackBindings, identity)
			_ = handle.Cancel()
			return nil, errors.New("sytui: callback target could not be bound")
		}
		binding.target = target
	}
	return handle, nil
}

// UnregisterCallback cancels and removes a reconciler callback binding.
func (r *Reconciler) UnregisterCallback(identity string) bool {
	if r == nil {
		return false
	}
	binding, exists := r.callbackBindings[identity]
	if !exists {
		return false
	}
	delete(r.callbackBindings, identity)
	return binding.handle.Cancel()
}

func targetForHandle(handle Handle) *Target {
	return &Target{Session: handle.Session, Node: handle.Node, Generation: handle.Generation}
}

func (r *Reconciler) syncCallbacks(records map[string]retainedNode) {
	for identity, binding := range r.callbackBindings {
		record, exists := records[identity]
		if !exists {
			_ = binding.handle.Cancel()
			delete(r.callbackBindings, identity)
			continue
		}
		target := targetForHandle(record.handle)
		if targetsEqual(binding.target, target) {
			continue
		}
		if !binding.handle.Retarget(target) {
			delete(r.callbackBindings, identity)
			continue
		}
		binding.target = target
	}
}

// Reconcile evaluates one tree and returns an atomic batch. Session-bound
// reconcilers retain it as a preparation until Submit or SubmitPrepared;
// standalone reconcilers acknowledge it immediately.
func (r *Reconciler) Reconcile(root Node) (ReconcileResult, error) {
	if r == nil || r.disposed {
		return ReconcileResult{}, ErrReconcilerClosed
	}
	transaction := r.nextTransaction
	if r.session != nil {
		if r.pending != nil {
			// Keep a prepared transaction retryable; allocating another ID would
			// make SubmitPrepared unable to acknowledge the same preparation.
			transaction = r.pending.transaction
		} else {
			var err error
			transaction, err = r.session.allocateTransaction()
			if err != nil {
				return ReconcileResult{}, err
			}
		}
	}
	allocation := struct {
		node, generation, transaction uint64
	}{r.nextNode, r.nextGeneration, transaction}
	reconciliations := r.lastStats.Reconciliations
	if r.pending != nil && r.pending.stats.Reconciliations > reconciliations {
		reconciliations = r.pending.stats.Reconciliations
	}
	stats := ReconcileStats{Reconciliations: reconciliations + 1}
	next := make(map[string]retainedNode)
	order := make([]string, 0)
	if err := r.visit(root, "root", "", true, next, &order, &allocation, &stats); err != nil {
		return ReconcileResult{}, err
	}
	if len(next) > r.maxNodes {
		return ReconcileResult{}, fmt.Errorf("%w: %d nodes exceeds %d", ErrInvalidNode, len(next), r.maxNodes)
	}

	operations := make([]Mutation, 0, len(next)*2+1)
	r.emitRemovals(next, &operations, &stats)
	r.emitCreatesAndUpdates(next, order, &operations, &stats)
	r.emitOrder(next, order, &operations)
	operations = append(operations, Mutation{Kind: MutationTagCommit, Transaction: allocation.transaction})
	batch := MutationBatch{Revision: NativeProtocolVersion, Operations: operations}
	encoded, err := EncodeMutationBatch(batch)
	if err != nil {
		return ReconcileResult{}, err
	}
	handles := make(map[string]Handle, len(next))
	for identity, record := range next {
		handles[identity] = record.handle
	}
	result := ReconcileResult{
		Batch:       MutationBatch{Revision: batch.Revision, Operations: cloneMutations(batch.Operations)},
		Encoded:     append([]byte(nil), encoded...),
		Bytes:       append([]byte(nil), encoded...),
		Handles:     handles,
		Transaction: allocation.transaction,
		Stats:       stats,
	}
	prepared := &preparedReconcile{
		records:         next,
		order:           order,
		nextNode:        allocation.node,
		nextGeneration:  allocation.generation,
		nextTransaction: allocation.transaction + 1,
		transaction:     allocation.transaction,
		stats:           stats,
		batch:           MutationBatch{Revision: batch.Revision, Operations: cloneMutations(batch.Operations)},
		handles:         cloneHandles(handles),
		encoded:         append([]byte(nil), encoded...),
	}
	if r.session != nil {
		// A session-bound render is only a preparation. Native identity must not
		// advance until Submit acknowledges these exact bytes.
		r.pending = prepared
		return result, nil
	}
	r.records = next
	r.order = order
	r.nextNode = allocation.node
	r.nextGeneration = allocation.generation
	r.nextTransaction = allocation.transaction + 1
	r.lastStats = stats
	r.syncCallbacks(r.records)
	return result, nil
}

// Render evaluates a stateful component before reconciling its output.
func (r *Reconciler) Render(component Component, state State) (ReconcileResult, error) {
	if component.Name == "" || component.Render == nil {
		return ReconcileResult{}, fmt.Errorf("%w: component requires a name and renderer", ErrInvalidNode)
	}
	root := component.Render(state)
	root.Component = component.Name
	return r.Reconcile(root)
}

// Submit reconciles and submits one tree through the configured native session.
func (r *Reconciler) Submit(root Node) (CommitReceipt, ReconcileResult, error) {
	if r == nil || r.session == nil {
		return CommitReceipt{}, ReconcileResult{}, ErrNoSession
	}
	result, err := r.Reconcile(root)
	if err != nil {
		return CommitReceipt{}, ReconcileResult{}, err
	}
	receipt, admitted, err := r.SubmitPrepared(result)
	if err != nil {
		return CommitReceipt{}, ReconcileResult{}, err
	}
	return receipt, admitted, nil
}

// SubmitPrepared submits the latest session-bound preparation and returns the
// batch actually admitted by the native session. If another session writer has
// advanced the transaction baseline, the final commit is rebased while
// holding the session admission lock.
func (r *Reconciler) SubmitPrepared(result ReconcileResult) (CommitReceipt, ReconcileResult, error) {
	if r == nil || r.session == nil {
		return CommitReceipt{}, ReconcileResult{}, ErrNoSession
	}
	if r.pending == nil || result.Transaction != r.pending.transaction ||
		!bytes.Equal(result.Encoded, r.pending.encoded) || !bytes.Equal(result.Bytes, r.pending.encoded) {
		return CommitReceipt{}, ReconcileResult{}, ErrPreparedStale
	}
	prepared := r.pending
	var admittedBatch MutationBatch
	var admittedEncoded []byte
	receipt, err := r.session.submitBuilt(prepared.transaction, false, func(transaction uint64) ([]byte, error) {
		var encodeErr error
		admittedBatch, admittedEncoded, encodeErr = mutationBatchAtTransaction(prepared.batch, transaction)
		return admittedEncoded, encodeErr
	})
	if err != nil {
		return CommitReceipt{}, ReconcileResult{}, err
	}
	if !receipt.Accepted {
		return receipt, result, nil
	}
	r.records, r.order = prepared.records, prepared.order
	r.nextNode, r.nextGeneration = prepared.nextNode, prepared.nextGeneration
	r.nextTransaction, r.lastStats = prepared.nextTransaction, prepared.stats
	r.pending = nil
	r.syncCallbacks(r.records)
	return receipt, ReconcileResult{
		Batch:       MutationBatch{Revision: admittedBatch.Revision, Operations: cloneMutations(admittedBatch.Operations)},
		Encoded:     append([]byte(nil), admittedEncoded...),
		Bytes:       append([]byte(nil), admittedEncoded...),
		Handles:     cloneHandles(prepared.handles),
		Transaction: receipt.Transaction,
		Stats:       prepared.stats,
	}, nil
}

// EnqueueInput admits a semantic input event batch for registered callbacks.
func (r *Reconciler) EnqueueInput(encoded []byte) (DispatchReport, error) {
	if r == nil || r.disposed {
		return DispatchReport{}, ErrReconcilerClosed
	}
	return r.callbacks.EnqueueEvents(encoded)
}

// DispatchInput admits and synchronously dispatches a semantic input batch.
func (r *Reconciler) DispatchInput(ctx context.Context, encoded []byte, maximum ...int) (DispatchReport, error) {
	if r == nil || r.disposed {
		return DispatchReport{}, ErrReconcilerClosed
	}
	return r.callbacks.DispatchEvents(ctx, encoded, maximum...)
}

// Dispose emits one final deletion batch and rejects later reconciliation.
func (r *Reconciler) Dispose() (ReconcileResult, error) {
	if r == nil {
		return ReconcileResult{}, ErrReconcilerClosed
	}
	if r.disposal != nil {
		return *r.disposal, nil
	}
	if r.session != nil {
		return ReconcileResult{}, ErrSessionBound
	}
	operations := make([]Mutation, 0, 2)
	if root, ok := r.records["root"]; ok {
		operations = append(operations, Mutation{Kind: MutationTagDelete, Handle: root.handle})
	}
	operations = append(operations, Mutation{Kind: MutationTagCommit, Transaction: r.nextTransaction})
	batch := MutationBatch{Revision: NativeProtocolVersion, Operations: operations}
	encoded, err := EncodeMutationBatch(batch)
	if err != nil {
		return ReconcileResult{}, err
	}
	result := ReconcileResult{
		Batch:       batch,
		Encoded:     append([]byte(nil), encoded...),
		Bytes:       append([]byte(nil), encoded...),
		Handles:     map[string]Handle{},
		Transaction: r.nextTransaction,
		Stats:       ReconcileStats{Reconciliations: r.lastStats.Reconciliations + 1},
	}
	r.disposed = true
	r.records = map[string]retainedNode{}
	r.order = nil
	r.nextTransaction++
	r.disposal = &result
	if r.ownsCallbacks {
		_ = r.callbacks.Close()
	}
	return result, nil
}

func (r *Reconciler) visit(node Node, identity, parent string, parentSurvives bool, next map[string]retainedNode, order *[]string, allocation *struct{ node, generation, transaction uint64 }, stats *ReconcileStats) error {
	stats.DraftLookups++
	if stats.DraftLookups > r.maxDrafts {
		return ErrDraftLimit
	}
	if node.Kind == "" {
		return fmt.Errorf("%w: node %q has no kind", ErrInvalidNode, identity)
	}
	switch node.Kind {
	case KindView, KindText, KindInput, KindCustomPaint:
	default:
		return fmt.Errorf("%w: unsupported node kind %q", ErrInvalidNode, node.Kind)
	}
	if (node.Kind == KindText || node.Kind == KindInput) && len(node.Children) != 0 {
		return fmt.Errorf("%w: %s nodes cannot contain children", ErrInvalidNode, node.Kind)
	}
	if err := validateText(node.StyleClasses); err != nil {
		return fmt.Errorf("%w: style classes: %v", ErrInvalidNode, err)
	}
	if err := validateNodeValues(node.Properties); err != nil {
		return fmt.Errorf("%w: properties: %v", ErrInvalidNode, err)
	}
	if err := validateNodeValues(node.Styles); err != nil {
		return fmt.Errorf("%w: styles: %v", ErrInvalidNode, err)
	}
	previous, hadPrevious := r.records[identity]
	customPaint := cloneCustomPaint(node.CustomPaint)
	if node.Kind == KindCustomPaint {
		if customPaint == nil && !hadPrevious {
			return fmt.Errorf("%w: custom-paint nodes require a typed declaration", ErrInvalidNode)
		}
		if customPaint != nil {
			if err := validateCustomPaint(*customPaint); err != nil {
				return err
			}
		}
	}
	survives := parentSurvives && hadPrevious && previous.kind == node.Kind && previous.component == node.Component
	if survives {
		stats.Reused++
	} else {
		stats.Visited++
	}
	callbackToken := node.CallbackToken
	if binding := r.callbackBindings[identity]; binding != nil {
		callbackToken = binding.handle.Token()
	}
	record := retainedNode{
		kind:          node.Kind,
		component:     node.Component,
		text:          nodeText(node),
		styleClasses:  node.StyleClasses,
		properties:    clonePropertyValues(node.Properties),
		styles:        clonePropertyValues(node.Styles),
		callbackToken: callbackToken,
		customPaint:   customPaint,
		forceCell:     node.ForceCell,
		parent:        parent,
	}
	if survives {
		record.handle = previous.handle
	} else {
		generation := allocation.generation
		if hadPrevious && previous.handle.Generation >= generation {
			generation = previous.handle.Generation + 1
		}
		if allocation.node == 0 || allocation.generation == 0 || generation == 0 {
			return fmt.Errorf("%w: handle allocation exhausted", ErrInvalidNode)
		}
		record.handle = Handle{Session: r.sessionID, Node: allocation.node, Generation: generation}
		allocation.node++
		allocation.generation = generation + 1
	}
	next[identity] = record
	*order = append(*order, identity)

	children := node.Children
	if node.ForceCell && customPaint != nil && len(children) == 0 {
		if fallback, ok := cellFallbackNode(*customPaint); ok {
			children = []Node{fallback}
		}
	}
	seenKeys := make(map[string]struct{}, len(children))
	childIDs := make([]string, 0, len(children))
	for index, child := range children {
		if child.Key != "" {
			if _, exists := seenKeys[child.Key]; exists {
				return fmt.Errorf("%w: %q under %q", ErrDuplicateKey, child.Key, identity)
			}
			seenKeys[child.Key] = struct{}{}
		}
		childID := childIdentity(identity, child.Key, index)
		if _, exists := next[childID]; exists {
			return fmt.Errorf("%w: ambiguous identity %q", ErrInvalidNode, childID)
		}
		childIDs = append(childIDs, childID)
		if err := r.visit(child, childID, identity, survives, next, order, allocation, stats); err != nil {
			return err
		}
	}
	record.children = childIDs
	next[identity] = record
	return nil
}

func cellFallbackNode(value CustomPaintNode) (Node, bool) {
	if value.Fallback == nil || value.Fallback.Kind != PaintFallbackCell || value.Fallback.Cell == nil {
		return Node{}, false
	}
	if value.Fallback.Cell.Kind == FallbackText {
		return Text(value.Fallback.Cell.Text), true
	}
	return Text(" "), true
}

func cloneCustomPaint(value *CustomPaintNode) *CustomPaintNode {
	if value == nil {
		return nil
	}
	copyValue := *value
	copyValue.Payload.Commands = append([]CustomPaintPathCommand(nil), value.Payload.Commands...)
	if value.Clip != nil {
		clip := *value.Clip
		copyValue.Clip = &clip
	}
	if value.Fallback != nil {
		fallback := *value.Fallback
		if value.Fallback.Cell != nil {
			cell := *value.Fallback.Cell
			fallback.Cell = &cell
		}
		copyValue.Fallback = &fallback
	}
	return &copyValue
}

func cloneMutation(operation Mutation) Mutation {
	copyOperation := operation
	copyOperation.CustomPaint = cloneCustomPaint(operation.CustomPaint)
	return copyOperation
}

func cloneMutations(operations []Mutation) []Mutation {
	copyOperations := make([]Mutation, len(operations))
	for index, operation := range operations {
		copyOperations[index] = cloneMutation(operation)
	}
	return copyOperations
}

func cloneHandles(handles map[string]Handle) map[string]Handle {
	copyHandles := make(map[string]Handle, len(handles))
	for identity, handle := range handles {
		copyHandles[identity] = handle
	}
	return copyHandles
}

func mutationBatchAtTransaction(batch MutationBatch, transaction uint64) (MutationBatch, []byte, error) {
	rebased := MutationBatch{Revision: batch.Revision, Operations: cloneMutations(batch.Operations)}
	if len(rebased.Operations) > 0 {
		rebased.Operations[len(rebased.Operations)-1].Transaction = transaction
	}
	encoded, err := EncodeMutationBatch(rebased)
	return rebased, encoded, err
}

func nodeText(node Node) string {
	if node.Kind == KindText || node.Kind == KindInput {
		return node.Text
	}
	return ""
}

func childIdentity(parent, key string, index int) string {
	if key == "" {
		return fmt.Sprintf("%s/index:%d", parent, index)
	}
	return parent + "/key:" + encodeComponent(key)
}

func encodeComponent(value string) string {
	const hex = "0123456789ABCDEF"
	var encoded strings.Builder
	encoded.Grow(len(value))
	for index := 0; index < len(value); index++ {
		valueByte := value[index]
		if (valueByte >= 'a' && valueByte <= 'z') || (valueByte >= 'A' && valueByte <= 'Z') ||
			(valueByte >= '0' && valueByte <= '9') || strings.ContainsRune("-_.!~*'()", rune(valueByte)) {
			encoded.WriteByte(valueByte)
			continue
		}
		encoded.WriteByte('%')
		encoded.WriteByte(hex[valueByte>>4])
		encoded.WriteByte(hex[valueByte&0x0f])
	}
	return encoded.String()
}

func sameHandle(left, right Handle) bool { return left == right }

func (r *Reconciler) emitRemovals(next map[string]retainedNode, operations *[]Mutation, stats *ReconcileStats) {
	removed := make(map[string]bool)
	for _, identity := range r.order {
		if _, exists := next[identity]; !exists {
			removed[identity] = true
		}
	}
	for _, identity := range r.order {
		previous, exists := r.records[identity]
		if !exists || !removed[identity] || r.hasRemovedAncestor(previous, removed, next) {
			continue
		}
		*operations = append(*operations, Mutation{Kind: MutationTagDelete, Handle: previous.handle})
		stats.Removed++
	}
	for _, identity := range r.order {
		previous, exists := r.records[identity]
		nextRecord, stillThere := next[identity]
		if !exists || !stillThere || sameHandle(previous.handle, nextRecord.handle) || r.hasReplacedAncestor(previous, next) {
			continue
		}
		*operations = append(*operations, Mutation{Kind: MutationTagDelete, Handle: previous.handle})
		stats.Removed++
	}
}

func (r *Reconciler) hasRemovedAncestor(previous retainedNode, removed map[string]bool, next map[string]retainedNode) bool {
	parent := previous.parent
	for parent != "" {
		ancestor, exists := r.records[parent]
		if !exists || removed[parent] {
			return true
		}
		nextAncestor, survives := next[parent]
		if !survives || !sameHandle(ancestor.handle, nextAncestor.handle) {
			return true
		}
		parent = ancestor.parent
	}
	return false
}

func (r *Reconciler) hasReplacedAncestor(previous retainedNode, next map[string]retainedNode) bool {
	parent := previous.parent
	for parent != "" {
		ancestor, exists := r.records[parent]
		nextAncestor, survives := next[parent]
		if !exists || !survives || !sameHandle(ancestor.handle, nextAncestor.handle) {
			return true
		}
		parent = ancestor.parent
	}
	return false
}

func (r *Reconciler) emitCreatesAndUpdates(next map[string]retainedNode, order []string, operations *[]Mutation, stats *ReconcileStats) {
	for _, identity := range order {
		nextRecord := next[identity]
		previous, existed := r.records[identity]
		if !existed || !sameHandle(previous.handle, nextRecord.handle) {
			stats.Created++
			if identity == "root" {
				*operations = append(*operations, Mutation{Kind: MutationTagCreateRoot, Handle: nextRecord.handle})
				if nextRecord.text != "" {
					*operations = append(*operations, Mutation{Kind: MutationTagSetText, Handle: nextRecord.handle, Text: nextRecord.text})
				}
			} else if nextRecord.kind == KindText || nextRecord.kind == KindInput {
				parent := next[nextRecord.parent]
				*operations = append(*operations, Mutation{Kind: MutationTagCreateText, Handle: nextRecord.handle, Parent: parent.handle, Text: nextRecord.text})
			} else {
				parent := next[nextRecord.parent]
				*operations = append(*operations, Mutation{Kind: MutationTagCreateView, Handle: nextRecord.handle, Parent: parent.handle})
			}
			if nextRecord.styleClasses != "" {
				*operations = append(*operations, Mutation{Kind: MutationTagSetStyleClasses, Handle: nextRecord.handle, StyleClasses: nextRecord.styleClasses})
			}
			emitNodeValues(nextRecord, operations)
			if nextRecord.callbackToken != 0 {
				*operations = append(*operations, Mutation{Kind: MutationTagCallback, Handle: nextRecord.handle, Token: nextRecord.callbackToken})
			}
			if nextPaint := customPaintForHost(nextRecord); nextPaint != nil {
				*operations = append(*operations, Mutation{Kind: MutationTagSetCustomPaint, Handle: nextRecord.handle, CustomPaint: nextPaint})
			}
			continue
		}
		stats.Updated++
		if (nextRecord.kind == KindText || nextRecord.kind == KindInput) && previous.text != nextRecord.text {
			*operations = append(*operations, Mutation{Kind: MutationTagSetText, Handle: nextRecord.handle, Text: nextRecord.text})
		}
		if previous.styleClasses != nextRecord.styleClasses {
			*operations = append(*operations, Mutation{Kind: MutationTagSetStyleClasses, Handle: nextRecord.handle, StyleClasses: nextRecord.styleClasses})
		}
		emitNodeValues(nextRecord, operations)
		if nextRecord.callbackToken != 0 && nextRecord.callbackToken != previous.callbackToken {
			*operations = append(*operations, Mutation{Kind: MutationTagCallback, Handle: nextRecord.handle, Token: nextRecord.callbackToken})
		}
		if nextRecord.kind == KindCustomPaint {
			previousPaint, nextPaint := customPaintForHost(previous), customPaintForHost(nextRecord)
			if !reflect.DeepEqual(previousPaint, nextPaint) {
				*operations = append(*operations, Mutation{Kind: MutationTagSetCustomPaint, Handle: nextRecord.handle, CustomPaint: nextPaint})
			}
		}
	}
}

func emitNodeValues(node retainedNode, operations *[]Mutation) {
	for _, name := range sortedPropertyNames(node.styles) {
		*operations = append(*operations, Mutation{
			Kind: MutationTagSetStyle, Handle: node.handle, Name: name, Value: node.styles[name],
		})
	}
	for _, name := range sortedPropertyNames(node.properties) {
		*operations = append(*operations, Mutation{
			Kind: MutationTagSetProperty, Handle: node.handle, Name: name, Value: node.properties[name],
		})
	}
}

func customPaintForHost(record retainedNode) *CustomPaintNode {
	if record.kind != KindCustomPaint || record.forceCell || record.customPaint == nil {
		return nil
	}
	return record.customPaint
}

func (r *Reconciler) emitOrder(next map[string]retainedNode, order []string, operations *[]Mutation) {
	for _, identity := range order {
		parent := next[identity]
		if len(parent.children) == 0 {
			continue
		}
		current := r.currentChildren(identity, parent, next)
		for index, childID := range parent.children {
			child := next[childID]
			if index < len(current) && current[index] == child.handle {
				continue
			}
			if index >= len(current) {
				*operations = append(*operations, Mutation{Kind: MutationTagAppend, Parent: parent.handle, Child: child.handle})
				current = append(current, child.handle)
				continue
			}
			before := current[index]
			*operations = append(*operations, Mutation{Kind: MutationTagInsertBefore, Parent: parent.handle, Child: child.handle, Before: before})
			current = moveBefore(current, child.handle, before)
		}
	}
}

func (r *Reconciler) currentChildren(identity string, parent retainedNode, next map[string]retainedNode) []Handle {
	previous, exists := r.records[identity]
	if !exists || !sameHandle(previous.handle, parent.handle) {
		return nil
	}
	children := make([]Handle, 0, len(previous.children))
	seen := make(map[Handle]bool)
	for _, childID := range previous.children {
		oldChild, oldExists := r.records[childID]
		newChild, newExists := next[childID]
		if oldExists && newExists && sameHandle(oldChild.handle, newChild.handle) && !seen[oldChild.handle] {
			children = append(children, oldChild.handle)
			seen[oldChild.handle] = true
		}
	}
	return children
}

func indexOfHandle(handles []Handle, target Handle) int {
	for index, handle := range handles {
		if handle == target {
			return index
		}
	}
	return -1
}

func moveBefore(handles []Handle, child, before Handle) []Handle {
	without := make([]Handle, 0, len(handles))
	for _, handle := range handles {
		if handle != child {
			without = append(without, handle)
		}
	}
	index := indexOfHandle(without, before)
	if index < 0 {
		return append(without, child)
	}
	without = append(without, Handle{})
	copy(without[index+1:], without[index:])
	without[index] = child
	return without
}
