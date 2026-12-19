/**
 * Practices (tenants) — the database side. Pure rules live in practice.ts.
 *
 * Isolation rule, enforced here and nowhere else:
 *   - a practice member sees only intakes whose practice_id is one of their practices
 *   - Acute Insight's own clinicians (user.role = 'provider') also see direct intakes (practice_id IS NULL)
 *   - Acute Insight staff (user.is_admin) see everything
 */
import type { Request, Response } from 'express';
import { and, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { practiceMembers, practices, intakeSessions, usageEvents, user } from '../db/schema.js';
import { requireSession, type SessionCtx } from './session.js';
import { mfaRequired } from './dispatch.js';
import {
  canManage,
  coercePracticeConfig,
  hasClinicalAccess,
  isBillable,
  periodStartOf,
  visibilityFor,
  type IntakeVisibility,
  type PracticeConfig,
  type PracticeRole,
} from './practice.js';

export type PracticeRow = typeof practices.$inferSelect;

export interface Membership {
  practiceId: number;
  role: PracticeRole;
}

export async function membershipsOf(userId: string): Promise<Membership[]> {
  const rows = await db
    .select({ practiceId: practiceMembers.practiceId, role: practiceMembers.role })
    .from(practiceMembers)
    .where(eq(practiceMembers.userId, userId));
  return rows as Membership[];
}

export async function intakeVisibility(userId: string, isAdmin: boolean, role: string | null | undefined): Promise<IntakeVisibility> {
  if (isAdmin) return { kind: 'platform' };
  const m = await membershipsOf(userId);
  return visibilityFor(false, role === 'provider', m.map((r) => r.practiceId));
}

/** A WHERE fragment restricting intake_sessions to what this viewer may see (undefined = no restriction). */
export function intakeVisibilityWhere(v: IntakeVisibility): SQL | undefined {
  if (v.kind === 'platform') return undefined;
  const parts: SQL[] = [];
  if (v.direct) parts.push(isNull(intakeSessions.practiceId));
  if (v.practiceIds.length > 0) parts.push(inArray(intakeSessions.practiceId, v.practiceIds));
  if (parts.length === 0) return sql`false`;
  return parts.length === 1 ? parts[0] : or(...parts);
}

export interface IntakeViewer {
  userId: string;
  isAdmin: boolean;
  visibility: IntakeVisibility;
}

/**
 * Gate for the clinical intake surfaces (/provider): Acute Insight clinicians,
 * staff, and practice members. Enforces the idle limit and, when on, MFA.
 * Writes the 401/403 and returns null when access is refused.
 */
export async function requireIntakeViewer(req: Request, res: Response): Promise<IntakeViewer | null> {
  const session = await requireSession(req, res, 'clinical');
  if (!session) return null;
  const [u] = await db.select({ role: user.role, isAdmin: user.isAdmin, mfa: user.twoFactorEnabled }).from(user).where(eq(user.id, session.userId)).limit(1);
  if (!u) {
    res.status(403).json({ error: 'Forbidden' });
    return null;
  }
  const visibility = await intakeVisibility(session.userId, !!u.isAdmin, u.role);
  if (!hasClinicalAccess(visibility)) {
    res.status(403).json({ error: 'Forbidden' });
    return null;
  }
  if (mfaRequired() && !u.mfa) {
    res.status(403).json({ error: 'Two-step verification is required for clinician access', code: 'mfa_required' });
    return null;
  }
  return { userId: session.userId, isAdmin: !!u.isAdmin, visibility };
}

export function practiceConfig(p: Pick<PracticeRow, 'config'>): PracticeConfig {
  return coercePracticeConfig(p.config);
}

export async function practiceBySlug(slug: string): Promise<PracticeRow | null> {
  const [p] = await db.select().from(practices).where(eq(practices.slug, slug)).limit(1);
  return p ?? null;
}

export async function practiceById(id: number): Promise<PracticeRow | null> {
  const [p] = await db.select().from(practices).where(eq(practices.id, id)).limit(1);
  return p ?? null;
}

/** A practice can take new intakes unless it has been suspended. */
export function acceptingIntakes(p: Pick<PracticeRow, 'status'>): boolean {
  return p.status !== 'suspended';
}

export interface PracticeCtx {
  session: SessionCtx;
  practice: PracticeRow;
  role: PracticeRole; // platform admins act as 'owner'
}

/**
 * Resolve /api/practice/:id/* access. need='member' for read, 'manage' for settings/team/billing.
 * Writes the 4xx and returns null when access is refused. Unknown practice and
 * not-a-member both answer 404, so practice ids can't be probed.
 */
export async function requirePractice(req: Request, res: Response, need: 'member' | 'manage'): Promise<PracticeCtx | null> {
  const session = await requireSession(req, res, 'clinical');
  if (!session) return null;
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid practice id' });
    return null;
  }
  const practice = await practiceById(id);
  if (!practice) {
    res.status(404).json({ error: 'Practice not found' });
    return null;
  }
  let role: PracticeRole | null = null;
  if (session.isAdmin) role = 'owner';
  else {
    const [m] = await db
      .select({ role: practiceMembers.role })
      .from(practiceMembers)
      .where(and(eq(practiceMembers.practiceId, id), eq(practiceMembers.userId, session.userId)))
      .limit(1);
    role = (m?.role as PracticeRole | undefined) ?? null;
  }
  if (!role) {
    res.status(404).json({ error: 'Practice not found' });
    return null;
  }
  if (need === 'manage' && !canManage(role)) {
    res.status(403).json({ error: 'Only practice owners and admins can do that' });
    return null;
  }
  return { session, practice, role };
}

