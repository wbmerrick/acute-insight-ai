import { describe, it, expect } from 'vitest';
import {
  ageOn,
  canGrant,
  canManage,
  canSeeIntake,
  checkEligibility,
  hasClinicalAccess,
  passesDirectScope,
  coercePracticeConfig,
  DEFAULT_PRACTICE_CONFIG,
  estimateCents,
  hashInviteToken,
  isBillable,
  isValidSlug,
  periodStartOf,
  slugify,
  visibilityFor,
} from './practice';
import { fillDays } from './practice-stats';
import { rebaseDemoTimes, DEMO_INTAKES, DEMO_PATIENTS } from './demo';
import { meterEventBody, meteredBillingConfigured, meterEventName } from './billing';
import { coerceClinicalBrief } from '../../lib/clinical-brief';

const NOW = new Date('2026-12-18T15:00:00Z');

describe('ageOn', () => {
  it('counts whole years, before and after the birthday', () => {
    expect(ageOn('2000-12-18', NOW)).toBe(26);
    expect(ageOn('2000-12-19', NOW)).toBe(25);
  });
  it('rejects impossible, future and malformed dates', () => {
    expect(ageOn('2001-02-30', NOW)).toBeNull();
    expect(ageOn('2030-01-01', NOW)).toBeNull();
    expect(ageOn('12/18/2000', NOW)).toBeNull();
  });
});

describe('checkEligibility', () => {
  const base = { dateOfBirth: '1990-05-01', state: 'tn', payer: 'commercial' };

  it('passes an adult with commercial insurance in any state by default', () => {
    const r = checkEligibility(DEFAULT_PRACTICE_CONFIG, base, NOW);
    expect(r).toEqual({ ok: true, age: 36, state: 'TN', payer: 'commercial' });
  });

  it('excludes Medicare and Medicare Advantage by default', () => {
    expect(checkEligibility(DEFAULT_PRACTICE_CONFIG, { ...base, payer: 'medicare' }, NOW)).toMatchObject({ ok: false, reason: 'payer' });
    expect(checkEligibility(DEFAULT_PRACTICE_CONFIG, { ...base, payer: 'medicare_advantage' }, NOW)).toMatchObject({ ok: false, reason: 'payer' });
  });

  it('enforces the age range (inclusive) and minors by default', () => {
    expect(checkEligibility(DEFAULT_PRACTICE_CONFIG, { ...base, dateOfBirth: '2009-01-01' }, NOW)).toMatchObject({ ok: false, reason: 'age' });
    const cfg = coercePracticeConfig({ minAge: 18, maxAge: 64 });
    expect(checkEligibility(cfg, { ...base, dateOfBirth: '1962-12-18' }, NOW)).toMatchObject({ ok: true, age: 64 });
    expect(checkEligibility(cfg, { ...base, dateOfBirth: '1961-12-18' }, NOW)).toMatchObject({ ok: false, reason: 'age' });
  });

  it('enforces allowed states and names them in the message', () => {
    const cfg = coercePracticeConfig({ allowedStates: ['TN', 'KY'] });
    const r = checkEligibility(cfg, { ...base, state: 'GA' }, NOW);
    expect(r).toMatchObject({ ok: false, reason: 'state' });
    if (!r.ok) expect(r.message).toContain('KY, TN');
  });

  it('includes the clinic phone so an ineligible patient has somewhere to go', () => {
    const cfg = coercePracticeConfig({ clinicPhone: '(731) 555-0100' });
    const r = checkEligibility(cfg, { ...base, payer: 'medicare' }, NOW);
    if (r.ok) throw new Error('expected ineligible');
    expect(r.message).toContain('(731) 555-0100');
  });

  it('treats missing or junk answers as invalid, never as eligible', () => {
    expect(checkEligibility(DEFAULT_PRACTICE_CONFIG, { dateOfBirth: undefined, state: 'TN', payer: 'commercial' }, NOW)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkEligibility(DEFAULT_PRACTICE_CONFIG, { ...base, state: 'XX' }, NOW)).toMatchObject({ ok: false, reason: 'invalid' });
    expect(checkEligibility(DEFAULT_PRACTICE_CONFIG, { ...base, payer: 'cash' }, NOW)).toMatchObject({ ok: false, reason: 'invalid' });
  });
});

