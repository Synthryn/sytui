//! Opt-in, bounded, stale-safe publication of selected-node style inspection.
//!
//! The host selects at most one node. The worker applies that selection to the
//! candidate engine before each pending batch; after the batch publishes, the
//! engine's borrowed producer records are copied into one session record that
//! is bound to the publication witness of the same commit. Optional bytes are
//! charged against the existing completed-event byte limit *before* any
//! projection is allocated, and they yield to mandatory publication.

use sytui_engine::{
    Engine, ResolvedStyleInspection, StyleAssignmentInspection, StyleClassCapture,
    StyleMergeInspection, VariantInspectionSnapshot,
};
use sytui_protocol::{HostHandle, NodeGeneration, NodeId, SessionId};

use super::types::{AppliedCommit, SessionState, parse_binding_id};
use super::*;
use crate::{
    NativeInputTarget, NativeStyleAssignmentEntry, NativeStyleAssignmentInspection,
    NativeStyleClassInspection, NativeStyleDegradation, NativeStyleInspectionDiagnostic,
    NativeStyleInspectionQuery, NativeStyleInspectionRead, NativeStyleInspectionWitness,
    NativeStyleMergeEntry, NativeStyleMergeInspection, NativeStyleProducerIdentity,
    NativeStyleProgramSource, NativeStylePropertyInspection, NativeStyleScalarSummary,
    NativeStyleVariantInspection, NativeStyleVariantToken, NativeStyleWinner,
};

/// The publication one record is bound to.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct InspectionWitness {
    pub(crate) transaction: u64,
    pub(crate) session_generation: u64,
    pub(crate) scene_revision: u64,
    pub(crate) root_epoch: u64,
}

/// Inner producer identity; unchanged across inline-only publications.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ProducerIdentity {
    transaction: u64,
    revision: u64,
    program: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Refusal {
    LimitExceeded,
    Unavailable,
}

impl Refusal {
    const fn code(self) -> &'static str {
        match self {
            Self::LimitExceeded => "limit-exceeded",
            Self::Unavailable => "unavailable",
        }
    }
}

#[derive(Clone, Debug)]
enum Component<T> {
    Present { identity: ProducerIdentity, bytes: usize, value: T },
    Refused(Refusal),
}

impl<T> Component<T> {
    fn kept(&self, identity: ProducerIdentity) -> Option<usize> {
        match self {
            Self::Present { identity: held, bytes, .. } if *held == identity => Some(*bytes),
            _ => None,
        }
    }

    fn resident(&self) -> usize {
        match self {
            Self::Present { bytes, .. } => *bytes,
            Self::Refused(_) => 0,
        }
    }
}

#[derive(Clone, Debug)]
struct InspectionRecord {
    witness: InspectionWitness,
    class: Component<ResolvedStyleInspection>,
    assignments: Component<StyleAssignmentInspection>,
    merge: Component<StyleMergeInspection>,
    variants: Component<VariantInspectionSnapshot>,
}

