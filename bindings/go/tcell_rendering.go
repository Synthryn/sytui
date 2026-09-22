package sytui

import (
	"sync"

	"github.com/gdamore/tcell/v2"
)

// TcellScreenAdapter captures a tcell Screen as one complete panel frame and
// optionally submits the encoded frame through Session.SubmitCellFrame. It
// does not implement tcell.Screen: tcell remains the owner of widgets,
// layout, application state, and event-loop semantics. Cursor state is an
// explicit synchronized contract: callers use ShowCursor, HideCursor, or
// SetCursor on this adapter before Capture/Commit; direct cursor mutations on
// the underlying screen are not observed.
type TcellScreenAdapter struct {
	mu                 sync.Mutex
	screen             tcell.Screen
	session            *Session
	frameID            uint64
	sceneRevision      uint64
	unicodeProfileHash string
	cursor             *TcellCursor
	cursorShape        TcellCursorShape
	eventSequence      uint64
}

// NewTcellScreenAdapter creates a complete-screen adapter. A nil session is
// allowed for capture-only use; Commit then returns ErrNoSession.
func NewTcellScreenAdapter(screen tcell.Screen, session *Session) (*TcellScreenAdapter, error) {
	if screen == nil {
		return nil, cellFrameError("screen is nil")
	}
	return &TcellScreenAdapter{
		screen:             screen,
		session:            session,
		unicodeProfileHash: DefaultUnicodeProfileHash,
		cursorShape:        TcellCursorBlock,
	}, nil
}

// NewTcellAdapter is a short alias for NewTcellScreenAdapter.
func NewTcellAdapter(screen tcell.Screen, session *Session) (*TcellScreenAdapter, error) {
	return NewTcellScreenAdapter(screen, session)
}

