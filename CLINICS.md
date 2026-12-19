# Acute Insight for clinics (multi-tenant)

Independent clinics license Acute Insight and pay **per completed intake**.

## What a clinic gets
- **Branded intake link** `/p/<slug>` (+ QR code and website button on `/practice` → Intake link).
- **Eligibility gate** before chat: age range, states, excluded payers (Medicare + Medicare Advantage excluded by default). Ineligible patients see the clinic's phone number and are never billed.
- **Clinic dashboard** `/practice`: overview (volume, completion rate, triage mix), settings, team invites (owner / admin / clinician), billing.
- **Intake inbox**: the existing `/provider` page, scoped to the clinic.

## Isolation rules (src/server/lib/tenancy.ts, tested in practice.test.ts + practice e2e)
- Clinic members see only their clinic's intakes. Clinic staff are never given `user.role = 'provider'`; membership is what grants access, so removing someone removes access.
- Acute Insight direct clinicians (`role = 'provider'`) see direct intakes only. `PROVIDER_SCOPE=assigned` applies to direct intakes only.
- Clinic intakes never enter the open dispatch marketplace.
- A patient who deletes their account is de-identified, not hard-deleted, when they have clinic intakes (the clinic's medical record).

## Billing
- Each completed clinic intake writes one `usage_events` row (unique per intake). Rows inside the monthly free allowance, or in the demo practice, are not billable.
- With `STRIPE_SECRET_KEY` + `STRIPE_INTAKE_PRICE_ID` set, billable rows are sent to a Stripe Billing Meter immediately; anything that couldn't be sent is retried by the hourly cron `/api/practice/billing/sweep`. Stripe only accepts meter events up to 35 days old.
- The clinic adds a card via Stripe Checkout (subscription on the metered price) and manages invoices in the Stripe Customer Portal (enable the portal in Stripe settings).
- Price and free allowance are per practice; only Acute Insight admins (`is_admin`) can change them (`PUT /api/practice/:id`).

## Sales demo
- `npm run demo:seed` (with `DATABASE_URL`) creates "Riverbend Family Medicine (Demo)" with 10 fictional patients and hand-written briefs. Re-run any time; it's idempotent.
- `npm run demo:seed -- --owner you@example.com` also makes your account its owner, so you can demo the signed-in dashboard.
- Public, signed-out demo: `/demo/clinic`. Patient side: `/p/demo-clinic`. The public demo can only ever show rows marked `sample = true`.

## Deploy checklist
1. Apply `drizzle/0005_multi_tenant_practices.sql`, then re-run `db/roles-and-rls.sql`.
2. `npm run demo:seed` against production.
3. Stripe: meter + usage price → `STRIPE_INTAKE_PRICE_ID`; enable Customer Portal; webhook already points at `/api/stripe/webhook` (add `customer.subscription.deleted`).
4. Before a clinic sends real patients: the AWS BAA (covers hosting, database, Bedrock, SES and Polly), a BAA with Twilio if texting is on, and a BAA between Acute Insight and the clinic.
