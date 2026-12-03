/**
 * Citation helpers for the chat UI.
 *
 * The backend appends a deterministic "Sources used" markdown footer to
 * grounded answers (see `artifacts/api-server/src/lib/rag/citationFooter.ts`).
 * The footer is the existing, persisted citation contract, so the UI parses it
 * instead of inventing a second source shape. Only metadata that actually
 * appears in the footer is surfaced; nothing is fabricated.
 *
 * Footer shape (newest):
 *   1. [PubMed Live] Title — *Journal* — (2024) — page 2 — section: Results — PMCID: PMC123 — https://…
 *      > Page 2 — the exact passage the answer could use
 *
 * Older messages have no `[origin]` prefix and no quoted lines; both remain
 * optional so previously stored conversations keep rendering.
 */

export type SourceKind = "shared" | "attachment";

export interface SourceSnippet {
  /** Verbatim evidence passage supplied by the backend. */
  text: string;
  /** 1-based page number when the snippet came from an uploaded document. */
  page?: number;
}

export interface SourceReference {
  /** Stable key for React lists. */
  key: string;
  /** 1-based position in the footer. */
  index: number;
  kind: SourceKind;
  /** Where the passage came from: "PubMed Live", the publisher, etc. */
  origin?: string;
  title: string;
  journal?: string;
  publicationYear?: number;
  pages: number[];
  /** Exact 0-based character range of the cited chunk, when supplied. */
  charStart?: number;
  charEnd?: number;
  /** Document section/chunk label, when the footer supplied one. */
  section?: string;
  /** Evidence confidence reported by the retrieval pipeline. */
  confidence?: "high" | "moderate" | "low";
  pmcid?: string;
  /** Exact quoted passages used for the answer (may be empty). */
  snippets: SourceSnippet[];
  /** Only a URL present in the footer, or the user's own attachment URL. */
  url?: string;
  /** Attachment MIME type, used to choose the right in-app viewer. */
  mimeType?: string;
}

export interface ParsedCitationFooter {
  /** The answer text with the markdown footer removed. */
  body: string;
  sources: SourceReference[];
  /** The safety/basis sentence from the footer, without markdown asterisks. */
  basis?: string;
  hadFooter: boolean;
}

export interface CitationAttachment {
  name: string;
  url: string;
  mimeType?: string;
}

const FOOTER_HEADER = "**Sources used:**";

function normaliseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function cleanTitle(value: string): string {
  return normaliseWhitespace(
    value
      .replace(/^[\s—–,;|]+/, "")
      .replace(/[\s—–,;|]+$/, ""),
  );
}

function parsePages(value: string): number[] {
  return value
    .split(",")
    .map((part) => Number.parseInt(part.trim(), 10))
    .filter((page) => Number.isFinite(page) && page > 0);
}

/** Only public web links and same-origin paths are rendered as links. */
export function safeSourceHref(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  return undefined;
}

export function sourceTypeLabel(kind: SourceKind): string {
  return kind === "attachment" ? "Your attachment" : "Shared medical source";
}

export function formatPageLabel(pages: number[]): string | undefined {
  if (pages.length === 0) return undefined;
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  return sorted.length === 1 ? `Page ${sorted[0]}` : `Pages ${sorted.join(", ")}`;
}

/** `[PubMed Live] Title — …` → { origin: "PubMed Live", rest: "Title — …" }. */
function splitOrigin(value: string): { origin?: string; rest: string } {
  const match = value.match(/^\[([^\]]{1,80})\]\s*(.*)$/);
  if (!match) return { rest: value };
  const origin = normaliseWhitespace(match[1]);
  // A bracketed first token is only treated as an origin when it looks like a
  // label, not when a title happens to start with brackets.
  if (!origin || /https?:\/\//i.test(origin)) return { rest: value };
  return { origin, rest: match[2] };
}

function parseSnippetLine(value: string): SourceSnippet | null {
  const text = value.trim();
  if (!text) return null;
  const pageMatch = text.match(/^page\s+(\d+)\s*[—–:-]\s*(.+)$/i);
  if (pageMatch) {
    return { text: pageMatch[2].trim(), page: Number.parseInt(pageMatch[1], 10) };
  }
  return { text };
}

