use super::*;
use crate::{InputEvent, InputReplyKind, ProbeLimits};

fn request() -> ProbeRequest {
    ProbeRequest { query_bytes: 16, deadline_ms: 10, max_retries: 0, image_query_bytes: 0 }
}

fn spec(name: &str, command: &str) -> ProbeSpec {
    ProbeSpec::new(
        name,
        request(),
        ProbeMatcher::new(InputReplyKind::Csi, command).expect("matcher"),
    )
    .expect("spec")
}

fn reply(route: &str, command: &str, payload: &str) -> TerminalInputEvent {
    reply_with_generation(0, route, command, payload)
}

fn reply_with_generation(
    session_generation: u64,
    route: &str,
    command: &str,
    payload: &str,
) -> TerminalInputEvent {
    TerminalInputEvent {
        session_generation,
        route_generation: route.to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: command.to_owned(),
            payload: payload.to_owned(),
        },
    }
}

#[test]
fn independent_replies_complete_out_of_order_and_duplicate_is_ignored() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("limits");
    let first = coordinator.start(spec("first", "c"), b"q1", 0).expect("first");
    let second = coordinator.start(spec("second", "n"), b"q2", 0).expect("second");
    let second_event = coordinator.receive(reply("0", "n", "two"), 1).expect("second reply");
    assert!(
        matches!(second_event.as_slice(), [ProbeEvent::Completed { token, name, .. }] if *token == second.token && name == "second")
    );
    let first_event = coordinator.receive(reply("0", "c", "one"), 2).expect("first reply");
    assert!(
        matches!(first_event.as_slice(), [ProbeEvent::Completed { token, name, .. }] if *token == first.token && name == "first")
    );
    let duplicate = coordinator.receive(reply("0", "c", "one"), 3).expect("duplicate");
    assert!(
        matches!(duplicate.as_slice(), [ProbeEvent::Duplicate { token, .. }] if *token == first.token)
    );
    assert!(coordinator.is_idle());
}

#[test]
fn timeout_cancel_close_reconnect_and_stale_routes_never_complete_work() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("limits");
    let timed = coordinator.start(spec("timed", "c"), b"q", 0).expect("timed");
    assert!(
        matches!(coordinator.poll(11).expect("timeout").as_slice(), [ProbeEvent::TimedOut { token, .. }] if *token == timed.token)
    );
    assert!(
        matches!(coordinator.receive(reply("0", "c", "late"), 12).expect("late").as_slice(), [ProbeEvent::Late { token, .. }] if *token == timed.token)
    );

    let cancelled = coordinator.start(spec("cancelled", "n"), b"q", 12).expect("cancelled");
    assert!(
        matches!(coordinator.cancel(cancelled.token).expect("cancel"), ProbeEvent::Cancelled { token, .. } if token == cancelled.token)
    );

    let old = coordinator.start(spec("old", "R"), b"q", 13).expect("old");
    let events = coordinator
        .reconnect(ProbeGeneration::new(1, "route-2").expect("generation"), 14)
        .expect("reconnect");
    assert!(
        matches!(events.as_slice(), [ProbeEvent::Cancelled { token, .. }] if *token == old.token)
    );
    assert!(
        matches!(coordinator.receive(reply("0", "R", "old"), 15).expect("old reply").as_slice(), [ProbeEvent::Late { token, .. }] if *token == old.token)
    );

    let current = coordinator.start(spec("current", "R"), b"q", 15).expect("current");
    assert!(matches!(
        coordinator
            .receive(reply_with_generation(1, "route-1", "R", "wrong"), 16)
            .expect("stale")
            .as_slice(),
        [ProbeEvent::StaleGeneration { token, .. }] if *token == current.token
    ));
    let closed = coordinator.close_with_events();
    assert!(
        matches!(closed.as_slice(), [ProbeEvent::Closed { token, .. }] if *token == current.token)
    );
    assert!(matches!(
        coordinator.start(spec("after", "x"), b"q", 17),
        Err(ProbeCoordinationError::Closed)
    ));
}

