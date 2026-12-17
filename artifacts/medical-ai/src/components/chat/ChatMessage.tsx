import { useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  Activity,
  User,
  Copy,
  Check,
  ThumbsUp,
  ThumbsDown,
  Volume2,
  VolumeX,
  Pause,
  Play,
  ImageIcon,
  FileText,
  RotateCcw,
  Loader2,
  AlertTriangle,
  Info,
} from "lucide-react";
import { MarkdownContent } from "./MarkdownContent";
import { AnswerStatusNotice } from "./AnswerStatusNotice";
import { useSpeechSynthesis } from "@/hooks/use-speech-synthesis";
import { EvidencePanel } from "@/components/rag/EvidencePanel";
import { parseCitationFooter } from "@/lib/citations";
import { classifyAnswer } from "@/lib/answerState";
import { apiFetch } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";
import {
  getAttachmentStateView,
  type AttachmentTone,
} from "@/lib/attachmentState";

export type Attachment = {
  id: string;
  url: string;
  mimeType: string;
  name: string;
  size?: number;
  width?: number;
  height?: number;
  type?: "image" | "document";
  pageCount?: number;
  extractionStatus?: string;
  extractionError?: string | null;
};

export type Message = {
  id: string;
  role: "user" | "ai";
  content: string;
  timestamp: Date;
  attachments?: Attachment[];
  isError?: boolean;
  /** Server-assigned message id for a reply streamed in this session. */
  serverId?: string;
};

