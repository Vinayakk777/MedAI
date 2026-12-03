import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  BookOpen,
  Building2,
  Calendar,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Eye,
  FileSearch,
  FileText,
  Loader2,
  Paperclip,
  Quote,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  formatPageLabel,
  safeSourceHref,
  sourceTypeLabel,
  type SourceReference,
} from "../../lib/citations";
import { getAccessToken } from "../../lib/auth-token";

interface SourceReferencesPanelProps {
  sources: SourceReference[];
  basis?: string;
  compact?: boolean;
  defaultOpen?: boolean;
}

const kindBadgeClass =
  "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[8px] font-medium";

/**
 * Chat-facing source list. Shared knowledge-base sources and the user's own
 * attachments are labelled separately; links are only rendered when the
 * footer (or the user's own message) supplied a safe URL.
 *
 * Each card shows where the passage came from ("PubMed Live"), the exact
 * quoted context, and opens an in-app viewer so the user can read the source
 * (including the original uploaded PDF/image) without leaving the chat.
 */
export function SourceReferencesPanel({
  sources,
  basis,
  compact,
  defaultOpen = true,
}: SourceReferencesPanelProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [active, setActive] = useState<SourceReference | null>(null);
  const rawId = useId();
  const panelId = `sources-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const hasShared = sources.some((source) => source.kind === "shared");
  const hasAttachment = sources.some((source) => source.kind === "attachment");

  return (
    <div className="mt-3 rounded-xl border border-white/5 bg-white/[0.03]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={panelId}
        className={`w-full flex items-center justify-between gap-2 rounded-xl text-left transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
          compact ? "px-2.5 py-2" : "px-3 py-2.5"
        }`}
      >
        <span className="flex min-w-0 items-center gap-2">
          <ShieldCheck className="w-3.5 h-3.5 flex-shrink-0 text-cyan-400" />
          <span className="text-xs font-semibold text-foreground">Sources</span>
          <span className="rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground/70">
            {sources.length}
          </span>
        </span>
        {open ? (
          <ChevronUp className="w-3.5 h-3.5 flex-shrink-0 text-muted-foreground/40" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 flex-shrink-0 text-muted-foreground/40" />
        )}
      </button>

      {open && (
        <div id={panelId} className="space-y-2 px-2.5 pb-2.5">
          {sources.length === 0 ? (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/20 bg-amber-500/10 p-2.5">
              <FileSearch className="mt-0.5 w-3.5 h-3.5 flex-shrink-0 text-amber-400" />
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                No evidence was found for this query. The AI response is based
                on general medical knowledge. This is informational and is not
                a diagnosis.
              </p>
            </div>
          ) : (
            <>
              {hasShared && hasAttachment && (
                <p className="px-0.5 text-[9px] leading-relaxed text-muted-foreground/40">
                  Shared sources come from MedAI's medical knowledge base. Your
                  attachments stay private to this conversation.
                </p>
              )}
              {sources.map((source) => (
                <SourceCard
                  key={source.key}
                  source={source}
                  onOpen={() => setActive(source)}
                />
              ))}
            </>
          )}

          {basis && (
            <p className="px-0.5 pt-0.5 text-[9px] leading-relaxed text-muted-foreground/40">
              {basis}
            </p>
          )}
        </div>
      )}

      {active && (
        <SourceViewerDialog source={active} onClose={() => setActive(null)} />
      )}
    </div>
  );
}

function SourceCard({
  source,
  onOpen,
}: {
  source: SourceReference;
  onOpen: () => void;
}) {
  const isAttachment = source.kind === "attachment";
  const href = safeSourceHref(source.url);
  const pageLabel = formatPageLabel(source.pages);
  const Icon = isAttachment ? Paperclip : Building2;
  const firstSnippet = source.snippets[0];

  return (
    <div className="rounded-lg border border-white/5 bg-background/40 p-2.5">
      <div className="flex items-start gap-2">
        <Icon className="mt-0.5 w-3.5 h-3.5 flex-shrink-0 text-muted-foreground/60" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1">
            <span
              className={`${kindBadgeClass} ${
                isAttachment
                  ? "border-violet-500/20 bg-violet-500/10 text-violet-300"
                  : "border-cyan-500/20 bg-cyan-500/10 text-cyan-300"
              }`}
            >
              {sourceTypeLabel(source.kind)}
            </span>
            {source.origin && (
              <span
                className={`${kindBadgeClass} border-emerald-500/20 bg-emerald-500/10 text-emerald-300`}
              >
                <BookOpen className="w-2.5 h-2.5" />
                {source.origin}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={onOpen}
            aria-label={`View source ${source.title}`}
            className="mt-1 inline-flex max-w-full items-start gap-1 rounded text-left text-xs font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <span className="break-words">{source.title}</span>
            <Eye className="mt-0.5 w-3 h-3 flex-shrink-0" />
          </button>

          {(source.journal ||
            source.publicationYear ||
            pageLabel ||
            source.charStart !== undefined ||
            source.section ||
            source.confidence ||
            source.pmcid) && (
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[9px] text-muted-foreground/60">
              {source.journal && (
                <span className="italic">{source.journal}</span>
              )}
              {source.publicationYear && (
                <span className="inline-flex items-center gap-1">
                  <Calendar className="w-2.5 h-2.5" />
                  {source.publicationYear}
                </span>
              )}
              {pageLabel && (
                <span className="inline-flex items-center gap-1">
                  <FileText className="w-2.5 h-2.5" />
                  {pageLabel}
                </span>
              )}
              {source.charStart !== undefined && source.charEnd !== undefined && (
                <span className="inline-flex items-center gap-1">
                  <Quote className="w-2.5 h-2.5" />
                  chars {source.charStart}–{source.charEnd}
                </span>
              )}
              {source.section && (
                <span className="truncate">Section: {source.section}</span>
              )}
              {source.confidence && (
                <span
                  className={
                    source.confidence === "high"
                      ? "text-emerald-400"
                      : source.confidence === "moderate"
                        ? "text-amber-400"
                        : "text-rose-400"
                  }
                >
                  {source.confidence} confidence
                </span>
              )}
              {source.pmcid && <span>PMCID {source.pmcid}</span>}
            </div>
          )}

          {firstSnippet && (
            <button
              type="button"
              onClick={onOpen}
              className="mt-1.5 flex w-full items-start gap-1.5 rounded border-l-2 border-cyan-500/30 bg-cyan-500/[0.04] px-2 py-1.5 text-left transition-colors hover:bg-cyan-500/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <Quote className="mt-0.5 w-2.5 h-2.5 flex-shrink-0 text-cyan-400/70" />
              <span className="line-clamp-2 text-[10px] leading-relaxed text-muted-foreground/70">
                {firstSnippet.page ? `Page ${firstSnippet.page}: ` : ""}
                {firstSnippet.text}
              </span>
            </button>
          )}

          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex items-center gap-1 rounded text-[9px] font-medium text-primary/80 transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <Eye className="w-2.5 h-2.5" />
              View context & document
            </button>
            {href && !isAttachment && (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${source.title}`}
                className="inline-flex items-center gap-1 rounded text-[9px] font-medium text-muted-foreground/60 transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <ExternalLink className="w-2.5 h-2.5" />
                Open original
              </a>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Fetches an authenticated attachment as a blob URL. The API requires a
 * bearer token, so a plain `<iframe src="/api/images/…">` would 401; the blob
 * keeps the document viewer working without weakening the route.
 */
