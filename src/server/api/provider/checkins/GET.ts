import type { Request, Response } from 'express';
import { eq, desc, isNull, and } from 'drizzle-orm';
import { db } from '../../../db/client.js';
import { checkins, intakeSessions, user } from '../../../db/schema.js';
import { logErr } from '../../../lib/dispatch.js';
import { visiblePatientIds } from '../../../lib/scope.js';
import { requireIntakeViewer, intakeVisibilityWhere } from '../../../lib/tenancy.js';
import { passesDirectScope } from '../../../lib/practice.js';

/** Escalated check-ins nobody has acknowledged yet — the provider's "needs attention" list. */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requireIntakeViewer(req, res);
    if (!ctx) return;
    const visibility = ctx.visibility;
    const rows = await db
      .select({
        id: checkins.id,
        intakeSessionId: checkins.intakeSessionId,
        followupIntakeId: checkins.followupIntakeId,
        outcome: checkins.outcome,
        escalationNote: checkins.escalationNote,
        answeredAt: checkins.answeredAt,
        chiefComplaint: intakeSessions.chiefComplaint,
        providerName: intakeSessions.providerName,
        patientName: user.name,
        patientEmail: user.email,
        patientId: user.id,
        practiceId: intakeSessions.practiceId,
      })
      .from(checkins)
      .innerJoin(intakeSessions, eq(intakeSessions.id, checkins.intakeSessionId))
      .innerJoin(user, eq(user.id, checkins.patientUserId))
      .where(and(eq(checkins.status, 'escalated'), isNull(checkins.acknowledgedAt), intakeVisibilityWhere(visibility)))
      .orderBy(desc(checkins.answeredAt))
      .limit(50);
    const allowed = await visiblePatientIds(ctx.userId, ctx.isAdmin);
    const scoped = rows.filter((r) => passesDirectScope(r, allowed));
    res.json(scoped.map((r) => ({ ...r, answeredAt: r.answeredAt ? r.answeredAt.toISOString() : null })));
  } catch (error) {
    logErr('provider.checkins.error', error);
    res.status(500).json({ error: 'Failed to load escalations' });
  }
}
