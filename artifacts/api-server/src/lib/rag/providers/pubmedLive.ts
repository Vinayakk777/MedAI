/**
 * PubMed Live Search — On-Demand Article Ingestion
 *
 * When a user asks a medical question, this module:
 * 1. Searches PubMed Central for relevant open-access articles
 * 2. Fetches metadata + full text
 * 3. Ingests into the RAG knowledge base (with dedup)
 *
 * This grows the knowledge base organically with user queries.
 * Articles are fetched once and reused for future queries.
 */

import { db, medicalDocumentsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { IngestionPipeline } from "../ingestion/pipeline";
import { createEmbedder } from "../embeddings/embedder";

const NCBI_BASE = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
const PUBMED_PMC = "https://www.ncbi.nlm.nih.gov/pmc";
const MAX_ARTICLES_PER_QUERY = 5;
const REQUEST_DELAY_MS = 350; // NCBI rate limit

interface PubMedArticle {
  pmcid: string;
  title: string;
  authors: string[];
  journal: string;
  pubDate: string;
  content: string;
  sourceUrl: string;
}

// ─── Check if article already exists ───

/**
 * A previously failed ingestion leaves an unindexed document behind, and the
 * checksum would otherwise make the article look "already handled" forever.
 * Those rows are cleared so the next query can retry the same article.
 */
async function articleExists(pmcid: string): Promise<boolean> {
  const checksum = `pmcid:${pmcid}`;
  const [existing] = await db
    .select({
      id: medicalDocumentsTable.id,
      isIndexed: medicalDocumentsTable.isIndexed,
      isArchived: medicalDocumentsTable.isArchived,
      chunkCount: medicalDocumentsTable.chunkCount,
    })
    .from(medicalDocumentsTable)
    .where(eq(medicalDocumentsTable.checksum, checksum))
    .limit(1);
  if (!existing) return false;

  // An archived row (deleted by an admin) must not keep blocking re-ingestion;
  // the checksum is unique, so the row has to be removed before re-adding.
  if (existing.isArchived) {
    await db
      .delete(medicalDocumentsTable)
      .where(eq(medicalDocumentsTable.id, existing.id))
      .catch(() => undefined);
    return false;
  }

  if (existing.isIndexed || (existing.chunkCount ?? 0) > 0) return true;

  // Stale, unusable row from an earlier failed run.
  await db
    .delete(medicalDocumentsTable)
    .where(eq(medicalDocumentsTable.id, existing.id))
    .catch(() => undefined);
  return false;
}

// ─── Search PubMed Central ───

/**
 * PubMed's relevance ranking works best on a short set of content words, not a
 * full natural-language question. Without this, "What does recent research say
 * about the Mediterranean diet and cardiovascular risk?" was ANDing the
 * question words and returning unrelated articles (e.g. a paediatric exercise
 * guideline), whose reference lists then became "evidence".
 */
const STOPWORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "had",
  "her", "was", "one", "our", "out", "has", "have", "what", "when", "where",
  "who", "why", "how", "does", "did", "with", "about", "from", "that", "this",
  "these", "those", "there", "their", "them", "then", "than", "into", "over",
  "such", "some", "more", "most", "much", "very", "should", "would", "could",
  "recent", "research", "study", "studies", "say", "says", "tell", "give",
  "please", "explain", "mean", "means", "risk", "risks",
]);

// Common two-word medical phrases worth searching as quoted phrases so PubMed
// returns articles about the topic rather than articles that merely mention
// each word separately.
const MEDICAL_PHRASES = [
  "heart rate", "resting heart rate", "blood pressure", "heart attack",
  "heart failure", "chest pain", "shortness of breath", "blood sugar",
  "body mass index", "type 2 diabetes", "high blood pressure", "low blood pressure",
];

