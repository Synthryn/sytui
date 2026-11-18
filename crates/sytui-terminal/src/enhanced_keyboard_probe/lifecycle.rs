use super::model::KeyboardProbeStage;
use super::validation::same_generation;
use super::{
    CapabilityEvidenceRecord, EnhancedKeyboardProbe, InputEvent, InputReplyKind,
    KEYBOARD_PROBE_NAME, KEYBOARD_PROBE_REQUEST, KITTY_KEYBOARD_QUERY, KeyboardFlags,
    KeyboardModeRestoration, KeyboardProbeCapabilities, KeyboardProbeError, KeyboardProbeEvent,
    KeyboardProbeRequest, KeyboardProbeStart, KeyboardProbeStatus, ProbeCoordinationError,
    ProbeEvent, ProbeEventSink, ProbeGeneration, ProbeMatcher, ProbeSpec, ProbeStart,
    ProbeSubmission, ProbeToken, TerminalInputEvent, VecDeque, encode_keyboard_flags,
};

impl Default for EnhancedKeyboardProbe {
    fn default() -> Self {
        Self::new()
    }
}

impl EnhancedKeyboardProbe {
    /// Construct a probe for the initial terminal generation.
    #[must_use]
    pub fn new() -> Self {
        Self::with_generation(ProbeGeneration::default())
    }

    /// Construct a probe for an explicit session and route generation.
    #[must_use]
    pub fn with_generation(generation: ProbeGeneration) -> Self {
        let capabilities = KeyboardProbeCapabilities::unknown(generation.clone());
        Self {
            generation,
            request: None,
            token: None,
            stage: None,
            pending_reply: None,
            write_acknowledged: false,
            attempt: 0,
            current_flags: KeyboardFlags::empty(),
            requested_flags: KeyboardFlags::empty(),
            capabilities,
            status: KeyboardProbeStatus::Pending,
            negotiated_flags: KeyboardFlags::empty(),
            mode_generation: None,
            incomplete_mode: None,
            restorations: VecDeque::new(),
        }
    }