function formatTime(date: Date): string {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const attachmentToneClass: Record<AttachmentTone, string> = {
  neutral: "border-white/10 bg-white/5 text-muted-foreground/60",
  info: "border-cyan-500/20 bg-cyan-500/10 text-cyan-300",
  success: "border-emerald-500/20 bg-emerald-500/10 text-emerald-300",
  warning: "border-amber-500/20 bg-amber-500/10 text-amber-300",
  danger: "border-rose-500/20 bg-rose-500/10 text-rose-300",
};

function AttachmentStatusBadge({ attachment }: { attachment: Attachment }) {
  const view = getAttachmentStateView(attachment);
  const Icon =
    view.state === "ready"
      ? Check
      : view.state === "uploading" || view.state === "processing"
        ? Loader2
        : view.state === "partial"
          ? Info
          : AlertTriangle;
  const spinning = view.state === "uploading" || view.state === "processing";

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[8px] font-medium ${attachmentToneClass[view.tone]}`}
      title={view.description}
      aria-label={`${attachment.name}: ${view.label}. ${view.description}`}
    >
      <Icon className={`w-2.5 h-2.5 ${spinning ? "animate-spin" : ""}`} />
      {view.label}
    </span>
  );
}

interface ChatMessageProps {
  message: Message;
  isLatest?: boolean;
  onRetry?: () => void;
  /**
   * Attachments from the nearest preceding user message. Used only to resolve
   * the URL of an attachment citation; the backend still enforces ownership.
   */
  evidenceAttachments?: Attachment[];
  /** Conversation that owns this answer; required to persist feedback. */
  conversationId?: string | null;
  /** Rating already stored for this answer, restored on reload. */
  initialFeedback?: "up" | "down" | null;
}

function SpeakingEqualizer() {
  return (
    <span className="inline-flex items-end gap-[2px] h-3.5 ml-1" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          animate={{ scaleY: [0.35, 1, 0.35] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.16, ease: "easeInOut" }}
          className="w-[3px] h-full rounded-full bg-primary origin-bottom"
        />
      ))}
    </span>
  );
}

export function ChatMessage({ message, isLatest, onRetry, evidenceAttachments, conversationId, initialFeedback }: ChatMessageProps) {
  const [copied, setCopied] = useState(false);
  const [rating, setRating] = useState<"up" | "down" | null>(initialFeedback ?? null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [savingFeedback, setSavingFeedback] = useState(false);
  const [feedbackSaved, setFeedbackSaved] = useState(false);
  const { toast } = useToast();
  const speech = useSpeechSynthesis();
  const isUser = message.role === "user";
  const isSpeakingThis = speech.speakingId === message.id;
  const feedbackMessageId = message.serverId ?? message.id;
  const feedbackAllowed =
    Boolean(conversationId) &&
    !isUser &&
    !message.isError &&
    !/^(temp|err|failed)-/.test(feedbackMessageId);

  useEffect(() => {
    if (initialFeedback) setRating(initialFeedback);
  }, [initialFeedback]);

  const parsedCitations = useMemo(
    () =>
      !isUser && !message.isError
        ? parseCitationFooter(message.content, evidenceAttachments ?? [])
        : null,
    [isUser, message.isError, message.content, evidenceAttachments],
  );

  const answerKind = useMemo(
    () =>
      isUser
        ? "answered"
        : classifyAnswer(message.content, {
            isError: message.isError,
            citationCount: parsedCitations?.sources.length ?? 0,
          }),
    [isUser, message.content, message.isError, parsedCitations],
  );

  const showEvidencePanel =
    !isUser &&
    !message.isError &&
    answerKind !== "emergency" &&
    answerKind !== "safety_fallback" &&
    answerKind !== "insufficient";

  const handleCopy = () => {
    navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const submitFeedback = async (nextRating: "up" | "down", noteText?: string) => {
    if (!conversationId || savingFeedback) return;
    setSavingFeedback(true);
    try {
      await apiFetch("/api/feedback", {
        method: "POST",
        body: JSON.stringify({
          conversationId,
          messageId: feedbackMessageId,
          rating: nextRating,
          note: noteText?.trim() || undefined,
        }),
      });
      setRating(nextRating);
      setFeedbackSaved(true);
      if (nextRating === "down") {
        setNoteOpen(true);
      } else {
        setNoteOpen(false);
      }
      toast({
        title: nextRating === "up" ? "Marked helpful" : "Feedback recorded",
        description:
          nextRating === "up"
            ? "Thanks — this helps measure answer quality."
            : "Add a note if you want to explain what went wrong.",
      });
    } catch {
      toast({
        title: "Could not save feedback",
        description: "Please try again in a moment.",
        variant: "destructive",
      });
    } finally {
      setSavingFeedback(false);
    }
  };

  const toggleSpeak = () => {
    if (!speech.supported) return;
    if (isSpeakingThis) {
      if (speech.paused) speech.resume();
      else speech.pause();
    } else {
      speech.speak(message.id, message.content);
    }
  };

  const speakerLabel = !speech.supported
    ? "Voice playback not supported in this browser"
    : isSpeakingThis && speech.paused
      ? "Resume AI response"
      : isSpeakingThis
        ? "Pause AI response"
        : "Play AI response";

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] as const }}
      className={`group flex items-end gap-3 ${isUser ? "flex-row-reverse" : "flex-row"}`}
    >
      {/* Avatar */}
      {isUser ? (
        <div className="w-7 h-7 rounded-full bg-gradient-to-br from-primary/60 to-teal-600/60 border border-primary/30 flex items-center justify-center flex-shrink-0 mb-1">
          <User className="w-3.5 h-3.5 text-primary-foreground" />
        </div>
      ) : (
        <motion.div
          animate={
            isLatest
              ? { boxShadow: ["0 0 0 0 rgba(6,182,212,0.3)", "0 0 0 5px rgba(6,182,212,0)", "0 0 0 0 rgba(6,182,212,0)"] }
              : {}
          }
          transition={{ duration: 2, repeat: isLatest ? 2 : 0 }}
          className="w-7 h-7 rounded-full bg-primary/20 border border-primary/30 flex items-center justify-center flex-shrink-0 mb-1"
        >
          <Activity className="w-3.5 h-3.5 text-primary" />
        </motion.div>
      )}

      <div className={`flex flex-col gap-1 max-w-[78%] ${isUser ? "items-end" : "items-start"}`}>
        {/* Bubble */}
        {isUser ? (
          <div
            data-testid={`message-user-${message.id}`}
            className="bg-primary text-primary-foreground px-4 py-3 rounded-2xl rounded-br-sm text-sm leading-relaxed shadow-lg shadow-primary/10"
          >
            {message.attachments && message.attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-2">
                {message.attachments.map((att) => {
                  const isPdf =
                    att.type === "document" || att.mimeType === "application/pdf";
                  if (isPdf) {
                    return (
                      <a
                        key={att.id}
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open attached document ${att.name}`}
                        className="inline-flex items-center gap-2 max-w-[220px] rounded-lg border border-white/20 bg-white/10 px-2.5 py-2 text-primary-foreground hover:bg-white/15 transition-colors"
                      >
                        <FileText className="w-4 h-4 flex-shrink-0" />
                        <span className="min-w-0">
                          <span className="block text-[11px] font-medium truncate">
                            {att.name}
                          </span>
                          <span className="block text-[9px] opacity-70">
                            PDF{att.pageCount ? ` · ${att.pageCount} page${att.pageCount === 1 ? "" : "s"}` : ""}
                          </span>
                          <span className="mt-1 inline-flex">
                            <AttachmentStatusBadge attachment={att} />
                          </span>
                        </span>
                      </a>
                    );
                  }
                  return (
                    <div key={att.id} className="flex flex-col items-start gap-1">
                      <a
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`View attached image ${att.name}`}
                        className="block"
                      >
                        <img
                          src={att.url}
                          alt={att.name}
                          loading="lazy"
                          className="w-24 h-24 rounded-lg object-cover border border-white/20 shadow-md hover:opacity-90 transition-opacity"
                        />
                      </a>
                      <AttachmentStatusBadge attachment={att} />
                    </div>
                  );
                })}
              </div>
            )}
            {message.content && <span>{message.content}</span>}
          </div>
        ) : (
          <div
            data-testid={`message-ai-${message.id}`}
            className={`relative bg-card/70 border backdrop-blur-sm px-5 py-4 rounded-2xl rounded-bl-sm shadow-xl ${
              message.isError
                ? "border-rose-500/30"
                : "border-white/8"
            }`}
          >
            <div
              className={`absolute inset-0 rounded-2xl rounded-bl-sm ${
                message.isError
                  ? "bg-gradient-to-br from-rose-500/5 to-transparent"
                  : "bg-gradient-to-br from-primary/3 to-transparent"
              } pointer-events-none`}
            />
            <div className="relative z-10">
              {message.isError ? (
                <div className="flex items-start gap-2.5">
                  <VolumeX className="w-4 h-4 text-rose-400 mt-0.5 flex-shrink-0" />
                  <div className="flex-1">
                    <p className="text-sm text-muted-foreground leading-relaxed">{message.content}</p>
                    {onRetry && (
                      <button
                        onClick={onRetry}
                        aria-label="Retry message"
                        className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold text-foreground bg-white/5 border border-white/10 hover:bg-white/10 transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Retry
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  <AnswerStatusNotice kind={answerKind} />
                  <MarkdownContent
                    content={parsedCitations?.body ?? message.content}
                  />
                  {showEvidencePanel && (
                    <EvidencePanel
                      sources={parsedCitations?.sources ?? []}
                      basis={parsedCitations?.basis}
                      compact
                    />
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* Timestamp + actions */}
        <div className={`flex items-center gap-2 ${isUser ? "flex-row-reverse" : "flex-row"}`}>
          <span className="text-[10px] text-muted-foreground/40 font-medium tabular-nums">
            {formatTime(message.timestamp)}
          </span>
          {!isUser && (
            <div className="flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
              {speech.supported && !message.isError && (
                <button
                  onClick={toggleSpeak}
                  aria-label={speakerLabel}
                  title={speakerLabel}
                  className={`flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-medium transition-all ${
                    isSpeakingThis
                      ? "text-primary bg-primary/10"
                      : "text-muted-foreground/40 hover:text-muted-foreground hover:bg-white/5"
                  }`}
                >
                  {isSpeakingThis ? (
                    speech.paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />
                  ) : (
                    <Volume2 className="w-3 h-3" />
                  )}
                  <span>{isSpeakingThis ? (speech.paused ? "Resume" : "Pause") : "Listen"}</span>
                </button>
              )}
              {isSpeakingThis && <SpeakingEqualizer />}
              <button
                onClick={handleCopy}
                data-testid={`copy-message-${message.id}`}
                aria-label="Copy message"
                className="p-1 rounded-md text-muted-foreground/40 hover:text-muted-foreground hover:bg-white/5 transition-all"
              >
                {copied ? (
                  <Check className="w-3 h-3 text-emerald-400" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
              {feedbackAllowed && (
                <>
                  <button
                    onClick={() => void submitFeedback("up")}
                    disabled={savingFeedback}
                    data-testid={`feedback-up-${message.id}`}
                    aria-label="Helpful"
                    aria-pressed={rating === "up"}
                    title="Helpful"
                    className={`p-1 rounded-md transition-all disabled:opacity-50 ${rating === "up" ? "text-emerald-400" : "text-muted-foreground/40 hover:text-muted-foreground hover:bg-white/5"}`}
                  >
                    <ThumbsUp className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => void submitFeedback("down")}
                    disabled={savingFeedback}
                    data-testid={`feedback-down-${message.id}`}
                    aria-label="Not helpful"
                    aria-pressed={rating === "down"}
                    title="Not helpful"
                    className={`p-1 rounded-md transition-all disabled:opacity-50 ${rating === "down" ? "text-rose-400" : "text-muted-foreground/40 hover:text-muted-foreground hover:bg-white/5"}`}
                  >
                    <ThumbsDown className="w-3 h-3" />
                  </button>
                </>
              )}
              {feedbackSaved && (
                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-400/80">
                  <Check className="w-3 h-3" />
                  Saved
                </span>
              )}
            </div>
          )}
        </div>

        {noteOpen && feedbackAllowed && (
          <div
            className={`w-full max-w-sm rounded-xl border border-white/10 bg-card/80 p-2.5 ${isUser ? "self-end" : "self-start"}`}
            data-testid={`feedback-note-panel-${message.id}`}
          >
            <label
              htmlFor={`feedback-note-${message.id}`}
              className="block text-[10px] font-medium text-muted-foreground/70 mb-1.5"
            >
              What was wrong? (optional)
            </label>
            <textarea
              id={`feedback-note-${message.id}`}
              data-testid={`feedback-note-${message.id}`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={1000}
              placeholder="Wrong, unsafe, too vague, not about my question…"
              className="w-full resize-none rounded-lg border border-white/10 bg-background/60 px-2 py-1.5 text-[11px] text-foreground placeholder:text-muted-foreground/30 focus:outline-none focus:border-primary/40"
            />
            <div className="mt-1.5 flex items-center justify-end gap-1.5">
              <button
                onClick={() => {
                  setNoteOpen(false);
                  setNote("");
                }}
                className="px-2 py-1 rounded-md text-[10px] text-muted-foreground/60 hover:text-foreground hover:bg-white/5 transition-colors"
              >
                Skip
              </button>
              <button
                onClick={() => void submitFeedback("down", note)}
                disabled={savingFeedback}
                data-testid={`feedback-submit-${message.id}`}
                className="px-2.5 py-1 rounded-md text-[10px] font-semibold text-primary-foreground bg-primary hover:bg-primary/90 disabled:opacity-50 transition-colors"
              >
                {savingFeedback ? "Sending…" : "Send note"}
              </button>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );
}

export function MessageAttachmentIcon({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground/60">
      <ImageIcon className="w-3 h-3" />
      {name}
    </span>
  );
}