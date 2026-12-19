/**
 * Seed (or reset) the sales demo practice. Used by scripts/seed-demo.ts (local / CI)
 * and by the AWS ops function's `seed-demo` task.
 *
 * Idempotent: re-running replaces the sample intakes and refreshes their times.
 * Creates fictional patients (no passwords, no sign-in, .invalid email domain).
 * Never touches non-sample rows, so anything a real visitor entered through the
 * demo clinic's link stays private and is never shown by the public demo.
 */
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { intakeSessions, patientProfiles, practiceMembers, practices, user } from '../db/schema.js';
import { DEMO_CONFIG, DEMO_EMAIL_DOMAIN, DEMO_INTAKES, DEMO_PATIENTS, DEMO_PRACTICE_NAME, DEMO_PRACTICE_SLUG } from './demo.js';

export async function seedDemo(ownerEmail?: string): Promise<{ practiceId: number; patients: number; intakes: number; replaced: number; owner: string | null }> {
  const owner = ownerEmail?.trim().toLowerCase() || undefined;
  const [practice] = await db
    .insert(practices)
    .values({ slug: DEMO_PRACTICE_SLUG, name: DEMO_PRACTICE_NAME, status: 'active', isDemo: true, config: DEMO_CONFIG, pricePerIntakeCents: 300, includedIntakesPerMonth: 0 })
    .onConflictDoUpdate({ target: practices.slug, set: { name: DEMO_PRACTICE_NAME, isDemo: true, status: 'active', config: DEMO_CONFIG } })
    .returning({ id: practices.id });

  for (const p of DEMO_PATIENTS) {
    await db
      .insert(user)
      .values({ id: p.id, name: p.name, email: `${p.id}@${DEMO_EMAIL_DOMAIN}`, emailVerified: false, role: 'patient' })
      .onConflictDoUpdate({ target: user.id, set: { name: p.name } });
    await db
      .insert(patientProfiles)
      .values({ userId: p.id, dateOfBirth: p.dateOfBirth, gender: p.gender, state: 'TN', conditions: p.conditions, medications: p.medications, allergies: p.allergies })
      .onConflictDoUpdate({ target: patientProfiles.userId, set: { dateOfBirth: p.dateOfBirth, gender: p.gender, conditions: p.conditions, medications: p.medications, allergies: p.allergies } });
  }

  const removed = await db
    .delete(intakeSessions)
    .where(and(eq(intakeSessions.practiceId, practice.id), eq(intakeSessions.sample, true)))
    .returning({ id: intakeSessions.id });

  const now = Date.now();
  for (const i of DEMO_INTAKES) {
    const at = new Date(now - i.hoursAgo * 3600_000);
    await db.insert(intakeSessions).values({
      userId: i.patientId,
      practiceId: practice.id,
      sample: true,
      status: 'complete',
      chiefComplaint: i.chiefComplaint,
      responses: i.responses,
      aiSummary: i.brief.summary,
      aiFlags: i.brief.flags.length ? i.brief.flags : null,
      aiBrief: i.brief,
      eligibility: { state: 'TN', payer: 'commercial' },
      createdAt: at,
      updatedAt: at,
    });
  }

  if (owner) {
    const [u] = await db.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${owner}`).limit(1);
    if (!u) throw new Error(`No account with email ${owner} — sign up first, then re-run with the owner email.`);
    await db.insert(practiceMembers).values({ practiceId: practice.id, userId: u.id, role: 'owner' }).onConflictDoNothing();
  }

  return { practiceId: practice.id, patients: DEMO_PATIENTS.length, intakes: DEMO_INTAKES.length, replaced: removed.length, owner: owner ?? null };
}
