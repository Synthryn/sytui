use super::{
    FakeTerminalAction, FakeTerminalExchange, FakeTerminalPeer, ScheduledInputKind, TerminalIo,
    TerminalIoError, action_resident_bytes,
};

impl TerminalIo for FakeTerminalPeer {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        if self.closed {
            return Err(TerminalIoError::Closed);
        }
        let Some(first) = self.pending.first_mut() else {
            return Err(TerminalIoError::WouldBlock);
        };
        if first.due_ms > self.now_ms {
            return Err(TerminalIoError::WouldBlock);
        }
        let ScheduledInputKind::Bytes { bytes, .. } = &first.kind else {
            return Err(TerminalIoError::WouldBlock);
        };
        let available = bytes.len().saturating_sub(first.offset);
        let count = available.min(buffer.len());
        if count == 0 {
            return Err(TerminalIoError::WouldBlock);
        }
        buffer[..count].copy_from_slice(&bytes[first.offset..first.offset + count]);
        first.offset += count;
        if first.offset == bytes.len() {
            let exchange = first.exchange;
            let resident_bytes = first.resident_bytes();
            self.pending.remove(0);
            self.pending_bytes = self.pending_bytes.saturating_sub(resident_bytes);
            self.mark_delivered(exchange);
        }
        Ok(count)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        if self.closed {
            return Err(TerminalIoError::Closed);
        }
        let Some(action_ref) = self.script.front() else {
            if let Some(error) = self.write_error.take() {
                return Err(error);
            }
            if self.output.len().saturating_add(bytes.len()) > self.maximum_output_bytes {
                return Err(TerminalIoError::Failed);
            }
            self.output.extend_from_slice(bytes);
            return Ok(bytes.len());
        };
        let Some(exchange_bytes) = bytes.len().checked_add(action_resident_bytes(action_ref))
        else {
            return Err(TerminalIoError::Failed);
        };
        if self.ensure_exchange(exchange_bytes).is_err() {
            return Err(TerminalIoError::Failed);
        }
        let sequence = self.next_exchange;
        self.next_exchange = self.next_exchange.saturating_add(1);
        let expected_matches = match action_ref {
            FakeTerminalAction::Reply { expected, .. } => {
                expected.as_deref().is_none_or(|expected| expected == bytes)
            }
            _ => true,
        };
        let write_error = self.write_error.take();
        let explicit_error = match action_ref {
            FakeTerminalAction::FailWrite(error) => Some(*error),
            _ => None,
        };
        let output_fits =
            self.output.len().saturating_add(bytes.len()) <= self.maximum_output_bytes;
        let plan = self.preflight_action(action_ref);
        let Some(action) = self.take_script_action() else {
            return Err(TerminalIoError::Failed);
        };
        let mut exchange = FakeTerminalExchange {
            sequence,
            at_ms: self.now_ms,
            request: bytes.to_vec(),
            action,
            accepted_bytes: 0,
            error: None,
            scheduled: 0,
            delivered: 0,
        };
        if !expected_matches {
            exchange.error = Some(TerminalIoError::Failed);
            self.push_exchange(exchange, exchange_bytes);
            return Err(TerminalIoError::Failed);
        }
        if let Some(error) = write_error {
            exchange.error = Some(error);
            self.push_exchange(exchange, exchange_bytes);
            return Err(error);
        }
        if let Some(error) = explicit_error {
            exchange.error = Some(error);
            self.push_exchange(exchange, exchange_bytes);
            return Err(error);
        }
        if !output_fits {
            exchange.error = Some(TerminalIoError::Failed);
            self.push_exchange(exchange, exchange_bytes);
            return Err(TerminalIoError::Failed);
        }
        let Ok(plan) = plan else {
            exchange.error = Some(TerminalIoError::Failed);
            self.push_exchange(exchange, exchange_bytes);
            return Err(TerminalIoError::Failed);
        };
        let session_generation = self.parser.session_generation();
        let route_generation = self.parser.route_generation().to_owned();
        self.output.extend_from_slice(bytes);
        exchange.accepted_bytes = bytes.len();
        if let FakeTerminalAction::FailFlush(error) = &exchange.action {
            self.flush_error = Some(*error);
        }
        self.schedule_action(
            sequence,
            &exchange.action,
            session_generation,
            &route_generation,
            plan,
        );
        exchange.scheduled = plan.count;
        self.push_exchange(exchange, exchange_bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        if let Some(error) = self.flush_error.take() {
            return Err(error);
        }
        if self.closed { Err(TerminalIoError::Closed) } else { Ok(()) }
    }
}
