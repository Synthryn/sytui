//! Styles resolved from one ordered set of active programs, shared by every node they come out
//! the same for.

use std::collections::HashMap;
use std::rc::Rc;

use super::{Arc, LoweredDeclaration, OwnedProgramRecord};
use crate::style_css::{Diagnostic, LoweredValue};
use sytui_engine_style_runtime::Projection;

/// Program sets held before the store starts over; a screen uses far fewer.
const MAX_PROGRAM_SETS: usize = 2_048;
/// Results held for one program set: the theme scopes and inherited variables it is used under.
const MAX_VARIANTS: usize = 8;

/// What one program set resolves to. Nothing here depends on the node.
#[derive(Debug)]
pub(super) struct ResolvedStyles {
    pub(super) diagnostics: Vec<Diagnostic>,
    pub(super) projection: Projection,
    /// The container name a `container-type` other than `normal` gives the node.
    pub(super) container: Option<String>,
    /// The winners only a flex or grid container reads, with the program each came from.
    pub(super) flex_only: Vec<(&'static str, u32)>,
    /// Whether the programs declare a `direction`.
    pub(super) directs: bool,
}

impl ResolvedStyles {
    pub(super) fn new(
        diagnostics: Vec<Diagnostic>,
        projection: Projection,
        winner: impl Fn(&str) -> Option<LoweredDeclaration>,
    ) -> Self {
        let container = match winner("container-type").map(|declaration| declaration.value) {
            None | Some(LoweredValue::Keyword("normal")) => None,
            Some(_) => Some(match winner("container-name").map(|declaration| declaration.value) {
                Some(LoweredValue::Text(name)) => name,
                _ => String::new(),
            }),
        };
        let flex_only = crate::FLEX_ONLY_PROPERTIES
            .into_iter()
            .filter_map(|key| Some((key, winner(key)?.program_id)))
            .collect();
        let directs = winner("direction").is_some();
        Self { diagnostics, projection, container, flex_only, directs }
    }
}

/// One variable the lowering looked up outside the program set, and what it found.
pub(super) type Lookup = (String, Option<String>);

#[derive(Debug)]
struct Variant {
    /// The direction the node had before its own `direction`.
    rtl: bool,
    lookups: Vec<Lookup>,
    styles: Rc<ResolvedStyles>,
}

#[derive(Debug)]
struct ProgramSet {
    /// Keeps the records alive, so an address in the key names one record for as long as the
    /// set is held. Registering a program again under its id makes a new record.
    _records: Vec<Arc<OwnedProgramRecord>>,
    variants: Vec<Variant>,
}

/// Resolved styles by program set. Lowering reads the records, the direction and the variables it
/// looks up and nothing else, so a result holds wherever every lookup it made finds the same value again.
#[derive(Debug, Default)]
pub(in super::super) struct ResolvedStyleCache {
    sets: HashMap<Vec<usize>, ProgramSet>,
}

fn key(records: &[Arc<OwnedProgramRecord>]) -> Vec<usize> {
    records.iter().map(|record| Arc::as_ptr(record).addr()).collect()
}

impl ResolvedStyleCache {
    /// The styles of `records` where `lookup` finds what they were resolved with. `start` runs
    /// before the lookups of each result that is tried.
    pub(super) fn get(
        &self,
        records: &[Arc<OwnedProgramRecord>],
        rtl: bool,
        start: impl Fn(),
        lookup: impl Fn(&str) -> Option<String>,
    ) -> Option<Rc<ResolvedStyles>> {
        self.sets
            .get(&key(records))?
            .variants
            .iter()
            .find(|variant| {
                start();
                variant.rtl == rtl
                    && variant.lookups.iter().all(|(name, found)| lookup(name) == *found)
            })
            .map(|variant| Rc::clone(&variant.styles))
    }

    pub(super) fn insert(
        &mut self,
        records: Vec<Arc<OwnedProgramRecord>>,
        rtl: bool,
        lookups: Vec<Lookup>,
        styles: Rc<ResolvedStyles>,
    ) {
        let key = key(&records);
        if self.sets.len() >= MAX_PROGRAM_SETS && !self.sets.contains_key(&key) {
            self.sets.clear();
        }
        let set = self
            .sets
            .entry(key)
            .or_insert_with(|| ProgramSet { _records: records, variants: Vec::new() });
        if set.variants.len() >= MAX_VARIANTS {
            set.variants.remove(0);
        }
        set.variants.push(Variant { rtl, lookups, styles });
    }
}
