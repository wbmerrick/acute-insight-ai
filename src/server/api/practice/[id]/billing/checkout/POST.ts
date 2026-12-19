import type { Request, Response } from 'express';
import { requirePractice } from '../../../../../lib/tenancy.js';
import { createBillingCheckout, meteredBillingConfigured } from '../../../../../lib/billing.js';
import { audit } from '../../../../../lib/audit.js';
import { logErr, publicBaseUrl } from '../../../../../lib/dispatch.js';

/** Start Stripe Checkout to put a card on file for usage-based billing. Owners/admins. */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requirePractice(req, res, 'manage');
    if (!ctx) return;
    if (ctx.practice.isDemo) return res.status(409).json({ error: 'The demo practice is never billed.' });
    if (!meteredBillingConfigured()) return res.status(503).json({ error: 'Billing is not switched on yet. We will reach out before your first invoice.' });
    if (ctx.practice.stripeSubscriptionId) return res.status(409).json({ error: 'Billing is already set up. Use “Manage billing” to change your card.' });
    const base = publicBaseUrl(req);
    const session = await createBillingCheckout({
      practiceId: ctx.practice.id,
      practiceName: ctx.practice.name,
      customerId: ctx.practice.stripeCustomerId,
      email: ctx.practice.billingEmail ?? ctx.session.email,
      successUrl: `${base}/practice?billing=done`,
      cancelUrl: `${base}/practice?billing=cancelled`,
    });
    audit(req, { action: 'practice.billing.checkout', actorUserId: ctx.session.userId, actorRole: 'provider', resourceType: 'practice', resourceId: ctx.practice.id, practiceId: ctx.practice.id });
    res.json({ url: session.url });
  } catch (error) {
    logErr('practice.billing.checkout.error', error);
    res.status(502).json({ error: 'Could not open billing setup. Try again in a minute.' });
  }
}
