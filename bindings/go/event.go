package sytui

import (
	"encoding/binary"
	"fmt"
	"unicode/utf8"
)

const (
	MaxEventBytes           = NativeWireMaxEventBytes
	MaxEventRecords         = NativeWireMaxRecords
	MaxEventTextBytes       = NativeWireMaxTextBytes
	MaxEventDiagnosticBytes = NativeWireMaxDiagnosticBytes
	MaxPointerCoordinate    = 1_000_000
	MaxPointerDelta         = 1_000_000
)

// EventKind identifies a semantic event variant.
type EventKind string

const (
	EventKey        EventKind = "key"
	EventPointer    EventKind = "pointer"
	EventResize     EventKind = "resize"
	EventFocus      EventKind = "focus"
	EventCommand    EventKind = "command"
	EventDiagnostic EventKind = "diagnostic"
	EventLifecycle  EventKind = "lifecycle"
)

// KeyPhase identifies keyboard delivery state.
type KeyPhase string

const (
	KeyPress   KeyPhase = "press"
	KeyRepeat  KeyPhase = "repeat"
	KeyRelease KeyPhase = "release"
)

// PointerPhase identifies pointer delivery state.
type PointerPhase string

const (
	PointerCancel  PointerPhase = "cancel"
	PointerMove    PointerPhase = "move"
	PointerPress   PointerPhase = "press"
	PointerRelease PointerPhase = "release"
	PointerWheel   PointerPhase = "wheel"
)

// PointerButton identifies the button associated with a pointer event.
type PointerButton string

const (
	ButtonNone      PointerButton = "none"
	ButtonPrimary   PointerButton = "primary"
	ButtonMiddle    PointerButton = "middle"
	ButtonSecondary PointerButton = "secondary"
)

// CommandOutcome identifies command routing outcome.
type CommandOutcome string

const (
	CommandAccepted  CommandOutcome = "accepted"
	CommandRejected  CommandOutcome = "rejected"
	CommandCancelled CommandOutcome = "cancelled"
)

// DiagnosticSeverity identifies diagnostic severity.
type DiagnosticSeverity string

const (
	SeverityInfo    DiagnosticSeverity = "info"
	SeverityWarning DiagnosticSeverity = "warning"
	SeverityError   DiagnosticSeverity = "error"
)

// LifecycleOutcome identifies a session lifecycle transition.
type LifecycleOutcome string

const (
	LifecycleOpenStarted    LifecycleOutcome = "open-started"
	LifecycleOpenCompleted  LifecycleOutcome = "open-completed"
	LifecycleCloseStarted   LifecycleOutcome = "close-started"
	LifecycleCloseCompleted LifecycleOutcome = "close-completed"
	LifecycleDesynchronized LifecycleOutcome = "desynchronized"
	LifecycleDisposed       LifecycleOutcome = "disposed"
)

// Target identifies a generation-checked retained node.
type Target struct {
	Session    uint64
	Node       uint64
	Generation uint64
}

// Event is one decoded semantic event. Token is zero when a key event has no
// callback token; HasToken distinguishes that case from an invalid token.
type Event struct {
	Kind         EventKind
	Sequence     uint64
	Target       *Target
	Token        uint64
	HasToken     bool
	Key          string
	Text         string
	HasText      bool
	Modifiers    uint16
	Phase        KeyPhase
	Pointer      uint64
	PointerPhase PointerPhase
	Button       PointerButton
	Column       int32
	Row          int32
	DeltaColumn  int32
	DeltaRow     int32
	Columns      uint16
	Rows         uint16
	Focused      bool
	Command      string
	Outcome      CommandOutcome
	Severity     DiagnosticSeverity
	Code         string
	Detail       string
	Session      uint64
	Lifecycle    LifecycleOutcome
	HasDetail    bool
}

// CallbackToken returns the token used to route a key or command callback.
func (e Event) CallbackToken() (uint64, bool) {
	if e.Kind != EventKey && e.Kind != EventCommand {
		return 0, false
	}
	if e.Kind == EventKey && !e.HasToken {
		return 0, false
	}
	return e.Token, true
}

// EventBatch is one revisioned semantic event batch.
type EventBatch struct {
	Revision Version
	Events   []Event
}

