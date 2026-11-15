use super::*;

fn runtime_session() -> Result<(Runtime, DomainHandle, SessionHandle), UiError> {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain()?;
    let session = runtime.create_session(domain)?;
    Ok((runtime, domain, session))
}

#[test]
fn authoring_batch_renders_and_retains_typed_metadata() -> Result<(), UiError> {
    let (mut runtime, _domain, session) = runtime_session()?;
    let (text, panel, binding) = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut transaction = ui.transaction()?;
        let root = transaction.root()?;
        let panel = transaction.view(root)?;
        let text = transaction.text(panel, "ready")?;
        transaction.set_property(panel, "role", "status")?;
        transaction.set_style(panel, "width", 12_i64)?;
        let binding = transaction.bind_callback(panel, CallbackToken::new(7)?)?;
        assert_eq!(binding.view(), panel);
        let receipt = transaction.commit()?;
        assert!(receipt.accepted);
        (text, panel, binding)
    };

    let event = runtime
        .drain_events(session, 1)?
        .pop()
        .ok_or(UiError::InvalidInput("transaction event was not queued"))?;
    assert!(event.frame().output_bytes() > 0);
    let engine = runtime.engine(session)?;
    assert_eq!(engine.node(text.handle())?.text(), Some("ready"));
    assert_eq!(engine.node(panel.handle())?.callback_token(), Some(binding.token()));
    Ok(())
}

#[test]
fn stale_and_foreign_views_are_rejected_before_commit() -> Result<(), UiError> {
    let (mut runtime, domain, session) = runtime_session()?;
    let second_session = runtime.create_session(domain)?;
    let mut ui = Ui::new(&mut runtime, session)?;
    let stale = {
        let mut transaction = ui.transaction()?;
        transaction.root()?
    };
    let foreign = ViewId::from_handle(HostHandle::new(
        second_session.session_id(),
        NodeId::new(1)?,
        NodeGeneration::new(1)?,
    ));

    let mut transaction = ui.transaction()?;
    assert!(matches!(transaction.set_text(stale, "stale"), Err(UiError::StaleHandle(_))));
    assert!(matches!(transaction.set_text(foreign, "foreign"), Err(UiError::ForeignHandle { .. })));
    Ok(())
}

#[test]
fn rejected_commit_does_not_publish_partial_scene() -> Result<(), UiError> {
    let (mut runtime, _domain, session) = runtime_session()?;
    let mut ui = Ui::new(&mut runtime, session)?;
    let mut transaction = ui.transaction()?;
    let root = transaction.root()?;
    transaction.set_text(root, "invalid on root is still bounded")?;
    let missing = ViewId::from_handle(HostHandle::new(
        session.session_id(),
        NodeId::new(99)?,
        NodeGeneration::new(1)?,
    ));
    assert!(matches!(
        transaction.set_property(missing, "role", true),
        Err(UiError::StaleHandle(_))
    ));
    drop(transaction);
    assert_eq!(ui.runtime().pending_events(session)?, 0);
    Ok(())
}

#[test]
fn dropped_transaction_reservations_are_stale_after_later_commit() -> Result<(), UiError> {
    let (mut runtime, domain, session) = runtime_session()?;
    let abandoned = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut transaction = ui.transaction()?;
        transaction.root()?
    };
    let committed = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut transaction = ui.transaction()?;
        let root = transaction.root()?;
        transaction.commit()?;
        root
    };

    assert_eq!(abandoned.node_id(), committed.node_id());
    assert_ne!(abandoned.generation(), committed.generation());
    assert!(runtime.engine(session)?.node(abandoned.handle()).is_err());
    assert!(runtime.engine(session)?.node(committed.handle()).is_ok());
    runtime.close_session(session)?;
    runtime.close_domain(domain)?;
    Ok(())
}

