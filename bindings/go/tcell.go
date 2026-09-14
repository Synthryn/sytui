package sytui

import (
	"encoding/binary"
	"errors"
	"fmt"
	"sync"
	"unicode"
	"unicode/utf8"

	"github.com/gdamore/tcell/v2"
)

const (
	// MaxCellFrameBytes is the maximum coarse frame buffer accepted by the C ABI.
	MaxCellFrameBytes         uint64 = NativeWireMaxBatchBytes
	maxTcellFrameCells               = 1_000_000
	maxTcellFrameTextBytes           = NativeWireMaxTextBytes
	cellFrameHeaderBytes             = 104
	cellFrameCellHeaderBytes         = 30
	cellFrameProfileHashBytes        = 64
	cellFrameRevisionMajor           = 0
	cellFrameRevisionMinor           = 2
)

const (
	// DefaultUnicodeProfileHash identifies the pinned narrow Unicode 17 profile.
	DefaultUnicodeProfileHash = "cd006bbe3a24d5834634e93e0dd679d8f04f050371d7aa8f07e553642d8a9a47"
	// CJKWideUnicodeProfileHash identifies the pinned CJK-wide Unicode 17 profile.
	CJKWideUnicodeProfileHash = "32bc84e3c54a0541a03eb05769af803f4c2dd17a037fb062341da903aed4793f"
)

// SyTUI modifier bits, shared by key and pointer events.
const (
	ModifierShift   uint16 = 1 << 0
	ModifierAlt     uint16 = 1 << 1
	ModifierControl uint16 = 1 << 2
	ModifierCtrl           = ModifierControl
	ModifierMeta    uint16 = 1 << 3
	ModifierSuper   uint16 = 1 << 4
	ModifierHyper   uint16 = 1 << 5
)

var (
	// ErrInvalidCellFrame identifies a malformed or unrepresentable snapshot.
	ErrInvalidCellFrame = errors.New("sytui: invalid cell frame")
	// ErrUnsupportedTcellEvent identifies an event outside the semantic input
	// mapping supported by this adapter.
	ErrUnsupportedTcellEvent = errors.New("sytui: unsupported tcell event")
)

// TcellFrameCellKind identifies one complete cell-frame record.
type TcellFrameCellKind uint8

const (
	// TcellFrameCellEmpty is an unowned cell. Text is normally a space.
	TcellFrameCellEmpty TcellFrameCellKind = iota
	// TcellFrameCellHead is the first cell of a display grapheme.
	TcellFrameCellHead
	// TcellFrameCellContinuation is the second cell of a wide grapheme.
	TcellFrameCellContinuation
)

// TcellFrameCell is one row-major tcell cell in a complete snapshot. Style
// values are the tcell numeric values; SyTUI does not reinterpret them as
// native style semantics for an external panel.
type TcellFrameCell struct {
	Kind       TcellFrameCellKind
	Width      uint8
	Foreground uint64
	Background uint64
	Attributes uint64
	Text       string
}

// TcellCursorShape is the CellFrame-compatible cursor shape.
type TcellCursorShape string

const (
	// TcellCursorBar is a vertical-bar cursor.
	TcellCursorBar TcellCursorShape = "bar"
	// TcellCursorBlock is a full-cell cursor.
	TcellCursorBlock TcellCursorShape = "block"
	// TcellCursorUnderline is an underline cursor.
	TcellCursorUnderline TcellCursorShape = "underline"
)

// TcellCursor is the cursor state captured with a frame.
type TcellCursor struct {
	Column  uint16
	Row     uint16
	Visible bool
	Shape   TcellCursorShape
}

// TcellFrame is one complete external cell-panel snapshot. It contains no
// widget, layout, focus, or native semantic state.
type TcellFrame struct {
	FrameID       uint64
	SceneRevision uint64
	Columns       uint16
	Rows          uint16
	// UnicodeProfileHash declares the pinned Rust width profile used by cells.
	// Empty selects DefaultUnicodeProfileHash for compatibility with callers
	// that construct frames directly.
	UnicodeProfileHash string
	Cursor             *TcellCursor
	Cells              []TcellFrameCell
}

// CellFrame is the generic spelling for the tcell-compatible wire snapshot.
type CellFrame = TcellFrame

// CellFrameCell is the generic spelling for a tcell-compatible cell record.
type CellFrameCell = TcellFrameCell

// CellFrameCursor is the generic spelling for a tcell-compatible cursor.
type CellFrameCursor = TcellCursor

