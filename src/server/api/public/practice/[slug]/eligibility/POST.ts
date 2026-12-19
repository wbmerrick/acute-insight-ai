import type { Request, Response } from 'express';
import { practiceBySlug, practiceConfig, acceptingIntakes } from '../../../../../lib/tenancy.js';
import { checkEligibility, isValidSlug } from '../../../../../lib/practice.js';
import { logErr } from '../../../../../lib/dispatch.js';

/**
 * Public pre-check of a clinic's gate, so a signed-out visitor learns whether this
 * clinic can see them before they type a single symptom. Stores nothing — the
 * authoritative check runs again when the intake is reserved (/api/intake/start).
 */
export default async function handler(req: Request, res: Response) {
  try {
    const slug = String(req.params.slug ?? '').toLowerCase();
    if (!isValidSlug(slug)) return res.status(404).json({ error: 'Clinic not found' });
    const p = await practiceBySlug(slug);
    if (!p || !acceptingIntakes(p)) return res.status(404).json({ error: 'This clinic is not taking online intakes right now.' });
    const body = (req.body ?? {}) as { dateOfBirth?: unknown; state?: unknown; payer?: unknown };
    const r = checkEligibility(practiceConfig(p), { dateOfBirth: body.dateOfBirth, state: body.state, payer: body.payer });
    if (r.ok) return res.json({ ok: true });
    res.status(r.reason === 'invalid' ? 400 : 422).json({ ok: false, reason: r.reason, error: r.message });
  } catch (error) {
    logErr('public.practice.eligibility.error', error);
    res.status(500).json({ error: 'Could not check eligibility' });
  }
}
