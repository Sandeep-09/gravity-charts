// Find a drawing tool by name. Every typed word has to match; better matches come first.
export function searchTools(tools, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return tools.slice();
  return tools.map((tool, i) => {
    const name = tool.name.toLowerCase(), parts = name.split(/[^a-z0-9]+/).filter(Boolean);
    const initials = parts.map(p => p[0]).join('');
    let score = name === words.join(' ') ? -1 : 0;
    for (const w of words) {
      const s = name.startsWith(w) ? 0 : parts.some(p => p.startsWith(w)) ? 1 : initials.startsWith(w) ? 2 : name.includes(w) ? 3 : null;
      if (s == null) return null;
      score += s;
    }
    return { tool, score, i };
  }).filter(Boolean).sort((a, b) => a.score - b.score || a.i - b.i).map(r => r.tool);
}
