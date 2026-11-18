use super::ids::KEYBOARD_PROBE_MATCHER_PREFIX;
use super::model::{KeyboardProbeStage, PendingKeyboardReply};
use super::{
    DEFAULT_KEYBOARD_PROBE_DEADLINE_MS, EnhancedKeyboardProbe, InputEvent, InputReplyKind,
    KEYBOARD_PROBE_NAME, KITTY_KEYBOARD_CANCEL, KITTY_KEYBOARD_POP, KeyboardFlags,
    KeyboardModeRestoration, KeyboardProbeCapabilities, KeyboardProbeError, KeyboardProbeReply,
    KeyboardProbeRequest, KeyboardProbeStatus, MAX_KEYBOARD_PROBE_QUERY_BYTES,
    MAX_KEYBOARD_RESTORATION_QUERIES, ProbeEvent, ProbeEventSink, ProbeGeneration, ProbeMatcher,
    ProbeRequest, ProbeSpec, ProbeStart, ProbeToken, TerminalInputEvent,
    parse_keyboard_probe_payload,
};

impl EnhancedKeyboardProbe {
    /// Record the flags the terminal accepted after a confirming query, keeping the capabilities
    /// the first query observed.
    fn accept_confirmation(&mut self, generation: &ProbeGeneration, reply: &KeyboardProbeReply) {
        let previous = self.capabilities.clone();
        let accepted =
            KeyboardFlags::new(reply.flags.supported().bits() & self.requested_flags.bits());
        self.current_flags = reply.flags.supported();
        self.capabilities = KeyboardProbeCapabilities::supported(generation.clone(), accepted);
        self.capabilities.phases = previous.phases;
        self.capabilities.modifiers = previous.modifiers;
        self.capabilities.super_modifier = previous.super_modifier;
        self.capabilities.hyper_modifier = previous.hyper_modifier;
        self.capabilities.alternate_keys = previous.alternate_keys;
        self.capabilities.base_layout_key = previous.base_layout_key;
        self.capabilities.associated_text = previous.associated_text;
        self.capabilities.refresh_keyboard();
        self.status = KeyboardProbeStatus::Supported(self.capabilities.clone());
        self.negotiated_flags = accepted;
        self.queue_restore();
    }

    pub(super) fn apply_one_event(&mut self, event: &ProbeEvent) {
        match event {
            ProbeEvent::Completed { token, name, generation, payload }
                if Some(*token) == self.token
                    && name == KEYBOARD_PROBE_NAME
                    && generation == &self.generation =>
            {
                self.request = None;
                self.token = None;
                self.write_acknowledged = false;
                self.incomplete_mode = None;
                let pending = self
                    .pending_reply
                    .take()
                    .filter(|reply| reply.token == *token)
                    .map_or_else(|| parse_keyboard_probe_payload(payload), |reply| reply.reply);
                match (self.stage.take(), pending) {
                    (Some(KeyboardProbeStage::Query), Ok(reply)) => {
                        self.current_flags = reply.flags;
                        self.capabilities = KeyboardProbeCapabilities::protocol_observed(
                            generation.clone(),
                            reply.flags,
                        );
                        self.status = KeyboardProbeStatus::Supported(self.capabilities.clone());
                    }
                    (Some(KeyboardProbeStage::Confirming), Ok(reply)) => {
                        self.accept_confirmation(generation, &reply);
                    }
                    (_, Err(_)) => {
                        self.capabilities = KeyboardProbeCapabilities::disabled(generation.clone());
                        self.status = KeyboardProbeStatus::Malformed(self.capabilities.clone());
                        self.queue_restore();
                    }
                    (None, Ok(_)) => {}
                }
            }
            ProbeEvent::TimedOut { token, generation, .. }
            | ProbeEvent::Cancelled { token, generation, .. }
            | ProbeEvent::Closed { token, generation, .. }
                if Some(*token) == self.token
                    && generation == &self.generation
                    && is_keyboard_lifecycle(event) =>
            {
                self.request = None;
                self.token = None;
                self.stage = None;
                self.pending_reply = None;
                self.write_acknowledged = false;
                self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
                self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
                let prior_flags = self
                    .incomplete_mode
                    .as_ref()
                    .map_or(KeyboardFlags::empty(), |(_, flags)| *flags);
                self.current_flags = prior_flags;
                self.capabilities.current_flags = prior_flags;
                self.requested_flags = KeyboardFlags::empty();
                self.queue_restore();
            }
            ProbeEvent::Rejected { token, .. } if Some(*token) == self.token => {
                self.request = None;
                self.token = None;
                self.stage = None;
                self.pending_reply = None;
                self.write_acknowledged = false;
                self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
                self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
                let prior_flags = self
                    .incomplete_mode
                    .as_ref()
                    .map_or(KeyboardFlags::empty(), |(_, flags)| *flags);
                self.current_flags = prior_flags;
                self.capabilities.current_flags = prior_flags;
                self.requested_flags = KeyboardFlags::empty();
                self.queue_restore();
            }
            ProbeEvent::StaleGeneration { .. }
            | ProbeEvent::Duplicate { .. }
            | ProbeEvent::Late { .. }
            | ProbeEvent::Completed { .. }
            | ProbeEvent::TimedOut { .. }
            | ProbeEvent::Cancelled { .. }
            | ProbeEvent::Closed { .. }
            | ProbeEvent::Rejected { .. } => {}
        }
    }

