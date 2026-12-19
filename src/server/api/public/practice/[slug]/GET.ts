import type { Request, Response } from 'express';
import { practiceBySlug, practiceConfig, acceptingIntakes } from '../../../../lib/tenancy.js';
import { isValidSlug, PAYERS, PAYER_LABEL } from '../../../../lib/practice.js';
import { logErr, US_STATES } from '../../../../lib/dispatch.js';

/**
 * Public: what the practice intake page (/p/:slug) needs before sign-in — the
 * clinic's name, branding and gate rules. Nothing about patients, usage or billing.
 */
export default async function handler(req: Request, res: Response) {
  try {
    const slug = String(req.params.slug ?? '').toLowerCase();
    if (!isValidSlug(slug)) return res.status(404).json({ error: 'Clinic not found' });
    const p = await practiceBySlug(slug);
    if (!p || !acceptingIntakes(p)) return res.status(404).json({ error: 'This clinic is not taking online intakes right now.' });
    const c = practiceConfig(p);
    res.json({
      slug: p.slug,
      name: p.name,
      isDemo: p.isDemo,
      welcomeMessage: c.welcomeMessage,
      brandColor: c.brandColor,
      clinicPhone: c.clinicPhone,
      gate: { minAge: c.minAge, maxAge: c.maxAge, allowedStates: c.allowedStates, excludedPayers: c.excludedPayers },
      options: { states: US_STATES, payers: PAYERS.map((v) => ({ value: v, label: PAYER_LABEL[v] })) },
    });
  } catch (error) {
    logErr('public.practice.error', error);
    res.status(500).json({ error: 'Failed to load clinic' });
  }
}
