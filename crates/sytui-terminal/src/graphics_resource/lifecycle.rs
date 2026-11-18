use std::{collections::BTreeMap, sync::Arc};

use super::{
    admission::{GraphicsResourceInput, GraphicsResourceLimits},
    ids::{GraphicsContentHash, GraphicsResourceGeneration, GraphicsResourceKey},
    model::{
        ContentBlob, GraphicsResourceArithmetic, GraphicsResourceError, GraphicsResourceLedger,
        GraphicsResourceLedgerStats, GraphicsResourceMetadata, ResourceEntry, metadata,
    },
    validation::entry_matches,
};

impl Default for GraphicsResourceLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl GraphicsResourceLedger {
    /// Construct an empty ledger with default hard-bounded limits.
    #[must_use]
    pub fn new() -> Self {
        Self {
            limits: GraphicsResourceLimits::default(),
            resources: BTreeMap::new(),
            content: BTreeMap::new(),
            resident_bytes: 0,
            next_generation: 1,
        }
    }

    /// Construct an empty ledger with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` is invalid.
    pub fn with_limits(limits: GraphicsResourceLimits) -> Result<Self, GraphicsResourceError> {
        limits.validate()?;
        Ok(Self { limits, ..Self::new() })
    }

    /// Return the configured bounds.
    #[must_use]
    pub const fn limits(&self) -> GraphicsResourceLimits {
        self.limits
    }

    /// Admit a resource, copying bytes only after all bounds pass.
    ///
    /// Identical content shares one ledger-owned byte buffer. Reusing an
    /// application identity for different content is rejected; call
    /// [`Self::replace`] when a new generation is intended.
    ///
    /// # Errors
    ///
    /// Returns an error for invalid metadata, bounds, collisions, or failed
    /// allocation.
    pub fn insert(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        self.insert_hashed(input, None)
    }

    /// [`Self::insert`] with the digest of `input.bytes` computed ahead of the admission.
    pub(crate) fn insert_hashed(
        &mut self,
        input: GraphicsResourceInput<'_>,
        hash: Option<GraphicsContentHash>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        let hash = self.validate_input(input, hash)?;
        if let Some(existing) = self.resources.get(&input.id) {
            if entry_matches(existing.key, input, hash, &self.content) {
                let key = existing.key;
                self.retain(key)?;
                return Ok(key);
            }
            return Err(GraphicsResourceError::IdentityCollision { id: input.id });
        }
        if self.resources.len() >= self.limits.max_resources {
            return Err(GraphicsResourceError::ResourceLimitExceeded {
                actual: self.resources.len().saturating_add(1),
                maximum: self.limits.max_resources,
            });
        }

        let content_reused = self.find_content(input, hash)?;
        let generation = self.peek_generation()?;
        if content_reused {
            self.retain_content(hash, input)?;
        } else {
            self.ensure_memory(input.bytes.len())?;
            let bytes = Self::allocate_bytes(input.bytes)?;
            self.add_content(hash, input, bytes);
            self.resident_bytes += input.bytes.len();
        }
        let key = GraphicsResourceKey::new(
            input.id,
            generation,
            input.kind,
            input.format,
            input.dimensions,
            hash,
        );
        self.resources.insert(
            input.id,
            ResourceEntry { key, byte_len: input.bytes.len(), references: 1, visible: false },
        );
        self.commit_generation(generation);
        Ok(key)
    }

    /// Replace the current generation for an application identity.
    ///
    /// Replacing with identical content is idempotent. A changed resource
    /// receives a fresh generation while preserving its owner and visibility
    /// counts; every previous key becomes stale.
    ///
    /// # Errors
    ///
    /// Returns an error when the identity is missing, bounds fail, a digest
    /// collides, or allocation fails.
    pub fn replace(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        self.replace_hashed(input, None)
    }

