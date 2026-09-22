package sytui

import "errors"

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