export function buildSearchTerms(query: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  const lower = query.toLowerCase();

  // Extract multi-word medical phrases first (preserved as phrases).
  for (const phrase of MEDICAL_PHRASES) {
    if (lower.includes(phrase) && !seen.has(phrase)) {
      seen.add(phrase);
      terms.push(phrase);
    }
  }

  // Then single content words not already covered by a phrase.
  for (const raw of lower.replace(/[^a-z0-9\s]/g, " ").split(/\s+/)) {
    if (raw.length < 3 || STOPWORDS.has(raw) || seen.has(raw)) continue;
    const coveredByPhrase = MEDICAL_PHRASES.some((p) => p.includes(raw));
    if (coveredByPhrase) continue;
    seen.add(raw);
    terms.push(raw);
    if (terms.length >= 8) break;
  }

  return terms;
}

export function buildPhraseQueries(terms: string[]): string[] {
  const phrases = terms.filter((t) => t.includes(" "));
  const words = terms.filter((t) => !t.includes(" "));
  const queries: string[] = [];

  // 1. Each medical phrase as a quoted phrase (highest precision).
  for (const phrase of phrases) {
    queries.push(`"${phrase}"`);
  }

  // 2. All words ANDed (next precision).
  if (words.length > 0) {
    queries.push(words.join(" AND "));
  }

  // 3. Phrase + words ANDed together.
  if (phrases.length > 0 && words.length > 0) {
    queries.push([...phrases.map((p) => `"${p}"`), ...words].join(" AND "));
  }

  // 4. ORed fallback (lowest precision, keeps something rather than nothing).
  if (terms.length > 0) {
    queries.push(terms.join(" OR "));
  }

  return queries.filter(Boolean);
}

async function esearch(term: string, limit: number): Promise<string[]> {
  const url =
    `${NCBI_BASE}/esearch.fcgi?db=pmc&term=${encodeURIComponent(term)}` +
    `&retmax=${limit}&retmode=json&sort=relevance`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = (await res.json()) as any;
  return data?.esearchresult?.idlist || [];
}

