//! Generation-scoped proof of absolute cursor addressing.
//!
//! The probe moves the cursor to a challenge position that depends on the
//! probe generation, asks the terminal where the cursor is (`CSI 6n`), and then
//! restores the cursor it saved before the move. The reply is accepted only
//! when it names the exact challenge position. A terminal that ignores `CUP`
//! reports its unmoved cursor, a stale reply from another generation carries a
//! different challenge, and an unanswered query stays unproven. None of these
//! admit positioned output.
//!
//! The probe owns no IO and no coordinator state: a shared
//! [`crate::AsyncProbeCoordinator`] correlates the reply, exactly as for the
//! synchronized-output and geometry probes.

use core::fmt;

use crate::{
    InputReplyKind, ProbeCoordinationError, ProbeEvent, ProbeEventSink, ProbeGeneration,
    ProbeMatcher, ProbeRequest, ProbeSpec, ProbeStart, ProbeSubmission, ProbeToken, TerminalSize,
};

/// Name retained in asynchronous probe completion metadata.
pub const CURSOR_POSITION_PROBE_NAME: &str = "cursor.position";
/// CSI command emitted for a cursor position report.
pub const CURSOR_POSITION_REPLY_COMMAND: &str = "R";
/// Lifetime of one cursor-position probe.
pub const CURSOR_POSITION_PROBE_DEADLINE_MS: u64 = 1_500;
/// Smallest viewport on which a challenge position is distinct from home.
pub const CURSOR_POSITION_MINIMUM_SIZE: TerminalSize = TerminalSize { columns: 2, rows: 2 };

/// A one-based cursor position used as the proof challenge.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CursorChallenge {
    row: u16,
    column: u16,
}

impl CursorChallenge {
    /// Derive the challenge for `size` and `generation`.
    ///
    /// The position is never the home position and never row one, so neither a
    /// terminal that ignores `CUP` at its initial cursor nor the xterm
    /// `CSI 1;m R` function-key form can satisfy it. It varies with the
    /// session generation so that a reply to an earlier challenge cannot
    /// satisfy a later one.
    ///
    /// # Errors
    ///
    /// Returns [`CursorProbeError::ViewportTooSmall`] when `size` cannot hold a
    /// position other than home.
    pub fn for_generation(
        size: TerminalSize,
        generation: &ProbeGeneration,
    ) -> Result<Self, CursorProbeError> {
        if size.columns < CURSOR_POSITION_MINIMUM_SIZE.columns
            || size.rows < CURSOR_POSITION_MINIMUM_SIZE.rows
        {
            return Err(CursorProbeError::ViewportTooSmall(size));
        }
        let session = generation.session();
        let row = u16::try_from(2 + session % 3).unwrap_or(2).min(size.rows);
        let column = u16::try_from(3 + session % 5).unwrap_or(3).min(size.columns);
        Ok(Self { row, column })
    }

    /// One-based row of the challenge.
    #[must_use]
    pub const fn row(self) -> u16 {
        self.row
    }

    /// One-based column of the challenge.
    #[must_use]
    pub const fn column(self) -> u16 {
        self.column
    }

    /// Bytes that save the cursor, move it to the challenge, request a
    /// position report, and restore the saved cursor.
    #[must_use]
    pub fn query(self) -> Vec<u8> {
        format!("\x1b7\x1b[{};{}H\x1b[6n\x1b8", self.row, self.column).into_bytes()
    }

    /// Reply payload that proves the challenge.
    #[must_use]
    pub fn reply_payload(self) -> String {
        format!("{};{}", self.row, self.column)
    }

    /// Whether `payload` is exactly the reply to this challenge.
    #[must_use]
    pub fn accepts(self, payload: &str) -> bool {
        parse_cursor_position_report(payload) == Some((self.row, self.column))
    }
}

