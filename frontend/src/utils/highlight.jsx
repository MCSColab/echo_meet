/**
 * Safely highlight occurrences of `query` within `text` using <mark>.
 */
export function HighlightText({ text, query }) {
  const value = String(text || '');
  const q = String(query || '').trim();
  if (!q) return value;

  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = value.split(regex);

  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={idx} className="search-highlight">
        {part}
      </mark>
    ) : (
      part
    )
  );
}
