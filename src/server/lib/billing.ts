/**
 * Practice billing — usage-based, one unit per completed intake.
 *
 * Stripe side (set up once in the Stripe dashboard):
 *   1. A Billing Meter with event name STRIPE_METER_EVENT_NAME (default "acute_insight_intake"),
 *      aggregation = sum, customer mapping = payload key "stripe_customer_id".
 *   2. A recurring, usage-based Price attached to that meter → STRIPE_INTAKE_PRICE_ID.
 *      Its unit amount should match practices.price_per_intake_cents (the in-app estimate).
 *
 * Off until STRIPE_SECRET_KEY and STRIPE_INTAKE_PRICE_ID are both set. Until then usage
 * still accrues in usage_events (status 'pending') and is reported by the sweep once a
 * practice has a Stripe customer. Stripe accepts meter events up to 35 days old, so a
 * practice should finish billing setup within its first month.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { intakeSessions, practices, usageEvents } from '../db/schema.js';
import { recordIntakeUsage } from './tenancy.js';
import { stripeConfigured, stripePost, StripeError } from './stripe.js';

export const MAX_REPORT_ATTEMPTS = 8;
const STRIPE_MAX_EVENT_AGE_MS = 35 * 24 * 3600_000;

export function meteredBillingConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.STRIPE_SECRET_KEY && !!env.STRIPE_INTAKE_PRICE_ID;
}

export function meterEventName(env: NodeJS.ProcessEnv = process.env): string {
  return env.STRIPE_METER_EVENT_NAME || 'acute_insight_intake';
}

/** The meter event for one intake. identifier makes Stripe dedupe retries. */
export function meterEventBody(opts: { usageId: number; customerId: string; createdAt: Date }, env: NodeJS.ProcessEnv = process.env) {
  return {
    event_name: meterEventName(env),
    identifier: `usage_${opts.usageId}`,
    timestamp: Math.floor(opts.createdAt.getTime() / 1000),
    payload: { stripe_customer_id: opts.customerId, value: '1' },
  };
}

export async function sendMeterEvent(opts: { usageId: number; customerId: string; createdAt: Date }): Promise<void> {
  await stripePost('/billing/meter_events', meterEventBody(opts), `meter-usage-${opts.usageId}`);
}

/**
 * Report one usage row now if it can be. Never throws: the row's status says what happened.
 *   reported — Stripe has it · pending — no customer yet / transient error (sweep retries)
 *   failed — Stripe rejected it, or it is too old / retried too often (needs a human)
 */
export async function reportUsage(usageId: number): Promise<'reported' | 'pending' | 'failed' | 'skipped'> {
  const [row] = await db
    .select({
      id: usageEvents.id,
      billable: usageEvents.billable,
      status: usageEvents.reportStatus,
      attempts: usageEvents.reportAttempts,
      createdAt: usageEvents.createdAt,
      customerId: practices.stripeCustomerId,
    })
    .from(usageEvents)
    .innerJoin(practices, eq(practices.id, usageEvents.practiceId))
    .where(eq(usageEvents.id, usageId))
    .limit(1);
  if (!row) return 'failed';
  if (!row.billable || row.status === 'skipped') return 'skipped';
  if (row.status === 'reported') return 'reported';
  if (!meteredBillingConfigured() || !row.customerId) return 'pending';

  const createdAt = row.createdAt ?? new Date();
  if (Date.now() - createdAt.getTime() > STRIPE_MAX_EVENT_AGE_MS || row.attempts >= MAX_REPORT_ATTEMPTS) {
    await db.update(usageEvents).set({ reportStatus: 'failed' }).where(eq(usageEvents.id, row.id));
    return 'failed';
  }
  try {
    await sendMeterEvent({ usageId: row.id, customerId: row.customerId, createdAt });
    await db
      .update(usageEvents)
      .set({ reportStatus: 'reported', reportedAt: new Date(), reportAttempts: sql`${usageEvents.reportAttempts} + 1` })
      .where(eq(usageEvents.id, row.id));
    return 'reported';
  } catch (err) {
    const permanent = err instanceof StripeError && !err.transient;
    await db
      .update(usageEvents)
      .set({ reportStatus: permanent ? 'failed' : 'pending', reportAttempts: sql`${usageEvents.reportAttempts} + 1` })
      .where(eq(usageEvents.id, row.id));
    console.error(JSON.stringify({ event: 'billing.report_failed', usageId: row.id, permanent, error: err instanceof Error ? err.message : String(err) }));
    return permanent ? 'failed' : 'pending';
  }
}

/**
 * Completed clinic intakes with no usage row — recording failed after the intake
 * committed. Record them now, dated to when the intake completed. Runs whether or
 * not Stripe is configured: the ledger must be complete either way.
 */