async function searchPMC(query: string, limit: number): Promise<string[]> {
  const terms = buildSearchTerms(query);
  const filter = "AND open access[filter]";

  if (terms.length === 0) {
    const fallback = query.replace(/"/g, " ").trim();
    return fallback ? esearch(`${fallback} ${filter}`, limit) : [];
  }

  // Try increasingly broad queries: phrase → AND terms → phrase+words AND → OR.
  for (const q of buildPhraseQueries(terms)) {
    const ids = await esearch(`${q} ${filter}`, limit);
    if (ids.length > 0) return ids;
  }

  return [];
}

// ─── Fetch metadata ───

async function fetchSummary(pmcid: string): Promise<Omit<PubMedArticle, "content" | "sourceUrl"> | null> {
  try {
    const url = `${NCBI_BASE}/esummary.fcgi?db=pmc&id=${pmcid}&retmode=json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json() as any;
    const doc = data?.result?.[pmcid];
    if (!doc) return null;
    return {
      pmcid,
      title: doc.title || "Untitled",
      authors: (doc.authors || []).map((a: any) => a.name).filter(Boolean),
      journal: doc.fulljournalname || doc.source || "",
      pubDate: doc.pubdate || "",
    };
  } catch {
    return null;
  }
}

// ─── Fetch full text ───

async function fetchFullText(pmcid: string): Promise<string> {
  try {
    const url = `${NCBI_BASE}/efetch.fcgi?db=pmc&id=${pmcid}&rettype=xml&retmode=xml`;
    const res = await fetch(url);
    if (!res.ok) return "";
    const xml = await res.text();
    return extractText(xml);
  } catch {
    return "";
  }
}

export function extractText(xml: string): string {
  // Prefer the JATS <body> element. Everything after it lives in <back>, which
  // holds the reference list, acknowledgements and supplementary material.
  // Ingesting that section produced "evidence" such as "43 12 1521 1528
  // 10.1111/pace.14085 33020927…", which the model correctly refused to use.
  const bodyMatch = xml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  let region = bodyMatch
    ? bodyMatch[1]
    : xml.replace(/<back\b[^>]*>[\s\S]*?<\/back>/gi, " ");

  let text = region
    .replace(/<ref-list\b[^>]*>[\s\S]*?<\/ref-list>/gi, " ")
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref>/gi, " ")
    .replace(/<xref\b[^>]*>[\s\S]*?<\/xref>/gi, " ")
    .replace(
      /<(table-wrap|fig|supplementary-material)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    )
    .replace(/<[^>]+>/g, " ")
    .replace(/\[\s*(?:,\s*)*\]/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/&#\d+;/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return text.substring(0, 50000);
}

// ─── Ingest a single article ───

async function ingestArticle(article: PubMedArticle): Promise<boolean> {
  // Dedup check
  if (await articleExists(article.pmcid)) return false;

  try {
    const pipeline = new IngestionPipeline(createEmbedder());
    const result = await pipeline.ingestDocument({
      title: article.title,
      organization: "PubMed Central",
      content: article.content || article.title,
      documentType: "medical_article",
      publicationDate: article.pubDate ? new Date(article.pubDate) : undefined,
      author: article.authors.join(", "),
      tags: [article.journal, "pubmed", "live-search"],
      url: article.sourceUrl,
      sourceStatus: "cleared",
      metadata: {
        pmcid: article.pmcid,
        journal: article.journal,
        authors: article.authors,
        sourceUrl: article.sourceUrl,
        ingestedVia: "live-search",
      },
      chunkerName: "recursive_character",
    });

    if (!result.success) {
      console.warn(
        `[pubmed-live] Ingestion failed for PMC${article.pmcid}: ${result.error}${
          result.errorDetail ? ` — ${result.errorDetail}` : ""
        }`,
      );
    }
    return result.success;
  } catch (err) {
    // One broken article (or a missing embedding provider) must not abort the
    // whole batch; the next query retries it.
    console.warn(
      `[pubmed-live] Ingestion threw for PMC${article.pmcid}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return false;
  }
}

// ─── Main: Live search + ingest ───

export async function liveSearchAndIngest(query: string): Promise<{
  articlesFound: number;
  articlesIngested: number;
  articlesSkipped: number;
  pmcids: string[];
}> {
  const stats = { articlesFound: 0, articlesIngested: 0, articlesSkipped: 0, pmcids: [] as string[] };

  // Search PubMed
  const pmcids = await searchPMC(query, MAX_ARTICLES_PER_QUERY);
  stats.articlesFound = pmcids.length;

  if (pmcids.length === 0) return stats;

  let ingested = 0;
  let skipped = 0;

  for (let i = 0; i < pmcids.length; i++) {
    const pmcid = pmcids[i];
    stats.pmcids.push(pmcid);

    // Skip if already exists
    if (await articleExists(pmcid)) {
      skipped++;
      continue;
    }

    // Fetch metadata
    const meta = await fetchSummary(pmcid);
    if (!meta) continue;

    // Fetch full text
    const fullText = await fetchFullText(pmcid);

    // A missing or reference-only extraction is not usable evidence. Ingesting
    // the title alone would create a one-line "source" that cannot support an
    // answer, so skip the article and let a future query retry it.
    if (fullText.length < 800) {
      skipped++;
      continue;
    }

    const article: PubMedArticle = {
      pmcid,
      title: meta.title,
      authors: meta.authors,
      journal: meta.journal,
      pubDate: meta.pubDate,
      content: fullText,
      sourceUrl: `${PUBMED_PMC}/articles/PMC${pmcid}/`,
    };

    // Ingest
    const ok = await ingestArticle(article);
    if (ok) ingested++;
    else skipped++;

    // Rate limit
    await new Promise((r) => setTimeout(r, REQUEST_DELAY_MS));
  }

  stats.articlesIngested = ingested;
  stats.articlesSkipped = skipped;

  console.log(`[pubmed-live] query="${query.slice(0, 60)}" found=${stats.articlesFound} ingested=${stats.articlesIngested} skipped=${stats.articlesSkipped}`);

  return stats;
}
