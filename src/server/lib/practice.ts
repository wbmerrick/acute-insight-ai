/**
 * Practices (tenants) — pure rules, no database. Everything here is unit-tested
 * in practice.test.ts; the database side lives in tenancy.ts.
 *
 *   - PracticeConfig: what a clinic can tune (eligibility gate, branding, contact)
 *   - checkEligibility: the gate a patient passes before a practice intake starts
 *   - slugs, roles, billing period + estimate helpers
 */
import { createHash } from 'node:crypto';
import { US_STATES } from './dispatch.js';

export const PAYERS = ['commercial', 'medicare', 'medicare_advantage', 'medicaid', 'tricare', 'self_pay', 'other'] as const;
export type Payer = (typeof PAYERS)[number];

export const PAYER_LABEL: Record<Payer, string> = {
  commercial: 'Commercial / employer insurance',
  medicare: 'Medicare',
  medicare_advantage: 'Medicare Advantage',
  medicaid: 'Medicaid',
  tricare: 'TRICARE',
  self_pay: 'Self-pay / no insurance',
  other: 'Other',
};

export interface PracticeConfig {
  minAge: number; // inclusive
  maxAge: number | null; // inclusive; null = no upper limit
  allowedStates: string[]; // where the patient is physically located; empty = any US state
  excludedPayers: Payer[];
  welcomeMessage: string | null; // shown on the practice intake page
  ineligibleMessage: string | null; // shown when the gate says no
  brandColor: string | null; // #RRGGBB
  clinicPhone: string | null;
}

/** New practices start here. Medicare is excluded by default (pilot decision — practices can change it). */
export const DEFAULT_PRACTICE_CONFIG: PracticeConfig = {
  minAge: 18,
  maxAge: null,
  allowedStates: [],
  excludedPayers: ['medicare', 'medicare_advantage'],
  welcomeMessage: null,
  ineligibleMessage: null,
  brandColor: null,
  clinicPhone: null,
};

const HEX = /^#[0-9a-fA-F]{6}$/;
const PHONE = /^[0-9+().\-\s]{7,24}$/;

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  return t ? t.slice(0, max) : null;
}

function cleanAge(v: unknown): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 120 ? n : null;
}

/**
 * Coerce anything (a DB jsonb value, a PUT body) into a valid config. Unknown
 * keys are dropped, bad values fall back to the defaults. Never throws.
 */
export function coercePracticeConfig(raw: unknown, base: PracticeConfig = DEFAULT_PRACTICE_CONFIG): PracticeConfig {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const minAge = 'minAge' in r ? cleanAge(r.minAge) ?? base.minAge : base.minAge;
  let maxAge = 'maxAge' in r ? (r.maxAge === null || r.maxAge === '' ? null : cleanAge(r.maxAge) ?? base.maxAge) : base.maxAge;
  if (maxAge !== null && maxAge < minAge) maxAge = null;
  const allowedStates =
    'allowedStates' in r && Array.isArray(r.allowedStates)
      ? [...new Set(r.allowedStates.filter((s): s is string => typeof s === 'string').map((s) => s.toUpperCase()).filter((s) => (US_STATES as readonly string[]).includes(s)))].sort()
      : base.allowedStates;
  const excludedPayers =
    'excludedPayers' in r && Array.isArray(r.excludedPayers)
      ? [...new Set(r.excludedPayers.filter((p): p is Payer => typeof p === 'string' && (PAYERS as readonly string[]).includes(p)))]
      : base.excludedPayers;
  const brandColor = 'brandColor' in r ? (typeof r.brandColor === 'string' && HEX.test(r.brandColor) ? r.brandColor.toLowerCase() : null) : base.brandColor;
  const clinicPhone = 'clinicPhone' in r ? (typeof r.clinicPhone === 'string' && PHONE.test(r.clinicPhone.trim()) ? r.clinicPhone.trim() : null) : base.clinicPhone;
  return {
    minAge,
    maxAge,
    allowedStates,
    excludedPayers,
    welcomeMessage: 'welcomeMessage' in r ? cleanText(r.welcomeMessage, 280) : base.welcomeMessage,
    ineligibleMessage: 'ineligibleMessage' in r ? cleanText(r.ineligibleMessage, 280) : base.ineligibleMessage,
    brandColor,
    clinicPhone,
  };
}

// ─── Eligibility gate ────────────────────────────────────────────────────────

export interface EligibilityInput {
  dateOfBirth: unknown; // YYYY-MM-DD
  state: unknown; // 2-letter
  payer: unknown;
}

export type EligibilityReason = 'invalid' | 'age' | 'state' | 'payer';

export type EligibilityResult =
  | { ok: true; age: number; state: string; payer: Payer }
  | { ok: false; reason: EligibilityReason; message: string };

/** Whole years between dob and now (UTC). null for an impossible or future date. */
export function ageOn(dob: string, now: Date): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const birth = new Date(Date.UTC(y, mo - 1, d));
  if (birth.getUTCFullYear() !== y || birth.getUTCMonth() !== mo - 1 || birth.getUTCDate() !== d) return null; // 2025-02-30
  if (birth.getTime() > now.getTime()) return null;
  let age = now.getUTCFullYear() - y;
  const beforeBirthday = now.getUTCMonth() < mo - 1 || (now.getUTCMonth() === mo - 1 && now.getUTCDate() < d);
  if (beforeBirthday) age -= 1;
  return age >= 0 && age <= 130 ? age : null;
}

