import type { Request, Response } from 'express';
import { sweepUsage } from '../../../../lib/billing.js';
import { logErr } from '../../../../lib/dispatch.js';

/** Hourly (EventBridge, via the Lambda cron path): report usage that could not be reported at intake time. */
export default async function handler(req: Request, res: Response) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const out = await sweepUsage();
    console.log(JSON.stringify({ event: 'billing.sweep', ...out }));
    res.json(out);
  } catch (error) {
    logErr('billing.sweep.error', error);
    res.status(500).json({ error: 'Sweep failed' });
  }
}