describe('coercePracticeConfig', () => {
  it('drops unknown keys and bad values, keeps good ones', () => {
    const c = coercePracticeConfig({ minAge: '21', maxAge: 'x', allowedStates: ['tn', 'ZZ', 'TN', 7], excludedPayers: ['medicaid', 'bogus'], brandColor: 'red', clinicPhone: 'call me', welcomeMessage: '  Hi\u0000 there  ', evil: true });
    expect(c.minAge).toBe(21);
    expect(c.maxAge).toBeNull();
    expect(c.allowedStates).toEqual(['TN']);
    expect(c.excludedPayers).toEqual(['medicaid']);
    expect(c.brandColor).toBeNull();
    expect(c.clinicPhone).toBeNull();
    expect(c.welcomeMessage).toBe('Hi  there');
    expect('evil' in c).toBe(false);
  });
  it('drops a maxAge below minAge rather than locking everyone out', () => {
    expect(coercePracticeConfig({ minAge: 30, maxAge: 20 }).maxAge).toBeNull();
  });
  it('merges a partial update onto the current config', () => {
    const current = coercePracticeConfig({ allowedStates: ['TN'], clinicPhone: '731-555-0100' });
    const next = coercePracticeConfig({ brandColor: '#0E7C66' }, current);
    expect(next).toMatchObject({ allowedStates: ['TN'], clinicPhone: '731-555-0100', brandColor: '#0e7c66' });
  });
  it('never throws on garbage', () => {
    expect(coercePracticeConfig(null)).toEqual(DEFAULT_PRACTICE_CONFIG);
    expect(coercePracticeConfig('nope')).toEqual(DEFAULT_PRACTICE_CONFIG);
  });
});

describe('slugs', () => {
  it('slugifies names', () => {
    expect(slugify('Riverbend Family Medicine')).toBe('riverbend-family-medicine');
    expect(slugify('St. Mary’s Clinic & Urgent Care!')).toBe('st-mary-s-clinic-and-urgent-care');
    expect(slugify('Clínica Pérez')).toBe('clinica-perez');
  });
  it('validates and reserves', () => {
    expect(isValidSlug('riverbend-fm')).toBe(true);
    expect(isValidSlug('ab')).toBe(false);
    expect(isValidSlug('-bad')).toBe(false);
    expect(isValidSlug('bad--slug')).toBe(false);
    expect(isValidSlug('Upper')).toBe(false);
    expect(isValidSlug('admin')).toBe(false);
    expect(isValidSlug('demo')).toBe(false);
  });
});

describe('roles', () => {
  it('only owners and admins manage', () => {
    expect(canManage('owner')).toBe(true);
    expect(canManage('admin')).toBe(true);
    expect(canManage('clinician')).toBe(false);
    expect(canManage(null)).toBe(false);
  });
  it('only an owner can grant owner', () => {
    expect(canGrant('owner', 'owner')).toBe(true);
    expect(canGrant('admin', 'owner')).toBe(false);
    expect(canGrant('admin', 'clinician')).toBe(true);
    expect(canGrant('clinician', 'clinician')).toBe(false);
  });
});