#[test]
fn a_new_generation_gets_its_own_startup_window_but_close_is_permanent() {
    let limits = ProbeLimits { max_startup_probes: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("limits");
    for (name, matcher) in [("a", "c"), ("b", "n")] {
        let probe = coordinator.start(spec(name, matcher), b"q", 0).expect("startup probe");
        coordinator.cancel(probe.token).expect("cancel");
    }
    assert!(matches!(
        coordinator.start(spec("c", "R"), b"q", 1),
        Err(ProbeCoordinationError::Limits(ProbeLimitError::StartupExhausted))
    ));

    coordinator
        .reconnect(ProbeGeneration::new(1, "route-2").expect("generation"), 2)
        .expect("reconnect");
    let fresh = coordinator.start(spec("c", "R"), b"q", 3).expect("fresh window admits");
    coordinator.cancel(fresh.token).expect("cancel");

    let _ = coordinator.close_with_events();
    assert!(matches!(
        coordinator.start(spec("d", "x"), b"q", 4),
        Err(ProbeCoordinationError::Closed)
    ));
}

#[test]
fn overlapping_matcher_domains_and_reuse_are_rejected() {
    let limits = ProbeLimits { max_outstanding_probes: 3, ..ProbeLimits::DEFAULT };
    let mut coordinator = AsyncProbeCoordinator::new(limits).expect("limits");
    let wildcard = ProbeSpec::new(
        "wildcard",
        request(),
        ProbeMatcher::new(InputReplyKind::Csi, "c").expect("matcher"),
    )
    .expect("spec");
    let prefix = ProbeSpec::new(
        "prefix",
        request(),
        ProbeMatcher::new(InputReplyKind::Csi, "c")
            .expect("matcher")
            .with_payload_prefix("1")
            .expect("prefix"),
    )
    .expect("spec");
    coordinator.start(wildcard, b"q", 0).expect("wildcard");
    assert_eq!(
        coordinator.start(prefix.clone(), b"q", 1),
        Err(ProbeCoordinationError::DuplicateMatcher)
    );

    let mut reverse = AsyncProbeCoordinator::new(limits).expect("limits");
    reverse.start(prefix, b"q", 0).expect("prefix");
    assert_eq!(
        reverse.start(
            ProbeSpec::new(
                "wildcard",
                request(),
                ProbeMatcher::new(InputReplyKind::Csi, "c").expect("matcher"),
            )
            .expect("spec"),
            b"q",
            1,
        ),
        Err(ProbeCoordinationError::DuplicateMatcher)
    );

    let mut prefixes = AsyncProbeCoordinator::new(limits).expect("limits");
    let short = ProbeSpec::new(
        "short",
        request(),
        ProbeMatcher::new(InputReplyKind::Csi, "n")
            .expect("matcher")
            .with_payload_prefix("a")
            .expect("prefix"),
    )
    .expect("spec");
    let long = ProbeSpec::new(
        "long",
        request(),
        ProbeMatcher::new(InputReplyKind::Csi, "n")
            .expect("matcher")
            .with_payload_prefix("ab")
            .expect("prefix"),
    )
    .expect("spec");
    prefixes.start(short, b"q", 0).expect("short");
    assert_eq!(prefixes.start(long, b"q", 1), Err(ProbeCoordinationError::DuplicateMatcher));

    let completed = prefixes.receive(reply("0", "n", "a-value"), 2).expect("completion");
    assert!(matches!(completed.as_slice(), [ProbeEvent::Completed { .. }]));
    assert_eq!(
        prefixes.start(
            ProbeSpec::new(
                "reuse",
                request(),
                ProbeMatcher::new(InputReplyKind::Csi, "n").expect("matcher"),
            )
            .expect("spec"),
            b"q",
            3,
        ),
        Err(ProbeCoordinationError::DuplicateMatcher)
    );
}