// ─── Usage ───────────────────────────────────────────────────────────────────

export interface RecordedUsage {
  id: number;
  billable: boolean;
  reportStatus: string;
}

/**
 * Record the billable unit for a completed practice intake. Idempotent: a second
 * call for the same intake returns null. The practice row is locked for the
 * count so two intakes finishing at once can't both land inside the free allowance.
 */
export async function recordIntakeUsage(intakeSessionId: number, practiceId: number, now: Date = new Date()): Promise<RecordedUsage | null> {
  return db.transaction(async (tx) => {
    const [p] = await tx
      .select({ id: practices.id, isDemo: practices.isDemo, price: practices.pricePerIntakeCents, included: practices.includedIntakesPerMonth })
      .from(practices)
      .where(eq(practices.id, practiceId))
      .for('update')
      .limit(1);
    if (!p) return null;
    const periodStart = periodStartOf(now);
    const [{ used }] = await tx
      .select({ used: sql<number>`count(*)::int` })
      .from(usageEvents)
      .where(and(eq(usageEvents.practiceId, practiceId), eq(usageEvents.periodStart, periodStart)));
    const billable = isBillable({ isDemo: p.isDemo, usedThisPeriod: used, included: p.included });
    const [row] = await tx
      .insert(usageEvents)
      .values({
        practiceId,
        intakeSessionId,
        billable,
        unitPriceCents: p.price,
        periodStart,
        reportStatus: billable ? 'pending' : 'skipped',
        createdAt: now, // when the intake completed — Stripe's event timestamp and billing period (matters for backfills)
      })
      .onConflictDoNothing({ target: usageEvents.intakeSessionId })
      .returning({ id: usageEvents.id, billable: usageEvents.billable, reportStatus: usageEvents.reportStatus });
    return row ?? null;
  });
}

export interface UsageSummary {
  periodStart: string;
  intakes: number;
  billable: number;
  estimatedCents: number;
  unitPriceCents: number;
  included: number;
}

export async function usageSummary(p: Pick<PracticeRow, 'id' | 'pricePerIntakeCents' | 'includedIntakesPerMonth'>, now: Date = new Date()): Promise<UsageSummary> {
  const periodStart = periodStartOf(now);
  const [row] = await db
    .select({
      intakes: sql<number>`count(*)::int`,
      billable: sql<number>`count(*) filter (where ${usageEvents.billable})::int`,
      cents: sql<number>`coalesce(sum(${usageEvents.unitPriceCents}) filter (where ${usageEvents.billable}), 0)::int`,
    })
    .from(usageEvents)
    .where(and(eq(usageEvents.practiceId, p.id), eq(usageEvents.periodStart, periodStart)));
  return {
    periodStart,
    intakes: row?.intakes ?? 0,
    billable: row?.billable ?? 0,
    estimatedCents: row?.cents ?? 0,
    unitPriceCents: p.pricePerIntakeCents,
    included: p.includedIntakesPerMonth,
  };
}
