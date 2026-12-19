import type { Request, Response } from 'express';
import { requirePractice, practiceConfig, usageSummary } from '../../../lib/tenancy.js';
import { practiceStats } from '../../../lib/practice-stats.js';
import { meteredBillingConfigured } from '../../../lib/billing.js';
import { canManage, PAYERS, PAYER_LABEL } from '../../../lib/practice.js';
import { logErr, US_STATES } from '../../../lib/dispatch.js';

/** Everything the practice dashboard's first screen needs. Members only. */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requirePractice(req, res, 'member');
    if (!ctx) return;
    const p = ctx.practice;
    const [stats, usage] = await Promise.all([practiceStats(p.id), usageSummary(p)]);
    const manage = canManage(ctx.role);
    res.json({
      practice: {
        id: p.id,
        slug: p.slug,
        name: p.name,
        status: p.status,
        isDemo: p.isDemo,
        config: practiceConfig(p),
        trialEndsAt: p.trialEndsAt ? p.trialEndsAt.toISOString() : null,
        createdAt: p.createdAt ? p.createdAt.toISOString() : null,
        // Billing detail is for the people who pay.
        billing: manage
          ? {
              email: p.billingEmail,
              pricePerIntakeCents: p.pricePerIntakeCents,
              includedIntakesPerMonth: p.includedIntakesPerMonth,
              hasPaymentMethod: !!p.stripeCustomerId,
              hasSubscription: !!p.stripeSubscriptionId,
              available: meteredBillingConfigured(),
            }
          : null,
      },
      role: ctx.role,
      platformAdmin: ctx.session.isAdmin,
      stats,
      usage: manage ? usage : { periodStart: usage.periodStart, intakes: usage.intakes },
      options: { states: US_STATES, payers: PAYERS.map((p) => ({ value: p, label: PAYER_LABEL[p] })) },
    });
  } catch (error) {
    logErr('practice.get.error', error);
    res.status(500).json({ error: 'Failed to load practice' });
  }
}
