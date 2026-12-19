import type { Request, Response } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../../../../../db/client.js';
import { checkins, intakeSessions } from '../../../../../db/schema.js';
import { logErr } from '../../../../../lib/dispatch.js';
import { audit } from '../../../../../lib/audit.js';
import { visiblePatientIds } from '../../../../../lib/scope.js';
import { requireIntakeViewer } from '../../../../../lib/tenancy.js';
import { canSeeIntake, passesDirectScope } from '../../../../../lib/practice.js';

export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requireIntakeViewer(req, res);
    if (!ctx) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid check-in id' });

    // Same visibility rules as the dashboard list: tenancy (which practice), then
    // PROVIDER_SCOPE minimum-necessary for direct intakes. Anything else is "not found".
    const [target] = await db
      .select({ patientId: checkins.patientUserId, practiceId: intakeSessions.practiceId })
      .from(checkins)
      .innerJoin(intakeSessions, eq(intakeSessions.id, checkins.intakeSessionId))
      .where(eq(checkins.id, id))
      .limit(1);
    const allowed = target ? await visiblePatientIds(ctx.userId, ctx.isAdmin) : null;
    if (!target || !canSeeIntake(ctx.visibility, target.practiceId) || !passesDirectScope(target, allowed)) {
      return res.status(404).json({ error: 'Nothing to acknowledge' });
    }

    const [row] = await db
      .update(checkins)
      .set({ acknowledgedBy: ctx.userId, acknowledgedAt: new Date() })
      .where(and(eq(checkins.id, id), eq(checkins.status, 'escalated'), isNull(checkins.acknowledgedAt)))
      .returning({ id: checkins.id, patientUserId: checkins.patientUserId });
    if (!row) return res.status(404).json({ error: 'Nothing to acknowledge' });
    audit(req, { action: 'checkin.acknowledge', actorUserId: ctx.userId, actorRole: ctx.isAdmin ? 'admin' : 'provider', resourceType: 'checkin', resourceId: id, patientUserId: row.patientUserId, practiceId: target.practiceId ?? null });
    res.json({ ok: true });
  } catch (error) {
    logErr('provider.checkins.ack.error', error);
    res.status(500).json({ error: 'Failed to acknowledge' });
  }
}