describe('tenancy visibility', () => {
  it('platform staff see everything', () => {
    const v = visibilityFor(true, false, []);
    expect(canSeeIntake(v, null)).toBe(true);
    expect(canSeeIntake(v, 99)).toBe(true);
    expect(hasClinicalAccess(v)).toBe(true);
  });
  it('clinic staff see only their practices — never direct intakes, never another clinic', () => {
    const v = visibilityFor(false, false, [3, 3, 5]);
    expect(v).toEqual({ kind: 'scoped', practiceIds: [3, 5], direct: false });
    expect(canSeeIntake(v, 3)).toBe(true);
    expect(canSeeIntake(v, 4)).toBe(false);
    expect(canSeeIntake(v, null)).toBe(false);
  });
  it('a clinic clinician removed from their last practice loses clinical access entirely', () => {
    const v = visibilityFor(false, false, []);
    expect(hasClinicalAccess(v)).toBe(false);
    expect(canSeeIntake(v, null)).toBe(false);
  });
  it('Acute Insight direct clinicians see direct intakes, plus any practice they join', () => {
    const v = visibilityFor(false, true, [7]);
    expect(canSeeIntake(v, null)).toBe(true);
    expect(canSeeIntake(v, 7)).toBe(true);
    expect(canSeeIntake(v, 8)).toBe(false);
  });
  it('PROVIDER_SCOPE=assigned applies to direct intakes only', () => {
    const allowed = new Set(['p1']);
    expect(passesDirectScope({ practiceId: null, patientId: 'p1' }, allowed)).toBe(true);
    expect(passesDirectScope({ practiceId: null, patientId: 'p2' }, allowed)).toBe(false);
    expect(passesDirectScope({ practiceId: 4, patientId: 'p2' }, allowed)).toBe(true);
    expect(passesDirectScope({ practiceId: null, patientId: 'p2' }, null)).toBe(true);
  });
});

describe('billing helpers', () => {
  it('period start is the first of the UTC month', () => {
    expect(periodStartOf(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12-01');
    expect(periodStartOf(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  });
  it('bills after the free allowance; never bills the demo', () => {
    expect(isBillable({ isDemo: false, usedThisPeriod: 0, included: 0 })).toBe(true);
    expect(isBillable({ isDemo: false, usedThisPeriod: 24, included: 25 })).toBe(false);
    expect(isBillable({ isDemo: false, usedThisPeriod: 25, included: 25 })).toBe(true);
    expect(isBillable({ isDemo: true, usedThisPeriod: 999, included: 0 })).toBe(false);
  });
  it('estimates', () => {
    expect(estimateCents(120, 300)).toBe(36_000);
    expect(estimateCents(-1, 300)).toBe(0);
  });
  it('meter events are idempotent per usage row and carry the customer', () => {
    const body = meterEventBody({ usageId: 42, customerId: 'cus_123', createdAt: new Date('2026-12-18T00:00:00Z') }, {});
    expect(body).toEqual({ event_name: 'acute_insight_intake', identifier: 'usage_42', timestamp: 1797552000, payload: { stripe_customer_id: 'cus_123', value: '1' } });
    expect(meterEventName({ STRIPE_METER_EVENT_NAME: 'custom' })).toBe('custom');
  });
  it('metered billing needs both the key and the price', () => {
    expect(meteredBillingConfigured({ STRIPE_SECRET_KEY: 'sk' })).toBe(false);
    expect(meteredBillingConfigured({ STRIPE_SECRET_KEY: 'sk', STRIPE_INTAKE_PRICE_ID: 'price_1' })).toBe(true);
  });
  it('invite tokens are stored hashed', () => {
    expect(hashInviteToken('abc')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashInviteToken('abc')).not.toBe('abc');
  });
});

describe('dashboard + demo', () => {
  it('fillDays returns every day in the window, oldest first', () => {
    const days = fillDays([{ day: '2026-12-17', count: 4 }], 3, NOW);
    expect(days).toEqual([
      { day: '2026-12-16', count: 0 },
      { day: '2026-12-17', count: 4 },
      { day: '2026-12-18', count: 0 },
    ]);
  });
  it('rebaseDemoTimes keeps order and makes the newest ~20 minutes ago', () => {
    const a = new Date('2026-01-01T00:00:00Z');
    const b = new Date('2026-01-01T05:00:00Z');
    const [ra, rb] = rebaseDemoTimes([a, b], NOW);
    expect(NOW.getTime() - rb.getTime()).toBe(20 * 60_000);
    expect(rb.getTime() - ra.getTime()).toBe(5 * 3600_000);
  });
  it('every demo brief is a valid ClinicalBrief and every intake has a patient', () => {
    const ids = new Set(DEMO_PATIENTS.map((p) => p.id));
    for (const i of DEMO_INTAKES) {
      expect(ids.has(i.patientId)).toBe(true);
      expect(coerceClinicalBrief(i.brief)).not.toBeNull();
    }
  });
});
