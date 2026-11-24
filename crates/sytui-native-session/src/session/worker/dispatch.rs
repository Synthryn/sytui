//! Routing of parsed input to registered routes, and the notifier that wakes the host.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

#[cfg(test)]
use std::sync::atomic::Ordering;

#[cfg(feature = "napi")]
use super::super::ThreadsafeFunctionCallMode;

use super::super::semantic_observables::collect_scene_handles;
#[cfg(test)]
use super::super::types::WakeDispatchHook;
#[cfg(test)]
use super::super::types::WorkerPanicPoint;
use super::super::types::{WakeHandler, WakeHandlerInner, WorkerOperationKind};
use super::super::{
    BoundedText, CallbackBinding, CallbackHandle, CallbackToken, CommandOutcome, DispatchOutcome,
    EventSequence, Rc, RefCell, SemanticDispatcher, ViewId, property_bounded_text, property_text,
};
use super::input::bound_target_handle;
use crate::{BindingError, BindingResult, TargetBinding};
use sytui_engine::Engine;
use sytui_protocol::{HostHandle, SemanticEvent as ProtocolSemanticEvent};

#[derive(Clone)]
pub(crate) struct WakeNotifier {
    pub(crate) handler: Arc<Mutex<Option<WakeHandler>>>,
    pub(crate) dispatch: Arc<Mutex<()>>,
    #[cfg(test)]
    pub(crate) hook: Option<Arc<WakeDispatchHook>>,
}

impl WakeNotifier {
    pub(crate) fn dispatch_held(&self) -> BindingResult<()> {
        self.dispatch_held_for(None)
    }

