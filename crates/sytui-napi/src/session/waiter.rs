//! Settles native completions without occupying a libuv pool thread.

use std::sync::OnceLock;
use std::sync::mpsc::{Sender, channel};

use napi::JsDeferred;
use napi::bindgen_prelude::{Env, Object};

type Settlement = JsDeferred<(), fn(Env) -> napi::Result<()>>;
type Wait = Box<dyn FnOnce() + Send>;

/// One thread that waits for completions of one kind in admission order. A stalled terminal parks
/// this thread only, so the pool that serves the application's own I/O stays free. The thread ends
/// when the session object is collected.
///
/// Presentations and terminal controls must not share a waiter: a control can be queued behind a
/// commit whose presentation the host decides only after an earlier presentation has settled.
#[derive(Debug, Default)]
pub(super) struct Waiter(OnceLock<Sender<Wait>>);

impl Waiter {
    /// Returns a promise settled with the outcome of `wait`.
    pub(super) fn promise<'env>(
        &self,
        env: &'env Env,
        wait: impl FnOnce() -> napi::Result<()> + Send + 'static,
    ) -> napi::Result<Object<'env>> {
        let (deferred, promise): (Settlement, _) = env.create_deferred()?;
        let sender = self.0.get_or_init(|| {
            let (sender, receiver) = channel::<Wait>();
            std::thread::spawn(move || receiver.into_iter().for_each(|wait| wait()));
            sender
        });
        sender
            .send(Box::new(move || match wait() {
                Ok(()) => deferred.resolve(|_| Ok(())),
                Err(error) => deferred.reject(error),
            }))
            .map_err(|_| napi::Error::from_reason("native completion waiter has stopped"))?;
        Ok(promise)
    }
}