    /// Return the fixed Kitty keyboard capability query.
    #[must_use]
    pub const fn query() -> &'static [u8] {
        KITTY_KEYBOARD_QUERY
    }

    /// Build the fixed query specification for the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns a coordination error only if this fixed contract violates the
    /// shared matcher or probe-name bounds.
    pub fn specification() -> Result<ProbeSpec, ProbeCoordinationError> {
        let matcher = ProbeMatcher::new(InputReplyKind::Csi, "u")?;
        ProbeSpec::new(KEYBOARD_PROBE_NAME, KEYBOARD_PROBE_REQUEST, matcher)
    }

    /// Compatibility spelling for [`Self::specification`].
    ///
    /// # Errors
    ///
    /// Returns the same fixed-contract error as [`Self::specification`].
    pub fn spec() -> Result<ProbeSpec, ProbeCoordinationError> {
        Self::specification()
    }

    /// Return the current generation.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the current capability projection, including conservative
    /// fallback evidence before the query settles.
    #[must_use]
    pub const fn capabilities(&self) -> &KeyboardProbeCapabilities {
        &self.capabilities
    }

    /// Return the latest query status.
    #[must_use]
    pub const fn status(&self) -> &KeyboardProbeStatus {
        &self.status
    }

    /// Return whether a valid Kitty capability reply has completed.
    #[must_use]
    pub const fn is_supported(&self) -> bool {
        self.status.is_supported()
    }

    /// Return direct protocol evidence for the active generation.
    #[must_use]
    pub const fn evidence(&self) -> CapabilityEvidenceRecord {
        self.capabilities.protocol_evidence
    }

    /// Return the active dispatcher token, if any.
    #[must_use]
    pub const fn token(&self) -> Option<ProbeToken> {
        self.token
    }

    /// Return whether the query is awaiting a reply.
    #[must_use]
    pub const fn is_active(&self) -> bool {
        self.token.is_some()
    }

    /// Return flags accepted by the last negotiation.
    #[must_use]
    pub const fn negotiated_flags(&self) -> KeyboardFlags {
        self.negotiated_flags
    }

    /// Return flags reported by the most recent query response.
    #[must_use]
    pub const fn current_flags(&self) -> KeyboardFlags {
        self.current_flags
    }

    /// Return the parser-supported flags requested by the active push.
    #[must_use]
    pub const fn requested_flags(&self) -> KeyboardFlags {
        self.requested_flags
    }

    /// Prepare the one-shot query for shared-dispatcher admission.
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError::AlreadyPending`] when a query is already
    /// active, or when this generation already completed its one-shot query.
    pub fn start(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        if self.request.is_some() || self.token.is_some() {
            return Err(KeyboardProbeError::AlreadyPending);
        }
        if generation != self.generation {
            self.set_generation(&generation);
        } else if !matches!(self.status, KeyboardProbeStatus::Pending) {
            return Err(KeyboardProbeError::AlreadyPending);
        }
        let prepared =
            self.request_for(KeyboardProbeStage::Query, KITTY_KEYBOARD_QUERY.to_vec())?;
        self.request = Some(prepared.clone());
        self.stage = Some(KeyboardProbeStage::Query);
        self.generation = generation;
        Ok(prepared)
    }

    /// Prepare a query using explicit verb terminology.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::start`].
    pub fn prepare(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        self.start(generation)
    }

    /// Build the pending query submission for [`crate::ProbeDispatcher`].
    ///
    /// The caller must first set the dispatcher generation when it differs
    /// from [`Self::generation`].
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError::NotPrepared`] when [`Self::start`] has
    /// not prepared a query.
    pub fn submission(&self) -> Result<ProbeSubmission, KeyboardProbeError> {
        let request = self.request.as_ref().ok_or(KeyboardProbeError::NotPrepared)?;
        Ok(ProbeSubmission::new(request.spec.clone(), request.query.clone()))
    }

    /// Return the pending query as a dispatcher submission, if any.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::submission`] when no query is
    /// prepared.
    pub fn submissions(&self) -> Result<Vec<ProbeSubmission>, KeyboardProbeError> {
        self.submission().map(|submission| vec![submission])
    }

    /// Bind a dispatcher-issued start to this passive adapter.
    ///
    /// # Errors
    ///
    /// Returns an error when the start differs from this probe's exact
    /// generation, name, or query.
    pub fn bind(&mut self, start: ProbeStart) -> Result<KeyboardProbeStart, KeyboardProbeError> {
        if self.token.is_some() {
            return Err(KeyboardProbeError::InvalidStart);
        }
        let valid = self.request.as_ref().map_or_else(
            || {
                start.name == KEYBOARD_PROBE_NAME
                    && start.generation == self.generation
                    && start.query == KITTY_KEYBOARD_QUERY
            },
            |request| {
                start.name == request.spec.name
                    && start.generation == request.generation
                    && start.query == request.query
            },
        );
        if !valid {
            return if self.request.is_none() {
                Err(KeyboardProbeError::NotPrepared)
            } else {
                Err(KeyboardProbeError::InvalidStart)
            };
        }
        let stage = if start.query == KITTY_KEYBOARD_QUERY {
            Some(KeyboardProbeStage::Query)
        } else if start.query.ends_with(KITTY_KEYBOARD_QUERY) {
            Some(KeyboardProbeStage::Confirming)
        } else {
            return Err(KeyboardProbeError::InvalidStart);
        };
        self.token = Some(start.token);
        self.stage = stage;
        self.write_acknowledged = false;
        Ok(KeyboardProbeStart {
            token: start.token,
            generation: start.generation,
            query: start.query,
        })
    }

    /// Associate a borrowed dispatcher start with this adapter.
    #[must_use]
    pub fn track_start(&mut self, start: &ProbeStart) -> bool {
        self.bind(start.clone()).is_ok()
    }

    /// Alias for [`Self::track_start`].
    #[must_use]
    pub fn attach(&mut self, start: &ProbeStart) -> bool {
        self.track_start(start)
    }

    /// Observe one parsed terminal record without consuming it.
    ///
    /// Only key reports from this generation update live evidence. Text
    /// records remain ordinary legacy input and never synthesize associated
    /// text evidence.
    #[must_use]
    pub fn observe_record(&mut self, record: &TerminalInputEvent) -> bool {
        if !self.status.is_supported() || !same_generation(record, &self.generation) {
            return false;
        }
        let InputEvent::Key(key) = &record.event else { return false };
        if !key.is_enhanced() {
            return false;
        }
        self.capabilities.observe_key(key);
        self.refresh_status_capabilities();
        true
    }

    /// Apply one event emitted by the shared dispatcher.
    pub fn apply_event<E>(&mut self, event: E)
    where
        E: AsRef<ProbeEvent>,
    {
        self.apply_one_event(event.as_ref());
    }

    /// Apply several shared-dispatcher events in order.
    pub fn apply_events<I, E>(&mut self, events: I)
    where
        I: IntoIterator<Item = E>,
        E: AsRef<ProbeEvent>,
    {
        for event in events {
            self.apply_one_event(event.as_ref());
        }
    }

    /// Apply a correlated keyboard reply payload without constructing a
    /// [`ProbeEvent::Completed`] value at the call site.
    #[must_use]
    pub fn apply_reply(
        &mut self,
        token: ProbeToken,
        generation: &ProbeGeneration,
        payload: &str,
    ) -> bool {
        if Some(token) != self.token {
            return false;
        }
        let before = (self.token, self.status.clone());
        self.apply_one_event(&ProbeEvent::Completed {
            token,
            name: String::from(KEYBOARD_PROBE_NAME),
            generation: generation.clone(),
            payload: payload.to_owned(),
        });
        before != (self.token, self.status.clone())
    }

    /// Negotiate a parser-supported flag subset and prepare a confirmation
    /// query for shared-dispatcher admission.
    ///
    /// The returned bytes push only the parser-supported subset and then query
    /// the resulting state. The output owner must acknowledge the restoration
    /// returned by [`Self::restore`] after the temporary mode is finished.
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError::NotSupported`] before a valid protocol
    /// reply, [`KeyboardProbeError::CleanupPending`] while an earlier pop is
    /// unacknowledged, or [`KeyboardProbeError::AlreadyNegotiated`] while a
    /// confirmation query is active.
    pub fn negotiate(&mut self, requested: KeyboardFlags) -> Result<Vec<u8>, KeyboardProbeError> {
        Ok(self.prepare_negotiation(requested)?.query)
    }

    /// Prepare a push-plus-query confirmation request for the dispatcher.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::negotiate`].
    pub fn prepare_negotiation(
        &mut self,
        requested: KeyboardFlags,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        self.prepare_mode(requested, false)
    }

    /// Prepare a temporary known-reset mode (`CSI > 0 u`) and confirmation
    /// query. The mode is still restored with a stack pop after completion.
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError`] when the input or the current state is rejected.
    pub fn prepare_disable(&mut self) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        self.prepare_mode(KeyboardFlags::empty(), true)
    }

    /// Prepare the exact known-reset activation bytes for this probe.
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError`] when the input or the current state is rejected.
    pub fn disable(&mut self) -> Result<Vec<u8>, KeyboardProbeError> {
        Ok(self.prepare_disable()?.query)
    }

    fn prepare_mode(
        &mut self,
        requested: KeyboardFlags,
        allow_empty: bool,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        if !self.status.is_supported() {
            return Err(KeyboardProbeError::NotSupported);
        }
        if self.request.is_some()
            || self.token.is_some()
            || self.mode_generation.is_some()
            || self.incomplete_mode.is_some()
        {
            return Err(if self.restorations.is_empty() {
                KeyboardProbeError::AlreadyNegotiated
            } else {
                KeyboardProbeError::CleanupPending
            });
        }
        if !self.restorations.is_empty() {
            return Err(KeyboardProbeError::CleanupPending);
        }
        let requested = requested.supported();
        if requested.is_empty() && !allow_empty {
            return Err(KeyboardProbeError::NoFlags);
        }
        self.attempt = self.attempt.saturating_add(1);
        let mut query = encode_keyboard_flags(requested);
        query.extend_from_slice(KITTY_KEYBOARD_QUERY);
        let prepared = self.request_for(KeyboardProbeStage::Confirming, query)?;
        self.requested_flags = requested;
        self.negotiated_flags = requested;
        self.stage = Some(KeyboardProbeStage::Confirming);
        self.request = Some(prepared.clone());
        Ok(prepared)
    }

    /// Negotiate every flag accepted by the query reply.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::negotiate`].
    pub fn negotiate_accepted(&mut self) -> Result<Vec<u8>, KeyboardProbeError> {
        self.negotiate(KeyboardFlags::new(KeyboardFlags::SUPPORTED))
    }

    /// Alias for [`Self::negotiate`].
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::negotiate`].
    pub fn enable(&mut self, requested: KeyboardFlags) -> Result<Vec<u8>, KeyboardProbeError> {
        self.negotiate(requested)
    }

    /// Start the prepared query through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when the dispatcher rejects the query.
    pub fn start_pending(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, KeyboardProbeError> {
        let submission = self.submission()?;
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.start_available([submission], at_ms, &mut sinks).map_err(Into::into)
    }

    /// Prepare and start the initial query through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when preparation or admission fails.
    pub fn start_with_dispatcher(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, KeyboardProbeError> {
        if self.request.is_none() && self.token.is_none() {
            self.start(dispatcher.generation().clone())?;
        }
        self.start_pending(dispatcher, at_ms)
    }

    /// Acknowledge bytes accepted by the terminal output owner for one query.
    ///
    /// A confirmation write only owns a mode pop after the complete push
    /// sequence has been accepted. A shorter non-zero write is an incomplete
    /// control sequence: queue a CAN recovery to leave the prior mode owner
    /// untouched, rather than sending `CSI < u` and popping its mode.
    #[must_use]
    pub fn acknowledge_write(&mut self, token: ProbeToken, accepted_bytes: usize) -> bool {
        if Some(token) != self.token {
            return false;
        }
        let Some(request) = self.request.as_ref() else { return false };
        if accepted_bytes > request.query.len() {
            return false;
        }
        if self.write_acknowledged {
            return accepted_bytes == request.query.len();
        }
        self.write_acknowledged = true;
        if accepted_bytes > 0 && self.stage == Some(KeyboardProbeStage::Confirming) {
            let push_bytes = encode_keyboard_flags(self.requested_flags).len();
            if accepted_bytes < push_bytes {
                self.incomplete_mode = Some((self.generation.clone(), self.current_flags));
            } else {
                self.mode_generation = Some(self.generation.clone());
            }
        }
        accepted_bytes == request.query.len()
    }

    /// Poll and dispatch keyboard query/observation records.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when polling cannot advance the shared
    /// dispatcher timestamp or generation.
    pub fn poll(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        records: impl IntoIterator<Item = TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<KeyboardProbeEvent>, KeyboardProbeError> {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.poll(records, at_ms, &mut sinks).map_err(Into::into)
    }

    /// Queue and return a pop sequence when this probe owns a temporary mode.
    #[must_use]
    pub fn restore(&mut self) -> Option<Vec<u8>> {
        self.queue_restore();
        self.take_restore()
    }

    /// Alias for [`Self::restore`].
    #[must_use]
    pub fn cleanup(&mut self) -> Option<Vec<u8>> {
        self.restore()
    }

    /// Return the oldest queued restoration without removing it.
    #[must_use]
    pub fn take_restore(&self) -> Option<Vec<u8>> {
        self.restorations.front().map(|restoration| restoration.query.clone())
    }

    /// Alias for [`Self::take_restore`].
    #[must_use]
    pub fn take_cleanup(&self) -> Option<Vec<u8>> {
        self.take_restore()
    }

    /// Alias for [`Self::take_restore`] using sequence terminology.
    #[must_use]
    pub fn restore_sequence(&self) -> Option<Vec<u8>> {
        self.take_restore()
    }

    /// Return all pending restoration records without removing them.
    #[must_use]
    pub fn restorations(&self) -> Vec<KeyboardModeRestoration> {
        self.restorations.iter().cloned().collect()
    }

    /// Return all pending restoration bytes without removing them.
    #[must_use]
    pub fn restoration_queries(&self) -> Vec<Vec<u8>> {
        self.restorations.iter().map(|restoration| restoration.query.clone()).collect()
    }

    /// Return pending restoration bytes without removing them.
    #[must_use]
    pub fn drain_restoration_queries(&self) -> Vec<Vec<u8>> {
        self.restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restorations(&self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_cleanup_queries(&self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restore(&self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Return whether a restoration sequence is queued.
    #[must_use]
    pub fn has_restoration_queries(&self) -> bool {
        !self.restorations.is_empty()
    }

    /// Return whether an output-owner pop acknowledgement is pending.
    #[must_use]
    pub fn has_pending_cleanup(&self) -> bool {
        self.mode_generation.is_some()
            || self.incomplete_mode.is_some()
            || !self.restorations.is_empty()
    }

    /// Acknowledge one restoration after the output owner reports its result.
    ///
    /// Failed acknowledgements leave the restoration queued for retry.
    #[must_use]
    pub fn acknowledge_restoration(&mut self, query: &[u8], successful: bool) -> bool {
        if !successful {
            return false;
        }
        let Some(index) =
            self.restorations.iter().position(|restoration| restoration.query == query)
        else {
            return false;
        };
        let _ = self.restorations.remove(index);
        true
    }

    /// Acknowledge one restoration while checking its owning generation.
    #[must_use]
    pub fn acknowledge_restoration_for(
        &mut self,
        generation: &ProbeGeneration,
        query: &[u8],
        successful: bool,
    ) -> bool {
        if !successful {
            return false;
        }
        let Some(index) = self.restorations.iter().position(|restoration| {
            &restoration.generation == generation && restoration.query == query
        }) else {
            return false;
        };
        let _ = self.restorations.remove(index);
        true
    }

    /// Alias for [`Self::acknowledge_restoration`].
    #[must_use]
    pub fn acknowledge_cleanup(&mut self, query: &[u8], successful: bool) -> bool {
        self.acknowledge_restoration(query, successful)
    }

    /// Alias for [`Self::acknowledge_restoration`].
    #[must_use]
    pub fn acknowledge_restore(&mut self, query: &[u8], successful: bool) -> bool {
        self.acknowledge_restoration(query, successful)
    }

    /// Queue restoration and clear temporary mode state at shutdown.
    #[must_use]
    pub fn shutdown(&mut self) -> Option<Vec<u8>> {
        self.request = None;
        self.token = None;
        self.stage = None;
        self.pending_reply = None;
        self.write_acknowledged = false;
        self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
        self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
        self.restore()
    }

    /// Compatibility spelling for [`Self::shutdown`].
    #[must_use]
    pub fn close(&mut self) -> Option<Vec<u8>> {
        self.shutdown()
    }

    /// Abort active query work after an output-owner failure and queue the
    /// matching mode recovery, if the output owner accepted any bytes.
    pub fn abort(&mut self) {
        self.request = None;
        self.token = None;
        self.stage = None;
        self.pending_reply = None;
        self.write_acknowledged = false;
        self.queue_restore();
    }

    /// Set a new generation and fence all prior evidence and tokens.
    pub fn set_generation(&mut self, generation: &ProbeGeneration) {
        if self.generation == *generation {
            return;
        }
        self.queue_restore();
        self.generation = generation.clone();
        self.request = None;
        self.token = None;
        self.stage = None;
        self.pending_reply = None;
        self.write_acknowledged = false;
        self.current_flags = KeyboardFlags::empty();
        self.requested_flags = KeyboardFlags::empty();
        self.capabilities = KeyboardProbeCapabilities::unknown(generation.clone());
        self.status = KeyboardProbeStatus::Pending;
        self.negotiated_flags = KeyboardFlags::empty();
    }
}