    pub(super) fn refresh_status_capabilities(&mut self) {
        self.status = match &self.status {
            KeyboardProbeStatus::Pending => KeyboardProbeStatus::Pending,
            KeyboardProbeStatus::Supported(_) => {
                KeyboardProbeStatus::Supported(self.capabilities.clone())
            }
            KeyboardProbeStatus::Quiet(_) => KeyboardProbeStatus::Quiet(self.capabilities.clone()),
            KeyboardProbeStatus::Malformed(_) => {
                KeyboardProbeStatus::Malformed(self.capabilities.clone())
            }
        };
    }

    pub(super) fn request_for(
        &self,
        stage: KeyboardProbeStage,
        query: Vec<u8>,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        if query.len() > MAX_KEYBOARD_PROBE_QUERY_BYTES.saturating_add(32) {
            return Err(KeyboardProbeError::InvalidStart);
        }
        let matcher = if stage == KeyboardProbeStage::Query {
            ProbeMatcher::new(InputReplyKind::Csi, "u")?
        } else {
            ProbeMatcher::new(
                InputReplyKind::Csi,
                format!("{KEYBOARD_PROBE_MATCHER_PREFIX}{}", self.attempt),
            )?
        };
        let spec = ProbeSpec::new(
            KEYBOARD_PROBE_NAME,
            ProbeRequest {
                query_bytes: query.len(),
                deadline_ms: DEFAULT_KEYBOARD_PROBE_DEADLINE_MS,
                max_retries: 0,
                image_query_bytes: 0,
            },
            matcher,
        )?;
        Ok(KeyboardProbeRequest { generation: self.generation.clone(), query, spec })
    }

    pub(super) fn queue_restore(&mut self) {
        if let Some((generation, flags)) = self.incomplete_mode.take() {
            if self.restorations.len() < MAX_KEYBOARD_RESTORATION_QUERIES {
                self.restorations.push_back(KeyboardModeRestoration {
                    generation,
                    flags,
                    query: KITTY_KEYBOARD_CANCEL.to_vec(),
                });
            } else {
                self.incomplete_mode = Some((generation, flags));
            }
            return;
        }
        let Some(generation) = self.mode_generation.take() else { return };
        if self.restorations.len() < MAX_KEYBOARD_RESTORATION_QUERIES {
            self.restorations.push_back(KeyboardModeRestoration {
                generation,
                flags: self.negotiated_flags,
                query: KITTY_KEYBOARD_POP.to_vec(),
            });
        } else {
            self.mode_generation = Some(generation);
        }
    }
}

impl ProbeEventSink for EnhancedKeyboardProbe {
    fn probe_claim(&mut self, start: &ProbeStart) -> Option<crate::ProbeObservationKind> {
        (start.name == KEYBOARD_PROBE_NAME).then_some(crate::ProbeObservationKind::EnhancedKeyboard)
    }

    fn probe_started(&mut self, start: &ProbeStart) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = self.track_start(start);
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        self.apply_one_event(event);
    }

    fn probe_write_acknowledged(&mut self, token: ProbeToken, accepted_bytes: usize) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = self.acknowledge_write(token, accepted_bytes);
    }

    fn probe_input(&mut self, record: &TerminalInputEvent) {
        if let Some(token) = self.token {
            if same_generation(record, &self.generation) {
                if let InputEvent::Reply { kind, command, payload } = &record.event {
                    if *kind == InputReplyKind::Csi && command == "u" {
                        self.pending_reply = Some(PendingKeyboardReply {
                            token,
                            reply: parse_keyboard_probe_payload(payload),
                        });
                    }
                }
            }
        }
        if same_generation(record, &self.generation)
            && matches!(record.event, InputEvent::Error(_) | InputEvent::Eof)
        {
            self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
            self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
            self.queue_restore();
            return;
        }
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = self.observe_record(record);
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        self.set_generation(generation);
    }
}

impl crate::ProbeEventApplier for EnhancedKeyboardProbe {
    fn apply_probe_event(&mut self, event: ProbeEvent) -> bool {
        let before = (self.token, self.status.clone(), self.restorations.len());
        self.apply_one_event(&event);
        before != (self.token, self.status.clone(), self.restorations.len())
    }
}

pub(super) fn same_generation(record: &TerminalInputEvent, generation: &ProbeGeneration) -> bool {
    record.session_generation == generation.session()
        && record.route_generation == generation.route()
}

fn is_keyboard_lifecycle(event: &ProbeEvent) -> bool {
    match event {
        ProbeEvent::TimedOut { name, .. }
        | ProbeEvent::Cancelled { name, .. }
        | ProbeEvent::Closed { name, .. } => name == KEYBOARD_PROBE_NAME,
        _ => false,
    }
}
