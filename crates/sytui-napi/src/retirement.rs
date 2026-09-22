//! Private descriptor-authority retirement seam for extension cleanup.

use std::path::Path;

use napi_derive::napi;
use sytui_secure_publish::{
    ExpectedIdentity, RetirementAuthority, RetirementOutcome, RetirementRequest,
    remove_attested_entry, retire,
};

use crate::BindingError;

/// A request whose paths are retained descriptor authorities, never caller
/// controlled filesystem paths.
#[derive(Debug)]
#[napi(object)]
pub struct NativeRetirementRequest {
    pub source_parent: String,
    pub source_name: String,
    pub source_device: String,
    pub source_inode: String,
    pub stage_parent: String,
    pub stage_name: String,
    pub parent_device: String,
    pub parent_inode: String,
    pub stage_device: String,
    pub stage_inode: String,
    pub authority_root: String,
    pub root_device: String,
    pub root_inode: String,
}

/// A request to remove one regular entry beneath a retained directory.
#[derive(Debug)]
#[napi(object)]
pub struct NativeEntryRemovalRequest {
    pub parent: String,
    pub name: String,
    pub device: String,
    pub inode: String,
    pub links: String,
    pub parent_device: String,
    pub parent_inode: String,
    pub authority_root: String,
    pub root_device: String,
    pub root_inode: String,
}

/// Stable outcome returned by the private retirement seam.
#[derive(Debug)]
#[napi(object)]
pub struct NativeRetirementResult {
    pub outcome: String,
    pub device: Option<String>,
    pub inode: Option<String>,
}

fn identity(device: &str, inode: &str, label: &str) -> Result<ExpectedIdentity, BindingError> {
    let device = device.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(format!("{label} device is not an unsigned 64-bit integer"))
    })?;
    let inode = inode.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(format!("{label} inode is not an unsigned 64-bit integer"))
    })?;
    Ok(ExpectedIdentity { device, inode })
}

fn result(outcome: RetirementOutcome) -> NativeRetirementResult {
    match outcome {
        RetirementOutcome::Retired { device, inode } => NativeRetirementResult {
            outcome: String::from("retired"),
            device: Some(device.to_string()),
            inode: Some(inode.to_string()),
        },
        RetirementOutcome::Removed { device, inode } => NativeRetirementResult {
            outcome: String::from("removed"),
            device: Some(device.to_string()),
            inode: Some(inode.to_string()),
        },
        RetirementOutcome::Missing => {
            NativeRetirementResult { outcome: String::from("missing"), device: None, inode: None }
        }
        RetirementOutcome::Retryable => {
            NativeRetirementResult { outcome: String::from("retryable"), device: None, inode: None }
        }
        RetirementOutcome::Preserved => {
            NativeRetirementResult { outcome: String::from("preserved"), device: None, inode: None }
        }
        RetirementOutcome::Conflict { device, inode } => NativeRetirementResult {
            outcome: String::from("conflict"),
            device: device.map(|value| value.to_string()),
            inode: inode.map(|value| value.to_string()),
        },
        RetirementOutcome::Unsupported => NativeRetirementResult {
            outcome: String::from("unsupported"),
            device: None,
            inode: None,
        },
    }
}

/// Remove one attested regular entry via its retained parent descriptor.
#[napi]
pub fn remove_entry(request: NativeEntryRemovalRequest) -> napi::Result<NativeRetirementResult> {
    let entry_identity = identity(&request.device, &request.inode, "entry")?;
    let links = request.links.parse::<u64>().map_err(|_| {
        BindingError::invalid_input("entry link count is not an unsigned 64-bit integer")
    })?;
    let parent_identity = identity(&request.parent_device, &request.parent_inode, "parent")?;
    let root_identity = identity(&request.root_device, &request.root_inode, "root")?;
    Ok(result(remove_attested_entry(
        Path::new(&request.parent),
        &request.name,
        entry_identity,
        links,
        parent_identity,
        Path::new(&request.authority_root),
        root_identity,
    )))
}

/// Retire one identity-bound entry with the host platform no-replace rename.
#[napi]
pub fn retire_entry(request: NativeRetirementRequest) -> napi::Result<NativeRetirementResult> {
    let source_identity = identity(&request.source_device, &request.source_inode, "source")?;
    let parent_identity = identity(&request.parent_device, &request.parent_inode, "parent")?;
    let stage_identity = identity(&request.stage_device, &request.stage_inode, "stage")?;
    let root_identity = identity(&request.root_device, &request.root_inode, "root")?;
    Ok(result(retire(RetirementRequest {
        source_parent: RetirementAuthority {
            path: Path::new(&request.source_parent),
            identity: parent_identity,
        },
        source_name: &request.source_name,
        source_identity,
        stage_parent: RetirementAuthority {
            path: Path::new(&request.stage_parent),
            identity: stage_identity,
        },
        stage_name: &request.stage_name,
        authority_root: RetirementAuthority {
            path: Path::new(&request.authority_root),
            identity: root_identity,
        },
    })))
}
