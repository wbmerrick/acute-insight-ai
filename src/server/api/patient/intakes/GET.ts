import type { Request, Response } from 'express';
import { db } from '../../../db/client.js';
import { intakeSessions, visits, clinicianProfiles, practices } from '../../../db/schema.js';
import { eq, desc } from 'drizzle-orm';
import { requireSession } from '../../../lib/session.js';
import { coercePracticeConfig } from '../../../lib/practice.js';

/** The patient's intakes, each with its dispatch visit (if they requested a clinician). */
export default async function handler(req: Request, res: Response) {
  try {
    const session = await requireSession(req, res, 'patient');
    if (!session) return;

    const rows = await db
      .select({
        intake: intakeSessions,
        visitId: visits.id,
        visitStatus: visits.status,
        visitState: visits.patientState,
        visitAcceptedAt: visits.acceptedAt,
        visitCompletedAt: visits.completedAt,
        visitPaymentStatus: visits.paymentStatus,
        visitAmountCents: visits.amountCents,
        clinicianName: clinicianProfiles.displayName,
        clinicianCredential: clinicianProfiles.credential,
        practiceName: practices.name,
        practiceConfig: practices.config,
      })
      .from(intakeSessions)
      .leftJoin(visits, eq(visits.intakeSessionId, intakeSessions.id))
      .leftJoin(clinicianProfiles, eq(clinicianProfiles.userId, visits.clinicianUserId))
      .leftJoin(practices, eq(practices.id, intakeSessions.practiceId))
      .where(eq(intakeSessions.userId, session.userId))
      .orderBy(desc(intakeSessions.createdAt));

    res.json(
      rows.map((r) => ({
        ...r.intake,
        // A clinic's intake: the clinic follows up, not the open marketplace.
        practice: r.intake.practiceId ? { name: r.practiceName, phone: coercePracticeConfig(r.practiceConfig).clinicPhone } : null,
        visit: r.visitId
          ? {
              id: r.visitId,
              status: r.visitStatus,
              state: r.visitState,
              acceptedAt: r.visitAcceptedAt ? r.visitAcceptedAt.toISOString() : null,
              completedAt: r.visitCompletedAt ? r.visitCompletedAt.toISOString() : null,
              paymentStatus: r.visitPaymentStatus,
              amountCents: r.visitAmountCents,
              clinicianName: r.clinicianName,
              clinicianCredential: r.clinicianCredential,
            }
          : null,
      })),
    );
  } catch (error) {
    console.error(JSON.stringify({ event: 'api.error', route: 'patient/intakes/GET.ts', error: error instanceof Error ? error.message : String(error) }));
    res.status(500).json({ error: 'Failed to fetch intakes' });
  }
}