impl InspectionRecord {
    fn resident(&self) -> Option<usize> {
        [
            self.class.resident(),
            self.assignments.resident(),
            self.merge.resident(),
            self.variants.resident(),
            core::mem::size_of::<Self>(),
        ]
        .into_iter()
        .try_fold(0_usize, usize::checked_add)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Selection {
    public: (u64, u64, u64),
    native: HostHandle,
}

/// Selection, published record, and eviction bookkeeping for one session.
#[derive(Debug, Default)]
pub(crate) struct InspectionState {
    selection: Option<Selection>,
    epoch: u64,
    record: Option<InspectionRecord>,
    evicted_epoch: Option<u64>,
    bytes: usize,
}

impl InspectionState {
    /// Resident bytes of the optional record, charged against the completed
    /// event limit.
    pub(crate) const fn resident_bytes(&self) -> usize {
        self.bytes
    }

    pub(crate) fn native_target(&self) -> Option<HostHandle> {
        self.selection.map(|selection| selection.native)
    }

    fn clear_record(&mut self) {
        self.record = None;
        self.bytes = 0;
    }

    /// Drop the optional record because mandatory publication needs its bytes.
    pub(crate) fn yield_to_mandatory(&mut self) {
        if self.record.is_some() {
            self.clear_record();
            self.evicted_epoch = Some(self.epoch);
        }
    }

    pub(crate) fn dispose(&mut self) {
        self.selection = None;
        self.clear_record();
        self.evicted_epoch = None;
    }

    fn select(&mut self, selection: Option<Selection>) {
        if self.selection == selection {
            return;
        }
        self.selection = selection;
        self.epoch = self.epoch.wrapping_add(1);
        self.clear_record();
        self.evicted_epoch = None;
    }
}

fn native_handle(session: u64, node: u64, generation: u64) -> BindingResult<HostHandle> {
    Ok(HostHandle::new(
        SessionId::new(session)
            .map_err(|_| BindingError::invalid_input("style inspection session is invalid"))?,
        NodeId::new(node)
            .map_err(|_| BindingError::invalid_input("style inspection node is invalid"))?,
        NodeGeneration::new(generation)
            .map_err(|_| BindingError::invalid_input("style inspection generation is invalid"))?,
    ))
}

fn parse_target(target: &NativeInputTarget) -> BindingResult<(u64, u64, u64)> {
    Ok((
        parse_binding_id(&target.session, "style inspection target session", false)?,
        parse_binding_id(&target.node, "style inspection target node", false)?,
        parse_binding_id(&target.generation, "style inspection target generation", false)?,
    ))
}

impl SessionState {
    /// Apply the optional budget policy: admit, build, and install the record
    /// for the commit that was just published.
    pub(crate) fn install_style_inspection(
        &mut self,
        candidate: &Engine,
        witness: InspectionWitness,
    ) {
        let Some(selection) = self.inspection.selection else {
            self.inspection.clear_record();
            return;
        };
        let capture =
            candidate.style_class_capture().filter(|capture| capture.handle() == selection.native);
        let Some(capture) = capture else {
            self.inspection.clear_record();
            return;
        };
        // Host frames outrank the record, so it is built in the room they leave.
        let available = self
            .maximum_completed_event_bytes
            .saturating_sub(self.completed_event_bytes)
            .saturating_sub(self.host_frame_resident_bytes());
        match self.build_inspection_record(&capture, witness, available) {
            Some(record) => {
                self.inspection.bytes = record.resident().unwrap_or(0);
                self.inspection.record = Some(record);
            }
            None => self.inspection.clear_record(),
        }
    }

    fn build_inspection_record(
        &self,
        capture: &StyleClassCapture<'_>,
        witness: InspectionWitness,
        available: usize,
    ) -> Option<InspectionRecord> {
        let previous = self.inspection.record.as_ref();
        let mut used = core::mem::size_of::<InspectionRecord>();
        let class_producer = capture.class();
        let class_id = class_producer.as_ref().map(|class| ProducerIdentity {
            transaction: class.transaction().map_or(0, |value| value.get()),
            revision: class.revision(),
            program: class.program().get(),
        });
        let merge_id = capture.merge().map(|merge| ProducerIdentity {
            transaction: merge.transaction().get(),
            revision: merge.revision(),
            program: 0,
        });

        // Components that the engine still reports unchanged stay resident and
        // are charged first; only new or changed components need admission.
        let keep_class = class_id.and_then(|id| previous?.class.kept(id));
        let keep_assignments = class_id.and_then(|id| previous?.assignments.kept(id));
        let keep_variants = class_id.and_then(|id| previous?.variants.kept(id));
        let keep_merge = merge_id.and_then(|id| previous?.merge.kept(id));
        for kept in [keep_class, keep_assignments, keep_variants, keep_merge].into_iter().flatten()
        {
            used = used.checked_add(kept)?;
        }
        if used > available {
            return None;
        }

        let class = match (class_producer, class_id) {
            (Some(producer), Some(identity)) => {
                if keep_class.is_some() {
                    previous?.class.clone()
                } else {
                    match producer.projection_plan() {
                        Ok(plan) => {
                            admit(&mut used, available, identity, Ok(plan.heap_bytes()), || {
                                producer.build_projection(plan).map_err(refusal_of)
                            })
                        }
                        Err(error) => Component::Refused(refusal_of(error)),
                    }
                }
            }
            _ => Component::Refused(Refusal::Unavailable),
        };
        let assignments = match (class_producer, class_id) {
            (Some(producer), Some(identity)) => {
                if keep_assignments.is_some() {
                    previous?.assignments.clone()
                } else {
                    admit_clone(&mut used, available, identity, producer.assignments())
                }
            }
            _ => Component::Refused(Refusal::Unavailable),
        };
        let merge = match (capture.merge(), merge_id) {
            (Some(producer), Some(identity)) => {
                if keep_merge.is_some() {
                    previous?.merge.clone()
                } else {
                    admit_clone(&mut used, available, identity, producer.inspection())
                }
            }
            _ => Component::Refused(Refusal::Unavailable),
        };
        let variants = match (class_producer, class_id) {
            (Some(producer), Some(identity)) => {
                if keep_variants.is_some() {
                    previous?.variants.clone()
                } else {
                    admit_clone(&mut used, available, identity, producer.variants())
                }
            }
            _ => Component::Refused(Refusal::Unavailable),
        };
        Some(InspectionRecord { witness, class, assignments, merge, variants })
    }
}

fn refusal_of(error: sytui_engine::StyleInspectionError) -> Refusal {
    match error.kind() {
        sytui_engine::StyleInspectionErrorKind::LimitExceeded => Refusal::LimitExceeded,
        sytui_engine::StyleInspectionErrorKind::InvalidInput => Refusal::Unavailable,
    }
}

/// Charge the planned heap before building; keep the build only if its actual
/// footprint stays within the admitted charge.
fn admit<T: Measured>(
    used: &mut usize,
    available: usize,
    identity: ProducerIdentity,
    planned: Result<usize, Refusal>,
    build: impl FnOnce() -> Result<T, Refusal>,
) -> Component<T> {
    let planned = match planned {
        Ok(planned) => planned,
        Err(refusal) => return Component::Refused(refusal),
    };
    let Some(next) = used.checked_add(planned).filter(|next| *next <= available) else {
        return Component::Refused(Refusal::LimitExceeded);
    };
    let value = match build() {
        Ok(value) => value,
        Err(refusal) => return Component::Refused(refusal),
    };
    let Some(actual) = value.heap_bytes().filter(|actual| *actual <= planned) else {
        return Component::Refused(Refusal::LimitExceeded);
    };
    *used = next - planned + actual;
    Component::Present { identity, bytes: actual, value }
}

/// Admit and clone an engine-owned bounded collection. The source's capacity
/// bounds the clone, so its footprint is the conservative charge.
fn admit_clone<T: Clone + Measured>(
    used: &mut usize,
    available: usize,
    identity: ProducerIdentity,
    source: &T,
) -> Component<T> {
    let planned = source.heap_bytes().ok_or(Refusal::LimitExceeded);
    admit(used, available, identity, planned, || Ok(source.clone()))
}

trait Measured {
    fn heap_bytes(&self) -> Option<usize>;
}

impl Measured for ResolvedStyleInspection {
    fn heap_bytes(&self) -> Option<usize> {
        self.checked_heap_bytes()
    }
}

impl Measured for StyleAssignmentInspection {
    fn heap_bytes(&self) -> Option<usize> {
        self.checked_heap_bytes()
    }
}

impl Measured for StyleMergeInspection {
    fn heap_bytes(&self) -> Option<usize> {
        self.checked_heap_bytes()
    }
}

impl Measured for VariantInspectionSnapshot {
    fn heap_bytes(&self) -> Option<usize> {
        self.checked_heap_bytes()
    }
}

/// Reasons a read is refused before any component is considered.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ReadRefusal {
    Closed,
    Unselected,
    ForeignTarget,
    StaleTarget,
    UnknownTarget,
    OutputUnproven,
    Unpublished,
    Evicted,
    StaleWitness,
}

impl ReadRefusal {
    const fn code(self) -> &'static str {
        match self {
            Self::Closed => "closed",
            Self::Unselected => "unselected",
            Self::ForeignTarget => "foreign-target",
            Self::StaleTarget => "stale-target",
            Self::UnknownTarget => "unknown-target",
            Self::OutputUnproven => "output-unproven",
            Self::Unpublished => "unpublished",
            Self::Evicted => "evicted",
            Self::StaleWitness => "stale-witness",
        }
    }
}