/// Parse a cursor position report payload (`row;column`).
#[must_use]
pub fn parse_cursor_position_report(payload: &str) -> Option<(u16, u16)> {
    let (row, column) = payload.split_once(';')?;
    let decimal = |field: &str| {
        (!field.is_empty() && field.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| field.parse::<u16>().ok())
            .flatten()
    };
    Some((decimal(row)?, decimal(column)?))
}

/// Errors returned while constructing a cursor-position probe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CursorProbeError {
    /// The viewport cannot hold a challenge distinct from the home position.
    ViewportTooSmall(TerminalSize),
    /// The shared coordinator rejected the fixed probe contract.
    Coordination(ProbeCoordinationError),
}

impl fmt::Display for CursorProbeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ViewportTooSmall(size) => {
                write!(formatter, "viewport {}x{} is too small", size.columns, size.rows)
            }
            Self::Coordination(error) => write!(formatter, "{error}"),
        }
    }
}

impl std::error::Error for CursorProbeError {}

impl From<ProbeCoordinationError> for CursorProbeError {
    fn from(error: ProbeCoordinationError) -> Self {
        Self::Coordination(error)
    }
}

/// Proof state of one cursor-position probe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CursorPositionStatus {
    /// The query has not been admitted by the coordinator.
    Pending,
    /// The query is in flight.
    Active,
    /// The terminal reported exactly the challenge position.
    Proven,
    /// The terminal answered differently, timed out, or the probe was retired.
    Unproven,
}

/// Passive, generation-scoped cursor-addressing probe.
#[derive(Clone, Debug)]
pub struct CursorPositionProbe {
    generation: ProbeGeneration,
    challenge: CursorChallenge,
    active: Option<ProbeToken>,
    status: CursorPositionStatus,
}

impl CursorPositionProbe {
    /// Construct a probe for `size` under `generation`.
    ///
    /// # Errors
    ///
    /// Returns [`CursorProbeError::ViewportTooSmall`] for an unusable viewport.
    pub fn with_generation(
        size: TerminalSize,
        generation: ProbeGeneration,
    ) -> Result<Self, CursorProbeError> {
        let challenge = CursorChallenge::for_generation(size, &generation)?;
        Ok(Self { generation, challenge, active: None, status: CursorPositionStatus::Pending })
    }

    /// Generation that owns this probe.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Challenge written by this probe.
    #[must_use]
    pub const fn challenge(&self) -> CursorChallenge {
        self.challenge
    }

    /// Current proof state.
    #[must_use]
    pub const fn status(&self) -> CursorPositionStatus {
        self.status
    }

    /// Whether the terminal proved absolute cursor addressing.
    #[must_use]
    pub const fn is_proven(&self) -> bool {
        matches!(self.status, CursorPositionStatus::Proven)
    }

    /// Whether the probe has not yet been admitted.
    #[must_use]
    pub const fn is_pending(&self) -> bool {
        matches!(self.status, CursorPositionStatus::Pending)
    }

    /// Whether the query is in flight.
    #[must_use]
    pub const fn is_active(&self) -> bool {
        self.active.is_some()
    }

    /// Specification and query submitted to the shared coordinator.
    ///
    /// # Errors
    ///
    /// Returns a coordination error only if the fixed probe contract violates
    /// the coordinator's matcher or name bounds.
    pub fn submission(&self) -> Result<ProbeSubmission, CursorProbeError> {
        let query = self.challenge.query();
        let matcher = ProbeMatcher::new(InputReplyKind::Csi, CURSOR_POSITION_REPLY_COMMAND)?
            .with_payload_prefix(self.challenge.reply_payload())?;
        let request = ProbeRequest {
            query_bytes: query.len(),
            deadline_ms: CURSOR_POSITION_PROBE_DEADLINE_MS,
            max_retries: 0,
            image_query_bytes: 0,
        };
        let spec = ProbeSpec::new(CURSOR_POSITION_PROBE_NAME, request, matcher)?;
        Ok(ProbeSubmission::new(spec, query))
    }