// EventErrorCode identifies a malformed event batch.
type EventErrorCode string

const (
	EventInvalidInput        EventErrorCode = "SYTUI_EVENT_INVALID_INPUT"
	EventLimitExceeded       EventErrorCode = "SYTUI_EVENT_LIMIT_EXCEEDED"
	EventTruncated           EventErrorCode = "SYTUI_EVENT_TRUNCATED"
	EventInvalidMagic        EventErrorCode = "SYTUI_EVENT_INVALID_MAGIC"
	EventUnknownEvent        EventErrorCode = "SYTUI_EVENT_UNKNOWN_EVENT"
	EventTrailingBytes       EventErrorCode = "SYTUI_EVENT_TRAILING_BYTES"
	EventRevisionUnsupported EventErrorCode = "SYTUI_EVENT_REVISION_UNSUPPORTED"
	EventInvalidValue        EventErrorCode = "SYTUI_EVENT_INVALID_VALUE"
	EventInvalidUTF8         EventErrorCode = "SYTUI_EVENT_INVALID_UTF8"
)

// EventDecodeError reports a bounded protocol decoding failure.
type EventDecodeError struct {
	Code      EventErrorCode
	Message   string
	Offset    int
	Needed    int
	Remaining int
	Tag       byte
	Actual    uint64
	Maximum   uint64
}

func (e *EventDecodeError) Error() string {
	if e == nil {
		return "sytui: event decode error"
	}
	return fmt.Sprintf("sytui: %s: %s", e.Code, e.Message)
}

func eventError(code EventErrorCode, message string) *EventDecodeError {
	return &EventDecodeError{Code: code, Message: message}
}

func truncated(offset, needed, remaining int) *EventDecodeError {
	return &EventDecodeError{
		Code:      EventTruncated,
		Message:   fmt.Sprintf("batch is truncated at %d: need %d bytes, have %d", offset, needed, remaining),
		Offset:    offset,
		Needed:    needed,
		Remaining: remaining,
	}
}

// DecodeEventBatch validates and decodes a complete revisioned semantic event
// batch. Record and text allocations remain bounded by the protocol limits.
func DecodeEventBatch(bytes []byte) (EventBatch, error) {
	if len(bytes) > MaxEventBytes {
		return EventBatch{}, &EventDecodeError{
			Code:    EventLimitExceeded,
			Message: fmt.Sprintf("event batch exceeds %d bytes", MaxEventBytes),
			Actual:  uint64(len(bytes)),
			Maximum: MaxEventBytes,
		}
	}
	if len(bytes) < EventHeaderBytes {
		return EventBatch{}, truncated(0, EventHeaderBytes, len(bytes))
	}
	if string(bytes[:4]) != EventMagic {
		return EventBatch{}, eventError(EventInvalidMagic, "event batch magic is not SYTE")
	}
	revision := Version{
		Major: binary.LittleEndian.Uint16(bytes[4:6]),
		Minor: binary.LittleEndian.Uint16(bytes[6:8]),
	}
	if revision.Major != ProtocolMajor || revision.Minor > ProtocolMinor {
		return EventBatch{}, &EventDecodeError{
			Code:    EventRevisionUnsupported,
			Message: fmt.Sprintf("protocol revision %d.%d is not supported", revision.Major, revision.Minor),
			Actual:  uint64(revision.Minor),
			Maximum: uint64(ProtocolMinor),
		}
	}
	count := int(binary.LittleEndian.Uint16(bytes[EventHeaderBytes-2 : EventHeaderBytes]))
	if count > MaxEventRecords {
		return EventBatch{}, &EventDecodeError{
			Code:    EventLimitExceeded,
			Message: fmt.Sprintf("event record count exceeds %d", MaxEventRecords),
			Actual:  uint64(count),
			Maximum: MaxEventRecords,
		}
	}
	reader := eventReader{bytes: bytes, offset: EventHeaderBytes, revision: revision}
	events := make([]Event, 0, count)
	var textBytes, diagnosticBytes uint64
	for index := 0; index < count; index++ {
		event, textCount, diagnosticCount, err := reader.readEvent()
		if err != nil {
			return EventBatch{}, err
		}
		textBytes += uint64(textCount)
		diagnosticBytes += uint64(diagnosticCount)
		if textBytes > MaxEventTextBytes {
			return EventBatch{}, &EventDecodeError{
				Code:    EventLimitExceeded,
				Message: fmt.Sprintf("event text exceeds %d bytes", MaxEventTextBytes),
				Actual:  textBytes,
				Maximum: MaxEventTextBytes,
			}
		}
		if diagnosticBytes > MaxEventDiagnosticBytes {
			return EventBatch{}, &EventDecodeError{
				Code:    EventLimitExceeded,
				Message: fmt.Sprintf("diagnostic text exceeds %d bytes", MaxEventDiagnosticBytes),
				Actual:  diagnosticBytes,
				Maximum: MaxEventDiagnosticBytes,
			}
		}
		events = append(events, event)
	}
	if reader.offset != len(bytes) {
		return EventBatch{}, &EventDecodeError{
			Code:      EventTrailingBytes,
			Message:   fmt.Sprintf("event batch has %d trailing bytes", len(bytes)-reader.offset),
			Offset:    reader.offset,
			Remaining: len(bytes) - reader.offset,
		}
	}
	return EventBatch{Revision: revision, Events: events}, nil
}

