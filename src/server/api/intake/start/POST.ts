import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/client.js';
import { intakeSessions, patientProfiles } from '../../../db/schema.js';
import { requireSession } from '../../../lib/session.js';
import { checkEligibility } from '../../../lib/practice.js';
import { practiceBySlug, practiceConfig, acceptingIntakes } from '../../../lib/tenancy.js';
import { audit } from '../../../lib/audit.js';

/**
 * Reserve an intake session.
 *   {}                                      → direct intake (acuteinsight.ai)
 *   { practiceSlug, eligibility: {...} }    → a clinic's intake; the clinic's gate
 *                                             (age, state, payer) must pass first
 */
export default async function handler(req: Request, res: Response) {
  try {
    const session = await requireSession(req, res, 'patient');
    if (!session) return;

    const body = (req.body ?? {}) as { practiceSlug?: unknown; eligibility?: { dateOfBirth?: unknown; state?: unknown; payer?: unknown } };
    let practiceId: number | null = null;
    let eligibility: { state: string; age: number; payer: string } | null = null;

    if (body.practiceSlug !== undefined && body.practiceSlug !== null && body.practiceSlug !== '') {
      if (typeof body.practiceSlug !== 'string') return res.status(400).json({ error: 'Invalid practice' });
      const practice = await practiceBySlug(body.practiceSlug);
      if (!practice || !acceptingIntakes(practice)) return res.status(404).json({ error: 'This clinic is not taking online intakes right now.' });
      const gate = checkEligibility(practiceConfig(practice), {
        dateOfBirth: body.eligibility?.dateOfBirth,
        state: body.eligibility?.state,
        payer: body.eligibility?.payer,
      });
      if (!gate.ok) {
        audit(req, { action: 'intake.ineligible', actorUserId: session.userId, actorRole: 'patient', resourceType: 'practice', resourceId: practice.id, practiceId: practice.id, meta: { reason: gate.reason } });
        return res.status(422).json({ error: gate.message, code: 'ineligible', reason: gate.reason });
      }
      practiceId = practice.id;
      eligibility = { state: gate.state, age: gate.age, payer: gate.payer };

      // Fill the patient's profile from the gate where it is still empty (never overwrite).
      const dob = String(body.eligibility?.dateOfBirth ?? '').trim();
      const [profile] = await db.select({ id: patientProfiles.id, dob: patientProfiles.dateOfBirth, state: patientProfiles.state }).from(patientProfiles).where(eq(patientProfiles.userId, session.userId)).limit(1);
      if (!profile) {
        await db.insert(patientProfiles).values({ userId: session.userId, dateOfBirth: dob, state: gate.state }).onConflictDoNothing();
      } else if (!profile.dob || !profile.state) {
        await db.update(patientProfiles).set({ dateOfBirth: profile.dob || dob, state: profile.state || gate.state }).where(eq(patientProfiles.id, profile.id));
      }
    }

    const [created] = await db
      .insert(intakeSessions)
      .values({
        userId: session.userId,
        practiceId,
        eligibility,
        status: 'in_progress',
        responses: [],
      })
      .returning({ id: intakeSessions.id });

    if (practiceId) audit(req, { action: 'intake.start', actorUserId: session.userId, actorRole: 'patient', resourceType: 'intake', resourceId: created.id, patientUserId: session.userId, practiceId });
    res.status(201).json({ id: created.id, practiceId });
  } catch (error) {
    console.error(JSON.stringify({ event: 'api.error', route: 'intake/start/POST.ts', error: error instanceof Error ? error.message : String(error) }));
    res.status(500).json({ error: 'Failed to start intake' });
  }
}