// Validate checks dimensions, complete row-major coverage, wide-cell
// continuations, cursor bounds, and bounded UTF-8 text.
func (frame TcellFrame) Validate() error {
	if frame.FrameID == 0 {
		return cellFrameError("frame ID must be positive")
	}
	if _, err := normalizeCellFrameProfileHash(frame.UnicodeProfileHash); err != nil {
		return err
	}
	columns, rows := int(frame.Columns), int(frame.Rows)
	if columns == 0 || rows == 0 {
		return cellFrameError("dimensions must be positive")
	}
	cellCount64 := uint64(frame.Columns) * uint64(frame.Rows)
	if cellCount64 > maxTcellFrameCells {
		return cellFrameError("cell count exceeds the adapter limit")
	}
	cellCount := int(cellCount64)
	if len(frame.Cells) != cellCount {
		return cellFrameError("cell count does not match dimensions")
	}
	if frame.Cursor != nil {
		if frame.Cursor.Shape != TcellCursorBar && frame.Cursor.Shape != TcellCursorBlock && frame.Cursor.Shape != TcellCursorUnderline {
			return cellFrameError("cursor shape is unsupported")
		}
		if int(frame.Cursor.Column) >= columns || int(frame.Cursor.Row) >= rows {
			return cellFrameError("cursor is outside the frame")
		}
	}

	var textBytes uint64
	wide := false
	for index, cell := range frame.Cells {
		column := index % columns
		if column == 0 {
			wide = false
		}
		if err := validateTcellText(cell.Text); err != nil {
			return err
		}
		textBytes += uint64(len(cell.Text))
		if textBytes > maxTcellFrameTextBytes {
			return cellFrameError("text exceeds the adapter limit")
		}
		switch cell.Kind {
		case TcellFrameCellEmpty:
			if wide || cell.Width != 1 || (cell.Text != "" && cell.Text != " ") {
				return cellFrameError("empty cell is malformed")
			}
		case TcellFrameCellHead:
			if wide || cell.Text == "" || (cell.Width != 1 && cell.Width != 2) {
				return cellFrameError("head cell is malformed")
			}
			if cell.Width == 2 {
				if column+1 >= columns {
					return cellFrameError("wide cell exceeds the frame row")
				}
				wide = true
			}
		case TcellFrameCellContinuation:
			if !wide || cell.Width != 0 || cell.Text != "" {
				return cellFrameError("continuation cell is malformed")
			}
			wide = false
		default:
			return cellFrameError("cell kind is unsupported")
		}
	}
	if wide {
		return cellFrameError("wide cell has no continuation")
	}
	return nil
}

// Cell returns one row-major cell and reports whether the coordinate is in
// bounds.
func (frame TcellFrame) Cell(row, column uint16) (TcellFrameCell, bool) {
	if row >= frame.Rows || column >= frame.Columns {
		return TcellFrameCell{}, false
	}
	index := int(row)*int(frame.Columns) + int(column)
	if index < 0 || index >= len(frame.Cells) {
		return TcellFrameCell{}, false
	}
	return frame.Cells[index], true
}

func cellFrameError(message string) error {
	return fmt.Errorf("%w: %s", ErrInvalidCellFrame, message)
}

func validateTcellText(value string) error {
	if len(value) > maxTcellFrameTextBytes {
		return cellFrameError("cell text exceeds the adapter limit")
	}
	if !utf8.ValidString(value) {
		return cellFrameError("cell text is not valid UTF-8")
	}
	for _, character := range value {
		if unicode.IsControl(character) {
			return cellFrameError("cell text contains a control character")
		}
	}
	return nil
}

func normalizeCellFrameProfileHash(value string) (string, error) {
	if value == "" {
		return DefaultUnicodeProfileHash, nil
	}
	if value != DefaultUnicodeProfileHash && value != CJKWideUnicodeProfileHash {
		return "", cellFrameError("Unicode profile hash is unsupported")
	}
	return value, nil
}

