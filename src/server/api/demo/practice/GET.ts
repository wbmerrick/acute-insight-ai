import type { Request, Response } from 'express';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../../../db/client.js';
import { intakeSessions, patientProfiles, practices, user } from '../../../db/schema.js';
import { practiceConfig } from '../../../lib/tenancy.js';
import { practiceStats } from '../../../lib/practice-stats.js';
import { DEMO_PRACTICE_SLUG, rebaseDemoTimes } from '../../../lib/demo.js';
import { estimateCents } from '../../../lib/practice.js';
import { logErr } from '../../../lib/dispatch.js';

/**
 * Public, signed-out: the sales demo dashboard (/demo/clinic).
 *
 * Reads ONLY rows that are both (a) in the practice flagged is_demo and (b) marked
 * sample = true by the seed script. A real person who tries the demo clinic's
 * intake link creates a non-sample row, which this endpoint can never return.
 * Timestamps are shifted so the newest sample always reads as "today".
 */
export default async function handler(_req: Request, res: Response) {
  try {
    const [p] = await db
      .select()
      .from(practices)
      .where(and(eq(practices.slug, DEMO_PRACTICE_SLUG), eq(practices.isDemo, true)))
      .limit(1);
    if (!p) return res.status(404).json({ error: 'Demo not set up. Run npm run demo:seed.' });

    const rows = await db
      .select({
        id: intakeSessions.id,
        chiefComplaint: intakeSessions.chiefComplaint,
        aiSummary: intakeSessions.aiSummary,
        aiFlags: intakeSessions.aiFlags,
        aiBrief: intakeSessions.aiBrief,
        responses: intakeSessions.responses,
        createdAt: intakeSessions.createdAt,
        patientId: intakeSessions.userId,
        patientName: user.name,
      })
      .from(intakeSessions)
      .innerJoin(user, eq(user.id, intakeSessions.userId))
      .where(and(eq(intakeSessions.practiceId, p.id), eq(intakeSessions.sample, true), eq(intakeSessions.status, 'complete')))
      .orderBy(desc(intakeSessions.createdAt))
      .limit(100);

    const now = new Date();
    const shifted = rebaseDemoTimes(rows.map((r) => r.createdAt ?? now), now);
    const ids = [...new Set(rows.map((r) => r.patientId))];
    const profiles = ids.length
      ? await db
          .select({ userId: patientProfiles.userId, dateOfBirth: patientProfiles.dateOfBirth, gender: patientProfiles.gender, conditions: patientProfiles.conditions, medications: patientProfiles.medications, allergies: patientProfiles.allergies })
          .from(patientProfiles)
          .where(inArray(patientProfiles.userId, ids))
      : [];
    const profileMap = new Map(profiles.map((x) => [x.userId, x]));

    // Stats on the same shifted clock: compute against the seed's own "now".
    const offsetMs = rows.length ? now.getTime() - (rows[0].createdAt ?? now).getTime() : 0;
    const stats = await practiceStats(p.id, { sampleOnly: true, now: new Date(now.getTime() - offsetMs) });
    stats.daily = stats.daily.map((d) => {
      const day = new Date(`${d.day}T12:00:00Z`);
      return { ...d, day: new Date(day.getTime() + offsetMs).toISOString().slice(0, 10) };
    });
    const config = practiceConfig(p);
    const billable = Math.max(0, stats.completed - p.includedIntakesPerMonth);

    res.json({
      practice: { name: p.name, slug: p.slug, config, pricePerIntakeCents: p.pricePerIntakeCents, includedIntakesPerMonth: p.includedIntakesPerMonth },
      stats,
      usage: { intakes: stats.completed, billable, estimatedCents: estimateCents(billable, p.pricePerIntakeCents), illustrative: true },
      intakes: rows.map((r, i) => {
        const { userId: _omit, ...profile } = profileMap.get(r.patientId) ?? ({ userId: '' } as { userId: string });
        void _omit;
        return {
          id: r.id,
          chiefComplaint: r.chiefComplaint,
          aiSummary: r.aiSummary,
          aiFlags: r.aiFlags,
          aiBrief: r.aiBrief,
          responses: r.responses,
          createdAt: shifted[i].toISOString(),
          patientName: r.patientName,
          profile: Object.keys(profile).length ? profile : null,
        };
      }),
    });
  } catch (error) {
    logErr('demo.practice.error', error);
    res.status(500).json({ error: 'Failed to load demo' });
  }
}
