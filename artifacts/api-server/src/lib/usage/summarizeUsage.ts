export interface UsageRow {
  day: string;
  visitorHash: string;
  sessionHash: string;
  requests: number | null;
}

export interface UsageWindow {
  users: number;
  sessions: number;
  requests: number;
}

export interface UsageDay extends UsageWindow {
  day: string;
}

export interface UsageSummary {
  today: UsageWindow;
  last7Days: UsageWindow;
  last30Days: UsageWindow;
  allTime: UsageWindow & { firstDay: string | null; lastDay: string | null };
  series: UsageDay[];
}

function emptyWindow(): UsageWindow {
  return { users: 0, sessions: 0, requests: 0 };
}

function windowFor(rows: UsageRow[], cutoffDay?: string): UsageWindow {
  const visitors = new Set<string>();
  const sessions = new Set<string>();
  let requests = 0;

  for (const row of rows) {
    if (cutoffDay && row.day < cutoffDay) continue;
    visitors.add(row.visitorHash);
    sessions.add(row.sessionHash);
    requests += row.requests ?? 0;
  }

  return { users: visitors.size, sessions: sessions.size, requests };
}

function dayOffset(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/**
 * Turns per-(day, visitor, session) counter rows into the numbers shown in the
 * admin dashboard. Kept pure so it can be unit tested without a database.
 */
export function summarizeUsage(rows: UsageRow[], today: string): UsageSummary {
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));

  const days = new Map<string, { visitors: Set<string>; sessions: Set<string>; requests: number }>();
  for (const row of sorted) {
    const bucket = days.get(row.day) ?? {
      visitors: new Set<string>(),
      sessions: new Set<string>(),
      requests: 0,
    };
    bucket.visitors.add(row.visitorHash);
    bucket.sessions.add(row.sessionHash);
    bucket.requests += row.requests ?? 0;
    days.set(row.day, bucket);
  }

  const series: UsageDay[] = [...days.entries()]
    .map(([day, bucket]) => ({
      day,
      users: bucket.visitors.size,
      sessions: bucket.sessions.size,
      requests: bucket.requests,
    }))
    .sort((a, b) => a.day.localeCompare(b.day));

  return {
    today: windowFor(sorted, today),
    last7Days: windowFor(sorted, dayOffset(today, -6)),
    last30Days: windowFor(sorted, dayOffset(today, -29)),
    allTime: {
      ...windowFor(sorted),
      firstDay: sorted[0]?.day ?? null,
      lastDay: sorted[sorted.length - 1]?.day ?? null,
    },
    series,
  };
}
