import { useEffect, useState, type CSSProperties, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { Helmet } from '@dr.pogodin/react-helmet';
import { IntakeFlow, type ClinicContext } from './intake/index';
import { Field, inputStyle, PrimaryButton } from '@/components/practice-ui';

/* ────────────────────────────────────────────────────────────────────────────
   /p/:slug — a clinic's own intake link. Three quick questions (the clinic's
   eligibility gate), then the same Ace intake, branded and routed to the clinic.
   ──────────────────────────────────────────────────────────────────────────── */

interface PublicPractice {
  slug: string;
  name: string;
  isDemo: boolean;
  welcomeMessage: string | null;
  brandColor: string | null;
  clinicPhone: string | null;
  gate: { minAge: number; maxAge: number | null; allowedStates: string[]; excludedPayers: string[] };
  options: { states: string[]; payers: { value: string; label: string }[] };
}

/** #rrggbb → "h s% l%" for the app's hsl(var(--primary)) tokens. */
export function hexToHslTriple(hex: string): string | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => parseInt(x, 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return `${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`;
}

function Gate({ practice, onPass }: { practice: PublicPractice; onPass: (e: ClinicContext['eligibility']) => void }) {
  const [dateOfBirth, setDob] = useState('');
  const [state, setState] = useState(practice.gate.allowedStates.length === 1 ? practice.gate.allowedStates[0] : '');
  const [payer, setPayer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const states = practice.options.states; // all states on purpose: the patient answers truthfully and the gate decides

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/public/practice/${practice.slug}/eligibility`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dateOfBirth, state, payer }) });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && body.ok) onPass({ dateOfBirth, state, payer });
      else setError(body.error ?? 'Something went wrong. Please try again.');
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'hsl(var(--background))' }}>
      <header className="px-6 py-4" style={{ borderBottom: '1px solid hsl(var(--border-subtle) / 0.4)' }}>
        <div className="max-w-3xl mx-auto flex items-center justify-between">
          <span className="text-sm font-semibold" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>{practice.name}</span>
          <span className="text-xs" style={{ color: 'hsl(var(--text-dimmer))' }}>Online intake by Acute Insight</span>
        </div>
      </header>
      <main className="flex-1 flex items-start justify-center px-6 py-12">
        <div className="w-full max-w-lg">
          {practice.isDemo && (
            <div className="rounded-xl p-3 mb-6 text-xs" style={{ background: 'hsl(var(--warning) / 0.08)', border: '1px solid hsl(var(--warning) / 0.3)', color: 'hsl(var(--foreground))' }}>
              Demo clinic — not a real practice. Don’t enter real health information. <Link to="/demo/clinic" className="underline">See the clinic’s side</Link>.
            </div>
          )}
          <h1 className="display text-foreground mb-3" style={{ fontSize: 'clamp(2rem,5vw,3rem)' }}>Start your visit</h1>
          <p className="mb-8" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>
            {practice.welcomeMessage ?? `Answer three quick questions, then tell Ace what’s going on. ${practice.name} reviews every intake before your visit.`}
          </p>
          <form onSubmit={submit} className="space-y-4 rounded-2xl p-6" style={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border-subtle))' }}>
            <Field label="Date of birth">
              <input type="date" required style={inputStyle} value={dateOfBirth} onChange={(e) => setDob(e.target.value)} max={new Date().toISOString().slice(0, 10)} />
            </Field>
            <Field label="State you’re in right now" hint="Clinicians can only treat you where they’re licensed.">
              <select required style={inputStyle} value={state} onChange={(e) => setState(e.target.value)}>
                <option value="">Choose…</option>
                {states.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Insurance">
              <select required style={inputStyle} value={payer} onChange={(e) => setPayer(e.target.value)}>
                <option value="">Choose…</option>
                {practice.options.payers.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </Field>
            {error && <div role="alert" className="rounded-xl p-3 text-sm" style={{ background: 'hsl(var(--destructive) / 0.08)', border: '1px solid hsl(var(--destructive) / 0.3)', color: 'hsl(var(--foreground))' }}>{error}</div>}
            <PrimaryButton type="submit" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</PrimaryButton>
            <p className="text-xs" style={{ color: 'hsl(var(--text-dimmer))', lineHeight: 1.5 }}>
              If this is an emergency, call 911 now. For thoughts of self-harm, call or text 988.
            </p>
          </form>
        </div>
      </main>
    </div>
  );
}

export default function ClinicIntakePage() {
  const { slug = '' } = useParams();
  const [practice, setPractice] = useState<PublicPractice | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [eligibility, setEligibility] = useState<ClinicContext['eligibility'] | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/public/practice/${encodeURIComponent(slug)}`)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!live) return;
        if (r.ok) setPractice(body as PublicPractice);
        else setMissing((body as { error?: string }).error ?? 'Clinic not found');
      })
      .catch(() => live && setMissing('Could not load this clinic.'));
    return () => { live = false; };
  }, [slug]);

  const brand = practice?.brandColor ? hexToHslTriple(practice.brandColor) : null;
  // Readable text on the clinic's color: dark text on light brands, white on dark ones.
  const lightness = brand ? Number(brand.split(' ')[2].replace('%', '')) : 0;
  const themed = (brand ? { ['--primary' as string]: brand, ['--ring' as string]: brand, ['--primary-foreground' as string]: lightness > 55 ? '220 30% 6%' : '0 0% 100%' } : {}) as CSSProperties;

  return (
    <div style={themed}>
      <Helmet>
        <title>{practice ? `Start your visit — ${practice.name}` : 'Start your visit'}</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      {missing ? (
        <div className="min-h-screen flex items-center justify-center px-6 text-center" style={{ background: 'hsl(var(--background))' }}>
          <div>
            <h1 className="text-2xl font-bold mb-2" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>{missing}</h1>
            <p style={{ color: 'hsl(var(--text-dim))' }}>Check the link with your clinic. If this is an emergency, call 911.</p>
          </div>
        </div>
      ) : !practice ? (
        <div className="min-h-screen" style={{ background: 'hsl(var(--background))' }} />
      ) : !eligibility ? (
        <Gate practice={practice} onPass={setEligibility} />
      ) : (
        <IntakeFlow clinic={{ slug: practice.slug, name: practice.name, welcomeMessage: practice.welcomeMessage, clinicPhone: practice.clinicPhone, eligibility }} />
      )}
    </div>
  );
}