fn refused(target: &NativeInputTarget, refusal: ReadRefusal) -> NativeStyleInspectionRead {
    NativeStyleInspectionRead {
        status: String::from("refused"),
        refusal: Some(String::from(refusal.code())),
        witness: None,
        target: target.clone(),
        classes: None,
        classes_refusal: None,
        assignments: None,
        assignments_refusal: None,
        merge: None,
        merge_refusal: None,
        variants: None,
        variants_refusal: None,
    }
}

fn component<T, W>(
    component: &Component<T>,
    convert: impl FnOnce(ProducerIdentity, &T) -> W,
) -> (Option<W>, Option<String>) {
    match component {
        Component::Present { identity, value, .. } => (Some(convert(*identity, value)), None),
        Component::Refused(refusal) => (None, Some(String::from(refusal.code()))),
    }
}

impl SessionState {
    fn read_style_inspection(
        &self,
        query: &NativeStyleInspectionQuery,
    ) -> NativeStyleInspectionRead {
        let target = &query.target;
        let refusal = self.style_inspection_refusal(query);
        match refusal {
            Err(refusal) => refused(target, refusal),
            Ok(record) => {
                let (classes, classes_refusal) = component(&record.class, class_wire);
                let (assignments, assignments_refusal) =
                    component(&record.assignments, |_, value| assignment_wire(value));
                let (merge, merge_refusal) = component(&record.merge, |_, value| merge_wire(value));
                let (variants, variants_refusal) =
                    component(&record.variants, |_, value| variant_wire(value));
                NativeStyleInspectionRead {
                    status: String::from("available"),
                    refusal: None,
                    witness: Some(witness_wire(record.witness)),
                    target: target.clone(),
                    classes,
                    classes_refusal,
                    assignments,
                    assignments_refusal,
                    merge,
                    merge_refusal,
                    variants,
                    variants_refusal,
                }
            }
        }
    }

