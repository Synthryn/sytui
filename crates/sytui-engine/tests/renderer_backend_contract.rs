use std::error::Error;

use sytui_engine::{
    GraphicsBudget, GraphicsBudgetLimit, GraphicsFramePlan, GraphicsFramePlanError,
    RendererBackendError, RendererBackendKind, RendererByteEncoder, RendererCapabilities,
    RendererCapabilityEvidence, RendererEncodedFrame, RendererEncodingError,
    RendererEncodingErrorKind, RendererInput, plan_renderer_backend,
};

struct ExternalEncoder;

impl RendererByteEncoder for ExternalEncoder {
    fn conservative_encoded_size(
        &self,
        plan: &sytui_engine::RendererBackendPlan,
    ) -> Result<usize, RendererEncodingError> {
        plan.conservative_encoded_size()
            .map_err(|error| RendererEncodingError::invalid_plan(error.to_string()))
    }

    fn encode(
        &self,
        plan: &sytui_engine::RendererBackendPlan,
    ) -> Result<RendererEncodedFrame, RendererEncodingError> {
        RendererEncodedFrame::try_from_vec(
            plan.selected_backend(),
            b"external".to_vec(),
            plan.budget(),
        )
    }
}

#[test]
fn external_crate_can_plan_and_encode_through_public_boundary() -> Result<(), Box<dyn Error>> {
    let paint = sytui_engine::PaintIR::default();
    let graphics = GraphicsFramePlan::empty();
    let capabilities = RendererCapabilities::cell_only(1);
    let input = RendererInput::new(&paint, &graphics, &capabilities);
    let plan = plan_renderer_backend(RendererBackendKind::Cell, &input)?;
    let frame = plan.encode(&ExternalEncoder)?;

    assert_eq!(frame.backend(), RendererBackendKind::Cell);
    assert_eq!(frame.as_bytes(), b"external");
    assert_eq!(plan.budget(), graphics.budget());
    Ok(())
}

#[test]
fn public_encoder_factories_cover_each_error_class() -> Result<(), Box<dyn Error>> {
    let invalid = RendererEncodingError::invalid_plan("invalid");
    assert_eq!(invalid.kind(), RendererEncodingErrorKind::InvalidPlan);

    let unsupported =
        RendererEncodingError::unsupported_backend(RendererBackendKind::KittyGraphics);
    assert_eq!(unsupported.kind(), RendererEncodingErrorKind::UnsupportedBackend);

    let budget_error = match GraphicsBudget::default()
        .check_encoded_bytes(sytui_engine::MAX_GRAPHICS_ENCODED_BYTES + 1)
    {
        Ok(()) => return Err("budget test input unexpectedly passed".into()),
        Err(error) => error,
    };
    let budget = RendererEncodingError::budget(budget_error);
    assert_eq!(budget.kind(), RendererEncodingErrorKind::BudgetExceeded);
    assert_eq!(budget.budget_limit(), Some(GraphicsBudgetLimit::EncodedBytes));
    assert_eq!(budget.budget_error(), Some(budget_error));

    let frame_error = GraphicsFramePlanError::from(budget_error);
    let backend_error = RendererBackendError::from(frame_error.clone());
    assert_eq!(backend_error.budget_error(), Some(budget_error));
    let encoding_error = RendererEncodingError::from(frame_error);
    assert_eq!(encoding_error.budget_error(), Some(budget_error));

    let mismatch = RendererEncodingError::output_mismatch(
        RendererBackendKind::KittyGraphics,
        RendererBackendKind::Cell,
    );
    assert_eq!(mismatch.kind(), RendererEncodingErrorKind::OutputMismatch);

    let small = GraphicsBudget { max_encoded_bytes: 8, ..GraphicsBudget::default() };
    let frame = RendererEncodedFrame::try_new(RendererBackendKind::Cell, b"12345678", small)?;
    assert_eq!(frame.len(), 8);
    let rejected = RendererEncodedFrame::try_new(RendererBackendKind::Cell, b"123456789", small);
    assert!(matches!(
        rejected,
        Err(error) if error.kind() == RendererEncodingErrorKind::BudgetExceeded
    ));

    let _ = RendererCapabilityEvidence::supported(1);
    let _ = RendererBackendError::from(budget_error);
    Ok(())
}