    pub(crate) fn dispatch_worker_held(&self, operation: WorkerOperationKind) -> BindingResult<()> {
        self.dispatch_held_for(Some(operation))
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn dispatch_held_for(&self, operation: Option<WorkerOperationKind>) -> BindingResult<()> {
        #[cfg(not(test))]
        let _ = operation;
        #[cfg(test)]
        if let Some(hook) = self.hook.as_ref() {
            hook.wait_if_armed();
            if let Some(operation) = operation {
                hook.panic_worker_at(operation, WorkerPanicPoint::DuringWake);
            }
        }
        let wake_handler = {
            let handler = self
                .handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler.as_ref().cloned()
        };
        if let Some(wake_handler) = wake_handler {
            match wake_handler.as_ref() {
                #[cfg(feature = "napi")]
                WakeHandlerInner::Native(wake_handler) => {
                    let _ = wake_handler.call(Ok(()), ThreadsafeFunctionCallMode::NonBlocking);
                }
                #[cfg(test)]
                WakeHandlerInner::Test(wake_count) => {
                    wake_count.fetch_add(1, Ordering::AcqRel);
                }
                #[cfg(not(feature = "napi"))]
                WakeHandlerInner::Standalone => {}
            }
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn pause_worker_before_execution(&self, operation: WorkerOperationKind) {
        if let Some(hook) = self.hook.as_ref() {
            hook.pause_worker_before_execution(operation);
        }
    }

    #[cfg(test)]
    pub(crate) fn panic_worker_at(&self, operation: WorkerOperationKind, point: WorkerPanicPoint) {
        if let Some(hook) = self.hook.as_ref() {
            hook.panic_worker_at(operation, point);
        }
    }
}

#[derive(Clone)]
pub(crate) struct NativeInputRoute {
    pub(crate) action_id: Option<String>,
    pub(crate) command: Option<BoundedText>,
    pub(crate) input_route: String,
}

pub(crate) struct RegisteredInputRoute {
    pub(crate) handle: CallbackHandle,
    pub(crate) route: NativeInputRoute,
}

pub(crate) struct EmittedCommand {
    pub(crate) action_id: String,
    pub(crate) command: BoundedText,
    pub(crate) input_route: String,
    pub(crate) target: Option<HostHandle>,
    pub(crate) token: CallbackToken,
}

pub(crate) struct NativeInputDispatch {
    pub(crate) command:
        Option<(EmittedCommand, Result<DispatchOutcome, sytui_frontend::CallbackRegistryError>)>,
    pub(crate) emitted: Option<EmittedCommand>,
    pub(crate) key: Result<DispatchOutcome, sytui_frontend::CallbackRegistryError>,
}

pub(crate) struct NativeInputDispatcher {
    pub(crate) dispatcher: SemanticDispatcher,
    pub(crate) emitted: Rc<RefCell<VecDeque<EmittedCommand>>>,
    pub(crate) routes: BTreeMap<CallbackToken, RegisteredInputRoute>,
    /// The target bindings the routes were bound under.
    target_bindings: std::sync::Arc<Vec<TargetBinding>>,
}

impl NativeInputDispatcher {
    pub(crate) fn new() -> Self {
        Self {
            dispatcher: SemanticDispatcher::new(),
            emitted: Rc::new(RefCell::new(VecDeque::new())),
            routes: BTreeMap::new(),
            target_bindings: std::sync::Arc::default(),
        }
    }

    /// Whether routes built under `target_bindings` are still the routes of this dispatcher.
    /// An unchanged binding list is the shared one, so the check costs a pointer comparison.
    pub(crate) fn bound_under(&self, target_bindings: &std::sync::Arc<Vec<TargetBinding>>) -> bool {
        self.target_bindings == *target_bindings
    }

    pub(crate) fn from_engine(
        engine: &Engine,
        target_bindings: &std::sync::Arc<Vec<TargetBinding>>,
    ) -> BindingResult<Self> {
        let mut native = Self::new();
        native.target_bindings = std::sync::Arc::clone(target_bindings);
        let handles = collect_scene_handles(engine)?;
        for handle in handles {
            let node = engine.node_ref(handle).map_err(|error| {
                BindingError::internal(format!("native callback registration failed: {error}"))
            })?;
            let Some(token) = node.callback_token() else { continue };
            let target = if target_bindings.is_empty() {
                handle
            } else {
                bound_target_handle(handle, target_bindings)?
            };
            let expected_key = property_text(node.properties(), &["inputKey"]);
            let route = NativeInputRoute {
                action_id: property_text(node.properties(), &["actionId"]),
                command: property_bounded_text(node.properties(), "commandId"),
                input_route: property_text(node.properties(), &["inputRoute"])
                    .unwrap_or_else(|| String::from("keyboard")),
            };
            let callback_route = route.clone();
            let emitted = Rc::clone(&native.emitted);
            let callback = move |event: &ProtocolSemanticEvent| {
                let ProtocolSemanticEvent::Key { target, key, .. } = event else {
                    return;
                };
                let Some(expected_key) = expected_key.as_deref() else { return };
                let Some(command) = callback_route.command.clone() else { return };
                let Some(action_id) = callback_route.action_id.clone() else { return };
                if callback_route.input_route != "keyboard" || key.as_str() != expected_key {
                    return;
                }
                emitted.borrow_mut().push_back(EmittedCommand {
                    action_id,
                    command,
                    input_route: callback_route.input_route.clone(),
                    target: *target,
                    token,
                });
            };
            let registration = native
                .dispatcher
                .register_binding(
                    CallbackBinding::new(ViewId::from_handle(target), token),
                    callback,
                )
                .map_err(|error| {
                    BindingError::invalid_input(format!(
                        "native callback registration failed: {error}"
                    ))
                })?;
            native.routes.insert(token, RegisteredInputRoute { handle: registration, route });
        }
        Ok(native)
    }

    pub(crate) fn dispatch(&self, event: ProtocolSemanticEvent) -> NativeInputDispatch {
        self.emitted.borrow_mut().clear();
        let key = self.dispatcher.dispatch_event(event);
        let emitted = self.emitted.borrow_mut().pop_front();
        NativeInputDispatch { command: None, emitted, key }
    }

    pub(crate) fn dispatch_command(
        &self,
        dispatch: &mut NativeInputDispatch,
        sequence: EventSequence,
    ) {
        let Some(emitted) = dispatch.emitted.take() else { return };
        let event = ProtocolSemanticEvent::Command {
            sequence,
            target: emitted.target,
            token: emitted.token,
            command: emitted.command.clone(),
            outcome: CommandOutcome::Accepted,
        };
        let receipt = self.dispatcher.dispatch_event(event);
        dispatch.command = Some((emitted, receipt));
    }

    pub(crate) fn route(&self, receipt: DispatchOutcome) -> Option<&NativeInputRoute> {
        let token = receipt.token()?;
        let route = self.routes.get(&token)?;
        (receipt.registration() == Some(route.handle.registration())).then_some(&route.route)
    }
}
