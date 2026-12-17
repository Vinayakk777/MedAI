import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  BarChart3,
  MessageSquare,
  ThumbsDown,
  ThumbsUp,
  Users,
} from "lucide-react";
import { apiFetch, ApiError } from "@/lib/api";

type UsageWindow = { users: number; sessions: number; requests: number };

type UsageResponse = {
  generatedAt: string;
  today: UsageWindow;
  last7Days: UsageWindow;
  last30Days: UsageWindow;
  allTime: UsageWindow & { firstDay: string | null; lastDay: string | null };
  series: Array<{ day: string; users: number; sessions: number; requests: number }>;
};

type FeedbackRow = {
  id: string;
  conversationId: string;
  messageId: string;
  rating: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

type FeedbackSummary = {
  totals: { up: number; down: number; total: number; helpfulRate: number | null };
  recent: FeedbackRow[];
  recentNotes: FeedbackRow[];
};

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  color,
}: {
  icon: typeof Users;
  label: string;
  value: string | number;
  hint?: string;
  color: string;
}) {
  return (
    <div className="rounded-xl border border-white/5 bg-card/70 backdrop-blur-sm p-4">
      <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-muted-foreground/50">
        <Icon className={`w-3.5 h-3.5 ${color}`} />
        {label}
      </div>
      <div className="mt-1.5 text-2xl font-semibold text-foreground tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-[10px] text-muted-foreground/50">{hint}</div>}
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ProductInsightsPage() {
  const usageQuery = useQuery<UsageResponse>({
    queryKey: ["product-insights", "usage"],
    queryFn: () => apiFetch("/api/product-insights/usage"),
    retry: 0,
  });

  const feedbackQuery = useQuery<FeedbackSummary>({
    queryKey: ["product-insights", "feedback"],
    queryFn: () => apiFetch("/api/feedback/summary"),
    retry: 0,
  });

  const denied =
    (usageQuery.error instanceof ApiError && usageQuery.error.status === 403) ||
    (feedbackQuery.error instanceof ApiError && feedbackQuery.error.status === 403);

  if (denied) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-3">
          <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
          <h1 className="text-lg font-semibold text-foreground">Admin access required</h1>
          <p className="text-sm text-muted-foreground">
            Sign in with an account that has an active <code className="text-xs">admin</code>{" "}
            clinician profile to view usage and feedback.
          </p>
          <Link href="/chat" className="inline-block text-sm text-primary hover:underline">
            Back to chat
          </Link>
        </div>
      </div>
    );
  }

  const usage = usageQuery.data;
  const feedback = feedbackQuery.data;
  const series = [...(usage?.series ?? [])].reverse().slice(0, 30);
  const helpfulPct =
    feedback?.totals.helpfulRate != null
      ? `${Math.round(feedback.totals.helpfulRate * 100)}%`
      : "—";

  return (
    <div className="min-h-screen bg-background p-4 sm:p-6 lg:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <BarChart3 className="w-5 h-5 text-cyan-400" />
            <div>
              <h1 className="text-lg font-semibold text-foreground">Product Insights</h1>
              <p className="text-xs text-muted-foreground/60">
                Pseudonymous usage counts and per-answer feedback
              </p>
            </div>
          </div>
          <Link
            href="/rag-admin"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[10px] rounded-lg text-muted-foreground/60 hover:text-foreground border border-white/10 hover:bg-white/5 transition-all"
          >
            <ArrowLeft className="w-3 h-3" />
            RAG admin
          </Link>
        </div>

        {(usageQuery.isLoading || feedbackQuery.isLoading) && (
          <div className="text-xs text-muted-foreground/60">Loading…</div>
        )}

        {(usageQuery.isError || feedbackQuery.isError) && !denied && (
          <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 p-4 text-xs text-rose-300">
            Could not load insights. Check the API logs and try again.
          </div>
        )}

        {usage && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <StatCard
                icon={Users}
                label="Users today"
                value={usage.today.users}
                hint={`${usage.today.sessions} session(s) · ${usage.today.requests} request(s)`}
                color="text-cyan-400"
              />
              <StatCard
                icon={Users}
                label="Users · 30 days"
                value={usage.last30Days.users}
                hint={`${usage.last30Days.sessions} session(s)`}
                color="text-violet-400"
              />
              <StatCard
                icon={Activity}
                label="Users · all time"
                value={usage.allTime.users}
                hint={
                  usage.allTime.firstDay
                    ? `since ${usage.allTime.firstDay}`
                    : "no activity recorded yet"
                }
                color="text-emerald-400"
              />
              <StatCard
                icon={MessageSquare}
                label="Rated answers"
                value={feedback?.totals.total ?? 0}
                hint={`${feedback?.totals.up ?? 0} helpful · ${feedback?.totals.down ?? 0} not`}
                color="text-amber-400"
              />
            </div>

            <div className="rounded-xl border border-white/5 bg-card/70 backdrop-blur-sm overflow-hidden">
              <div className="px-4 py-3 border-b border-white/5 flex items-center justify-between">
                <h2 className="text-xs font-semibold text-foreground">Daily activity</h2>
                <span className="text-[10px] text-muted-foreground/50">last 30 recorded days</span>
              </div>
              {series.length === 0 ? (
                <div className="p-4 text-xs text-muted-foreground/60">
                  No usage recorded yet. Open the chat in a browser and the first row appears
                  within seconds.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-wider text-muted-foreground/50 border-b border-white/5">
                        <th className="text-left px-4 py-2 font-medium">Day (UTC)</th>
                        <th className="text-right px-4 py-2 font-medium">Users</th>
                        <th className="text-right px-4 py-2 font-medium">Sessions</th>
                        <th className="text-right px-4 py-2 font-medium">Requests</th>
                      </tr>
                    </thead>
                    <tbody>
                      {series.map((row) => (
                        <tr key={row.day} className="border-b border-white/5 last:border-0">
                          <td className="px-4 py-2 text-muted-foreground/80 tabular-nums">{row.day}</td>
                          <td className="px-4 py-2 text-right text-foreground tabular-nums">{row.users}</td>
                          <td className="px-4 py-2 text-right text-muted-foreground/70 tabular-nums">{row.sessions}</td>
                          <td className="px-4 py-2 text-right text-muted-foreground/50 tabular-nums">{row.requests}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="px-4 py-2.5 text-[10px] text-muted-foreground/40 border-t border-white/5">
                Counts use random browser/session identifiers hashed server-side. No IP address,
                user agent, question, or answer content is stored. One person using two browsers
                counts as two users, so treat this as a floor.
              </p>
            </div>
          </>
        )}

        {feedback && (
          <div className="grid lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-white/5 bg-card/70 backdrop-blur-sm p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-xs font-semibold text-foreground">Answer feedback</h2>
                <span className="text-[10px] text-muted-foreground/50">
                  helpful rate {helpfulPct}
                </span>
              </div>

              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1.5 text-emerald-400">
                  <ThumbsUp className="w-4 h-4" />
                  <span className="text-lg font-semibold tabular-nums">{feedback.totals.up}</span>
                </div>
                <div className="flex items-center gap-1.5 text-rose-400">
                  <ThumbsDown className="w-4 h-4" />
                  <span className="text-lg font-semibold tabular-nums">{feedback.totals.down}</span>
                </div>
                <div className="flex-1 h-2 rounded-full bg-white/5 overflow-hidden">
                  <div
                    className="h-full bg-emerald-400/70"
                    style={{
                      width:
                        feedback.totals.total > 0
                          ? `${Math.round((feedback.totals.up / feedback.totals.total) * 100)}%`
                          : "0%",
                    }}
                  />
                </div>
              </div>

              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {feedback.recentNotes.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground/50">
                    No written notes yet. Thumbs-down prompts users for an optional reason.
                  </p>
                ) : (
                  feedback.recentNotes.map((row) => (
                    <div
                      key={row.id}
                      className="rounded-lg border border-white/5 bg-background/40 p-2.5"
                    >
                      <div className="flex items-center justify-between text-[10px] text-muted-foreground/50">
                        <span className="inline-flex items-center gap-1">
                          {row.rating === "up" ? (
                            <ThumbsUp className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <ThumbsDown className="w-3 h-3 text-rose-400" />
                          )}
                          {row.rating}
                        </span>
                        <span>{formatDate(row.updatedAt ?? row.createdAt)}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground/80 whitespace-pre-wrap">
                        {row.note}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-white/5 bg-card/70 backdrop-blur-sm overflow-hidden">
              <div className="px-4 py-3 border-b border-white/5">
                <h2 className="text-xs font-semibold text-foreground">Recent votes</h2>
              </div>
              {feedback.recent.length === 0 ? (
                <div className="p-4 text-xs text-muted-foreground/60">
                  No votes yet. Each chat answer has thumbs up/down controls.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="text-[10px] uppercase tracking-wider text-muted-foreground/50 border-b border-white/5">
                        <th className="text-left px-4 py-2 font-medium">When</th>
                        <th className="text-left px-4 py-2 font-medium">Rating</th>
                        <th className="text-left px-4 py-2 font-medium">Message</th>
                      </tr>
                    </thead>
                    <tbody>
                      {feedback.recent.slice(0, 25).map((row) => (
                        <tr key={row.id} className="border-b border-white/5 last:border-0">
                          <td className="px-4 py-2 text-muted-foreground/60 whitespace-nowrap">
                            {formatDate(row.updatedAt ?? row.createdAt)}
                          </td>
                          <td
                            className={`px-4 py-2 font-medium ${
                              row.rating === "up" ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {row.rating}
                          </td>
                          <td className="px-4 py-2 text-muted-foreground/40 font-mono text-[10px] truncate max-w-[180px]">
                            {row.messageId}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