// Screen returns the tcell screen owned by the caller.
func (adapter *TcellScreenAdapter) Screen() tcell.Screen {
	if adapter == nil {
		return nil
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	return adapter.screen
}

// SetFrameID sets the caller-owned baseline used by capture-only adapters. For
// a session-bound adapter it also advances the session transaction baseline;
// the next Commit uses the next shared transaction identity.
func (adapter *TcellScreenAdapter) SetFrameID(frameID uint64) {
	if adapter == nil {
		return
	}
	adapter.mu.Lock()
	adapter.frameID = frameID
	if adapter.session != nil {
		adapter.session.mu.Lock()
		adapter.session.reserveTransactionLocked(frameID)
		adapter.session.mu.Unlock()
	}
	adapter.mu.Unlock()
}

// FrameID returns the last committed frame identity.
func (adapter *TcellScreenAdapter) FrameID() uint64 {
	if adapter == nil {
		return 0
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	return adapter.frameID
}

// SetSceneRevision updates the revision carried by future snapshots.
func (adapter *TcellScreenAdapter) SetSceneRevision(revision uint64) {
	if adapter == nil {
		return
	}
	adapter.mu.Lock()
	adapter.sceneRevision = revision
	adapter.mu.Unlock()
}

// SceneRevision returns the revision carried by future snapshots.
func (adapter *TcellScreenAdapter) SceneRevision() uint64 {
	if adapter == nil {
		return 0
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	return adapter.sceneRevision
}

// SetUnicodeProfileHash declares the pinned Rust width profile for future
// captures. The screen provider remains responsible for producing matching
// cell widths; this method does not duplicate Unicode width semantics.
func (adapter *TcellScreenAdapter) SetUnicodeProfileHash(hash string) error {
	if adapter == nil {
		return cellFrameError("adapter is nil")
	}
	normalized, err := normalizeCellFrameProfileHash(hash)
	if err != nil {
		return err
	}
	adapter.mu.Lock()
	adapter.unicodeProfileHash = normalized
	adapter.mu.Unlock()
	return nil
}

// UnicodeProfileHash returns the profile declared by future captures.
func (adapter *TcellScreenAdapter) UnicodeProfileHash() string {
	if adapter == nil {
		return DefaultUnicodeProfileHash
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	return adapter.unicodeProfileHash
}

// SetCursorShape sets the fallback shape used when tcell does not expose one.
func (adapter *TcellScreenAdapter) SetCursorShape(shape TcellCursorShape) error {
	if shape != TcellCursorBar && shape != TcellCursorBlock && shape != TcellCursorUnderline {
		return cellFrameError("cursor shape is unsupported")
	}
	if adapter == nil {
		return cellFrameError("adapter is nil")
	}
	adapter.mu.Lock()
	adapter.cursorShape = shape
	if adapter.cursor != nil {
		copyCursor := *adapter.cursor
		copyCursor.Shape = shape
		adapter.cursor = &copyCursor
	}
	adapter.mu.Unlock()
	return nil
}

// CursorShape returns the fallback cursor shape.
func (adapter *TcellScreenAdapter) CursorShape() TcellCursorShape {
	if adapter == nil {
		return TcellCursorBlock
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	return adapter.cursorShape
}

// SetCursor records cursor state without assuming that tcell can report it
// back from a real terminal screen.
func (adapter *TcellScreenAdapter) SetCursor(column, row uint16, visible bool) error {
	if adapter == nil {
		return cellFrameError("adapter is nil")
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	columns, rows := adapter.screen.Size()
	if columns <= 0 || rows <= 0 {
		return cellFrameError("screen dimensions are invalid")
	}
	if visible && (int(column) >= columns || int(row) >= rows) {
		return cellFrameError("cursor is outside the screen")
	}
	if !visible && (int(column) >= columns || int(row) >= rows) {
		column, row = 0, 0
	}
	adapter.cursor = &TcellCursor{Column: column, Row: row, Visible: visible, Shape: adapter.cursorShape}
	return nil
}

// ShowCursor updates the underlying tcell screen and records its cursor.
func (adapter *TcellScreenAdapter) ShowCursor(column, row int) error {
	if adapter == nil {
		return cellFrameError("adapter is nil")
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	if column < 0 || row < 0 || column > int(^uint16(0)) || row > int(^uint16(0)) {
		return cellFrameError("cursor coordinate is out of range")
	}
	columns, rows := adapter.screen.Size()
	if columns <= 0 || rows <= 0 || column >= columns || row >= rows {
		return cellFrameError("cursor is outside the screen")
	}
	adapter.screen.ShowCursor(column, row)
	adapter.cursor = &TcellCursor{
		Column:  uint16(column),
		Row:     uint16(row),
		Visible: true,
		Shape:   adapter.cursorShape,
	}
	return nil
}

// HideCursor updates the underlying tcell screen and retains a hidden cursor
// marker with a safe in-frame coordinate.
func (adapter *TcellScreenAdapter) HideCursor() {
	if adapter == nil {
		return
	}
	adapter.mu.Lock()
	columns, rows := adapter.screen.Size()
	adapter.screen.HideCursor()
	column, row := uint16(0), uint16(0)
	if adapter.cursor != nil {
		column, row = adapter.cursor.Column, adapter.cursor.Row
	}
	if columns <= 0 || rows <= 0 || int(column) >= columns || int(row) >= rows {
		column, row = 0, 0
	}
	adapter.cursor = &TcellCursor{Column: column, Row: row, Shape: adapter.cursorShape}
	adapter.mu.Unlock()
}

// Capture copies the screen into a complete local snapshot without crossing
// cgo.
func (adapter *TcellScreenAdapter) Capture() (TcellFrame, error) {
	if adapter == nil {
		return TcellFrame{}, cellFrameError("adapter is nil")
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	frameID := adapter.frameID
	if frameID == 0 {
		frameID = 1
	}
	return adapter.captureLocked(frameID)
}

// Commit captures a complete frame, serializes it once, and submits that
// buffer through the narrow C ABI. The frame identity advances only after the
// native call accepts the snapshot.
func (adapter *TcellScreenAdapter) Commit() (CommitReceipt, TcellFrame, error) {
	if adapter == nil {
		return CommitReceipt{}, TcellFrame{}, cellFrameError("adapter is nil")
	}
	adapter.mu.Lock()
	defer adapter.mu.Unlock()
	if adapter.session == nil {
		return CommitReceipt{}, TcellFrame{}, ErrNoSession
	}
	previewID := adapter.frameID + 1
	if previewID == 0 {
		return CommitReceipt{}, TcellFrame{}, cellFrameError("frame identity is exhausted")
	}
	frame, err := adapter.captureLocked(previewID)
	if err != nil {
		return CommitReceipt{}, TcellFrame{}, err
	}
	receipt, err := adapter.session.submitBuilt(0, true, func(transaction uint64) ([]byte, error) {
		frame.FrameID = transaction
		return EncodeCellFrame(frame)
	})
	if err != nil {
		return CommitReceipt{}, TcellFrame{}, err
	}
	adapter.frameID = receipt.Transaction
	return receipt, frame, nil
}

// Submit is an explicit alias for Commit.
func (adapter *TcellScreenAdapter) Submit() (CommitReceipt, TcellFrame, error) {
	return adapter.Commit()
}

func (adapter *TcellScreenAdapter) captureLocked(frameID uint64) (TcellFrame, error) {
	profileHash, err := normalizeCellFrameProfileHash(adapter.unicodeProfileHash)
	if err != nil {
		return TcellFrame{}, err
	}
	columns, rows := adapter.screen.Size()
	if columns <= 0 || rows <= 0 || columns > int(^uint16(0)) || rows > int(^uint16(0)) {
		return TcellFrame{}, cellFrameError("screen dimensions are outside the C ABI range")
	}
	cellCount := uint64(columns) * uint64(rows)
	if cellCount > maxTcellFrameCells {
		return TcellFrame{}, cellFrameError("screen cell count exceeds the adapter limit")
	}
	frame := TcellFrame{
		FrameID:            frameID,
		SceneRevision:      adapter.sceneRevision,
		Columns:            uint16(columns),
		Rows:               uint16(rows),
		UnicodeProfileHash: profileHash,
		Cursor:             adapter.cursorLocked(),
		Cells:              make([]TcellFrameCell, int(cellCount)),
	}
	wide := false
	var wideStyle [3]uint64
	for row := 0; row < rows; row++ {
		for column := 0; column < columns; column++ {
			index := row*columns + column
			if wide {
				frame.Cells[index] = TcellFrameCell{
					Kind:       TcellFrameCellContinuation,
					Foreground: wideStyle[0],
					Background: wideStyle[1],
					Attributes: wideStyle[2],
				}
				wide = false
				continue
			}
			primary, combining, style, width := adapter.screen.GetContent(column, row)
			if primary == 0 && len(combining) != 0 {
				return TcellFrame{}, cellFrameError("cell has combining text without a primary rune")
			}
			text := string(append([]rune{primary}, combining...))
			if text == "" {
				text = " "
			}
			if width <= 0 {
				width = 1
			}
			if width > 2 || column+width > columns {
				return TcellFrame{}, cellFrameError("cell width exceeds the screen row")
			}
			foreground, background, attributes := style.Decompose()
			cell := TcellFrameCell{
				Kind:       TcellFrameCellHead,
				Width:      uint8(width),
				Foreground: uint64(foreground),
				Background: uint64(background),
				Attributes: uint64(attributes),
				Text:       text,
			}
			if text == " " && width == 1 {
				cell.Kind = TcellFrameCellEmpty
			}
			frame.Cells[index] = cell
			if width == 2 {
				wide = true
				wideStyle = [3]uint64{uint64(foreground), uint64(background), uint64(attributes)}
			}
		}
	}
	if err := frame.Validate(); err != nil {
		return TcellFrame{}, err
	}
	return frame, nil
}

func (adapter *TcellScreenAdapter) cursorLocked() *TcellCursor {
	if adapter.cursor != nil {
		copyCursor := *adapter.cursor
		copyCursor.Shape = adapter.cursorShape
		return &copyCursor
	}
	return nil
}