type eventReader struct {
	bytes    []byte
	offset   int
	revision Version
}

func modifierMask(revision Version) uint16 {
	if revision.Major == ProtocolMajor && revision.Minor >= 5 {
		return 0x3f
	}
	return 0x0f
}

func validateModifierBits(bits uint16, revision Version) error {
	if bits&^modifierMask(revision) != 0 {
		return eventError(EventInvalidValue, "unknown modifier bits")
	}
	return nil
}

func (r *eventReader) take(count int) ([]byte, error) {
	if count < 0 || len(r.bytes)-r.offset < count {
		return nil, truncated(r.offset, count, len(r.bytes)-r.offset)
	}
	start := r.offset
	r.offset += count
	return r.bytes[start:r.offset], nil
}

func (r *eventReader) u8() (byte, error) {
	value, err := r.take(1)
	if err != nil {
		return 0, err
	}
	return value[0], nil
}

func (r *eventReader) u16() (uint16, error) {
	value, err := r.take(2)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint16(value), nil
}

func (r *eventReader) u32() (uint32, error) {
	value, err := r.take(4)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint32(value), nil
}

func (r *eventReader) u64() (uint64, error) {
	value, err := r.take(8)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint64(value), nil
}

func (r *eventReader) readI32() (int32, error) {
	value, err := r.take(4)
	if err != nil {
		return 0, err
	}
	return int32(binary.LittleEndian.Uint32(value)), nil
}

func (r *eventReader) text() (string, int, error) {
	length, err := r.u32()
	if err != nil {
		return "", 0, err
	}
	if length > MaxEventTextBytes {
		return "", 0, &EventDecodeError{
			Code:    EventLimitExceeded,
			Message: fmt.Sprintf("text length exceeds %d bytes", MaxEventTextBytes),
			Offset:  r.offset - 4,
			Actual:  uint64(length),
			Maximum: MaxEventTextBytes,
		}
	}
	value, err := r.take(int(length))
	if err != nil {
		return "", 0, err
	}
	if !utf8.Valid(value) {
		return "", 0, &EventDecodeError{
			Code:    EventInvalidUTF8,
			Message: "text is not valid UTF-8",
			Offset:  r.offset - len(value),
		}
	}
	return string(value), len(value), nil
}

func (r *eventReader) optionalText() (string, bool, int, error) {
	present, err := r.u8()
	if err != nil {
		return "", false, 0, err
	}
	switch present {
	case OptionAbsent:
		return "", false, 0, nil
	case OptionPresent:
		value, length, err := r.text()
		return value, true, length, err
	default:
		return "", false, 0, eventError(EventInvalidValue, "optional value marker must be 0 or 1")
	}
}

