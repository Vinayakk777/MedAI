import type { CitationEvidence } from "./types";

const MAX_SNIPPET_CHARS = 320;
const MAX_SNIPPETS_PER_SOURCE = 2;

/**
 * The exact passage the answer was allowed to use, trimmed for display.
 *
 * Identifiers are stripped on purpose: the delivery gate scans the finished
 * response (footer included) for citation identifiers, and a quoted PMCID or
 * DOI from a snippet would otherwise be treated as a fabricated reference.
 */
export function citationSnippet(text: string): string {
  const cleaned = (text ?? "")
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\bPMC\s*\d+\b/gi, " ")
    .replace(/\bPMID:?\s*\d+\b/gi, " ")
    .replace(/\b10\.\d{4,9}\/[-._;()/:a-z0-9]+/gi, " ")
    .replace(/\bdoi\s*:?\s*/gi, " ")
    .replace(/[*_`#>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "";
  return cleaned.length > MAX_SNIPPET_CHARS
    ? `${cleaned.slice(0, MAX_SNIPPET_CHARS).trimEnd()}…`
    : cleaned;
}

/**
 * Build the human-readable "Sources used" footer appended to grounded
 * responses. Shared by the chat route and the offline RAG evaluation so both
 * validate the exact same candidate text.
 */
export interface CitationSnippet {
  text: string;
  page?: number;
}

/**
 * One representative quote per document (up to two), so the chat source list
 * can show the passage the answer was allowed to use. Quoted text is verbatim
 * evidence, never model output.
 */
function collectSnippets(citations: CitationEvidence[]): CitationSnippet[] {
  const snippets: CitationSnippet[] = [];
  const seen = new Set<string>();
  for (const citation of citations) {
    const text = citationSnippet(citation.evidenceText ?? "");
    if (!text) continue;
    const fingerprint = text.slice(0, 80).toLowerCase();
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    snippets.push({
      text,
      ...(typeof citation.pageNumber === "number" && citation.pageNumber > 0
        ? { page: citation.pageNumber }
        : {}),
    });
    if (snippets.length >= MAX_SNIPPETS_PER_SOURCE) break;
  }
  return snippets;
}

export function buildCitationFooter(citations: CitationEvidence[]): string {
  if (citations.length === 0) return "";

  const byDocument = new Map<
    string,
    { citation: CitationEvidence; pages: Set<number>; citations: CitationEvidence[] }
  >();
  for (const citation of citations) {
    let entry = byDocument.get(citation.documentId);
    if (!entry) {
      entry = { citation, pages: new Set<number>(), citations: [] };
      byDocument.set(citation.documentId, entry);
    }
    entry.citations.push(citation);
    if (typeof citation.pageNumber === "number" && citation.pageNumber > 0) {
      entry.pages.add(citation.pageNumber);
    }
  }

  const footerLines: string[] = ["", "---", "**Sources used:**"];
  let idx = 1;
  for (const [, { citation, pages, citations: documentCitations }] of byDocument) {
    const parts: string[] = [];
    const name = citation.sourceName ?? citation.guidelineName;
    if (name) parts.push(name);
    if (citation.journal) parts.push(`*${citation.journal}*`);
    if (citation.publicationDate) {
      parts.push(`(${new Date(citation.publicationDate).getFullYear()})`);
    }
    if (pages.size > 0) {
      const sorted = [...pages].sort((a, b) => a - b);
      parts.push(sorted.length === 1 ? `page ${sorted[0]}` : `pages ${sorted.join(", ")}`);
    }
    if (
      typeof citation.startOffset === "number" &&
      typeof citation.endOffset === "number" &&
      citation.endOffset > citation.startOffset
    ) {
      parts.push(`chars ${citation.startOffset}–${citation.endOffset}`);
    }
    if (citation.section) {
      // Keep the footer line parseable: metadata is em-dash separated.
      parts.push(`section: ${citation.section.replace(/[—–\r\n]+/g, "-")}`);
    }
    if (citation.confidence) parts.push(`confidence: ${citation.confidence}`);
    if (citation.pmcid) {
      // Store canonical PMCIDs so the footer renders "PMC4055759" even when the
      // source metadata omits the prefix.
      const digits = citation.pmcid.replace(/^pmc/i, "").replace(/\D/g, "");
      parts.push(`PMCID: ${digits ? `PMC${digits}` : citation.pmcid}`);
    }
    if (citation.sourceUrl) parts.push(citation.sourceUrl);

    const origin = (
      citation.origin ??
      (citation.sourceType === "attachment"
        ? "Your document"
        : citation.organization)
    )
      ?.replace(/[[\]\r\n]+/g, " ")
      .trim();
    const originPrefix = origin ? `[${origin}] ` : "";
    footerLines.push(`${idx}. ${originPrefix}${parts.join(" — ")}`);

    for (const snippet of collectSnippets(documentCitations)) {
      const pagePrefix = snippet.page ? `Page ${snippet.page} — ` : "";
      footerLines.push(`  > ${pagePrefix}${snippet.text}`);
    }
    idx++;
  }
  const hasAttachment = citations.some((citation) => citation.sourceType === "attachment");
  const hasSharedSource = citations.some((citation) => citation.sourceType !== "attachment");
  const basis = hasAttachment
    ? hasSharedSource
      ? "the attached document(s) and retrieved medical literature"
      : "the attached document(s)"
    : "retrieved medical literature";

  footerLines.push("");
  footerLines.push(
    `*This response was grounded in ${basis}. It is informational and is not a diagnosis or personalized medical advice.*`,
  );
  return footerLines.join("\n");
}
