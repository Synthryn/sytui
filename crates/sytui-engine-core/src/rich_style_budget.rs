//! Admission budget for typed rich style values and their conversion storage.

use crate::EngineResult;

/// Sparse standard-library `BTree` nodes need more than their key/value payload.
pub const BTREE_NODE_ALLOCATION_FLOOR: usize = 1_024;

/// Admission for typed rich values and their conversion storage.
/// Existing pixel-resource and terminal-output budgets remain independent.
pub trait RichStyleBudget {
    /// Reserve before creating another owner or conversion buffer.
    ///
    /// # Errors
    /// Returns an error when the shared resident limit cannot admit the allocation.
    fn reserve(&mut self, additional: usize) -> EngineResult<()>;

    /// Release storage only after its owner has dropped.
    ///
    /// # Errors
    /// Returns an error when the supplied charge is inconsistent with live ownership.
    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()>;
}

/// Which size of a buffer a budget charges.
#[derive(Clone, Copy, Debug)]
pub enum RichStyleMeasure {
    /// Allocated capacity.
    Resident,
    /// Length only, as a clone would allocate.
    Clone,
}

impl RichStyleMeasure {
    /// The element count this measure charges.
    #[must_use]
    pub const fn count(self, length: usize, capacity: usize) -> usize {
        match self {
            Self::Resident => capacity,
            Self::Clone => length,
        }
    }
}

/// The bytes `values` costs under `measure`, or `None` on overflow.
#[must_use]
pub fn vector_bytes<T>(values: &Vec<T>, measure: RichStyleMeasure) -> Option<usize> {
    measure.count(values.len(), values.capacity()).checked_mul(core::mem::size_of::<T>())
}

/// The enclosing worker owns unwind cleanup. Normal success/error paths finish
/// after their temporary buffers drop, retaining only the returned owner's charge.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct RichStyleScope<'a, 'b> {
    parent: &'a mut Option<&'b mut dyn RichStyleBudget>,
    held: usize,
}

impl<'a, 'b> RichStyleScope<'a, 'b> {
    /// A scope that holds nothing yet.
    pub fn new(parent: &'a mut Option<&'b mut dyn RichStyleBudget>) -> Self {
        Self { parent, held: 0 }
    }

    /// Track an owner's existing reservation without charging it a second time.
    pub fn with_existing(
        parent: &'a mut Option<&'b mut dyn RichStyleBudget>,
        owned: usize,
    ) -> Self {
        Self { parent, held: owned }
    }

    /// The bytes held now, for a later [`Self::settle_since`].
    #[must_use]
    pub const fn checkpoint(&self) -> usize {
        self.held
    }

    /// Release what was charged since `checkpoint`, keeping `retained` bytes.
    ///
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn settle_since(&mut self, checkpoint: usize, retained: usize) -> EngineResult<()> {
        let released = self
            .held
            .checked_sub(checkpoint)
            .and_then(|bytes| bytes.checked_sub(retained))
            .ok_or_else(|| {
                crate::EngineError::internal("rich nested ownership was not reserved")
            })?;
        self.release_after_drop(released)
    }

    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn finish(self, retained: usize) -> EngineResult<()> {
        let released = self.held.checked_sub(retained).ok_or_else(|| {
            crate::EngineError::internal("rich conversion storage was not reserved")
        })?;
        if let Some(parent) = self.parent {
            parent.release_after_drop(released)?;
        }
        Ok(())
    }
}

impl RichStyleBudget for RichStyleScope<'_, '_> {
    fn reserve(&mut self, additional: usize) -> EngineResult<()> {
        let held = self.held.checked_add(additional).ok_or_else(|| {
            crate::EngineError::invalid_input("rich conversion reservation overflowed")
        })?;
        if let Some(parent) = self.parent.as_mut() {
            parent.reserve(additional)?;
        }
        self.held = held;
        Ok(())
    }

    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()> {
        let held = self.held.checked_sub(bytes).ok_or_else(|| {
            crate::EngineError::internal("rich conversion reservation underflowed")
        })?;
        if let Some(parent) = self.parent.as_mut() {
            parent.release_after_drop(bytes)?;
        }
        self.held = held;
        Ok(())
    }
}

/// Charge a vector when it first owns rich data, and cover old/new backing
/// overlap before growth. Non-rich pixel buffers keep their existing budgets.
///
/// # Errors
///
/// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub fn reserve_rich_vector<T>(
    values: &mut Vec<T>,
    additional: usize,
    charged: &mut usize,
    budget: &mut dyn RichStyleBudget,
) -> EngineResult<()> {
    let size = core::mem::size_of::<T>();
    if size == 0 {
        return Ok(());
    }
    let required = values
        .len()
        .checked_add(additional)
        .ok_or_else(|| crate::EngineError::invalid_input("rich vector length overflowed"))?;
    let previous = values
        .capacity()
        .checked_mul(size)
        .ok_or_else(|| crate::EngineError::invalid_input("rich vector capacity overflowed"))?;
    if *charged == 0 {
        budget.reserve(previous)?;
        *charged = previous;
    }
    if required > values.capacity() {
        let minimum = if size <= 1024 { 4 } else { 1 };
        let capacity = values
            .capacity()
            .checked_mul(2)
            .ok_or_else(|| crate::EngineError::invalid_input("rich vector growth overflowed"))?
            .max(required)
            .max(minimum);
        let next = capacity
            .checked_mul(size)
            .ok_or_else(|| crate::EngineError::invalid_input("rich vector capacity overflowed"))?;
        budget.reserve(next)?;
        values
            .try_reserve_exact(capacity - values.len())
            .map_err(|_| crate::EngineError::invalid_state("rich vector allocation failed"))?;
        budget.release_after_drop(previous)?;
        *charged = next;
    }
    Ok(())
}

/// # Errors
///
/// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
pub fn reserve_rich(
    budget: &mut Option<&mut dyn RichStyleBudget>,
    bytes: usize,
) -> EngineResult<()> {
    if bytes != 0
        && let Some(owner) = budget
    {
        owner.reserve(bytes)?;
    }
    Ok(())
}

/// # Errors
///
/// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
pub fn release_rich(
    budget: &mut Option<&mut dyn RichStyleBudget>,
    bytes: usize,
) -> EngineResult<()> {
    if bytes != 0
        && let Some(owner) = budget
    {
        owner.release_after_drop(bytes)?;
    }
    Ok(())
}
