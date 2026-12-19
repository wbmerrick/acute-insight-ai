import type { Request, Response } from 'express';
import { db } from '../../../db/client.js';
import { intakeSessions, user, patientProfiles } from '../../../db/schema.js';
import { eq, desc, inArray, and } from 'drizzle-orm';
import { audit } from '../../../lib/audit.js';
import { visiblePatientIds, providerScope } from '../../../lib/scope.js';
import { requireIntakeViewer, intakeVisibilityWhere } from '../../../lib/tenancy.js';
import { passesDirectScope } from '../../../lib/practice.js';

export default async function handler(req: Request, res: Response) {
  try {
    // Acute Insight clinicians/staff and practice members (MFA + idle enforced inside).
    const viewer = await requireIntakeViewer(req, res);
    if (!viewer) return;
    const session = { userId: viewer.userId };
    const visibility = viewer.visibility;

    // Tenancy first (which practice's records), then minimum-necessary for direct intakes (PROVIDER_SCOPE).
    const allowed = await visiblePatientIds(viewer.userId, viewer.isAdmin);

    // Fetch all completed intakes with patient info
    const intakesAll = await db
      .select({
        id: intakeSessions.id,
        status: intakeSessions.status,
        chiefComplaint: intakeSessions.chiefComplaint,
        aiSummary: intakeSessions.aiSummary,
        aiFlags: intakeSessions.aiFlags,
        aiBrief: intakeSessions.aiBrief,
        appointmentDate: intakeSessions.appointmentDate,
        providerName: intakeSessions.providerName,
        createdAt: intakeSessions.createdAt,
        patientId: intakeSessions.userId,
        patientName: user.name,
        patientEmail: user.email,
        practiceId: intakeSessions.practiceId,
      })
      .from(intakeSessions)
      .innerJoin(user, eq(intakeSessions.userId, user.id))
      .where(and(eq(intakeSessions.status, 'complete'), intakeVisibilityWhere(visibility)))
      .orderBy(desc(intakeSessions.createdAt));
    const intakes = intakesAll.filter((i) => passesDirectScope(i, allowed));

    // Fetch profiles for all patients
    const patientIds = [...new Set(intakes.map((i) => i.patientId))];
    const profiles =
      patientIds.length > 0
        ? await db
            .select()
            .from(patientProfiles)
            .where(inArray(patientProfiles.userId, patientIds))
        : [];

    const profileMap = new Map(profiles.map((p) => [p.userId, p]));

    const result = intakes.map((intake) => ({
      ...intake,
      appointmentDate: intake.appointmentDate ? intake.appointmentDate.toISOString() : null,
      createdAt: intake.createdAt ? intake.createdAt.toISOString() : new Date().toISOString(),
      profile: profileMap.get(intake.patientId) ?? null,
    }));

    audit(req, { action: 'provider.intakes.list', actorUserId: session.userId, actorRole: viewer.isAdmin ? 'admin' : 'provider', resourceType: 'intake', meta: { count: result.length, scope: providerScope(), tenancy: visibility.kind } });
    res.json(result);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'provider.intakes.error',
        error: error instanceof Error ? error.message : String(error),
      })
    );
    res.status(500).json({ error: 'Failed to fetch intakes' });
  }
}