#[test]
fn rejected_transaction_reservations_are_stale_after_later_commit() -> Result<(), UiError> {
    let (mut runtime, domain, session) = runtime_session()?;
    let rejected = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut transaction = ui.transaction()?;
        let root = transaction.root()?;
        transaction.append(root, root)?;
        assert!(transaction.commit().is_err());
        root
    };
    let committed = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut transaction = ui.transaction()?;
        let root = transaction.root()?;
        transaction.commit()?;
        root
    };

    assert_eq!(rejected.node_id(), committed.node_id());
    assert_ne!(rejected.generation(), committed.generation());
    assert!(runtime.engine(session)?.node(rejected.handle()).is_err());
    assert!(runtime.engine(session)?.node(committed.handle()).is_ok());
    runtime.close_session(session)?;
    runtime.close_domain(domain)?;
    Ok(())
}

#[test]
fn maximum_transaction_reservations_are_unique_with_one_allocation_per_create()
-> Result<(), UiError> {
    let (mut runtime, domain, session) = runtime_session()?;
    let count = MAX_RECORDS as usize - 1;
    let handles = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut transaction = ui.transaction()?;
        let mut handles = BTreeSet::new();
        for _ in 0..count {
            assert!(handles.insert(transaction.root()?));
        }
        assert_eq!(transaction.operations().len(), count);
        assert_eq!(transaction.reserved.len(), count);
        handles
    };

    assert_eq!(handles.len(), count);
    let first = handles.iter().next().copied().ok_or(UiError::NodeExhausted)?;
    assert!(runtime.engine(session)?.node(first.handle()).is_err());
    runtime.close_session(session)?;
    runtime.close_domain(domain)?;
    Ok(())
}

#[test]
fn reattach_preserves_detached_handles_and_high_water_allocation() -> Result<(), UiError> {
    let (mut runtime, domain, session) = runtime_session()?;
    let (root, detached) = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut create = ui.transaction()?;
        let root = create.root()?;
        let detached = create.view(root)?;
        create.commit()?;

        let mut remove = ui.transaction()?;
        remove.remove(root, detached)?;
        remove.commit()?;
        (root, detached)
    };

    let (new_view, receipt) = {
        let mut reattached = Ui::new(&mut runtime, session)?;
        let mut transaction = reattached.transaction()?;
        let new_view = transaction.view(root)?;
        let receipt = transaction.commit()?;
        (new_view, receipt)
    };

    assert!(receipt.accepted);
    assert_eq!(detached.generation(), new_view.generation());
    assert!(new_view.node_id().get() > detached.node_id().get());
    assert!(runtime.engine(session)?.node(detached.handle()).is_ok());
    assert!(runtime.engine(session)?.node(new_view.handle()).is_ok());
    runtime.close_session(session)?;
    runtime.close_domain(domain)?;
    Ok(())
}

#[test]
fn reattach_reuses_deleted_slot_with_next_generation() -> Result<(), UiError> {
    let (mut runtime, domain, session) = runtime_session()?;
    let (root, deleted) = {
        let mut ui = Ui::new(&mut runtime, session)?;
        let mut create = ui.transaction()?;
        let root = create.root()?;
        let deleted = create.view(root)?;
        create.commit()?;

        let mut delete = ui.transaction()?;
        delete.delete(deleted)?;
        delete.commit()?;
        (root, deleted)
    };

    let (reused, receipt) = {
        let mut reattached = Ui::new(&mut runtime, session)?;
        let mut transaction = reattached.transaction()?;
        let reused = transaction.view(root)?;
        let receipt = transaction.commit()?;
        (reused, receipt)
    };

    assert!(receipt.accepted);
    assert_eq!(reused.node_id(), deleted.node_id());
    assert_eq!(reused.generation().get(), deleted.generation().get() + 1);
    assert!(runtime.engine(session)?.node(reused.handle()).is_ok());
    assert!(runtime.engine(session)?.node(deleted.handle()).is_err());
    runtime.close_session(session)?;
    runtime.close_domain(domain)?;
    Ok(())
}
