use super::*;
use crate::{
    GeometryProbe, InputReplyKind, KittyGraphicsProbe, ProbeMatcher, ProbeRequest,
    SynchronizedOutputProbe,
};

#[derive(Default)]
struct RecordingSink {
    starts: Vec<ProbeStart>,
    events: Vec<ProbeEvent>,
    generations: Vec<ProbeGeneration>,
    resizes: Vec<TerminalSize>,
}

impl ProbeEventSink for RecordingSink {
    fn probe_started(&mut self, start: &ProbeStart) {
        self.starts.push(start.clone());
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        self.events.push(event.clone());
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        self.generations.push(generation.clone());
    }

    fn probe_resized(&mut self, size: TerminalSize) {
        self.resizes.push(size);
    }
}

fn submission(name: &str, command: &str, query: &[u8]) -> ProbeSubmission {
    let matcher = ProbeMatcher::new(InputReplyKind::Csi, command).unwrap_or_else(|_| {
        ProbeMatcher::new(InputReplyKind::Csi, "fallback").unwrap_or_else(|_| unreachable!())
    });
    let spec = ProbeSpec::new(
        name,
        ProbeRequest {
            query_bytes: query.len(),
            deadline_ms: 10,
            max_retries: 0,
            image_query_bytes: 0,
        },
        matcher,
    )
    .unwrap_or_else(|_| unreachable!());
    ProbeSubmission::new(spec, query)
}

fn reply(command: &str, payload: &str) -> TerminalInputEvent {
    TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: command.to_owned(),
            payload: payload.to_owned(),
        },
    }
}

#[test]
fn one_dispatcher_fans_out_global_capacity_and_out_of_order_replies() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut first = RecordingSink::default();
    let mut second = RecordingSink::default();
    let starts = {
        let mut sinks: [&mut dyn ProbeEventSink; 2] = [&mut first, &mut second];
        dispatcher
            .start_many(
                [submission("first", "c", b"first"), submission("second", "n", b"second")],
                0,
                &mut sinks,
            )
            .expect("starts")
    };
    assert_eq!(starts.len(), 2);
    assert_eq!(dispatcher.outstanding(), 2);
    assert_eq!(first.starts.len(), 2);
    assert_eq!(second.starts.len(), 2);
    let mut no_sinks: [&mut dyn ProbeEventSink; 0] = [];
    assert!(matches!(
        dispatcher.start(submission("third", "R", b"third"), 0, &mut no_sinks),
        Err(ProbeCoordinationError::Limits(ProbeLimitError::Outstanding))
    ));

    let events = {
        let mut sinks: [&mut dyn ProbeEventSink; 2] = [&mut first, &mut second];
        dispatcher
            .poll([reply("n", "second"), reply("c", "first")], 1, &mut sinks)
            .expect("replies")
    };
    assert!(matches!(
        events.as_slice(),
        [ProbeEvent::Completed { name: first_name, .. }, ProbeEvent::Completed { name: second_name, .. }]
            if first_name == "second" && second_name == "first"
    ));
    assert_eq!(dispatcher.outstanding(), 0);
    assert_eq!(first.events.len(), 2);
    assert_eq!(second.events.len(), 2);
}

#[test]
fn reconnect_is_fanned_once_and_allows_same_matchers_in_new_generation() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut sink = RecordingSink::default();
    let old = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
        dispatcher.start(submission("old", "c", b"old"), 0, &mut sinks).expect("old start")
    };
    let generation = ProbeGeneration::new(1, "route-2").expect("generation");
    let cancelled = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
        dispatcher.reconnect(generation.clone(), 1, &mut sinks).expect("reconnect")
    };
    assert!(matches!(
        cancelled.as_slice(),
        [ProbeEvent::Cancelled { token, .. }] if *token == old.token
    ));
    assert_eq!(sink.generations, vec![generation.clone()]);
    assert_eq!(sink.events.len(), 1);

    let late = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
        dispatcher
            .poll(
                [TerminalInputEvent {
                    session_generation: 0,
                    route_generation: String::from("0"),
                    event: InputEvent::Reply {
                        kind: InputReplyKind::Csi,
                        command: String::from("c"),
                        payload: String::from("old"),
                    },
                }],
                2,
                &mut sinks,
            )
            .expect("late")
    };
    assert!(matches!(late.as_slice(), [ProbeEvent::Late { token, .. }] if *token == old.token));

    let current = {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
        dispatcher.start(submission("current", "c", b"new"), 2, &mut sinks).expect("current start")
    };
    assert_eq!(current.generation, generation);
}

#[test]
fn one_dispatcher_owns_geometry_sync_and_kitty_capacity_and_generation() {
    let limits = ProbeLimits { max_outstanding_probes: 4, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut geometry = GeometryProbe::new(TerminalSize::new(80, 24), limits).expect("geometry");
    let mut synchronized = SynchronizedOutputProbe::default();
    let mut kitty = KittyGraphicsProbe::default();
    let kitty_request = kitty.start(dispatcher.generation().clone()).expect("kitty request");
    let geometry_submissions = geometry.submissions().expect("geometry submissions");

    {
        let mut sinks: [&mut dyn ProbeEventSink; 3] =
            [&mut geometry, &mut synchronized, &mut kitty];
        let geometry_starts =
            dispatcher.start_many(geometry_submissions, 0, &mut sinks).expect("geometry starts");
        assert_eq!(geometry_starts.len(), 2);
        dispatcher
            .start(
                ProbeSubmission::new(
                    SynchronizedOutputProbe::specification().expect("sync spec"),
                    SynchronizedOutputProbe::query(),
                ),
                0,
                &mut sinks,
            )
            .expect("sync start");
        dispatcher
            .start(ProbeSubmission::new(kitty_request.spec, kitty_request.query), 0, &mut sinks)
            .expect("kitty start")
    };

    assert_eq!(dispatcher.outstanding(), 4);
    assert!(synchronized.is_active());
    assert!(matches!(
        dispatcher.start(submission("overflow", "R", b"overflow"), 0, &mut [],),
        Err(ProbeCoordinationError::Limits(ProbeLimitError::Outstanding))
    ));

    let next = ProbeGeneration::new(1, "route-2").expect("generation");
    {
        let mut sinks: [&mut dyn ProbeEventSink; 3] =
            [&mut geometry, &mut synchronized, &mut kitty];
        let cancelled = dispatcher.reconnect(next.clone(), 1, &mut sinks).expect("reconnect");
        assert_eq!(cancelled.len(), 4);
    };
    assert_eq!(dispatcher.outstanding(), 0);
    assert_eq!(geometry.generation(), &next);
    assert_eq!(synchronized.generation(), &next);
    assert_eq!(kitty.generation(), Some(&next));
    assert!(!kitty.status().is_supported());
}
