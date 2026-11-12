export function previousExtensionVersion(entry) {
  const active = entry?.activeVersion ?? entry?.version;
  if (!Number.isInteger(active) || active < 1 || !Array.isArray(entry.versions)) return null;
  const previous = entry.versions.map(v => v.version).filter(v => Number.isInteger(v) && v > 0 && v < active);
  return previous.length ? Math.max(...previous) : null;
}
