import type { Request, Response } from 'express';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { practiceMembers, practices } from '../../db/schema.js';
import { requireSession } from '../../lib/session.js';
import { logErr } from '../../lib/dispatch.js';
import { audit } from '../../lib/audit.js';
import { coercePracticeConfig, isValidSlug, slugify, DEFAULT_PRACTICE_CONFIG } from '../../lib/practice.js';

const MAX_PRACTICES_PER_USER = 3;
const TRIAL_DAYS = 30;

function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/**
 * Self-serve: a clinic signs up and starts a trial. The creator becomes the owner.
 * Body: { name, slug?, clinicPhone?, allowedStates?, billingEmail? }
 */
export default async function handler(req: Request, res: Response) {
  try {
    const session = await requireSession(req, res, 'clinical');
    if (!session) return;

    const body = (req.body ?? {}) as { name?: unknown; slug?: unknown; clinicPhone?: unknown; allowedStates?: unknown; billingEmail?: unknown };
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const name = typeof body.name === 'string' ? body.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160) : '';
    if (name.length < 2) return res.status(400).json({ error: 'Practice name is required' });

    const [{ owned }] = await db
      .select({ owned: sql<number>`count(*)::int` })
      .from(practiceMembers)
      .where(sql`${practiceMembers.userId} = ${session.userId} and ${practiceMembers.role} = 'owner'`);
    if (!session.isAdmin && owned >= MAX_PRACTICES_PER_USER) return res.status(409).json({ error: 'You already own the maximum number of practices. Contact us to add more.' });

    let slug = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim().toLowerCase() : slugify(name);
    if (!isValidSlug(slug)) {
      if (typeof body.slug === 'string' && body.slug.trim()) return res.status(400).json({ error: 'Link name must be 3–48 letters, numbers or dashes' });
      slug = `practice-${Date.now().toString(36)}`;
    }
    // Find a free slug: name, name-2, name-3 … (bounded)
    let candidate = slug;
    for (let i = 2; i < 50; i++) {
      const [taken] = await db.select({ id: practices.id }).from(practices).where(eq(practices.slug, candidate)).limit(1);
      if (!taken) break;
      candidate = `${slug.slice(0, 44)}-${i}`;
    }
    slug = candidate;

    const config = coercePracticeConfig({ clinicPhone: body.clinicPhone, allowedStates: body.allowedStates }, DEFAULT_PRACTICE_CONFIG);
    const billingEmail = typeof body.billingEmail === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.billingEmail.trim()) ? body.billingEmail.trim().slice(0, 255) : session.email;

    const created = await db.transaction(async (tx) => {
      const [p] = await tx
        .insert(practices)
        .values({
          slug,
          name,
          status: 'trial',
          config,
          pricePerIntakeCents: envInt('DEFAULT_PRICE_PER_INTAKE_CENTS', 300),
          includedIntakesPerMonth: envInt('DEFAULT_INCLUDED_INTAKES', 0),
          billingEmail,
          trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86400_000),
          createdBy: session.userId,
        })
        .onConflictDoNothing({ target: practices.slug })
        .returning({ id: practices.id, slug: practices.slug });
      if (!p) return null;
      // Membership is what grants clinic staff the clinical surfaces — never user.role,
      // which stays reserved for Acute Insight's own direct clinicians.
      await tx.insert(practiceMembers).values({ practiceId: p.id, userId: session.userId, role: 'owner' });
      return p;
    });
    if (!created) return res.status(409).json({ error: 'That link name was just taken — try again.' });

    audit(req, { action: 'practice.create', actorUserId: session.userId, actorRole: 'provider', resourceType: 'practice', resourceId: created.id, practiceId: created.id });
    res.status(201).json(created);
  } catch (error) {
    logErr('practice.create.error', error);
    res.status(500).json({ error: 'Failed to create practice' });
  }
}
