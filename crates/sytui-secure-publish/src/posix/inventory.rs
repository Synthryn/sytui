use super::*;

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn parse_digest(value: &str) -> Result<[u8; 32], String> {
    let bytes = value.as_bytes();
    if bytes.len() != 64 {
        return Err(integrity("expected inventory digest is not SHA-256"));
    }
    let mut digest = [0_u8; 32];
    for (slot, pair) in digest.iter_mut().zip(bytes.chunks_exact(2)) {
        let high = hex_nibble(pair[0])
            .ok_or_else(|| integrity("expected inventory digest is not hexadecimal"))?;
        let low = hex_nibble(pair[1])
            .ok_or_else(|| integrity("expected inventory digest is not hexadecimal"))?;
        *slot = (high << 4) | low;
    }
    Ok(digest)
}

fn parse_entry_identity(value: &ExpectedEntryIdentity) -> Result<(u64, u64), String> {
    let device = value
        .device
        .parse::<u64>()
        .map_err(|_| integrity("expected inventory device identity is invalid"))?;
    let inode = value
        .inode
        .parse::<u64>()
        .map_err(|_| integrity("expected inventory inode identity is invalid"))?;
    Ok((device, inode))
}

pub(super) fn parse_inventory(value: &str) -> Result<HashMap<String, ExpectedEntry>, String> {
    let inventory: ExpectedInventory =
        serde_json::from_str(value).map_err(|_| integrity("expected inventory is invalid"))?;
    if inventory.entries.is_empty() {
        return Err(integrity("expected inventory is empty"));
    }
    let mut expected = HashMap::new();
    for entry in inventory.entries {
        let _ = parse_entry_identity(&entry.identity)?;
        if entry.path.is_empty()
            || entry.path.starts_with('/')
            || entry.path.ends_with('/')
            || entry.path.split('/').any(|part| part.is_empty() || part == "." || part == "..")
        {
            return Err(integrity("expected inventory contains an invalid path"));
        }
        match entry.kind {
            ExpectedKind::Directory if entry.bytes.is_some() || entry.sha256.is_some() => {
                return Err(integrity("expected directory inventory entry has file metadata"));
            }
            ExpectedKind::File => {
                let bytes = entry
                    .bytes
                    .ok_or_else(|| integrity("expected file inventory entry has no size"))?;
                let digest = entry
                    .sha256
                    .as_deref()
                    .ok_or_else(|| integrity("expected file inventory entry has no digest"))?;
                parse_digest(digest)?;
                if bytes > i64::MAX as u64 {
                    return Err(integrity("expected file inventory size is too large"));
                }
            }
            ExpectedKind::Directory => {}
        }
        if expected.insert(entry.path.clone(), entry).is_some() {
            return Err(integrity("expected inventory contains a duplicate path"));
        }
    }
    Ok(expected)
}

fn observed_kind(kind: FileType) -> Result<ObservedKind, String> {
    match kind {
        FileType::Directory => Ok(ObservedKind::Directory),
        FileType::RegularFile => Ok(ObservedKind::File),
        FileType::Symlink => Err(integrity("staging contains a symlink")),
        _ => Err(integrity("staging contains an unsupported filesystem entry")),
    }
}