export function checkEligibility(config: PracticeConfig, input: EligibilityInput, now: Date = new Date()): EligibilityResult {
  const dob = typeof input.dateOfBirth === 'string' ? input.dateOfBirth.trim() : '';
  const age = ageOn(dob, now);
  const state = typeof input.state === 'string' ? input.state.trim().toUpperCase() : '';
  const payer = typeof input.payer === 'string' ? input.payer : '';
  if (age === null || !(US_STATES as readonly string[]).includes(state) || !(PAYERS as readonly string[]).includes(payer)) {
    return { ok: false, reason: 'invalid', message: 'Please enter your date of birth, the state you are in right now, and your insurance type.' };
  }
  const fallback = config.ineligibleMessage ?? 'This clinic can’t take this visit online.';
  const call = config.clinicPhone ? ` Please call ${config.clinicPhone}.` : ' Please contact the clinic directly.';
  if (age < config.minAge || (config.maxAge !== null && age > config.maxAge)) {
    return { ok: false, reason: 'age', message: `${fallback}${call}` };
  }
  if (config.allowedStates.length > 0 && !config.allowedStates.includes(state)) {
    return { ok: false, reason: 'state', message: `${fallback} Online visits are only available to patients located in ${config.allowedStates.join(', ')}.${call}` };
  }
  if (config.excludedPayers.includes(payer as Payer)) {
    return { ok: false, reason: 'payer', message: `${fallback}${call}` };
  }
  return { ok: true, age, state, payer: payer as Payer };
}

// ─── Slugs ───────────────────────────────────────────────────────────────────

const RESERVED_SLUGS = new Set(['demo', 'admin', 'api', 'new', 'join', 'login', 'signup', 'practice', 'p', 'www', 'app', 'help', 'support']);

export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/.test(slug) && !slug.includes('--') && !RESERVED_SLUGS.has(slug);
}

// ─── Roles ───────────────────────────────────────────────────────────────────

export const PRACTICE_ROLES = ['owner', 'admin', 'clinician'] as const;
export type PracticeRole = (typeof PRACTICE_ROLES)[number];

export function isPracticeRole(r: unknown): r is PracticeRole {
  return typeof r === 'string' && (PRACTICE_ROLES as readonly string[]).includes(r);
}

/** Invite links carry a random token; only its hash is stored. */
export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Settings, team and billing. Clinicians see intakes only. */
export function canManage(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

/** Only an owner may grant owner. An admin may invite admins and clinicians. */
export function canGrant(actorRole: string, targetRole: PracticeRole): boolean {
  if (actorRole === 'owner') return true;
  if (actorRole === 'admin') return targetRole !== 'owner';
  return false;
}

// ─── Tenancy visibility ──────────────────────────────────────────────────────

/**
 * Which intakes a signed-in clinician may see:
 *   platform — Acute Insight staff (user.is_admin): everything
 *   scoped   — practice members see their practices' intakes; Acute Insight's own
 *              direct clinicians (user.role = 'provider') also see direct intakes.
 * Clinic staff are never given role 'provider', so leaving a practice can't
 * silently hand someone the direct-to-consumer patients.
 */
export type IntakeVisibility = { kind: 'platform' } | { kind: 'scoped'; practiceIds: number[]; direct: boolean };

export function visibilityFor(isAdmin: boolean, isDirectProvider: boolean, memberPracticeIds: number[]): IntakeVisibility {
  if (isAdmin) return { kind: 'platform' };
  return { kind: 'scoped', practiceIds: [...new Set(memberPracticeIds)], direct: isDirectProvider };
}

/** May this viewer reach clinical surfaces at all? */
export function hasClinicalAccess(v: IntakeVisibility): boolean {
  return v.kind === 'platform' || v.direct || v.practiceIds.length > 0;
}

export function canSeeIntake(v: IntakeVisibility, intakePracticeId: number | null | undefined): boolean {
  if (v.kind === 'platform') return true;
  if (intakePracticeId == null) return v.direct;
  return v.practiceIds.includes(intakePracticeId);
}

/**
 * PROVIDER_SCOPE=assigned (minimum necessary between Acute Insight's own clinicians)
 * applies to direct intakes only. Inside a practice, the clinic's own team sees the
 * clinic's intakes — that is the product the clinic is buying.
 */
export function passesDirectScope(row: { practiceId: number | null; patientId: string }, allowed: Set<string> | null): boolean {
  return row.practiceId != null || allowed === null || allowed.has(row.patientId);
}

// ─── Billing ─────────────────────────────────────────────────────────────────

/** First day of the UTC calendar month, as YYYY-MM-DD (the usage_events.period_start key). */
export function periodStartOf(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/** An intake is billable unless the practice is a demo or it falls inside the monthly free allowance. */
export function isBillable(opts: { isDemo: boolean; usedThisPeriod: number; included: number }): boolean {
  if (opts.isDemo) return false;
  return opts.usedThisPeriod >= Math.max(0, opts.included);
}

export function estimateCents(billableCount: number, unitPriceCents: number): number {
  return Math.max(0, billableCount) * Math.max(0, unitPriceCents);
}
