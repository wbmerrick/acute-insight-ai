import type { Request, Response } from 'express';
import { requirePractice } from '../../../../../lib/tenancy.js';
import { createPortalSession } from '../../../../../lib/billing.js';
import { stripeConfigured } from '../../../../../lib/stripe.js';
import { logErr, publicBaseUrl } from '../../../../../lib/dispatch.js';

/** Stripe Customer Portal: invoices, card, cancel. Owners/admins. */
export default async function handler(req: Request, res: Response) {
  try {
    const ctx = await requirePractice(req, res, 'manage');
    if (!ctx) return;
    if (!stripeConfigured() || !ctx.practice.stripeCustomerId) return res.status(409).json({ error: 'Set up billing first.' });
    const portal = await createPortalSession(ctx.practice.stripeCustomerId, `${publicBaseUrl(req)}/practice`);
    res.json({ url: portal.url });
  } catch (error) {
    logErr('practice.billing.portal.error', error);
    res.status(502).json({ error: 'Could not open billing. Try again in a minute.' });
  }
}
