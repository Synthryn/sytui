use super::{
    DEFAULT_MAX_DIAGNOSTIC_BYTES, ProbeCoordinator, ProbeLimitError, ProbeLimitKind, ProbeLimits,
    ProbeRequest,
};

fn request() -> ProbeRequest {
    ProbeRequest { query_bytes: 4, deadline_ms: 10, max_retries: 1, image_query_bytes: 0 }
}

#[test]
fn limits_reject_zero_and_hostile_configuration() {
    let invalid = ProbeLimits { max_reply_bytes: 0, ..ProbeLimits::DEFAULT };
    assert!(matches!(
        invalid.validate(),
        Err(ProbeLimitError::InvalidConfiguration { kind: ProbeLimitKind::ReplyBytes, .. })
    ));
    let hostile = ProbeLimits { max_reply_bytes: usize::MAX, ..ProbeLimits::DEFAULT };
    assert!(hostile.validate().is_err());
    let invalid_request = ProbeRequest { deadline_ms: 0, ..request() };
    assert!(ProbeLimits::DEFAULT.validate_request(invalid_request).is_err());
}

#[test]
fn untrusted_sizes_are_rejected_before_reply_or_image_admission() {
    let limits = ProbeLimits { max_image_query_bytes: 8, ..ProbeLimits::DEFAULT };
    let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
    let token = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("admit"));
    assert!(matches!(
        coordinator.admit_reply(token, usize::MAX, 0, 1),
        Err(ProbeLimitError::Exceeded { kind: ProbeLimitKind::ReplyBytes, .. })
    ));
    assert!(coordinator.admit_image_query(token, b"123456789").is_err());
    assert_eq!(coordinator.startup().reply_bytes(), 0);
}

#[test]
fn parser_fields_are_admitted_incrementally_and_stale_tokens_cannot_poison_time() {
    let limits = ProbeLimits { max_reply_fields: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
    let token = coordinator.admit(request(), 10).unwrap_or_else(|_| panic!("admit"));
    assert_eq!(coordinator.admit_reply_field(token, 1, 11), Ok(()));
    assert_eq!(coordinator.admit_reply_field(token, 1, 12), Ok(()));
    assert!(matches!(
        coordinator.admit_reply_field(token, 1, 13),
        Err(ProbeLimitError::Exceeded { kind: ProbeLimitKind::ReplyFields, .. })
    ));
    assert_eq!(coordinator.complete(token), Ok(()));
    let next = coordinator.admit(request(), 13).unwrap_or_else(|_| panic!("next"));
    assert!(matches!(
        coordinator.admit_reply(token, 1, 1, 100),
        Err(ProbeLimitError::UnknownProbe)
    ));
    assert_eq!(coordinator.admit_reply_field(next, 1, 13), Ok(()));
    assert_eq!(coordinator.complete(next), Ok(()));
}

#[test]
fn outstanding_slots_cancel_and_close_without_growth() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
    let first = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("first"));
    let second = coordinator.admit(request(), 1).unwrap_or_else(|_| panic!("second"));
    assert!(matches!(coordinator.admit(request(), 2), Err(ProbeLimitError::Outstanding)));
    assert_eq!(coordinator.cancel(first), Ok(()));
    let third = coordinator.admit(request(), 3).unwrap_or_else(|_| panic!("third"));
    assert_eq!(coordinator.complete(second), Ok(()));
    assert_eq!(coordinator.retain_diagnostic(b"closed"), Ok(()));
    coordinator.mark_enhanced();
    assert_eq!(coordinator.close(), 1);
    assert!(coordinator.is_closed());
    assert_eq!(coordinator.mode(), super::ProbeMode::Cell);
    assert_eq!(coordinator.diagnostic_count(), 0);
    assert!(matches!(coordinator.complete(third), Err(ProbeLimitError::UnknownProbe)));
    assert!(matches!(coordinator.admit(request(), 4), Err(ProbeLimitError::Closed)));
}

