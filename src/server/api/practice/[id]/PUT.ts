import type { Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../../db/client.js';
import { practices } from '../../../db/schema.js';
import { requirePractice, practiceConfig } from '../../../lib/tenancy.js';
import { coercePracticeConfig } from '../../../lib/practice.js';
import { audit } from '../../../lib/audit.js';
import { logErr } from '../../../lib/dispatch.js';

const STATUSES = ['trial', 'active', 'suspended'] as const;

/**
 * Update practice settings. Owners/admins: name, billing email, config (eligibility,
 * branding, contact). Acute Insight staff only: price, free allowance, status.
 */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requirePractice(req, res, 'manage');
    if (!ctx) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patch: Partial<typeof practices.$inferInsert> = {};
    const changed: string[] = [];

    if ('name' in body) {
      // eslint-disable-next-line no-control-regex -- stripping control characters is the point
      const name = typeof body.name === 'string' ? body.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 160) : '';
      if (name.length < 2) return res.status(400).json({ error: 'Practice name is required' });
      patch.name = name;
      changed.push('name');
    }
    if ('billingEmail' in body) {
      const e = typeof body.billingEmail === 'string' ? body.billingEmail.trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return res.status(400).json({ error: 'Enter a valid billing email' });
      patch.billingEmail = e.slice(0, 255);
      changed.push('billingEmail');
    }
    if ('config' in body) {
      patch.config = coercePracticeConfig(body.config, practiceConfig(ctx.practice));
      changed.push('config');
    }

    const staffOnly = ['pricePerIntakeCents', 'includedIntakesPerMonth', 'status'].filter((k) => k in body);
    if (staffOnly.length > 0) {
      if (!ctx.session.isAdmin) return res.status(403).json({ error: 'Pricing and status are set by Acute Insight' });
      if ('pricePerIntakeCents' in body) {
        const n = Number(body.pricePerIntakeCents);
        if (!Number.isInteger(n) || n < 0 || n > 100_000) return res.status(400).json({ error: 'Invalid price' });
        patch.pricePerIntakeCents = n;
      }
      if ('includedIntakesPerMonth' in body) {
        const n = Number(body.includedIntakesPerMonth);
        if (!Number.isInteger(n) || n < 0 || n > 1_000_000) return res.status(400).json({ error: 'Invalid allowance' });
        patch.includedIntakesPerMonth = n;
      }
      if ('status' in body) {
        if (!(STATUSES as readonly unknown[]).includes(body.status)) return res.status(400).json({ error: 'Invalid status' });
        patch.status = body.status as (typeof STATUSES)[number];
      }
      changed.push(...staffOnly);
    }

    if (changed.length === 0) return res.status(400).json({ error: 'Nothing to update' });
    await db.update(practices).set(patch).where(eq(practices.id, ctx.practice.id));
    audit(req, {
      action: 'practice.update',
      actorUserId: ctx.session.userId,
      actorRole: ctx.session.isAdmin ? 'admin' : 'provider',
      resourceType: 'practice',
      resourceId: ctx.practice.id,
      practiceId: ctx.practice.id,
      meta: { fields: changed.join(',').slice(0, 64) },
    });
    res.json({ ok: true });
  } catch (error) {
    logErr('practice.update.error', error);
    res.status(500).json({ error: 'Failed to update practice' });
  }
}
