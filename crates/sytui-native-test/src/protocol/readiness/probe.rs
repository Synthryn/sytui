//! Probe that waits for readiness evidence from a session.

use super::super::{
    MAX_READINESS_RECEIPTS, MAX_READINESS_RESIDENT_BYTES, NativeEvent, NativeSession,
    NativeWorkerCompletionReceipt, READINESS_RECEIPT_RESIDENT_BYTES, ReadinessClock,
    ReadinessProbe, ReadinessProbeReceipt, RequestError, map_binding,
};

impl ReadinessProbe {
    pub(crate) fn enable(&mut self, session: &NativeSession) -> Result<(), RequestError> {
        if !self.enabled {
            if session.pending_events_handle().map_err(map_binding)? > 0 {
                return Err(RequestError::state(
                    "completion probe cannot start while native commits are pending",
                ));
            }
            let clock = session.enable_ready_publication_probe_handle().map_err(map_binding)?;
            self.clock = Some(ReadinessClock::new(clock));
            self.enabled = true;
        }
        Ok(())
    }

    pub(crate) fn enabled(&self) -> bool {
        self.enabled
    }

    pub(crate) fn now_micros(&self) -> u64 {
        self.clock.as_ref().map_or(0, ReadinessClock::now_micros)
    }

    pub(crate) fn preflight_admit(&self) -> Result<(), RequestError> {
        if !self.enabled {
            return Ok(());
        }
        if self.receipts.len() >= MAX_READINESS_RECEIPTS {
            return Err(RequestError::state("readiness receipt count exceeds its bound"));
        }
        let next = self
            .resident_bytes
            .checked_add(READINESS_RECEIPT_RESIDENT_BYTES)
            .ok_or_else(|| RequestError::state("readiness receipt resident size overflowed"))?;
        if next > MAX_READINESS_RESIDENT_BYTES {
            return Err(RequestError::state("readiness receipt resident bytes exceed their limit"));
        }
        Ok(())
    }

    pub(crate) fn admit(
        &mut self,
        transaction: &str,
        ready_baseline: usize,
        submitted_at_micros: u64,
    ) {
        if self.clock.is_none() {
            return;
        }
        self.receipts.push(ReadinessProbeReceipt {
            transaction: transaction.to_owned(),
            submitted_at_micros,
            ready_baseline,
            readiness_read_count: 0,
            first_ready_edge_micros: None,
            worker_ready_publication_micros: None,
            worker_completion: None,
            drain_batch_count: 0,
            drain_event_count: 0,
            drain_decode_count: 0,
        });
        self.resident_bytes = self.resident_bytes.saturating_add(READINESS_RECEIPT_RESIDENT_BYTES);
    }

    pub(crate) fn observe_ready(
        &mut self,
        session: &NativeSession,
        ready_events: usize,
    ) -> Result<(), RequestError> {
        if !self.enabled() {
            return Ok(());
        }
        let Some(clock) = self.clock.as_ref() else { return Ok(()) };
        for receipt in &mut self.receipts {
            if receipt.worker_ready_publication_micros.is_some() {
                continue;
            }
            receipt.readiness_read_count = receipt.readiness_read_count.saturating_add(1);
            if ready_events <= receipt.ready_baseline {
                continue;
            }
            let Some(publication_micros) = session
                .ready_publication_timestamp_handle(&receipt.transaction)
                .map_err(map_binding)?
            else {
                continue;
            };
            let Some(worker_completion) = session
                .worker_completion_receipt_handle(&receipt.transaction)
                .map_err(map_binding)?
            else {
                continue;
            };
            if let Some(elapsed) =
                ReadinessClock::interval_micros(receipt.submitted_at_micros, publication_micros)
            {
                receipt.worker_ready_publication_micros = Some(elapsed);
                receipt.worker_completion = Some(worker_completion);
                if receipt.first_ready_edge_micros.is_none() {
                    receipt.first_ready_edge_micros = ReadinessClock::interval_micros(
                        receipt.submitted_at_micros,
                        clock.now_micros(),
                    );
                }
            }
        }
        Ok(())
    }

    pub(crate) fn publication_timestamps(
        session: &NativeSession,
        events: &[NativeEvent],
    ) -> Result<Vec<(String, u64)>, RequestError> {
        events.iter().try_fold(Vec::new(), |mut timestamps, event| {
            if let Some(timestamp) = session
                .ready_publication_timestamp_handle(&event.transaction)
                .map_err(map_binding)?
            {
                timestamps.push((event.transaction.clone(), timestamp));
            }
            Ok(timestamps)
        })
    }

    pub(crate) fn completion_receipts(
        session: &NativeSession,
        events: &[NativeEvent],
    ) -> Result<Vec<(String, NativeWorkerCompletionReceipt)>, RequestError> {
        events.iter().try_fold(Vec::new(), |mut receipts, event| {
            if let Some(receipt) =
                session.worker_completion_receipt_handle(&event.transaction).map_err(map_binding)?
            {
                receipts.push((event.transaction.clone(), receipt));
            }
            Ok(receipts)
        })
    }

    pub(crate) fn record_drain(
        &mut self,
        events: &[NativeEvent],
        decoded_events: usize,
        publication_micros: &[(String, u64)],
        worker_completions: &[(String, NativeWorkerCompletionReceipt)],
    ) {
        if !self.enabled() {
            return;
        }
        let decoded_events = u64::try_from(decoded_events).unwrap_or(u64::MAX);
        let Some(clock) = self.clock.as_ref() else { return };
        for event in events {
            let Some(receipt) =
                self.receipts.iter_mut().find(|receipt| receipt.transaction == event.transaction)
            else {
                continue;
            };
            receipt.drain_batch_count = receipt.drain_batch_count.saturating_add(1);
            receipt.drain_event_count = receipt.drain_event_count.saturating_add(1);
            receipt.drain_decode_count =
                receipt.drain_decode_count.saturating_add(u64::from(decoded_events > 0));
            if receipt.worker_ready_publication_micros.is_none()
                && let Some((_, publication_micros)) = publication_micros
                    .iter()
                    .find(|(transaction, _)| transaction == &event.transaction)
            {
                receipt.worker_ready_publication_micros = ReadinessClock::interval_micros(
                    receipt.submitted_at_micros,
                    *publication_micros,
                );
            }
            if receipt.worker_completion.is_none() {
                receipt.worker_completion = worker_completions
                    .iter()
                    .find(|(transaction, _)| transaction == &event.transaction)
                    .map(|(_, completion)| *completion);
            }
            if receipt.first_ready_edge_micros.is_none() {
                receipt.first_ready_edge_micros = ReadinessClock::interval_micros(
                    receipt.submitted_at_micros,
                    clock.now_micros(),
                );
            }
        }
    }

    pub(crate) fn retire_prefix(
        &mut self,
        count: usize,
    ) -> Result<Vec<ReadinessProbeReceipt>, RequestError> {
        if count == 0 || count > self.receipts.len() {
            return Err(RequestError::invalid("readiness acknowledgement range is invalid"));
        }
        let resident = count
            .checked_mul(READINESS_RECEIPT_RESIDENT_BYTES)
            .ok_or_else(|| RequestError::state("readiness receipt resident size overflowed"))?;
        self.resident_bytes = self
            .resident_bytes
            .checked_sub(resident)
            .ok_or_else(|| RequestError::state("readiness receipt resident size underflowed"))?;
        Ok(self.receipts.drain(..count).collect())
    }
}