    /// [`Self::replace`] with the digest of `input.bytes` computed ahead of the admission.
    pub(crate) fn replace_hashed(
        &mut self,
        input: GraphicsResourceInput<'_>,
        hash: Option<GraphicsContentHash>,
    ) -> Result<GraphicsResourceKey, GraphicsResourceError> {
        let hash = self.validate_input(input, hash)?;
        let Some(current) = self.resources.get(&input.id) else {
            return Err(GraphicsResourceError::Missing { id: input.id });
        };
        let current_key = current.key;
        let current_references = current.references;
        let current_visible = current.visible;
        if entry_matches(current_key, input, hash, &self.content) {
            return Ok(current_key);
        }

        let content_reused = self.find_content(input, hash)?;
        let old_content_unique = self.content_is_unique(current_key);
        let new_content_bytes = if content_reused { 0 } else { input.bytes.len() };
        let projected = self
            .resident_bytes
            .checked_sub(old_content_unique)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?
            .checked_add(new_content_bytes)
            .ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?;
        if projected > self.limits.max_bytes {
            return Err(GraphicsResourceError::MemoryLimitExceeded {
                actual: projected,
                maximum: self.limits.max_bytes,
            });
        }
        let generation = self.peek_generation()?;
        if content_reused {
            self.retain_content(hash, input)?;
        } else {
            let bytes = Self::allocate_bytes(input.bytes)?;
            self.remove_content(current_key);
            self.add_content(hash, input, bytes);
        }
        if content_reused {
            self.remove_content(current_key);
        }
        let key = GraphicsResourceKey::new(
            input.id,
            generation,
            input.kind,
            input.format,
            input.dimensions,
            hash,
        );
        self.resources.insert(
            input.id,
            ResourceEntry {
                key,
                byte_len: input.bytes.len(),
                references: current_references,
                visible: current_visible,
            },
        );
        self.resident_bytes = projected;
        self.commit_generation(generation);
        Ok(key)
    }

    /// Return metadata for an exact current key without exposing owned bytes.
    ///
    /// # Errors
    ///
    /// Returns `Missing`, `StaleGeneration`, or `IdentityCollision` when the
    /// key is not the exact current key.
    pub fn lookup(
        &self,
        key: GraphicsResourceKey,
    ) -> Result<GraphicsResourceMetadata, GraphicsResourceError> {
        let entry = self.lookup_entry(key)?;
        Ok(metadata(entry))
    }

    /// Return immutable bytes borrowed from the ledger for an exact current key.
    ///
    /// The returned slice cannot outlive `self`, so removal or clearing cannot
    /// leave an externally owned payload behind.
    ///
    /// # Errors
    ///
    /// Returns the same lookup errors as [`Self::lookup`].
    pub fn bytes(&self, key: GraphicsResourceKey) -> Result<&[u8], GraphicsResourceError> {
        let entry = self.lookup_entry(key)?;
        self.content_bytes(entry.key)
    }

    /// Add one logical owner to a current resource.
    ///
    /// # Errors
    ///
    /// Returns a lookup error for a stale key or when the reference count would
    /// overflow.
    pub fn retain(&mut self, key: GraphicsResourceKey) -> Result<(), GraphicsResourceError> {
        let id = self.lookup_entry(key)?.key.id();
        let entry = self.resources.get_mut(&id).ok_or(GraphicsResourceError::Missing { id })?;
        entry.references = entry
            .references
            .checked_add(1)
            .ok_or(GraphicsResourceError::ReferenceCountOverflow { id })?;
        Ok(())
    }

    /// Release one logical owner and reclaim content at zero references.
    ///
    /// # Errors
    ///
    /// Returns a lookup error when `key` is stale or missing.
    pub fn release(&mut self, key: GraphicsResourceKey) -> Result<(), GraphicsResourceError> {
        let current = self.lookup_entry(key)?.key;
        let remove = self.resources.get(&current.id()).is_some_and(|entry| entry.references == 1);
        if !remove {
            let entry = self
                .resources
                .get_mut(&current.id())
                .ok_or(GraphicsResourceError::Missing { id: current.id() })?;
            entry.references -= 1;
            return Ok(());
        }
        self.resources.remove(&current.id());
        self.remove_content(current);
        Ok(())
    }

    /// Mark a current resource visible or hidden without changing ownership.
    ///
    /// # Errors
    ///
    /// Returns a lookup error when `key` is stale or missing.
    pub fn set_visible(
        &mut self,
        key: GraphicsResourceKey,
        visible: bool,
    ) -> Result<(), GraphicsResourceError> {
        let id = self.lookup_entry(key)?.key.id();
        let entry = self.resources.get_mut(&id).ok_or(GraphicsResourceError::Missing { id })?;
        entry.visible = visible;
        Ok(())
    }