    /// Register an admitted start returned by the shared coordinator.
    ///
    /// A start is accepted only for this probe's name, generation and query.
    pub fn track_start(&mut self, start: &ProbeStart) -> bool {
        if self.active.is_some()
            || !self.is_pending()
            || start.name != CURSOR_POSITION_PROBE_NAME
            || start.generation != self.generation
            || start.query != self.challenge.query()
        {
            return false;
        }
        self.active = Some(start.token);
        self.status = CursorPositionStatus::Active;
        true
    }

    /// Apply one event emitted by the shared coordinator.
    ///
    /// Returns whether the event changed this probe.
    pub fn apply_event(&mut self, event: &ProbeEvent) -> bool {
        match event {
            ProbeEvent::Completed { token, name, generation, payload }
                if self.owns(*token, name, generation) =>
            {
                self.settle(if self.challenge.accepts(payload) {
                    CursorPositionStatus::Proven
                } else {
                    CursorPositionStatus::Unproven
                })
            }
            ProbeEvent::TimedOut { token, name, generation }
            | ProbeEvent::Cancelled { token, name, generation }
            | ProbeEvent::Closed { token, name, generation }
                if self.owns(*token, name, generation) =>
            {
                self.settle(CursorPositionStatus::Unproven)
            }
            ProbeEvent::Rejected { token, .. } if self.active == Some(*token) => {
                self.settle(CursorPositionStatus::Unproven)
            }
            _ => false,
        }
    }

    fn owns(&self, token: ProbeToken, name: &str, generation: &ProbeGeneration) -> bool {
        self.active == Some(token)
            && name == CURSOR_POSITION_PROBE_NAME
            && *generation == self.generation
    }

    fn settle(&mut self, status: CursorPositionStatus) -> bool {
        self.active = None;
        self.status = status;
        true
    }
}

impl ProbeEventSink for CursorPositionProbe {
    fn probe_started(&mut self, start: &ProbeStart) {
        let _ = self.track_start(start);
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        let _ = self.apply_event(event);
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        if *generation != self.generation && !matches!(self.status, CursorPositionStatus::Unproven)
        {
            self.active = None;
            self.status = CursorPositionStatus::Unproven;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AsyncProbeCoordinator, InputEvent, ProbeLimits, TerminalInputEvent};

    fn generation(session: u64) -> ProbeGeneration {
        ProbeGeneration::new(session, "direct").expect("generation")
    }

    fn reply(generation: &ProbeGeneration, payload: &str) -> TerminalInputEvent {
        TerminalInputEvent {
            session_generation: generation.session(),
            route_generation: generation.route().to_owned(),
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("R"),
                payload: payload.to_owned(),
            },
        }
    }

    fn started(session: u64) -> (CursorPositionProbe, AsyncProbeCoordinator, ProbeStart) {
        let generation = generation(session);
        let mut coordinator = AsyncProbeCoordinator::new(ProbeLimits::DEFAULT).expect("coord");
        coordinator.reconnect(generation.clone(), 0).expect("reconnect");
        let mut probe = CursorPositionProbe::with_generation(TerminalSize::new(80, 24), generation)
            .expect("probe");
        let submission = probe.submission().expect("submission");
        let start = coordinator.start(submission.spec, &submission.query, 0).expect("start");
        assert!(probe.track_start(&start));
        (probe, coordinator, start)
    }

    #[test]
    fn query_saves_moves_asks_and_restores_in_order() {
        let challenge = CursorChallenge::for_generation(TerminalSize::new(80, 24), &generation(1))
            .expect("challenge");
        let query = String::from_utf8(challenge.query()).expect("ascii query");
        assert_eq!(query, format!("\x1b7\x1b[{};{}H\x1b[6n\x1b8", challenge.row, challenge.column));
        assert!(challenge.row >= 2 && challenge.column >= 2, "never row one or home");
    }