func (r *eventReader) optionalTarget() (*Target, error) {
	present, err := r.u8()
	if err != nil {
		return nil, err
	}
	switch present {
	case OptionAbsent:
		return nil, nil
	case OptionPresent:
		session, err := r.u64()
		if err != nil {
			return nil, err
		}
		node, err := r.u64()
		if err != nil {
			return nil, err
		}
		generation, err := r.u64()
		if err != nil {
			return nil, err
		}
		if session == 0 || node == 0 || generation == 0 {
			return nil, eventError(EventInvalidValue, "event target values must be positive")
		}
		return &Target{Session: session, Node: node, Generation: generation}, nil
	default:
		return nil, eventError(EventInvalidValue, "target marker must be 0 or 1")
	}
}

func (r *eventReader) optionalToken() (uint64, bool, error) {
	present, err := r.u8()
	if err != nil {
		return 0, false, err
	}
	switch present {
	case OptionAbsent:
		return 0, false, nil
	case OptionPresent:
		token, err := r.u64()
		if err != nil {
			return 0, false, err
		}
		if token == 0 {
			return 0, false, eventError(EventInvalidValue, "callback token must be positive")
		}
		return token, true, nil
	default:
		return 0, false, eventError(EventInvalidValue, "token marker must be 0 or 1")
	}
}

func readEnum[T ~string](tag byte, values map[byte]T, name string) (T, error) {
	value, ok := values[tag]
	if !ok {
		var zero T
		return zero, &EventDecodeError{
			Code:    EventUnknownEvent,
			Message: fmt.Sprintf("unknown %s tag %d", name, tag),
			Tag:     tag,
		}
	}
	return value, nil
}

