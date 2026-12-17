import { afterEach, describe, expect, it } from "vitest";
import { hashUsageId, isTrackablePath, utcDay } from "../../src/lib/usage/usageHash";
import { summarizeUsage, type UsageRow } from "../../src/lib/usage/summarizeUsage";

const ORIGINAL_SALT = process.env.USAGE_HASH_SALT;

afterEach(() => {
  if (ORIGINAL_SALT === undefined) delete process.env.USAGE_HASH_SALT;
  else process.env.USAGE_HASH_SALT = ORIGINAL_SALT;
});

describe("hashUsageId", () => {
  it("hashes valid ids deterministically and never returns the input", () => {
    process.env.USAGE_HASH_SALT = "test-salt";
    const hash = hashUsageId("0123456789abcdef0123456789abcdef");
    expect(hash).toHaveLength(40);
    expect(hash).not.toContain("0123456789abcdef");
    expect(hashUsageId("0123456789abcdef0123456789abcdef")).toBe(hash);
  });

  it("changes when the salt changes", () => {
    process.env.USAGE_HASH_SALT = "salt-a";
    const a = hashUsageId("abcdefgh12345678");
    process.env.USAGE_HASH_SALT = "salt-b";
    const b = hashUsageId("abcdefgh12345678");
    expect(a).not.toBe(b);
  });

  it("rejects missing, short, or unsafe ids", () => {
    expect(hashUsageId(null)).toBeNull();
    expect(hashUsageId("")).toBeNull();
    expect(hashUsageId("short")).toBeNull();
    expect(hashUsageId("has spaces in it")).toBeNull();
    expect(hashUsageId("<script>alert(1)</script>")).toBeNull();
  });
});

describe("isTrackablePath", () => {
  it("does not count health checks or version probes", () => {
    expect(isTrackablePath("/healthz")).toBe(false);
    expect(isTrackablePath("/version")).toBe(false);
    expect(isTrackablePath("/conversations")).toBe(true);
  });
});

describe("utcDay", () => {
  it("formats UTC calendar days", () => {
    expect(utcDay(new Date("2026-12-13T23:59:59.000Z"))).toBe("2026-12-13");
    expect(utcDay(new Date("2026-12-14T00:00:01.000Z"))).toBe("2026-12-14");
  });
});

describe("summarizeUsage", () => {
  const rows: UsageRow[] = [
    { day: "2026-11-01", visitorHash: "v1", sessionHash: "s1", requests: 2 },
    { day: "2026-12-10", visitorHash: "v1", sessionHash: "s2", requests: 3 },
    { day: "2026-12-12", visitorHash: "v2", sessionHash: "s3", requests: 1 },
    { day: "2026-12-13", visitorHash: "v1", sessionHash: "s4", requests: 5 },
    { day: "2026-12-13", visitorHash: "v3", sessionHash: "s4", requests: 1 },
  ];

  it("counts today's window and de-duplicates visitors and sessions", () => {
    const summary = summarizeUsage(rows, "2026-12-13");
    expect(summary.today).toEqual({ users: 2, sessions: 1, requests: 6 });
  });

  it("uses rolling 7- and 30-day windows", () => {
    const summary = summarizeUsage(rows, "2026-12-13");
    // 7-day window starts 2026-12-07: excludes the November row.
    expect(summary.last7Days).toEqual({ users: 3, sessions: 3, requests: 10 });
    // 30-day window starts 2026-11-14: still excludes the November row.
    expect(summary.last30Days).toEqual({ users: 3, sessions: 3, requests: 10 });
    expect(summary.allTime).toMatchObject({
      users: 3,
      sessions: 4,
      requests: 12,
      firstDay: "2026-11-01",
      lastDay: "2026-12-13",
    });
  });

  it("returns zeroed windows for an empty table", () => {
    const summary = summarizeUsage([], "2026-12-13");
    expect(summary.today).toEqual({ users: 0, sessions: 0, requests: 0 });
    expect(summary.allTime.firstDay).toBeNull();
    expect(summary.series).toEqual([]);
  });
});