// EncodeCellFrame serializes one complete snapshot into the bounded SYTC
// buffer consumed by Session.SubmitCellFrame.
func EncodeCellFrame(frame TcellFrame) ([]byte, error) {
	if frame.FrameID == 0 {
		return nil, cellFrameError("frame ID must be positive")
	}
	if err := frame.Validate(); err != nil {
		return nil, err
	}
	profileHash, err := normalizeCellFrameProfileHash(frame.UnicodeProfileHash)
	if err != nil {
		return nil, err
	}
	var textBytes uint64
	for _, cell := range frame.Cells {
		textBytes += uint64(len(cell.Text))
	}
	if uint64(cellFrameHeaderBytes)+uint64(len(frame.Cells))*cellFrameCellHeaderBytes+textBytes > MaxCellFrameBytes {
		return nil, cellFrameError("encoded frame exceeds the C ABI limit")
	}
	capacity := uint64(cellFrameHeaderBytes) + uint64(len(frame.Cells))*cellFrameCellHeaderBytes + textBytes
	if capacity > uint64(^uint(0)>>1) {
		return nil, cellFrameError("encoded frame exceeds the host allocation limit")
	}
	bytes := make([]byte, 0, int(capacity))
	bytes = append(bytes, 'S', 'Y', 'T', 'C')
	bytes = appendU16(bytes, cellFrameRevisionMajor)
	bytes = appendU16(bytes, cellFrameRevisionMinor)
	bytes = appendU64(bytes, frame.FrameID)
	bytes = appendU64(bytes, frame.SceneRevision)
	bytes = appendU16(bytes, frame.Columns)
	bytes = appendU16(bytes, frame.Rows)
	if frame.Cursor == nil {
		bytes = append(bytes, 0)
		bytes = appendU16(bytes, 0)
		bytes = appendU16(bytes, 0)
		bytes = append(bytes, 0, 1, 0)
	} else {
		bytes = append(bytes, 1)
		bytes = appendU16(bytes, frame.Cursor.Column)
		bytes = appendU16(bytes, frame.Cursor.Row)
		bytes = append(bytes, boolByte(frame.Cursor.Visible), cursorShapeTag(frame.Cursor.Shape), 0)
	}
	bytes = append(bytes, profileHash...)
	bytes = appendU32(bytes, uint32(len(frame.Cells)))
	for _, cell := range frame.Cells {
		bytes = append(bytes, byte(cell.Kind), cell.Width)
		bytes = appendU64(bytes, cell.Foreground)
		bytes = appendU64(bytes, cell.Background)
		bytes = appendU64(bytes, cell.Attributes)
		bytes = appendU32(bytes, uint32(len(cell.Text)))
		bytes = append(bytes, cell.Text...)
	}
	return bytes, nil
}

// EncodeTcellFrame is an explicit tcell-named alias for EncodeCellFrame.
func EncodeTcellFrame(frame TcellFrame) ([]byte, error) { return EncodeCellFrame(frame) }

