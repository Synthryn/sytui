use super::{
    NativeHostRouteWitness, NativeMouseModeRestoreStatus, NativeSession, NativeTerminalControlTask,
    NativeVectorGraphicsEvidence, Task, core,
};

#[test]
fn graphics_evidence_projection_preserves_route_and_native_generations() {
    let evidence = NativeVectorGraphicsEvidence::from(core::NativeVectorGraphicsEvidence {
        route: String::from("kitty"),
        route_generation: String::from("host-generation-7"),
        epoch: String::from("host-epoch-4"),
        native_session_generation: String::from("12"),
        native_route_generation: String::from("native-graphics-3"),
        resize_generation: String::from("5"),
    });

    assert_eq!(
        evidence,
        NativeVectorGraphicsEvidence {
            route: String::from("kitty"),
            route_generation: String::from("host-generation-7"),
            epoch: String::from("host-epoch-4"),
            native_session_generation: String::from("12"),
            native_route_generation: String::from("native-graphics-3"),
            resize_generation: String::from("5"),
        }
    );
}

#[test]
fn host_route_witness_projection_preserves_exact_host_fields() {
    let witness = core::NativeHostRouteWitness::from(NativeHostRouteWitness {
        route: String::from("kitty"),
        route_generation: String::from("host-generation-a"),
        epoch: String::from("host-epoch-a"),
    });

    assert_eq!(
        witness,
        core::NativeHostRouteWitness {
            route: String::from("kitty"),
            route_generation: String::from("host-generation-a"),
            epoch: String::from("host-epoch-a"),
        }
    );
}

#[test]
fn headless_graphics_evidence_remains_unknown_before_and_after_close() {
    let session = NativeSession { inner: core::NativeSession::new_headless_handle() };

    assert_eq!(session.native_vector_graphics_evidence().expect("unknown evidence"), None);
    session.dispose().expect("dispose headless session");
    assert_eq!(session.native_vector_graphics_evidence().expect("closed evidence"), None);
}

#[test]
fn mouse_mode_task_rejects_headless_and_invalid_operations_asynchronously() {
    let session = core::NativeSession::new_headless_handle();
    let mut physical_guard = NativeTerminalControlTask::admit_mouse_mode(&session, "acquire");
    let error = Task::compute(&mut physical_guard).expect_err("headless lease rejects");
    assert!(error.to_string().contains("requires a physical terminal"));
    assert_eq!(
        NativeMouseModeRestoreStatus::from(session.mouse_mode_restore_status_handle()),
        NativeMouseModeRestoreStatus::Unknown,
    );

    let mut invalid_operation = NativeTerminalControlTask::admit_mouse_mode(&session, "toggle");
    let error = Task::compute(&mut invalid_operation).expect_err("unknown operation rejects");
    assert!(error.to_string().contains("operation is invalid"));
    session.dispose_handle().expect("dispose headless session");
}

#[test]
fn mouse_restore_status_projection_preserves_native_variants() {
    assert_eq!(
        NativeMouseModeRestoreStatus::from(core::NativeMouseModeRestoreStatus::ConfirmedRestored),
        NativeMouseModeRestoreStatus::ConfirmedRestored,
    );
    assert_eq!(
        NativeMouseModeRestoreStatus::from(core::NativeMouseModeRestoreStatus::Unknown),
        NativeMouseModeRestoreStatus::Unknown,
    );
}

#[test]
fn native_mouse_restore_status_remains_queryable_after_disposal() {
    let session = NativeSession { inner: core::NativeSession::new_headless_handle() };

    assert_eq!(session.mouse_mode_restore_status(), NativeMouseModeRestoreStatus::Unknown);
    session.dispose().expect("dispose headless session");
    assert_eq!(
        session.mouse_mode_restore_status(),
        NativeMouseModeRestoreStatus::from(session.inner.mouse_mode_restore_status_handle()),
    );
}

#[test]
fn host_route_witness_binding_rebinds_unbinds_and_rejects_malformed_values() {
    let session = NativeSession { inner: core::NativeSession::new_headless_handle() };
    let route_a = NativeHostRouteWitness {
        route: String::from("kitty"),
        route_generation: String::from("host-generation-a"),
        epoch: String::from("host-epoch-a"),
    };
    let route_b = NativeHostRouteWitness {
        route: String::from("kitty"),
        route_generation: String::from("host-generation-b"),
        epoch: String::from("host-epoch-b"),
    };

    assert!(session.bind_host_route_witness(Some(route_a.clone())).expect("bind route A"));
    assert!(
        !session.bind_host_route_witness(Some(route_a)).expect("repeated route A is unchanged")
    );
    assert!(session.bind_host_route_witness(Some(route_b)).expect("rebind route B"));
    assert!(session.bind_host_route_witness(None).expect("unbind route"));

    let malformed = NativeHostRouteWitness {
        route: String::new(),
        route_generation: String::from("host-generation-c"),
        epoch: String::from("host-epoch-c"),
    };
    assert!(session.bind_host_route_witness(Some(malformed)).is_err());
    assert_eq!(session.native_vector_graphics_evidence().expect("unknown evidence"), None);
    session.dispose().expect("dispose headless session");
}
