package sytui

import (
	"fmt"

	"github.com/gdamore/tcell/v2"
)

// MapTcellEvent maps the supported tcell input variants to the shared SyTUI
// event model. It does not invoke callbacks or add widget semantics.
func MapTcellEvent(input tcell.Event) (Event, error) { return mapTcellEvent(input, 1) }

// MapEvent maps an input event and allocates a sequence from the adapter.
func (adapter *TcellScreenAdapter) MapEvent(input tcell.Event) (Event, error) {
	if adapter == nil {
		return Event{}, ErrUnsupportedTcellEvent
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	if adapter.eventSequence == ^uint64(0) {
		return Event{}, cellFrameError("event sequence is exhausted")
	}
	sequence := adapter.eventSequence + 1
	event, err := mapTcellEvent(input, sequence)
	if err != nil {
		return Event{}, err
	}
	adapter.eventSequence = sequence
	if event.Kind == EventResize {
		adapter.cursor = nil
		adapter.screen.Sync()
	}
	return event, nil
}

func mapTcellEvent(input tcell.Event, sequence uint64) (Event, error) {
	if input == nil {
		return Event{}, ErrUnsupportedTcellEvent
	}
	switch input := input.(type) {
	case *tcell.EventKey:
		if input == nil {
			return Event{}, ErrUnsupportedTcellEvent
		}
		modifiers, err := tcellModifiers(input.Modifiers())
		if err != nil {
			return Event{}, err
		}
		key := input.Name()
		if key == "" {
			key = fmt.Sprintf("tcell:%d", input.Key())
		}
		event := Event{Kind: EventKey, Sequence: sequence, Key: key, Modifiers: modifiers, Phase: KeyPress}
		if input.Key() == tcell.KeyRune && input.Rune() != 0 {
			event.Text = string(input.Rune())
			event.HasText = true
		}
		return event, nil
	case *tcell.EventResize:
		if input == nil {
			return Event{}, ErrUnsupportedTcellEvent
		}
		columns, rows := input.Size()
		if columns <= 0 || rows <= 0 || columns > int(^uint16(0)) || rows > int(^uint16(0)) {
			return Event{}, cellFrameError("resize dimensions are outside the event range")
		}
		return Event{Kind: EventResize, Sequence: sequence, Columns: uint16(columns), Rows: uint16(rows)}, nil
	case *tcell.EventFocus:
		if input == nil {
			return Event{}, ErrUnsupportedTcellEvent
		}
		return Event{Kind: EventFocus, Sequence: sequence, Focused: input.Focused}, nil
	case *tcell.EventMouse:
		// tcell v2 exposes button masks but does not identify release versus
		// motion in one event. Rejecting this stateless mapping avoids assigning
		// a new pointer identity to every sample.
		return Event{}, ErrUnsupportedTcellEvent
	default:
		return Event{}, ErrUnsupportedTcellEvent
	}
}

func tcellModifiers(modifiers tcell.ModMask) (uint16, error) {
	known := tcell.ModShift | tcell.ModCtrl | tcell.ModAlt | tcell.ModMeta
	if modifiers < 0 || modifiers&^known != 0 {
		return 0, cellFrameError("tcell modifier is not representable")
	}
	var result uint16
	if modifiers&tcell.ModShift != 0 {
		result |= ModifierShift
	}
	if modifiers&tcell.ModAlt != 0 {
		result |= ModifierAlt
	}
	if modifiers&tcell.ModCtrl != 0 {
		result |= ModifierControl
	}
	if modifiers&tcell.ModMeta != 0 {
		result |= ModifierMeta
	}
	return result, nil
}