// DecodeCellFrame validates and decodes a complete SYTC snapshot.
func DecodeCellFrame(bytes []byte) (TcellFrame, error) {
	if uint64(len(bytes)) > MaxCellFrameBytes {
		return TcellFrame{}, cellFrameError("encoded frame exceeds the C ABI limit")
	}
	reader := cellFrameReader{bytes: bytes}
	magic, err := reader.take(4)
	if err != nil || string(magic) != "SYTC" {
		return TcellFrame{}, cellFrameError("frame magic is not SYTC")
	}
	major, err := reader.u16()
	if err != nil {
		return TcellFrame{}, err
	}
	minor, err := reader.u16()
	if err != nil || major != cellFrameRevisionMajor || minor != cellFrameRevisionMinor {
		return TcellFrame{}, cellFrameError("frame revision is unsupported")
	}
	frame := TcellFrame{}
	if frame.FrameID, err = reader.u64(); err != nil {
		return TcellFrame{}, err
	}
	if frame.SceneRevision, err = reader.u64(); err != nil {
		return TcellFrame{}, err
	}
	if frame.Columns, err = reader.u16(); err != nil {
		return TcellFrame{}, err
	}
	if frame.Rows, err = reader.u16(); err != nil {
		return TcellFrame{}, err
	}
	cursorPresent, err := reader.u8()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorColumn, err := reader.u16()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorRow, err := reader.u16()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorVisible, err := reader.u8()
	if err != nil {
		return TcellFrame{}, err
	}
	cursorShape, err := reader.u8()
	if err != nil {
		return TcellFrame{}, err
	}
	reserved, err := reader.u8()
	if err != nil || reserved != 0 || cursorPresent > 1 || cursorVisible > 1 || cursorShape > 2 {
		return TcellFrame{}, cellFrameError("cursor header is malformed")
	}
	if cursorPresent == 1 {
		frame.Cursor = &TcellCursor{
			Column:  cursorColumn,
			Row:     cursorRow,
			Visible: cursorVisible != 0,
			Shape:   cursorShapeValue(cursorShape),
		}
	}
	profileHash, err := reader.take(cellFrameProfileHashBytes)
	if err != nil {
		return TcellFrame{}, err
	}
	frame.UnicodeProfileHash = string(profileHash)
	cellCount, err := reader.u32()
	if err != nil {
		return TcellFrame{}, err
	}
	if cellCount > maxTcellFrameCells {
		return TcellFrame{}, cellFrameError("cell count exceeds the adapter limit")
	}
	if frame.Columns == 0 || frame.Rows == 0 || uint32(frame.Columns)*uint32(frame.Rows) != cellCount {
		return TcellFrame{}, cellFrameError("cell count does not match dimensions")
	}
	minimumCellBytes := uint64(cellCount) * cellFrameCellHeaderBytes
	if uint64(reader.remaining()) < minimumCellBytes {
		return TcellFrame{}, cellFrameError("frame does not contain all cell records")
	}
	frame.Cells = make([]TcellFrameCell, int(cellCount))
	for index := range frame.Cells {
		kind, kindErr := reader.u8()
		if kindErr != nil {
			return TcellFrame{}, kindErr
		}
		width, widthErr := reader.u8()
		if widthErr != nil {
			return TcellFrame{}, widthErr
		}
		cell := TcellFrameCell{Kind: TcellFrameCellKind(kind), Width: width}
		if cell.Foreground, err = reader.u64(); err != nil {
			return TcellFrame{}, err
		}
		if cell.Background, err = reader.u64(); err != nil {
			return TcellFrame{}, err
		}
		if cell.Attributes, err = reader.u64(); err != nil {
			return TcellFrame{}, err
		}
		textLength, textErr := reader.u32()
		if textErr != nil {
			return TcellFrame{}, textErr
		}
		text, textErr := reader.take(int(textLength))
		if textErr != nil {
			return TcellFrame{}, textErr
		}
		cell.Text = string(text)
		frame.Cells[index] = cell
	}
	if reader.remaining() != 0 {
		return TcellFrame{}, cellFrameError("frame has trailing bytes")
	}
	if err := frame.Validate(); err != nil {
		return TcellFrame{}, err
	}
	return frame, nil
}

// DecodeTcellFrame is an explicit tcell-named alias for DecodeCellFrame.
func DecodeTcellFrame(bytes []byte) (TcellFrame, error) { return DecodeCellFrame(bytes) }

type cellFrameReader struct {
	bytes  []byte
	offset int
}

func (reader *cellFrameReader) take(length int) ([]byte, error) {
	if length < 0 || reader.offset > len(reader.bytes)-length {
		return nil, cellFrameError("frame is truncated")
	}
	value := reader.bytes[reader.offset : reader.offset+length]
	reader.offset += length
	return value, nil
}

func (reader *cellFrameReader) u8() (byte, error) {
	value, err := reader.take(1)
	if err != nil {
		return 0, err
	}
	return value[0], nil
}

func (reader *cellFrameReader) u16() (uint16, error) {
	value, err := reader.take(2)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint16(value), nil
}

func (reader *cellFrameReader) u32() (uint32, error) {
	value, err := reader.take(4)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint32(value), nil
}

func (reader *cellFrameReader) u64() (uint64, error) {
	value, err := reader.take(8)
	if err != nil {
		return 0, err
	}
	return binary.LittleEndian.Uint64(value), nil
}

func (reader *cellFrameReader) remaining() int { return len(reader.bytes) - reader.offset }

func appendU16(bytes []byte, value uint16) []byte {
	var encoded [2]byte
	binary.LittleEndian.PutUint16(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func appendU32(bytes []byte, value uint32) []byte {
	var encoded [4]byte
	binary.LittleEndian.PutUint32(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func appendU64(bytes []byte, value uint64) []byte {
	var encoded [8]byte
	binary.LittleEndian.PutUint64(encoded[:], value)
	return append(bytes, encoded[:]...)
}

func boolByte(value bool) byte {
	if value {
		return 1
	}
	return 0
}

func cursorShapeTag(shape TcellCursorShape) byte {
	switch shape {
	case TcellCursorBar:
		return 0
	case TcellCursorUnderline:
		return 2
	default:
		return 1
	}
}

func cursorShapeValue(tag byte) TcellCursorShape {
	switch tag {
	case 0:
		return TcellCursorBar
	case 2:
		return TcellCursorUnderline
	default:
		return TcellCursorBlock
	}
}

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