pub(super) fn scan_directory(
    directory: &Directory,
    prefix: &str,
    observed: &mut HashMap<String, ObservedEntry>,
) -> Result<(), String> {
    let entries = read_entries(directory)?;
    let before_names = sorted_names(&entries);
    for name in &entries {
        directory.ensure()?;
        let relative = relative_name(prefix, name)?;
        let stat = stat_entry(directory, name, "validating staging entry")?;
        let identity = Identity::from_stat(&stat);
        match observed_kind(identity.kind)? {
            ObservedKind::Directory => {
                let child = directory.open_child(name, "opening staging directory")?;
                if child.node.identity != identity {
                    return Err(integrity("staging directory descriptor identity changed"));
                }
                if observed
                    .insert(
                        relative.clone(),
                        ObservedEntry {
                            kind: ObservedKind::Directory,
                            identity,
                            bytes: 0,
                            digest: [0; 32],
                        },
                    )
                    .is_some()
                {
                    return Err(integrity("staging inventory contains a duplicate path"));
                }
                scan_directory(&child, &relative, observed)?;
                child.ensure()?;
                directory.assert_child(name, child.node.identity)?;
            }
            ObservedKind::File => {
                #[cfg(test)]
                run_after_file_stat_hook();
                let fd = openat(directory.node.fd.as_ref(), name, file_read_flags(), Mode::empty())
                    .map_err(|error| system("opening staging file", error))?;
                let opened = Identity::from_stat(&stat_fd(&fd, "checking staging file")?);
                if opened.kind != FileType::RegularFile || opened != identity {
                    return Err(integrity("staging file was replaced while opening"));
                }
                let (digest, bytes) = hash_fd(&fd, "hashing staging file")?;
                let after = Identity::from_stat(&stat_fd(&fd, "checking staging file after hash")?);
                if after != opened {
                    return Err(integrity("staging file was replaced while hashing"));
                }
                directory.assert_child(name, opened)?;
                if observed
                    .insert(
                        relative,
                        ObservedEntry { kind: ObservedKind::File, identity: opened, bytes, digest },
                    )
                    .is_some()
                {
                    return Err(integrity("staging inventory contains a duplicate path"));
                }
            }
        }
    }
    directory.ensure()?;
    if sorted_names(&read_entries(directory)?) != before_names {
        return Err(integrity("staging inventory changed during validation"));
    }
    Ok(())
}

pub(super) fn compare_inventory(
    observed: &HashMap<String, ObservedEntry>,
    expected: &HashMap<String, ExpectedEntry>,
    compare_identity: bool,
) -> Result<(), String> {
    if observed.len() != expected.len() {
        return Err(integrity("staging inventory differs from the validated closure"));
    }
    for (path, expected_entry) in expected {
        let Some(actual) = observed.get(path) else {
            return Err(integrity("staging inventory is missing a validated entry"));
        };
        if compare_identity {
            let (device, inode) = parse_entry_identity(&expected_entry.identity)?;
            if actual.identity.device != device || actual.identity.inode != inode {
                return Err(integrity(
                    "staging inventory entry identity differs from the validated closure",
                ));
            }
        }
        match (&expected_entry.kind, actual.kind) {
            (ExpectedKind::Directory, ObservedKind::Directory) => {}
            (ExpectedKind::File, ObservedKind::File) => {
                let bytes =
                    expected_entry.bytes.ok_or_else(|| integrity("expected file size missing"))?;
                let digest = parse_digest(
                    expected_entry
                        .sha256
                        .as_deref()
                        .ok_or_else(|| integrity("expected file digest missing"))?,
                )?;
                if actual.bytes != bytes || actual.digest != digest {
                    return Err(integrity("staging file bytes differ from the validated closure"));
                }
            }
            _ => return Err(integrity("staging inventory entry changed type")),
        }
    }
    Ok(())
}

fn direct_child_count(inventory: &HashMap<String, ObservedEntry>, prefix: &str) -> usize {
    inventory
        .keys()
        .filter(|path| {
            let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
            parent == prefix
        })
        .count()
}

pub(super) fn assert_directory_children(
    directory: &Directory,
    prefix: &str,
    inventory: &HashMap<String, ObservedEntry>,
) -> Result<Vec<CString>, String> {
    let entries = read_entries(directory)?;
    if entries.len() != direct_child_count(inventory, prefix) {
        return Err(integrity("staging directory gained or lost an entry"));
    }
    for name in &entries {
        let relative = relative_name(prefix, name)?;
        let Some(expected) = inventory.get(&relative) else {
            return Err(integrity("staging directory gained an unvalidated entry"));
        };
        let stat = stat_entry(directory, name, "checking staging inventory entry")?;
        let actual = Identity::from_stat(&stat);
        if actual != expected.identity {
            return Err(integrity("staging inventory entry was replaced after validation"));
        }
    }
    Ok(entries)
}
