export function compareRevisions(left, right) {
  const [leftMajor, leftMinor] = left.split(".").map(Number);
  const [rightMajor, rightMinor] = right.split(".").map(Number);
  if (leftMajor !== rightMajor) return leftMajor - rightMajor;
  return leftMinor - rightMinor;
}

export function validateRevisionUpdate(existingRevision, requestedRevision, contentChanged) {
  if (existingRevision === undefined) return;
  const targetRevision = requestedRevision ?? existingRevision;
  const revisionOrder = compareRevisions(targetRevision, existingRevision);
  if (revisionOrder < 0) {
    throw new Error(
      `component catalogue revision ${targetRevision} is not newer than existing ${existingRevision}`,
    );
  }
  if (contentChanged && (requestedRevision === undefined || revisionOrder <= 0)) {
    throw new Error(
      `component catalogue content changed at revision ${existingRevision}; pass --write ${nextRevision(existingRevision)}`,
    );
  }
}

function nextRevision(revision) {
  const [, , minor] = revision.match(/^(\d+)\.(\d+)$/u) ?? [];
  return `${revision.split(".")[0]}.${Number(minor) + 1}`;
}