function parseSourceLine(
  line: string,
  index: number,
  attachments: CitationAttachment[],
): SourceReference | null {
  const match = line.match(/^\s*(\d+)\.\s+(.*)$/);
  if (!match) return null;

  const footerIndex = Number.parseInt(match[1], 10) || index;
  const { origin, rest } = splitOrigin(match[2].trim());
  let remaining = rest;

  const urlMatch = remaining.match(/https?:\/\/[^\s)]+/i);
  const footerUrl = urlMatch?.[0]?.replace(/[.,;]+$/, "");
  if (urlMatch) remaining = remaining.replace(urlMatch[0], " ");

  const pmcidMatch = remaining.match(/PMCID:\s*([A-Za-z0-9]+)/i);
  const pmcid = pmcidMatch?.[1];
  if (pmcidMatch) remaining = remaining.replace(pmcidMatch[0], " ");

  const confidenceMatch = remaining.match(/\bconfidence:\s*(high|moderate|low)\b/i);
  const confidence = confidenceMatch
    ? (confidenceMatch[1].toLowerCase() as "high" | "moderate" | "low")
    : undefined;
  if (confidenceMatch) remaining = remaining.replace(confidenceMatch[0], " ");

  const pageMatch = remaining.match(/\bpages?\s+([0-9][0-9,\s]*)/i);
  const pages = pageMatch ? parsePages(pageMatch[1]) : [];
  if (pageMatch) remaining = remaining.replace(pageMatch[0], " ");

  const charMatch = remaining.match(/\bchars\s+(\d+)\s*[–-]\s*(\d+)/i);
  const charStart = charMatch ? Number.parseInt(charMatch[1], 10) : undefined;
  const charEnd = charMatch ? Number.parseInt(charMatch[2], 10) : undefined;
  if (charMatch) remaining = remaining.replace(charMatch[0], " ");

  const yearMatch = remaining.match(/\((\d{4})\)/);
  const publicationYear = yearMatch ? Number.parseInt(yearMatch[1], 10) : undefined;
  if (yearMatch) remaining = remaining.replace(yearMatch[0], " ");

  const journalMatch = remaining.match(/\*([^*]+)\*/);
  const journal = journalMatch ? normaliseWhitespace(journalMatch[1]) : undefined;
  if (journalMatch) remaining = remaining.replace(journalMatch[0], " ");

  // The footer joins metadata with an em dash. A title containing an em dash
  // is not expected, and the first non-metadata segment is the title slot.
  const segments = remaining
    .split(/\s+[—–]\s+/)
    .map((segment) => cleanTitle(segment))
    .filter(Boolean);

  let section: string | undefined;
  const titleSegments: string[] = [];
  for (const segment of segments) {
    const sectionMatch = segment.match(/^(?:section|§)\s*:?\s*(.+)$/i);
    if (sectionMatch) section = sectionMatch[1].trim();
    else titleSegments.push(segment);
  }
  const parsedTitle = titleSegments[0] ?? cleanTitle(remaining);

  const attachment = attachments.find(
    (candidate) => candidate.name.toLowerCase() === parsedTitle.toLowerCase(),
  );
  const kind: SourceKind = attachment ? "attachment" : "shared";
  const title =
    parsedTitle ||
    (kind === "attachment" ? "Attached document" : "Medical source");

  return {
    key: `${kind}:${footerIndex}:${title}:${pages.join(",")}`,
    index: footerIndex,
    kind,
    ...(origin ? { origin } : {}),
    title,
    ...(journal ? { journal } : {}),
    ...(publicationYear ? { publicationYear } : {}),
    pages,
    ...(charStart !== undefined && charEnd !== undefined
      ? { charStart, charEnd }
      : {}),
    ...(section ? { section } : {}),
    ...(confidence ? { confidence } : {}),
    ...(pmcid ? { pmcid } : {}),
    snippets: [],
    ...(safeSourceHref(attachment?.url ?? footerUrl)
      ? { url: safeSourceHref(attachment?.url ?? footerUrl) }
      : {}),
    ...(attachment?.mimeType ? { mimeType: attachment.mimeType } : {}),
  };
}

/**
 * Splits the answer body from the backend citation footer and turns each
 * footer line (plus its quoted context lines) into a source reference. If the
 * header is present but no source line can be parsed, the original content is
 * returned unchanged.
 */
export function parseCitationFooter(
  content: string,
  attachments: CitationAttachment[] = [],
): ParsedCitationFooter {
  const noFooter: ParsedCitationFooter = {
    body: content,
    sources: [],
    hadFooter: false,
  };

  const headerIndex = content.lastIndexOf(FOOTER_HEADER);
  if (headerIndex === -1) return noFooter;

  const beforeHeader = content.slice(0, headerIndex);
  const separatorMatch = beforeHeader.match(/(?:\r?\n)[ \t]*-{3,}[ \t]*\s*$/);
  if (!separatorMatch || separatorMatch.index === undefined) return noFooter;

  const footer = content.slice(headerIndex + FOOTER_HEADER.length);
  const basisMatch = footer.match(
    /\*([^*]*This response was grounded in [^*]*)\*/i,
  );
  const basis = basisMatch ? normaliseWhitespace(basisMatch[1]) : undefined;

  const sources: SourceReference[] = [];
  for (const line of footer.split(/\r?\n/)) {
    // Quoted context lines always belong to the source above them.
    const quoteMatch = line.match(/^\s*>\s?(.*)$/);
    if (quoteMatch) {
      if (sources.length > 0) {
        const snippet = parseSnippetLine(quoteMatch[1]);
        if (snippet) sources[sources.length - 1].snippets.push(snippet);
      }
      continue;
    }
    const source = parseSourceLine(line, sources.length + 1, attachments);
    if (source) sources.push(source);
  }

  if (sources.length === 0) return noFooter;

  return {
    body: beforeHeader.slice(0, separatorMatch.index).replace(/\s+$/, ""),
    sources,
    ...(basis ? { basis } : {}),
    hadFooter: true,
  };
}
