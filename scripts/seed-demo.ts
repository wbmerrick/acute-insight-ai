/**
 * Seed (or reset) the sales demo practice.
 *
 *   DATABASE_URL=… npm run demo:seed
 *   DATABASE_URL=… npm run demo:seed -- --owner you@example.com   # also make an existing account its owner
 *
 * Idempotent: re-running replaces the sample intakes and refreshes their times.
 * Creates fictional patients (no passwords, no sign-in, .invalid email domain).
 * Never touches non-sample rows, so anything a real visitor entered through the
 * demo clinic's link stays private and is never shown by the public demo.
 */
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../src/server/db/client';
import { intakeSessions, patientProfiles, practiceMembers, practices, user } from '../src/server/db/schema';
import { DEMO_CONFIG, DEMO_EMAIL_DOMAIN, DEMO_INTAKES, DEMO_PATIENTS, DEMO_PRACTICE_NAME, DEMO_PRACTICE_SLUG } from '../src/server/lib/demo';

async function main() {
  const ownerIdx = process.argv.indexOf('--owner');
  const ownerEmail = ownerIdx > -1 ? process.argv[ownerIdx + 1]?.trim().toLowerCase() : undefined;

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

  let owner = '';
  if (ownerEmail) {
    const [u] = await db.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${ownerEmail}`).limit(1);
    if (!u) throw new Error(`No account with email ${ownerEmail} — sign up first, then re-run with --owner.`);
    await db.insert(practiceMembers).values({ practiceId: practice.id, userId: u.id, role: 'owner' }).onConflictDoNothing();
    owner = ` Owner: ${ownerEmail}.`;
  }

  console.log(`Demo practice "${DEMO_PRACTICE_NAME}" (id ${practice.id}): ${DEMO_PATIENTS.length} patients, ${DEMO_INTAKES.length} sample intakes (replaced ${removed.length}).${owner}`);
  console.log(`Public demo: /demo/clinic · Demo intake link: /p/${DEMO_PRACTICE_SLUG}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