#[test]
fn deadlines_retries_and_startup_attempts_are_finite() {
    let limits = ProbeLimits { max_startup_probes: 2, max_retries: 1, ..ProbeLimits::DEFAULT };
    let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
    let token = coordinator.admit(request(), 10).unwrap_or_else(|_| panic!("admit"));
    assert_eq!(coordinator.retry(token, 12), Ok(()));
    assert_eq!(coordinator.retry(token, 13), Err(ProbeLimitError::RetryExhausted));
    assert_eq!(coordinator.expire(23).unwrap_or_default(), vec![token]);
    assert_eq!(coordinator.startup().probes(), 2);
    assert!(matches!(coordinator.admit(request(), 24), Err(ProbeLimitError::StartupExhausted)));
}

#[test]
fn every_failed_public_admission_returns_to_cell_mode() {
    let mut coordinator = ProbeCoordinator::default();
    let mut other = ProbeCoordinator::default();
    coordinator.mark_enhanced();
    assert_eq!(coordinator.mode(), super::ProbeMode::Enhanced);
    coordinator.admit(request(), 0).unwrap();
    let foreign = other.admit(request(), 0).unwrap_or_else(|_| panic!("foreign"));
    assert!(coordinator.admit_reply_field(foreign, 1, 1).is_err());
    assert_eq!(coordinator.mode(), super::ProbeMode::Cell);
}

#[test]
fn diagnostics_are_bounded_and_replenish_after_drain() {
    let limits =
        ProbeLimits { max_diagnostics: 2, max_diagnostic_bytes: 4, ..ProbeLimits::DEFAULT };
    let mut coordinator = ProbeCoordinator::new(limits).unwrap_or_else(|_| panic!("limits"));
    assert_eq!(coordinator.retain_diagnostic(b"123"), Ok(()));
    assert!(coordinator.retain_diagnostic(b"12345").is_err());
    assert_eq!(coordinator.retain_diagnostic(b"4"), Ok(()));
    assert!(coordinator.retain_diagnostic(b"x").is_err());
    assert_eq!(coordinator.diagnostic_count(), 2);
    assert_eq!(coordinator.diagnostic_bytes(), 4);
    assert_eq!(coordinator.drain_diagnostics(), vec![b"123".to_vec(), b"4".to_vec()]);
    assert_eq!(coordinator.retain_diagnostic(b"new"), Ok(()));
    assert_eq!(coordinator.diagnostic_count(), 1);
}

#[test]
fn repeated_malformed_replies_never_consume_startup_or_diagnostic_budget() {
    let mut coordinator = ProbeCoordinator::default();
    let token = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("admit"));
    for _ in 0..128 {
        assert!(coordinator.admit_reply(token, usize::MAX, usize::MAX, 1).is_err());
        assert!(coordinator.retain_diagnostic(&vec![0; DEFAULT_MAX_DIAGNOSTIC_BYTES + 1]).is_err());
    }
    assert_eq!(coordinator.startup().reply_bytes(), 0);
    assert_eq!(coordinator.diagnostic_count(), 0);
    assert!(coordinator.outstanding() <= ProbeLimits::DEFAULT.max_outstanding_probes);
}

#[test]
fn bounded_random_sizes_preserve_all_residency_invariants() {
    let mut coordinator = ProbeCoordinator::default();
    let token = coordinator.admit(request(), 0).unwrap_or_else(|_| panic!("admit"));
    let mut state = 0xfeed_u64;
    for _ in 0..256 {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        let bytes = usize::try_from(state).unwrap_or(usize::MAX);
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ = coordinator.admit_reply(token, bytes, bytes, 1);
        assert!(
            coordinator.startup().reply_bytes() <= ProbeLimits::DEFAULT.max_startup_reply_bytes
        );
        assert!(coordinator.diagnostic_bytes() <= ProbeLimits::DEFAULT.max_diagnostic_bytes);
        assert!(coordinator.outstanding() <= ProbeLimits::DEFAULT.max_outstanding_probes);
    }
}