    fn style_inspection_refusal(
        &self,
        query: &NativeStyleInspectionQuery,
    ) -> Result<&InspectionRecord, ReadRefusal> {
        if self.disposed {
            return Err(ReadRefusal::Closed);
        }
        if self.output_desynchronized || self.worker_failure.is_some() {
            return Err(ReadRefusal::OutputUnproven);
        }
        let Some(selection) = self.inspection.selection else {
            return Err(ReadRefusal::Unselected);
        };
        let requested = parse_target(&query.target).map_err(|_| ReadRefusal::UnknownTarget)?;
        let (session, node, generation) = selection.public;
        if requested.0 != session {
            return Err(ReadRefusal::ForeignTarget);
        }
        if requested.1 == node && requested.2 != generation {
            return Err(ReadRefusal::StaleTarget);
        }
        if requested.1 != node {
            return Err(ReadRefusal::UnknownTarget);
        }
        let Some(record) = self.inspection.record.as_ref() else {
            return Err(if self.inspection.evicted_epoch == Some(self.inspection.epoch) {
                ReadRefusal::Evicted
            } else {
                ReadRefusal::Unpublished
            });
        };
        let expected = (
            parse_binding_id(&query.transaction, "style inspection transaction", false),
            parse_binding_id(
                &query.session_generation,
                "style inspection session generation",
                true,
            ),
            parse_binding_id(&query.scene_revision, "style inspection scene revision", true),
            parse_binding_id(&query.root_epoch, "style inspection root epoch", true),
        );
        let (Ok(transaction), Ok(session_generation), Ok(scene_revision), Ok(root_epoch)) =
            expected
        else {
            return Err(ReadRefusal::StaleWitness);
        };
        let asked =
            InspectionWitness { transaction, session_generation, scene_revision, root_epoch };
        let current = self.last_applied_commit.as_ref().map(applied_witness);
        if asked != record.witness || current != Some(record.witness) {
            return Err(ReadRefusal::StaleWitness);
        }
        Ok(record)
    }
}

pub(crate) fn applied_witness(applied: &AppliedCommit) -> InspectionWitness {
    InspectionWitness {
        transaction: applied.transaction,
        session_generation: applied.context.session_generation,
        scene_revision: applied.context.scene_revision,
        root_epoch: applied.context.root_epoch,
    }
}

fn witness_wire(witness: InspectionWitness) -> NativeStyleInspectionWitness {
    NativeStyleInspectionWitness {
        transaction: witness.transaction.to_string(),
        session_generation: witness.session_generation.to_string(),
        scene_revision: witness.scene_revision.to_string(),
        root_epoch: witness.root_epoch.to_string(),
    }
}

