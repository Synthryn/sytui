//! The class-lowering components of a record: the winner projection, the assignments and the
//! token variants, all published under the class producer's identity.

use sytui_engine::{
    ResolvedStyleInspection, StyleAssignmentInspection, StyleClassCapture, StyleClassProducer,
    VariantInspectionSnapshot,
};

use super::{Component, InspectionRecord, ProducerIdentity, Refusal, admit, admit_clone};

/// The captured class producer and the record its unchanged components stay resident in.
pub(super) struct ClassEvidence<'a> {
    producer: Option<(StyleClassProducer<'a>, ProducerIdentity)>,
    previous: Option<&'a InspectionRecord>,
}

impl<'a> ClassEvidence<'a> {
    pub(super) fn of(
        capture: &StyleClassCapture<'a>,
        previous: Option<&'a InspectionRecord>,
    ) -> Self {
        let producer = capture.class().map(|class| {
            let identity = ProducerIdentity {
                transaction: class.transaction().map_or(0, sytui_protocol::TransactionId::get),
                revision: class.revision(),
                program: class.program().get(),
            };
            (class, identity)
        });
        Self { producer, previous }
    }

    /// Bytes of the projection, assignments and variants that stay resident unchanged.
    pub(super) fn kept(&self) -> [Option<usize>; 3] {
        let held = self.producer.as_ref().zip(self.previous);
        [
            held.and_then(|((_, id), previous)| previous.class.kept(*id)),
            held.and_then(|((_, id), previous)| previous.assignments.kept(*id)),
            held.and_then(|((_, id), previous)| previous.variants.kept(*id)),
        ]
    }

    /// The component of this producer the previous record already holds.
    fn resident_in<T: Clone + 'a>(
        &self,
        component: impl FnOnce(&'a InspectionRecord) -> &'a Component<T>,
    ) -> Option<Component<T>> {
        let (_, identity) = self.producer.as_ref()?;
        let held = component(self.previous?);
        held.kept(*identity).map(|_| held.clone())
    }

    pub(super) fn projection(
        &self,
        used: &mut usize,
        available: usize,
    ) -> Component<ResolvedStyleInspection> {
        if let Some(held) = self.resident_in(|record| &record.class) {
            return held;
        }
        let Some((producer, identity)) = &self.producer else {
            return Component::Refused(Refusal::Unavailable);
        };
        match producer.projection_plan() {
            Ok(plan) => admit(used, available, *identity, Ok(plan.heap_bytes()), || {
                producer.build_projection(plan).map_err(|error| refusal_of(&error))
            }),
            Err(error) => Component::Refused(refusal_of(&error)),
        }
    }

    pub(super) fn assignments(
        &self,
        used: &mut usize,
        available: usize,
    ) -> Component<StyleAssignmentInspection> {
        if let Some(held) = self.resident_in(|record| &record.assignments) {
            return held;
        }
        match &self.producer {
            Some((producer, identity)) => {
                admit_clone(used, available, *identity, producer.assignments())
            }
            None => Component::Refused(Refusal::Unavailable),
        }
    }

    pub(super) fn variants(
        &self,
        used: &mut usize,
        available: usize,
    ) -> Component<VariantInspectionSnapshot> {
        if let Some(held) = self.resident_in(|record| &record.variants) {
            return held;
        }
        match &self.producer {
            Some((producer, identity)) => {
                admit_clone(used, available, *identity, producer.variants())
            }
            None => Component::Refused(Refusal::Unavailable),
        }
    }
}

fn refusal_of(error: &sytui_engine::StyleInspectionError) -> Refusal {
    match error.kind() {
        sytui_engine::StyleInspectionErrorKind::LimitExceeded => Refusal::LimitExceeded,
        sytui_engine::StyleInspectionErrorKind::InvalidInput | _ => Refusal::Unavailable,
    }
}