    #[test]
    fn challenge_differs_between_generations_and_fits_the_viewport() {
        let small = TerminalSize::new(2, 2);
        for session in 0..32 {
            let challenge =
                CursorChallenge::for_generation(small, &generation(session)).expect("challenge");
            assert_eq!((challenge.row(), challenge.column()), (2, 2));
        }
        let wide = TerminalSize::new(80, 24);
        let one = CursorChallenge::for_generation(wide, &generation(1)).expect("one");
        let two = CursorChallenge::for_generation(wide, &generation(2)).expect("two");
        assert_ne!(one, two, "adjacent generations never share a challenge");
        assert_eq!(
            CursorChallenge::for_generation(TerminalSize::new(1, 24), &generation(1)),
            Err(CursorProbeError::ViewportTooSmall(TerminalSize::new(1, 24)))
        );
    }

    #[test]
    fn exact_reply_proves_and_any_other_position_does_not() {
        let (mut probe, mut coordinator, _) = started(1);
        let payload = probe.challenge().reply_payload();
        for event in coordinator.receive(reply(probe.generation(), &payload), 5).expect("receive") {
            probe.apply_event(&event);
        }
        assert!(probe.is_proven());

        let (mut ignored_cup, mut coordinator, _) = started(1);
        // The matcher prefix rejects a terminal that ignored CUP and reported
        // its unmoved cursor, so the probe stays unresolved until timeout.
        let events = coordinator.receive(reply(ignored_cup.generation(), "1;1"), 5).expect("rx");
        for event in &events {
            ignored_cup.apply_event(event);
        }
        assert_eq!(ignored_cup.status(), CursorPositionStatus::Active);
        for event in coordinator.poll(CURSOR_POSITION_PROBE_DEADLINE_MS + 1).expect("poll") {
            ignored_cup.apply_event(&event);
        }
        assert_eq!(ignored_cup.status(), CursorPositionStatus::Unproven);
    }

    #[test]
    fn longer_coordinates_sharing_the_challenge_prefix_are_not_proof() {
        let (mut probe, _, start) = started(1);
        let payload = format!("{}0", probe.challenge().reply_payload());
        let event = ProbeEvent::Completed {
            token: start.token,
            name: start.name,
            generation: start.generation,
            payload,
        };
        assert!(probe.apply_event(&event));
        assert_eq!(probe.status(), CursorPositionStatus::Unproven);
    }

    #[test]
    fn stale_generation_reply_cannot_prove_the_new_probe() {
        let (mut old, mut coordinator, _) = started(1);
        let stale_payload = old.challenge().reply_payload();
        let next = generation(2);
        for event in coordinator.reconnect(next.clone(), 10).expect("reconnect") {
            old.apply_event(&event);
        }
        let mut fresh = CursorPositionProbe::with_generation(TerminalSize::new(80, 24), next)
            .expect("fresh probe");
        let submission = fresh.submission().expect("submission");
        let start = coordinator.start(submission.spec, &submission.query, 11).expect("start");
        assert!(fresh.track_start(&start));

        for event in coordinator
            .receive(reply(old.generation(), &stale_payload), 12)
            .expect("stale reply is fenced")
        {
            fresh.apply_event(&event);
        }
        assert_eq!(fresh.status(), CursorPositionStatus::Active);
        assert!(!old.is_proven());
    }

    #[test]
    fn unanswered_probe_times_out_unproven() {
        let (mut probe, mut coordinator, _) = started(1);
        for event in coordinator.poll(CURSOR_POSITION_PROBE_DEADLINE_MS + 1).expect("poll") {
            probe.apply_event(&event);
        }
        assert_eq!(probe.status(), CursorPositionStatus::Unproven);
        assert!(!probe.is_active());
    }

    #[test]
    fn report_parser_accepts_only_decimal_row_and_column() {
        assert_eq!(parse_cursor_position_report("3;7"), Some((3, 7)));
        for bad in ["", "3", "3;", ";7", "3;7;1", "-3;7", "3;+7", "a;b", "3; 7", "99999;1"] {
            assert_eq!(parse_cursor_position_report(bad), None, "{bad:?}");
        }
    }
}
