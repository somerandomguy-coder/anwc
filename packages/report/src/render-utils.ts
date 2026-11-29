import type { ReportNodeRef } from './schema.js';

/** Helpers shared by the HTML and Markdown renderers. */

export function escapeHtml(text: unknown): string {
  if (text === null || text === undefined) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeUrl(rawUrl: string, redact = false): string {
  try {
    const parsed = new URL(rawUrl);
    if (redact) {
      parsed.search = '';
      parsed.hash = '';
    }
    const href = parsed.toString();
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'data:') {
      return href;
    }
    return 'about:blank';
  } catch {
    return 'about:blank';
  }
}

export function sanitizeSource(file: string | null | undefined, redact = false): string {
  if (!file) return 'unknown source';
  let normalized = file.replace(/\\/g, '/');
  if (redact) {
    const userMatch = /^(?:\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:\/Users\/[^/]+)\/(.*)$/.exec(normalized);
    if (userMatch && userMatch[1]) normalized = userMatch[1];
  }
  return normalized;
}

export function formatSourceLoc(source: ReportNodeRef['source'], redact = false): string {
  if (!source) return 'unknown';
  const file = sanitizeSource(source.file, redact);
  return `${file}:${source.line}:${source.column}`;
}
