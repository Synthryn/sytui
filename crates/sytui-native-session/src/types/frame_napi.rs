//! Node-API projection of [`NativeFrameSnapshot`].
//!
//! Every cell is derived from the span table except an empty cell, which only carries a style. The
//! projection therefore sends the spans and the empty cells as style runs instead of one object per
//! cell, and the host rebuilds the complete cell table.

use napi::bindgen_prelude::{Object, ToNapiValue};
use napi::{Env, sys};
use napi_derive::napi;

use super::{NativeFrameCell, NativeFrameSnapshot};

/// A maximal run of consecutive empty cells, in row-major cell order, sharing one style.
#[derive(Debug, Clone, PartialEq, Eq)]
#[napi(object)]
pub(super) struct NativeFrameEmptyRun {
    pub start: u32,
    pub count: u32,
    pub style_id: String,
}

/// Group the empty cells of `cells` into style runs.
///
/// A flagged empty cell cannot be rebuilt from a run, so it is an error.
pub(crate) fn empty_runs(cells: &[NativeFrameCell]) -> napi::Result<Vec<NativeFrameEmptyRun>> {
    let mut runs: Vec<NativeFrameEmptyRun> = Vec::new();
    for (index, cell) in cells.iter().enumerate() {
        if cell.kind != "empty" {
            continue;
        }
        if cell.span_id.is_some()
            || cell.head_offset.is_some()
            || cell.selectable
            || cell.selected
            || cell.renderer_selected
        {
            return Err(napi::Error::from_reason(
                "native frame empty cell carries span or selection metadata",
            ));
        }
        let index = u32::try_from(index)
            .map_err(|_| napi::Error::from_reason("native frame cell index exceeds u32"))?;
        match runs.last_mut() {
            Some(run) if run.start + run.count == index && run.style_id == cell.style_id => {
                run.count += 1;
            }
            _ => runs.push(NativeFrameEmptyRun {
                start: index,
                count: 1,
                style_id: cell.style_id.clone(),
            }),
        }
    }
    Ok(runs)
}

#[expect(unsafe_code, reason = "`ToNapiValue` is an unsafe Node-API trait.")]
impl ToNapiValue for NativeFrameSnapshot {
    unsafe fn to_napi_value(env: sys::napi_env, value: Self) -> napi::Result<sys::napi_value> {
        let empty_runs = empty_runs(&value.cells)?;
        let mut object = Object::new(&Env::from_raw(env))?;
        object.set("frameHash", value.frame_hash)?;
        object.set("unicodeProfile", value.unicode_profile)?;
        object.set("columns", value.columns)?;
        object.set("rows", value.rows)?;
        object.set("spans", value.spans)?;
        object.set("emptyRuns", empty_runs)?;
        object.set("cursor", value.cursor)?;
        // SAFETY: `env` is the live environment this trait method was called with and `object` was created in it.
        unsafe { Object::to_napi_value(env, object) }
    }
}
