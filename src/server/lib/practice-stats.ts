/**
 * Practice dashboard numbers — counts only, no clinical text, no patient identity.
 * Shared by the signed-in practice dashboard and the public demo.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { intakeSessions } from '../db/schema.js';
import { ACUITY_LEVELS, type Acuity } from '../../lib/clinical-brief.js';

export interface PracticeStats {
  windowDays: number;
  completed: number;
  started: number;
  completionRate: number | null; // completed / started, 0–1
  byAcuity: Record<Acuity, number>;
  flagged: number; // intakes with at least one safety flag
  daily: { day: string; count: number }[]; // oldest → newest, every day in the window
}

/** Pure: fill missing days with zero so the chart has an even axis. */
export function fillDays(rows: { day: string; count: number }[], days: number, now: Date): { day: string; count: number }[] {
  const map = new Map(rows.map((r) => [r.day, r.count]));
  const out: { day: string; count: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    out.push({ day: key, count: map.get(key) ?? 0 });
  }
  return out;
}

export async function practiceStats(practiceId: number, opts: { windowDays?: number; sampleOnly?: boolean; now?: Date } = {}): Promise<PracticeStats> {
  const windowDays = opts.windowDays ?? 30;
  const now = opts.now ?? new Date();
  const from = new Date(now.getTime() - windowDays * 86400_000);
  const scope = and(
    eq(intakeSessions.practiceId, practiceId),
    gte(intakeSessions.createdAt, from),
    opts.sampleOnly ? eq(intakeSessions.sample, true) : undefined,
  );

  const [totals] = await db
    .select({
      started: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${intakeSessions.status} = 'complete')::int`,
      flagged: sql<number>`count(*) filter (where ${intakeSessions.status} = 'complete' and jsonb_array_length(coalesce(${intakeSessions.aiFlags}, '[]'::jsonb)) > 0)::int`,
    })
    .from(intakeSessions)
    .where(scope);

  const acuityRows = await db
    .select({ level: sql<string>`${intakeSessions.aiBrief}->'disposition'->>'level'`, n: sql<number>`count(*)::int` })
    .from(intakeSessions)
    .where(and(scope, eq(intakeSessions.status, 'complete')))
    .groupBy(sql`1`);

  const dailyRows = await db
    .select({ day: sql<string>`to_char(date_trunc('day', ${intakeSessions.createdAt}), 'YYYY-MM-DD')`, count: sql<number>`count(*)::int` })
    .from(intakeSessions)
    .where(and(scope, eq(intakeSessions.status, 'complete')))
    .groupBy(sql`1`);

  const byAcuity = Object.fromEntries(ACUITY_LEVELS.map((a) => [a, 0])) as Record<Acuity, number>;
  for (const r of acuityRows) if (r.level && (ACUITY_LEVELS as string[]).includes(r.level)) byAcuity[r.level as Acuity] = r.n;

  const started = totals?.started ?? 0;
  const completed = totals?.completed ?? 0;
  return {
    windowDays,
    started,
    completed,
    completionRate: started > 0 ? completed / started : null,
    byAcuity,
    flagged: totals?.flagged ?? 0,
    daily: fillDays(dailyRows, windowDays, now),
  };
}
