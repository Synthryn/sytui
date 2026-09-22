//! A bounded, transport-free cell model for nested child terminal output.
//!
//! [`ChildVtParser`](crate::ChildVtParser) turns child bytes into typed
//! operations. This module applies those operations to two in-memory cell
//! grids and never owns a terminal writer or emits a parent-terminal control.

const _: () = assert!(unicode_segmentation::UNICODE_VERSION.0 == 17);
const _: () = assert!(unicode_segmentation::UNICODE_VERSION.1 == 0);
const _: () = assert!(unicode_segmentation::UNICODE_VERSION.2 == 0);
const _: () = assert!(unicode_width::UNICODE_VERSION.0 == 17);
const _: () = assert!(unicode_width::UNICODE_VERSION.1 == 0);
const _: () = assert!(unicode_width::UNICODE_VERSION.2 == 0);

mod model;
mod parsing;
mod projection;
mod state;
#[cfg(test)]
mod tests;
mod validation;

pub use model::{
    ChildVtCell, ChildVtCellFrame, ChildVtCellModel, ChildVtCellModelLimits, ChildVtCellRole,
    ChildVtCursorPosition, ChildVtCursorState, ChildVtFrame, ChildVtGrid, ChildVtModel,
    ChildVtModelError, ChildVtModelLimits, ChildVtScreen, ChildVtScreenKind, ChildVtStyleId,
    DEFAULT_CHILD_VT_COLUMNS, DEFAULT_CHILD_VT_MAX_BYTES, DEFAULT_CHILD_VT_MAX_CELLS,
    DEFAULT_CHILD_VT_MAX_SCROLLBACK, DEFAULT_CHILD_VT_MAX_STYLES, DEFAULT_CHILD_VT_ROWS,
    MAX_CHILD_VT_BYTES, MAX_CHILD_VT_CELLS, MAX_CHILD_VT_COLUMNS, MAX_CHILD_VT_MODES,
    MAX_CHILD_VT_OPERATIONS, MAX_CHILD_VT_ROWS, MAX_CHILD_VT_SCROLLBACK, MAX_CHILD_VT_STYLE_PARAMS,
    MAX_CHILD_VT_STYLES, MAX_CHILD_VT_TEXT_BYTES,
};
