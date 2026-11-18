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
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
    unsafe fn to_napi_value(env: sys::napi_env, val: Self) -> napi::Result<sys::napi_value> {
        let mut object = Object::new(&Env::from_raw(env))?;
        object.set("frameHash", val.frame_hash)?;
        object.set("unicodeProfile", val.unicode_profile)?;
        object.set("columns", val.columns)?;
        object.set("rows", val.rows)?;
        object.set("cursor", val.cursor)?;
        // A header-only frame has no cells; the host reads the tables through `frame_snapshot`.
        if !val.cells.is_empty() {
            object.set("spans", val.spans)?;
            object.set("emptyRuns", empty_runs(&val.cells)?)?;
        }
        // SAFETY: `env` is the live environment this trait method was called with and `object` was created in it.
        unsafe { Object::to_napi_value(env, object) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cell(kind: &str, style: &str) -> NativeFrameCell {
        NativeFrameCell {
            kind: kind.to_owned(),
            span_id: None,
            head_offset: None,
            style_id: style.to_owned(),
            selectable: false,
            selected: false,
            renderer_selected: false,
        }
    }

    fn run(start: u32, count: u32, style: &str) -> NativeFrameEmptyRun {
        NativeFrameEmptyRun { start, count, style_id: style.to_owned() }
    }

    #[test]
    fn adjacent_empty_cells_of_one_style_merge() {
        let cells = [cell("empty", "a"), cell("empty", "a"), cell("empty", "a")];
        assert_eq!(empty_runs(&cells).expect("runs"), [run(0, 3, "a")]);
    }

    #[test]
    fn a_style_change_splits_a_run() {
        let cells = [cell("empty", "a"), cell("empty", "b"), cell("empty", "b")];
        assert_eq!(empty_runs(&cells).expect("runs"), [run(0, 1, "a"), run(1, 2, "b")]);
    }

    #[test]
    fn a_non_empty_cell_gaps_a_run_even_in_the_same_style() {
        let cells = [cell("empty", "a"), cell("head", "a"), cell("empty", "a")];
        assert_eq!(empty_runs(&cells).expect("runs"), [run(0, 1, "a"), run(2, 1, "a")]);
    }

    #[test]
    fn a_frame_without_empty_cells_has_no_runs() {
        assert!(
            empty_runs(&[cell("head", "a")]).expect("runs").is_empty(),
            "a head cell carries no empty run"
        );
    }

    #[test]
    fn an_empty_cell_with_flags_or_span_metadata_is_an_error() {
        let flagged: [fn(&mut NativeFrameCell); 5] = [
            |c| c.span_id = Some("s".to_owned()),
            |c| c.head_offset = Some(0),
            |c| c.selectable = true,
            |c| c.selected = true,
            |c| c.renderer_selected = true,
        ];
        for flag in flagged {
            let mut bad = cell("empty", "a");
            flag(&mut bad);
            empty_runs(&[cell("empty", "a"), bad]).unwrap_err();
        }
    }
}