func (r *eventReader) readEvent() (Event, int, int, error) {
	tag, err := r.u8()
	if err != nil {
		return Event{}, 0, 0, err
	}
	sequence, err := r.u64()
	if err != nil {
		return Event{}, 0, 0, err
	}
	if sequence == 0 {
		return Event{}, 0, 0, eventError(EventInvalidValue, "event sequence must be positive")
	}
	event := Event{Sequence: sequence}
	textBytes, diagnosticBytes := 0, 0
	switch tag {
	case EventTagKey:
		event.Kind = EventKey
		event.Target, err = r.optionalTarget()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.Token, event.HasToken, err = r.optionalToken()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.Key, textBytes, err = r.text()
		if err != nil {
			return Event{}, 0, 0, err
		}
		if event.Key == "" {
			return Event{}, 0, 0, eventError(EventInvalidValue, "key must be non-empty")
		}
		text, hasText, textCount, textErr := r.optionalText()
		event.Text, event.HasText, err = text, hasText, textErr
		if err != nil {
			return Event{}, 0, 0, err
		}
		textBytes += textCount
		event.Modifiers, err = r.u16()
		if err != nil {
			return Event{}, 0, 0, err
		}
		if err := validateModifierBits(event.Modifiers, r.revision); err != nil {
			return Event{}, 0, 0, err
		}
		phase, err := r.u8()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.Phase, err = readEnum(phase, map[byte]KeyPhase{0: KeyPress, 1: KeyRepeat, 2: KeyRelease}, "key phase")
	case EventTagPointer:
		event.Kind = EventPointer
		event.Target, err = r.optionalTarget()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.Pointer, err = r.u64()
		if err != nil {
			return Event{}, 0, 0, err
		}
		if event.Pointer == 0 {
			return Event{}, 0, 0, eventError(EventInvalidValue, "pointer ID must be positive")
		}
		phase, phaseErr := r.u8()
		if phaseErr != nil {
			return Event{}, 0, 0, phaseErr
		}
		event.PointerPhase, err = readEnum(phase, map[byte]PointerPhase{0: PointerCancel, 1: PointerMove, 2: PointerPress, 3: PointerRelease, 4: PointerWheel}, "pointer phase")
		if err != nil {
			return Event{}, 0, 0, err
		}
		button, buttonErr := r.u8()
		if buttonErr != nil {
			return Event{}, 0, 0, buttonErr
		}
		event.Button, err = readEnum(button, map[byte]PointerButton{0: ButtonNone, 1: ButtonPrimary, 2: ButtonMiddle, 3: ButtonSecondary}, "pointer button")
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.Column, err = r.readI32()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.Row, err = r.readI32()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.DeltaColumn, err = r.readI32()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.DeltaRow, err = r.readI32()
		if err != nil {
			return Event{}, 0, 0, err
		}
		if event.Column < 0 || event.Column > MaxPointerCoordinate || event.Row < 0 || event.Row > MaxPointerCoordinate || event.DeltaColumn < -MaxPointerDelta || event.DeltaColumn > MaxPointerDelta || event.DeltaRow < -MaxPointerDelta || event.DeltaRow > MaxPointerDelta {
			return Event{}, 0, 0, eventError(EventInvalidValue, "pointer coordinate is out of range")
		}
		event.Modifiers, err = r.u16()
		if err == nil {
			err = validateModifierBits(event.Modifiers, r.revision)
		}
	case EventTagResize:
		event.Kind = EventResize
		event.Columns, err = r.u16()
		if err != nil {
			return Event{}, 0, 0, err
		}
		event.Rows, err = r.u16()
		if err == nil && (event.Columns == 0 || event.Rows == 0) {
			err = eventError(EventInvalidValue, "viewport dimensions must be positive")
		}
	case EventTagFocus:
		event.Kind = EventFocus
		event.Target, err = r.optionalTarget()
		if err == nil {
			value, boolErr := r.u8()
			err = boolErr
			if err == nil {
				switch value {
				case OptionAbsent:
					event.Focused = false
				case OptionPresent:
					event.Focused = true
				default:
					err = eventError(EventInvalidValue, "focused must be 0 or 1")
				}
			}
		}
	case EventTagCommand:
		event.Kind = EventCommand
		event.Target, err = r.optionalTarget()
		if err == nil {
			event.Token, err = r.u64()
			if err == nil && event.Token == 0 {
				err = eventError(EventInvalidValue, "callback token must be positive")
			}
		}
		if err == nil {
			event.Command, textBytes, err = r.text()
			if err == nil && event.Command == "" {
				err = eventError(EventInvalidValue, "command must be non-empty")
			}
		}
		if err == nil {
			outcome, outcomeErr := r.u8()
			err = outcomeErr
			if err == nil {
				event.Outcome, err = readEnum(outcome, map[byte]CommandOutcome{0: CommandAccepted, 1: CommandRejected, 2: CommandCancelled}, "command outcome")
			}
		}
	case EventTagDiagnostic:
		event.Kind = EventDiagnostic
		event.Target, err = r.optionalTarget()
		if err == nil {
			severity, severityErr := r.u8()
			err = severityErr
			if err == nil {
				event.Severity, err = readEnum(severity, map[byte]DiagnosticSeverity{0: SeverityInfo, 1: SeverityWarning, 2: SeverityError}, "diagnostic severity")
			}
		}
		if err == nil {
			event.Code, textBytes, err = r.text()
			if err == nil && event.Code == "" {
				err = eventError(EventInvalidValue, "diagnostic code must be non-empty")
			}
		}
		if err == nil {
			var detailBytes int
			event.Detail, detailBytes, err = r.text()
			textBytes += detailBytes
			diagnosticBytes = textBytes
		}
	case EventTagLifecycle:
		event.Kind = EventLifecycle
		event.Session, err = r.u64()
		if err == nil && event.Session == 0 {
			err = eventError(EventInvalidValue, "lifecycle session must be positive")
		}
		if err == nil {
			outcome, outcomeErr := r.u8()
			err = outcomeErr
			if err == nil {
				event.Lifecycle, err = readEnum(outcome, map[byte]LifecycleOutcome{0: LifecycleOpenStarted, 1: LifecycleOpenCompleted, 2: LifecycleCloseStarted, 3: LifecycleCloseCompleted, 4: LifecycleDesynchronized, 5: LifecycleDisposed}, "lifecycle outcome")
			}
		}
		if err == nil {
			event.Detail, event.HasDetail, textBytes, err = r.optionalText()
		}
	default:
		return Event{}, 0, 0, &EventDecodeError{Code: EventUnknownEvent, Message: fmt.Sprintf("unknown event tag %d", tag), Tag: tag}
	}
	if err != nil {
		return Event{}, 0, 0, err
	}
	return event, textBytes, diagnosticBytes, nil
}