export async function backfillUsage(limit = 200): Promise<number> {
  const missing = await db
    .select({ id: intakeSessions.id, practiceId: intakeSessions.practiceId, at: intakeSessions.updatedAt })
    .from(intakeSessions)
    .leftJoin(usageEvents, eq(usageEvents.intakeSessionId, intakeSessions.id))
    .where(and(eq(intakeSessions.status, 'complete'), isNotNull(intakeSessions.practiceId), eq(intakeSessions.sample, false), isNull(usageEvents.id)))
    .orderBy(asc(intakeSessions.updatedAt))
    .limit(limit);
  let recorded = 0;
  for (const m of missing) {
    if (m.practiceId == null) continue;
    const row = await recordIntakeUsage(m.id, m.practiceId, m.at ?? new Date());
    if (row) recorded += 1;
  }
  return recorded;
}

/** Backfill missing rows, then retry pending usage for practices that now have a Stripe customer. Oldest first, bounded. */
export async function sweepUsage(limit = 200): Promise<{ backfilled: number; checked: number; reported: number; pending: number; failed: number }> {
  const out = { backfilled: await backfillUsage(limit), checked: 0, reported: 0, pending: 0, failed: 0 };
  if (!meteredBillingConfigured()) return out;
  const rows = await db
    .select({ id: usageEvents.id })
    .from(usageEvents)
    .innerJoin(practices, eq(practices.id, usageEvents.practiceId))
    .where(and(inArray(usageEvents.reportStatus, ['pending']), isNotNull(practices.stripeCustomerId), lt(usageEvents.reportAttempts, MAX_REPORT_ATTEMPTS)))
    .orderBy(asc(usageEvents.createdAt))
    .limit(limit);
  for (const r of rows) {
    out.checked += 1;
    const s = await reportUsage(r.id);
    if (s === 'reported') out.reported += 1;
    else if (s === 'failed') out.failed += 1;
    else if (s === 'pending') out.pending += 1;
  }
  return out;
}

// ─── Billing setup (Checkout) and self-serve management (Customer Portal) ────

export async function createBillingCheckout(opts: {
  practiceId: number;
  practiceName: string;
  customerId: string | null;
  email: string;
  successUrl: string;
  cancelUrl: string;
}): Promise<{ id: string; url: string }> {
  const priceId = process.env.STRIPE_INTAKE_PRICE_ID;
  if (!stripeConfigured() || !priceId) throw new Error('Billing not configured');
  const meta = { kind: 'practice_billing', practice_id: String(opts.practiceId) };
  return stripePost<{ id: string; url: string }>(
    '/checkout/sessions',
    {
      mode: 'subscription',
      ...(opts.customerId ? { customer: opts.customerId } : { customer_email: opts.email }),
      line_items: [{ price: priceId }], // usage-based price: no quantity
      success_url: opts.successUrl,
      cancel_url: opts.cancelUrl,
      // Not a number on purpose: the webhook reads a numeric client_reference_id as a visit id.
      client_reference_id: `practice_${opts.practiceId}`,
      metadata: meta,
      subscription_data: { metadata: meta, description: `Acute Insight — ${opts.practiceName.slice(0, 100)}` },
    },
    `practice-${opts.practiceId}-billing-${Math.floor(Date.now() / 60_000)}`,
  );
}

export async function createPortalSession(customerId: string, returnUrl: string): Promise<{ url: string }> {
  return stripePost<{ url: string }>('/billing_portal/sessions', { customer: customerId, return_url: returnUrl });
}

/**
 * Webhook side. Returns true when the event was a practice-billing event (handled here),
 * false when it belongs to someone else (visits, Connect).
 */
export async function handleBillingWebhook(type: string, obj: Record<string, unknown>): Promise<boolean> {
  const meta = (obj.metadata as Record<string, string> | undefined) ?? {};
  if (meta.kind !== 'practice_billing') return false;
  const practiceId = Number(meta.practice_id);
  if (!Number.isInteger(practiceId)) return true;

  if (type === 'checkout.session.completed') {
    const customer = typeof obj.customer === 'string' ? obj.customer : null;
    const subscription = typeof obj.subscription === 'string' ? obj.subscription : null;
    if (customer) {
      await db
        .update(practices)
        .set({ stripeCustomerId: customer, stripeSubscriptionId: subscription, status: sql`case when ${practices.status} = 'suspended' then 'suspended' else 'active' end` })
        .where(eq(practices.id, practiceId));
      // Anything that accrued before billing was set up can go now.
      void sweepUsage().catch(() => undefined);
    }
  } else if (type === 'customer.subscription.deleted') {
    await db.update(practices).set({ stripeSubscriptionId: null }).where(and(eq(practices.id, practiceId), eq(practices.stripeSubscriptionId, String(obj.id ?? ''))));
  }
  return true;
}