    /// Iterate metadata in stable application identity order.
    pub fn resources(&self) -> impl Iterator<Item = GraphicsResourceMetadata> + '_ {
        self.resources.values().map(metadata)
    }

    /// Iterate visible metadata in stable application identity order.
    pub fn visible_resources(&self) -> impl Iterator<Item = GraphicsResourceMetadata> + '_ {
        self.resources.values().filter(|entry| entry.visible).map(metadata)
    }

    /// Return the number of active application identities.
    #[must_use]
    pub fn len(&self) -> usize {
        self.resources.len()
    }

    /// Return whether no identities are active.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.resources.is_empty()
    }

    /// Return bytes owned by unique content blobs.
    #[must_use]
    pub const fn resident_bytes(&self) -> usize {
        self.resident_bytes
    }

    /// Return bounded ledger accounting.
    #[must_use]
    pub fn stats(&self) -> GraphicsResourceLedgerStats {
        let mut stats = GraphicsResourceLedgerStats {
            resources: self.resources.len(),
            unique_content: self.content.values().map(Vec::len).sum(),
            bytes: self.resident_bytes,
            ..GraphicsResourceLedgerStats::default()
        };
        for entry in self.resources.values() {
            stats.references = stats.references.saturating_add(entry.references);
            if entry.visible {
                stats.visible = stats.visible.saturating_add(1);
            }
        }
        stats
    }

    /// Remove all active resources while retaining the generation namespace.
    pub fn clear(&mut self) {
        self.resources.clear();
        self.content.clear();
        self.resident_bytes = 0;
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn allocate_bytes(bytes: &[u8]) -> Result<Arc<[u8]>, GraphicsResourceError> {
        let mut owned = Vec::new();
        owned
            .try_reserve_exact(bytes.len())
            .map_err(|_| GraphicsResourceError::AllocationFailed { bytes: bytes.len() })?;
        owned.extend_from_slice(bytes);
        Ok(Arc::from(owned.into_boxed_slice()))
    }

    fn ensure_memory(&self, bytes: usize) -> Result<(), GraphicsResourceError> {
        let actual = self.resident_bytes.checked_add(bytes).ok_or(
            GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            },
        )?;
        if actual > self.limits.max_bytes {
            return Err(GraphicsResourceError::MemoryLimitExceeded {
                actual,
                maximum: self.limits.max_bytes,
            });
        }
        Ok(())
    }

    pub(super) fn peek_generation(
        &self,
    ) -> Result<GraphicsResourceGeneration, GraphicsResourceError> {
        if self.next_generation == 0 {
            return Err(GraphicsResourceError::GenerationExhausted);
        }
        GraphicsResourceGeneration::new(self.next_generation)
    }

    fn commit_generation(&mut self, generation: GraphicsResourceGeneration) {
        self.next_generation = generation.get().checked_add(1).unwrap_or(0);
    }

    fn add_content(
        &mut self,
        hash: GraphicsContentHash,
        input: GraphicsResourceInput<'_>,
        bytes: Arc<[u8]>,
    ) {
        self.content.entry(hash).or_default().push(ContentBlob {
            kind: input.kind,
            format: input.format,
            dimensions: input.dimensions,
            bytes,
            resources: 1,
        });
    }

    fn retain_content(
        &mut self,
        hash: GraphicsContentHash,
        input: GraphicsResourceInput<'_>,
    ) -> Result<(), GraphicsResourceError> {
        let Some(blobs) = self.content.get_mut(&hash) else {
            return Err(GraphicsResourceError::ContentHashCollision);
        };
        let Some(blob) = blobs.iter_mut().find(|blob| {
            blob.kind == input.kind
                && blob.format == input.format
                && blob.dimensions == input.dimensions
                && blob.bytes.as_ref() == input.bytes
        }) else {
            return Err(GraphicsResourceError::ContentHashCollision);
        };
        blob.resources =
            blob.resources.checked_add(1).ok_or(GraphicsResourceError::ArithmeticOverflow {
                operation: GraphicsResourceArithmetic::Memory,
            })?;
        Ok(())
    }

    pub(super) fn content_is_unique(&self, key: GraphicsResourceKey) -> usize {
        self.content
            .get(&key.hash())
            .and_then(|blobs| {
                blobs.iter().find(|blob| {
                    blob.kind == key.kind()
                        && blob.format == key.format()
                        && blob.dimensions == key.dimensions()
                })
            })
            .filter(|blob| blob.resources == 1)
            .map_or(0, |blob| blob.bytes.len())
    }

    fn remove_content(&mut self, key: GraphicsResourceKey) {
        let mut remove_hash = false;
        if let Some(blobs) = self.content.get_mut(&key.hash()) {
            if let Some(index) = blobs.iter().position(|blob| {
                blob.kind == key.kind()
                    && blob.format == key.format()
                    && blob.dimensions == key.dimensions()
            }) {
                if blobs[index].resources > 1 {
                    blobs[index].resources -= 1;
                } else {
                    let blob = blobs.remove(index);
                    self.resident_bytes -= blob.bytes.len();
                    remove_hash = blobs.is_empty();
                }
            }
        }
        if remove_hash {
            self.content.remove(&key.hash());
        }
    }
}
