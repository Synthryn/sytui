//! What one lowered declaration set is refused or advised about, for a node of a session and for a
//! class checked without one.
use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

use super::{ProgramEval, Projection, StyleDiagnostic, project_winners};
use crate::style_css::{Diagnostic, Reason, contract::decode_program_record, lower_programs};
use crate::{EngineError, EngineResult};

impl ProgramEval {
    /// Report the lowering refusals, documented limits and unretained values of one set.
    /// `candidate_of` names the class a program came from.
    pub fn report_findings<'c>(
        &mut self,
        handle: HostHandle,
        candidate_of: impl Fn(u32) -> &'c str,
        diagnostics: &[Diagnostic],
        projection: &Projection,
        pixel_route: bool,
    ) {
        for diagnostic in diagnostics {
            self.report_lowering(handle, candidate_of(diagnostic.program_id), diagnostic.clone());
        }
        for (program_id, key, limit) in &projection.limits {
            if !limit.reported_on(pixel_route) {
                continue;
            }
            let candidate = candidate_of(*program_id);
            // `leading-*` is the line-height limit; the line height a `text-*` size sets with its
            // font size is not the user's to remove.
            if *key == "line-height"
                && !candidate.rsplit(':').next().is_some_and(|name| name.starts_with("leading-"))
            {
                continue;
            }
            self.report_limit(handle, candidate, *program_id, key, limit);
        }
        for (program_id, key, value) in &projection.unretained {
            self.report_unretained(
                handle,
                candidate_of(*program_id),
                *program_id,
                key,
                value.clone(),
            );
        }
    }
}

/// The declaration checks of program packets with their conditions ignored.
///
/// A class is judged without a session or a node in the state it styles. Advice that only holds on
/// the cell route is left out, and so is anything that depends on a variable: the theme and the
/// node's other classes decide its value.
///
/// # Errors
/// A malformed packet.
pub fn validate_programs<'p>(
    packets: impl IntoIterator<Item = &'p [u8]>,
) -> EngineResult<Vec<StyleDiagnostic>> {
    let handle = HostHandle::new(
        SessionId::new(1).map_err(|_| EngineError::invalid_state("session id"))?,
        NodeId::new(1).map_err(|_| EngineError::invalid_state("node id"))?,
        NodeGeneration::new(1).map_err(|_| EngineError::invalid_state("node generation"))?,
    );
    let mut eval = ProgramEval::default();
    for packet in packets {
        let record = decode_program_record(packet)
            .map_err(|error| EngineError::invalid_input(error.code()))?;
        let mut set = lower_programs(&[&record], None, false);
        set.diagnostics.retain(|diagnostic| {
            matches!(diagnostic.reason, Reason::UnsupportedProperty | Reason::RouteLimited)
                || !diagnostic.value.contains("var(")
        });
        let mut projection = project_winners(set.declarations.iter());
        if record.declarations.iter().any(|declaration| declaration.value.contains("var(")) {
            projection.unretained.clear();
        }
        eval.report_findings(handle, |_| record.candidate, &set.diagnostics, &projection, true);
    }
    Ok(eval.diagnostics)
}
