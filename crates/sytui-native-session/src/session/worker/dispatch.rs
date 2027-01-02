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
use crate::{BindingError, BindingResult, TargetBindings};
use sytui_engine::{Engine, VisitStage, count_visits};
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
            handler.clone()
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
    target_bindings: RefCell<std::sync::Arc<TargetBindings>>,
}

impl NativeInputDispatcher {
    pub(crate) fn new() -> Self {
        Self {
            dispatcher: SemanticDispatcher::new(),
            emitted: Rc::new(RefCell::new(VecDeque::new())),
            routes: BTreeMap::new(),
            target_bindings: RefCell::default(),
        }
    }

    /// Unchanged bindings are the shared `Arc`, so this usually costs a pointer comparison. A
    /// context that came whole has others, which are taken over when they bind the same: those
    /// after it share them.
    pub(crate) fn bound_under(&self, target_bindings: &std::sync::Arc<TargetBindings>) -> bool {
        let mut held = self.target_bindings.borrow_mut();
        let same = held.are_those_of(target_bindings);
        if same {
            held.clone_from(target_bindings);
        }
        same
    }

    pub(crate) fn from_engine(
        engine: &Engine,
        target_bindings: &std::sync::Arc<TargetBindings>,
    ) -> BindingResult<Self> {
        let mut native = Self::new();
        native.target_bindings = RefCell::new(std::sync::Arc::clone(target_bindings));
        if !engine.callbacks_registered() {
            return Ok(native);
        }
        let handles = collect_scene_handles(engine)?;
        count_visits(VisitStage::Routes, handles.len());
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

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::{NativeInputDispatcher, TargetBindings};

    #[test]
    fn bindings_that_came_whole_are_compared_once() {
        let bindings = |public: u64| -> Arc<TargetBindings> {
            let binding = |native: u64| crate::TargetBinding {
                public_node: native + public,
                native_node: native,
                generation: 1,
            };
            Arc::new((1..100).map(binding).collect())
        };
        let (first, whole) = (bindings(0), bindings(0));
        let routes = NativeInputDispatcher::new();
        assert!(!routes.bound_under(&first));
        routes.target_bindings.replace(first);
        assert!(routes.bound_under(&whole));
        assert!(Arc::ptr_eq(&routes.target_bindings.borrow(), &whole));
        assert!(!routes.bound_under(&bindings(1)));
        assert!(Arc::ptr_eq(&routes.target_bindings.borrow(), &whole));
    }
}