function useAttachmentBlob(source: SourceReference | null) {
  const [state, setState] = useState<{
    url?: string;
    loading: boolean;
    error?: boolean;
  }>({ loading: false });

  useEffect(() => {
    if (!source || source.kind !== "attachment" || !source.url) return;
    let cancelled = false;
    let objectUrl: string | undefined;

    setState({ loading: true });
    (async () => {
      try {
        const token = await getAccessToken();
        const response = await fetch(source.url!, {
          headers: token ? { authorization: `Bearer ${token}` } : undefined,
        });
        if (!response.ok) throw new Error(String(response.status));
        const blob = await response.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ url: objectUrl, loading: false });
      } catch {
        if (!cancelled) setState({ loading: false, error: true });
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [source]);

  return state;
}

function isPdf(source: SourceReference): boolean {
  return (
    source.mimeType === "application/pdf" ||
    /\.pdf($|\?)/i.test(source.title) ||
    /\.pdf($|\?)/i.test(source.url ?? "")
  );
}

function SourceViewerDialog({
  source,
  onClose,
}: {
  source: SourceReference;
  onClose: () => void;
}) {
  const href = safeSourceHref(source.url);
  const blob = useAttachmentBlob(source);
  const pageLabel = formatPageLabel(source.pages);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const dialog = (
    <div
      className="fixed inset-0 z-[100] flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Source viewer: ${source.title}`}
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-white/10 bg-card shadow-2xl sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-white/5 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={`${kindBadgeClass} ${
                  source.kind === "attachment"
                    ? "border-violet-500/20 bg-violet-500/10 text-violet-300"
                    : "border-cyan-500/20 bg-cyan-500/10 text-cyan-300"
                }`}
              >
                {sourceTypeLabel(source.kind)}
              </span>
              {source.origin && (
                <span
                  className={`${kindBadgeClass} border-emerald-500/20 bg-emerald-500/10 text-emerald-300`}
                >
                  <BookOpen className="w-2.5 h-2.5" />
                  {source.origin}
                </span>
              )}
            </div>
            <h2 className="mt-1 break-words text-sm font-semibold text-foreground">
              {source.title}
            </h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground/60">
              {source.journal && <span className="italic">{source.journal}</span>}
              {source.publicationYear && <span>{source.publicationYear}</span>}
              {pageLabel && <span>{pageLabel}</span>}
              {source.charStart !== undefined && source.charEnd !== undefined && (
                <span>
                  chars {source.charStart}–{source.charEnd}
                </span>
              )}
              {source.section && <span>Section: {source.section}</span>}
              {source.confidence && <span>{source.confidence} confidence</span>}
              {source.pmcid && <span>PMCID {source.pmcid}</span>}
            </div>
          </div>
          <button
            type="button"
            autoFocus
            onClick={onClose}
            aria-label="Close source viewer"
            className="rounded-lg p-1.5 text-muted-foreground/60 transition-colors hover:bg-white/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          <section>
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/60">
              <Quote className="w-3 h-3" />
              Context used for this answer
            </h3>
            {source.snippets.length > 0 ? (
              <div className="mt-2 space-y-2">
                {source.snippets.map((snippet, index) => (
                  <blockquote
                    key={`${index}-${snippet.text.slice(0, 24)}`}
                    className="rounded-lg border-l-2 border-cyan-500/40 bg-cyan-500/[0.05] px-3 py-2"
                  >
                    {snippet.page && (
                      <p className="mb-1 text-[9px] font-semibold uppercase tracking-wide text-cyan-300/70">
                        Page {snippet.page}
                      </p>
                    )}
                    <p className="text-[11px] leading-relaxed text-muted-foreground/80">
                      {snippet.text}
                    </p>
                  </blockquote>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground/60">
                The backend did not include a quoted passage for this source.
                Open the original below to read the document.
              </p>
            )}
          </section>

          <section>
            <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/60">
              <FileText className="w-3 h-3" />
              {source.kind === "attachment" ? "Your document" : "Original source"}
            </h3>

            {source.kind === "attachment" ? (
              <div className="mt-2 overflow-hidden rounded-lg border border-white/10 bg-background/60">
                {blob.loading && (
                  <p className="flex items-center gap-2 px-3 py-6 text-[11px] text-muted-foreground/60">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Loading your document…
                  </p>
                )}
                {blob.error && (
                  <p className="flex items-start gap-2 px-3 py-6 text-[11px] text-muted-foreground/60">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-amber-400" />
                    The document could not be loaded in the viewer. Refresh the
                    page and try again.
                  </p>
                )}
                {blob.url &&
                  (isPdf(source) ? (
                    <iframe
                      // Chrome's PDF viewer honours the page fragment, so the
                      // cited page opens directly.
                      src={
                        source.pages.length > 0
                          ? `${blob.url}#page=${source.pages[0]}`
                          : blob.url
                      }
                      title={source.title}
                      className="h-[58vh] w-full bg-white"
                    />
                  ) : (
                    <img
                      src={blob.url}
                      alt={source.title}
                      className="max-h-[58vh] w-full object-contain"
                    />
                  ))}
              </div>
            ) : (
              <div className="mt-2 rounded-lg border border-white/10 bg-background/60 px-3 py-4 text-[11px] leading-relaxed text-muted-foreground/70">
                <p className="flex items-start gap-2">
                  <BookOpen className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-cyan-400/70" />
                  Shared sources are published by external organizations. The
                  quoted context above is the exact passage supplied to the
                  assistant; open the original to read the full document.
                </p>
              </div>
            )}

            {href && (
              <div className="mt-2 flex flex-wrap gap-2">
                {source.kind === "attachment" ? (
                  blob.url ? (
                    <a
                      href={blob.url}
                      download={source.title}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[10px] font-medium text-foreground transition-colors hover:bg-white/10"
                    >
                      <Download className="h-3 w-3" />
                      Download document
                    </a>
                  ) : blob.error ? (
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground/40">
                      Download unavailable
                    </span>
                  ) : (
                    // The route requires a bearer token, so a plain link would
                    // 401. Only offer the download once the authenticated blob
                    // has loaded.
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[10px] font-medium text-muted-foreground/40">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Preparing download…
                    </span>
                  )
                ) : (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[10px] font-medium text-foreground transition-colors hover:bg-white/10"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Open original
                  </a>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );

  return typeof document === "undefined"
    ? dialog
    : createPortal(dialog, document.body);
}