fn scalar_wire(value: sytui_engine::StyleValueInspection) -> NativeStyleScalarSummary {
    use sytui_engine::StyleValueInspection as Value;
    let scalar = match value {
        Value::Boolean(value) => Some(value.to_string()),
        Value::Integer(value) => Some(value.to_string()),
        Value::FixedPoint { raw, scale } => Some(format!("{raw}e-{scale}")),
        Value::Fraction { numerator, denominator } => Some(format!("{numerator}/{denominator}")),
        Value::Length(length) => Some(String::from(length.kind())),
        Value::Color { alpha } => Some(alpha.to_string()),
        Value::Gradient { stops } => Some(stops.to_string()),
        Value::Shadow { present } => Some(present.to_string()),
        Value::Text { bytes } | Value::Bytes { bytes } => Some(bytes.to_string()),
        Value::SemanticColor { .. } | Value::Enum | Value::Slot { .. } => None,
    };
    NativeStyleScalarSummary {
        kind: String::from(value.kind_code()),
        redacted: value.is_redacted(),
        scalar,
    }
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

fn class_wire(
    identity: ProducerIdentity,
    class: &ResolvedStyleInspection,
) -> NativeStyleClassInspection {
    NativeStyleClassInspection {
        revision: revision_text(class.revision()),
        catalog_revision: revision_text(class.catalog_revision()),
        registry_revision: revision_text(class.registry_revision()),
        producer: NativeStyleProducerIdentity {
            transaction: identity.transaction.to_string(),
            engine_revision: identity.revision.to_string(),
            program: identity.program.to_string(),
        },
        properties: class.properties().iter().map(property_wire).collect(),
        diagnostics: class
            .diagnostics()
            .iter()
            .map(|diagnostic| NativeStyleInspectionDiagnostic {
                code: String::from(diagnostic.code().as_str()),
                property: diagnostic.property().map(|property| property.get()),
            })
            .collect(),
        truncated: class.truncated(),
    }
}

fn revision_text(revision: sytui_protocol::Revision) -> String {
    format!("{}.{}", revision.major(), revision.minor())
}

fn property_wire(
    property: &sytui_engine::StylePropertyInspection,
) -> NativeStylePropertyInspection {
    let winner = property.winner();
    let degradation = property.degradation();
    NativeStylePropertyInspection {
        property: property.property().get(),
        name: property.name().to_owned(),
        family: String::from(property.family().as_str()),
        value: scalar_wire(property.value()),
        winner: NativeStyleWinner {
            layer: String::from(winner.layer().as_str()),
            order: u32::from(winner.order()),
            is_default: winner.is_default(),
            origin: winner.origin_code().map(String::from),
            fallback: winner.is_fallback(),
            token_source: winner.has_token_source(),
            declaration_index: winner.selected_declaration_index().map(count),
            program_source: winner.program_source().map(|source| NativeStyleProgramSource {
                kind: String::from(source.kind().as_str()),
                declaration_index: count(source.declaration_index()),
            }),
        },
        degradation: NativeStyleDegradation {
            category: String::from(degradation.category_code()),
            rich: String::from(degradation.rich_code()),
            cell: String::from(degradation.cell_code()),
            capability: String::from(degradation.capability_code()),
            reason_code: String::from(degradation.reason_code()),
            reason_text: String::from(degradation.reason_text()),
        },
    }
}

fn assignment_wire(set: &StyleAssignmentInspection) -> NativeStyleAssignmentInspection {
    NativeStyleAssignmentInspection {
        entries: set
            .entries()
            .iter()
            .map(|entry| NativeStyleAssignmentEntry {
                target: entry.target().to_owned(),
                cause: String::from(entry.cause().as_str()),
                known: entry.is_known(),
                value: scalar_wire(entry.value()),
                contributors: entry.contributors().map(|property| property.get()).collect(),
                contributor_count: count(entry.contributor_count()),
            })
            .collect(),
        truncated: set.truncated(),
    }
}

fn merge_wire(set: &StyleMergeInspection) -> NativeStyleMergeInspection {
    NativeStyleMergeInspection {
        entries: set
            .entries()
            .iter()
            .map(|entry| NativeStyleMergeEntry {
                name: entry.name().to_owned(),
                source: String::from(entry.source().as_str()),
                value_kind: String::from(entry.value_kind()),
            })
            .collect(),
        truncated: set.truncated(),
    }
}

fn variant_wire(set: &VariantInspectionSnapshot) -> NativeStyleVariantInspection {
    NativeStyleVariantInspection {
        tokens: set
            .variants()
            .iter()
            .map(|variant| NativeStyleVariantToken {
                ordinal: count(variant.ordinal()),
                active: variant.is_active(),
                code: String::from(variant.code()),
                reason_code: variant.reason_code().map(String::from),
                predicate_count: count(variant.predicate_count()),
            })
            .collect(),
        truncated: set.truncated(),
    }
}

impl NativeSession {
    /// Select the one node whose class producers are captured, or disable.
    ///
    /// Capture is opt-in and not retroactive: it starts at the node's next
    /// class lowering. A public target is mapped through the latest applied
    /// commit's target bindings when the session has any.
    ///
    /// # Errors
    ///
    /// Returns `InvalidInput` for malformed or unbound targets and
    /// `InvalidState` after disposal.
    pub fn select_style_inspection_handle(
        &self,
        target: Option<&NativeInputTarget>,
    ) -> BindingResult<()> {
        let parsed = target.map(parse_target).transpose()?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let selection = match parsed {
            None => None,
            Some((session, node, generation)) => {
                let bindings = state
                    .last_applied_commit
                    .as_ref()
                    .map_or(&[][..], |applied| applied.context.target_bindings.as_slice());
                let native_node = if bindings.is_empty() {
                    node
                } else {
                    bindings
                        .iter()
                        .find(|binding| {
                            binding.public_node == node && binding.generation == generation
                        })
                        .map(|binding| binding.native_node)
                        .ok_or_else(|| {
                            BindingError::invalid_input(
                                "style inspection target is not bound to a native node",
                            )
                        })?
                };
                Some(Selection {
                    public: (session, node, generation),
                    native: native_handle(session, native_node, generation)?,
                })
            }
        };
        state.inspection.select(selection);
        Ok(())
    }

    /// Read the selected node's published producer evidence.
    ///
    /// The read is a bounded, caller-owned copy; it performs no evaluation and
    /// queues no work. Stale, foreign, unselected, evicted, closed, and
    /// output-unproven requests are explicit refusals, never errors.
    ///
    /// # Errors
    ///
    /// Returns `InvalidInput` for malformed identifiers and `Internal` when
    /// the state lock is poisoned.
    pub fn read_style_inspection_handle(
        &self,
        query: &NativeStyleInspectionQuery,
    ) -> BindingResult<NativeStyleInspectionRead> {
        parse_target(&query.target)?;
        parse_binding_id(&query.transaction, "style inspection transaction", false)?;
        parse_binding_id(&query.session_generation, "style inspection session generation", true)?;
        parse_binding_id(&query.scene_revision, "style inspection scene revision", true)?;
        parse_binding_id(&query.root_epoch, "style inspection root epoch", true)?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.read_style_inspection(query))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, TransactionId,
    };

    fn handle(node: u64) -> HostHandle {
        native_handle(1, node, 1).expect("handle")
    }

    fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
    }

    fn captured_engine(source: &str) -> Engine {
        let mut engine = Engine::new();
        engine
            .apply_batch(&batch(
                1,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::CreateView { handle: handle(2), parent: handle(1) },
                ],
            ))
            .expect("scene");
        engine.select_style_class_capture(Some(handle(2))).expect("select");
        engine
            .apply_batch(&batch(
                2,
                vec![Mutation::SetStyleClasses {
                    handle: handle(2),
                    source: BoundedText::try_from_str(source, 1024).expect("source"),
                }],
            ))
            .expect("classes");
        engine
    }

    fn selected_state(maximum_completed_event_bytes: usize) -> SessionState {
        let mut state = SessionState { maximum_completed_event_bytes, ..SessionState::default() };
        state.inspection.select(Some(Selection { public: (1, 2, 1), native: handle(2) }));
        state
    }

    const WITNESS: InspectionWitness = InspectionWitness {
        transaction: 2,
        session_generation: 1,
        scene_revision: 1,
        root_epoch: 1,
    };

    /// Heap each component needs, in admission order, plus the fixed record.
    fn needs(engine: &Engine) -> [usize; 5] {
        let capture = engine.style_class_capture().expect("capture");
        let class = capture.class().expect("class");
        [
            class.projection_plan().expect("plan").heap_bytes(),
            class.assignments().checked_heap_bytes().expect("assignments"),
            capture.merge().expect("merge").inspection().checked_heap_bytes().expect("merge"),
            class.variants().checked_heap_bytes().expect("variants"),
            core::mem::size_of::<InspectionRecord>(),
        ]
    }

    fn components_bytes(record: &InspectionRecord) -> [usize; 4] {
        [
            record.class.resident(),
            record.assignments.resident(),
            record.merge.resident(),
            record.variants.resident(),
        ]
    }

    #[test]
    fn exactly_sufficient_budget_admits_everything_and_charges_the_actual_heap() {
        let engine = captured_engine("gap-2 bg-red");
        let total: usize = needs(&engine).iter().sum();
        let mut state = selected_state(total);
        state.install_style_inspection(&engine, WITNESS);
        let record = state.inspection.record.as_ref().expect("record");
        assert!(matches!(record.class, Component::Present { .. }));
        assert!(matches!(record.assignments, Component::Present { .. }));
        assert!(matches!(record.merge, Component::Present { .. }));
        assert!(matches!(record.variants, Component::Present { .. }));
        let actual = components_bytes(record).iter().sum::<usize>()
            + core::mem::size_of::<InspectionRecord>();
        assert_eq!(state.inspection.resident_bytes(), actual, "charge equals measured heap");
        assert!(actual <= total, "clones never exceed the admitted source capacity");
    }

    #[test]
    fn components_are_admitted_in_preference_order_and_denial_is_independent() {
        let engine = captured_engine("gap-2 bg-red");
        let mut probe = selected_state(usize::MAX / 2);
        probe.install_style_inspection(&engine, WITNESS);
        let resident = components_bytes(probe.inspection.record.as_ref().expect("probe"));
        let class_plan = needs(&engine)[0];
        let fixed = core::mem::size_of::<InspectionRecord>();
        let others = resident[1..].iter().sum::<usize>();
        assert!(others < class_plan, "the fixture's small components are smaller than the class");

        // One byte short of the class projection: it is refused before any
        // allocation, and the smaller components are still admitted.
        let mut state = selected_state(fixed + class_plan - 1);
        state.install_style_inspection(&engine, WITNESS);
        let record = state.inspection.record.as_ref().expect("record");
        assert!(matches!(record.class, Component::Refused(Refusal::LimitExceeded)));
        assert!(matches!(record.assignments, Component::Present { .. }));
        assert!(matches!(record.merge, Component::Present { .. }));
        assert!(matches!(record.variants, Component::Present { .. }));
        assert_eq!(state.inspection.resident_bytes(), fixed + others);

        // Exactly the class projection: the preferred component wins and the
        // rest are individually refused.
        let mut state = selected_state(fixed + class_plan);
        state.install_style_inspection(&engine, WITNESS);
        let record = state.inspection.record.as_ref().expect("record");
        assert!(matches!(record.class, Component::Present { .. }));
        assert!(matches!(record.assignments, Component::Refused(Refusal::LimitExceeded)));
        assert!(matches!(record.variants, Component::Refused(Refusal::LimitExceeded)));
        assert_eq!(state.inspection.resident_bytes(), fixed + class_plan);
    }

    #[test]
    fn mandatory_publication_evicts_the_optional_record_and_reports_it() {
        let engine = captured_engine("gap-2");
        let mut state = selected_state(usize::MAX / 2);
        state.install_style_inspection(&engine, WITNESS);
        let held = state.inspection.resident_bytes();
        assert!(held > 1_000);
        state.maximum_completed_event_bytes = held + 500;
        // 900 fits alone, but not together with the optional record.
        state.reserve_completed_event(900).expect("mandatory reservation");
        assert!(state.inspection.record.is_none());
        assert_eq!(state.inspection.resident_bytes(), 0);
        assert_eq!(state.inspection.evicted_epoch, Some(state.inspection.epoch));
        // The mandatory event itself is still bounded by the same limit.
        state.reserve_completed_event(held + 1_000).expect_err("over the limit");
    }

    #[test]
    fn unchanged_producers_are_kept_without_rebuilding() {
        let engine = captured_engine("gap-2");
        let mut state = selected_state(usize::MAX / 2);
        state.install_style_inspection(&engine, WITNESS);
        let first = state.inspection.resident_bytes();
        // A budget that only fits the fixed record still keeps resident components.
        state.maximum_completed_event_bytes = first;
        state.install_style_inspection(&engine, InspectionWitness { transaction: 3, ..WITNESS });
        let record = state.inspection.record.as_ref().expect("record");
        assert_eq!(record.witness.transaction, 3);
        assert!(matches!(record.class, Component::Present { .. }));
        assert_eq!(state.inspection.resident_bytes(), first);
    }
}
