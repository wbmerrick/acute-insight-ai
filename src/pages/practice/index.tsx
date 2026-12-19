import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Helmet } from '@dr.pogodin/react-helmet';
import QRCode from 'qrcode';
import { useSession, signOut, ProtectedRoute } from '@/lib/auth/auth-client';
import { sensitiveFetch } from '@/components/reauth';
import { IdleGuard } from '@/components/idle-guard';
import {
  AcuityBars,
  DailyBars,
  Field,
  GhostButton,
  inputStyle,
  Panel,
  Pill,
  PrimaryButton,
  StatRow,
  usd,
  type PracticeStats,
} from '@/components/practice-ui';

/* ────────────────────────────────────────────────────────────────────────────
   /practice — the clinic's home. Overview, intake link + QR, settings, team,
   billing. Clinicians see Overview + Intake link; owners/admins see it all.
   The intake inbox itself is /provider (same briefs, scoped to the clinic).
   ──────────────────────────────────────────────────────────────────────────── */

type Role = 'owner' | 'admin' | 'clinician';
type Payer = 'commercial' | 'medicare' | 'medicare_advantage' | 'medicaid' | 'tricare' | 'self_pay' | 'other';

interface PracticeConfig {
  minAge: number;
  maxAge: number | null;
  allowedStates: string[];
  excludedPayers: Payer[];
  welcomeMessage: string | null;
  ineligibleMessage: string | null;
  brandColor: string | null;
  clinicPhone: string | null;
}

interface PracticeDetail {
  practice: {
    id: number;
    slug: string;
    name: string;
    status: 'trial' | 'active' | 'suspended';
    isDemo: boolean;
    config: PracticeConfig;
    trialEndsAt: string | null;
    billing: null | {
      email: string | null;
      pricePerIntakeCents: number;
      includedIntakesPerMonth: number;
      hasPaymentMethod: boolean;
      hasSubscription: boolean;
      available: boolean;
    };
  };
  role: Role;
  platformAdmin: boolean;
  stats: PracticeStats;
  usage: { periodStart: string; intakes: number; billable?: number; estimatedCents?: number; unitPriceCents?: number; included?: number };
  options: { states: string[]; payers: { value: Payer; label: string }[] };
}

interface PracticeListItem {
  id: number;
  slug: string;
  name: string;
  status: string;
  isDemo: boolean;
  role: Role;
}

const manages = (r: Role) => r === 'owner' || r === 'admin';

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

// ─── Create practice (first run) ─────────────────────────────────────────────

function CreatePractice({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [states, setStates] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await json(
        await fetch('/api/practice', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, clinicPhone: phone, allowedStates: states.split(/[,\s]+/).filter(Boolean).map((s) => s.toUpperCase()) }),
        }),
      );
      onCreated();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-xl mx-auto">
      <h1 className="display text-foreground mb-3" style={{ fontSize: 'clamp(2rem,4vw,2.8rem)' }}>Set up your clinic</h1>
      <p className="mb-8" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>
        Your patients get a branded intake link. Ace interviews them, triages, and hands your team a structured brief before the visit. Pay only for completed intakes.
      </p>
      <form onSubmit={submit} className="space-y-4 rounded-2xl p-6" style={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border-subtle))' }}>
        <Field label="Practice name">
          <input style={inputStyle} value={name} onChange={(e) => setName(e.target.value)} placeholder="Lakeside Family Medicine" required minLength={2} maxLength={160} />
        </Field>
        <Field label="Clinic phone" hint="Shown to patients this clinic can't see online, so they know who to call.">
          <input style={inputStyle} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(731) 555-0100" />
        </Field>
        <Field label="States you see patients in" hint="Two-letter codes, comma-separated. Leave empty for any state. You can change this later.">
          <input style={inputStyle} value={states} onChange={(e) => setStates(e.target.value)} placeholder="TN, KY" />
        </Field>
        {error && <p className="text-sm" style={{ color: 'hsl(var(--destructive))' }}>{error}</p>}
        <PrimaryButton type="submit" disabled={busy || name.trim().length < 2}>{busy ? 'Creating…' : 'Create clinic'}</PrimaryButton>
        <p className="text-xs" style={{ color: 'hsl(var(--text-dimmer))' }}>
          Medicare patients are excluded by default; you can change that in Settings. Want to look around first? <Link to="/demo/clinic" className="underline">See the demo clinic</Link>.
        </p>
      </form>
    </div>
  );
}

// ─── Tabs ────────────────────────────────────────────────────────────────────

function Overview({ d }: { d: PracticeDetail }) {
  const manage = manages(d.role);
  return (
    <div className="space-y-6">
      <StatRow stats={d.stats} usage={manage && d.usage.billable !== undefined ? { billable: d.usage.billable, estimatedCents: d.usage.estimatedCents ?? 0 } : null} />
      <div className="grid lg:grid-cols-3 gap-6">
        <Panel title="Completed intakes per day" className="lg:col-span-2">
          <DailyBars daily={d.stats.daily} />
        </Panel>
        <Panel title="Triage mix">
          <AcuityBars byAcuity={d.stats.byAcuity} />
        </Panel>
      </div>
      <Panel title="Next">
        <div className="flex flex-wrap gap-3">
          <Link to="/provider" className="px-4 py-2.5 rounded-xl text-sm font-semibold" style={{ background: 'hsl(var(--primary))', color: 'hsl(var(--primary-foreground))', fontFamily: 'var(--font-heading)' }}>Open the intake inbox</Link>
          <a href={`/p/${d.practice.slug}`} target="_blank" rel="noreferrer" className="px-4 py-2.5 rounded-xl text-sm font-semibold" style={{ border: '1px solid hsl(var(--border-subtle))', color: 'hsl(var(--foreground))', fontFamily: 'var(--font-heading)' }}>Try your patient intake</a>
        </div>
      </Panel>
    </div>
  );
}

function IntakeLink({ d }: { d: PracticeDetail }) {
  const url = useMemo(() => (typeof window === 'undefined' ? `/p/${d.practice.slug}` : `${window.location.origin}/p/${d.practice.slug}`), [d.practice.slug]);
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toDataURL(url, { margin: 1, width: 280, color: { dark: '#0b0f14', light: '#ffffff' } }).then(setQr).catch(() => setQr(null));
  }, [url]);
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      /* clipboard blocked — the text is selectable */
    }
  };
  const bg = d.practice.config.brandColor ?? '#22e07a';
  const light = (parseInt(bg.slice(1, 3), 16) * 299 + parseInt(bg.slice(3, 5), 16) * 587 + parseInt(bg.slice(5, 7), 16) * 114) / 1000 > 150;
  const button = `<a href="${url}" style="display:inline-block;background:${bg};color:${light ? '#0b0f14' : '#ffffff'};padding:12px 20px;border-radius:10px;font-weight:600;text-decoration:none">Start your visit online</a>`;
  return (
    <div className="grid lg:grid-cols-3 gap-6">
      <Panel title="Your patient intake link" className="lg:col-span-2">
        <div className="flex gap-2 items-center mb-4">
          <input readOnly value={url} style={inputStyle} onFocus={(e) => e.currentTarget.select()} aria-label="Intake link" />
          <PrimaryButton onClick={() => copy(url, 'link')}>{copied === 'link' ? 'Copied' : 'Copy'}</PrimaryButton>
        </div>
        <p className="text-sm mb-6" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>
          Put it in appointment reminders, your after-hours voicemail, your patient portal, and your website. Patients answer your eligibility questions, then talk or type with Ace. Finished briefs land in your inbox.
        </p>
        <Field label="Website button" hint="Paste into your website's HTML.">
          <textarea readOnly value={button} rows={3} style={{ ...inputStyle, fontFamily: 'var(--font-mono)', fontSize: 12 }} onFocus={(e) => e.currentTarget.select()} />
        </Field>
        <div className="mt-2">
          <GhostButton onClick={() => copy(button, 'button')}>{copied === 'button' ? 'Copied' : 'Copy button code'}</GhostButton>
        </div>
      </Panel>
      <Panel title="QR code for the front desk">
        {qr ? (
          <div className="flex flex-col items-center gap-3">
            <img src={qr} alt={`QR code for ${url}`} width={220} height={220} className="rounded-xl" />
            <a href={qr} download={`${d.practice.slug}-intake-qr.png`} className="text-sm font-semibold underline" style={{ color: 'hsl(var(--primary))' }}>Download PNG</a>
          </div>
        ) : (
          <p className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>Generating…</p>
        )}
      </Panel>
    </div>
  );
}

function Settings({ d, onSaved }: { d: PracticeDetail; onSaved: () => void }) {
  const [name, setName] = useState(d.practice.name);
  const [billingEmail, setBillingEmail] = useState(d.practice.billing?.email ?? '');
  const [c, setC] = useState<PracticeConfig>(d.practice.config);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof PracticeConfig>(k: K, v: PracticeConfig[K]) => setC((prev) => ({ ...prev, [k]: v }));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await json(
        await fetch(`/api/practice/${d.practice.id}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name, ...(billingEmail ? { billingEmail } : {}), config: c }),
        }),
      );
      setMsg({ ok: true, text: 'Saved.' });
      onSaved();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid lg:grid-cols-2 gap-6">
      <Panel title="Clinic">
        <div className="space-y-4">
          <Field label="Practice name"><input style={inputStyle} value={name} onChange={(e) => setName(e.target.value)} maxLength={160} /></Field>
          <Field label="Clinic phone"><input style={inputStyle} value={c.clinicPhone ?? ''} onChange={(e) => set('clinicPhone', e.target.value || null)} placeholder="(731) 555-0100" /></Field>
          <Field label="Welcome message" hint="Shown at the top of your intake page. 280 characters.">
            <textarea style={inputStyle} rows={3} maxLength={280} value={c.welcomeMessage ?? ''} onChange={(e) => set('welcomeMessage', e.target.value || null)} />
          </Field>
          <Field label="Message when a patient isn't eligible" hint="Your phone number is added automatically.">
            <textarea style={inputStyle} rows={2} maxLength={280} value={c.ineligibleMessage ?? ''} onChange={(e) => set('ineligibleMessage', e.target.value || null)} placeholder="We can't take this visit online." />
          </Field>
          <Field label="Brand color">
            <div className="flex items-center gap-3">
              <input type="color" value={c.brandColor ?? '#22e07a'} onChange={(e) => set('brandColor', e.target.value)} aria-label="Brand color" style={{ width: 44, height: 36, background: 'transparent', border: 0 }} />
              <span className="font-mono text-xs" style={{ color: 'hsl(var(--text-dim))' }}>{c.brandColor ?? 'default'}</span>
              {c.brandColor && <button type="button" className="text-xs underline" style={{ color: 'hsl(var(--text-dim))' }} onClick={() => set('brandColor', null)}>Reset</button>}
            </div>
          </Field>
          {d.practice.billing && (
            <Field label="Billing email"><input type="email" style={inputStyle} value={billingEmail} onChange={(e) => setBillingEmail(e.target.value)} /></Field>
          )}
        </div>
      </Panel>
      <Panel title="Who can use your online intake">
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Minimum age"><input type="number" min={0} max={120} style={inputStyle} value={c.minAge} onChange={(e) => set('minAge', Number(e.target.value))} /></Field>
            <Field label="Maximum age" hint="Empty = no limit"><input type="number" min={0} max={120} style={inputStyle} value={c.maxAge ?? ''} onChange={(e) => set('maxAge', e.target.value === '' ? null : Number(e.target.value))} /></Field>
          </div>
          <div>
            <span className="block text-xs font-semibold mb-2" style={{ color: 'hsl(var(--foreground))' }}>Insurance you don't take online</span>
            <div className="grid grid-cols-2 gap-2">
              {d.options.payers.map((p) => (
                <label key={p.value} className="flex items-center gap-2 text-sm" style={{ color: 'hsl(var(--text-dim))' }}>
                  <input type="checkbox" checked={c.excludedPayers.includes(p.value)} onChange={() => set('excludedPayers', toggle(c.excludedPayers, p.value))} />
                  {p.label}
                </label>
              ))}
            </div>
          </div>
          <div>
            <span className="block text-xs font-semibold mb-1" style={{ color: 'hsl(var(--foreground))' }}>States where the patient is located</span>
            <span className="block text-xs mb-2" style={{ color: 'hsl(var(--text-dimmer))' }}>{c.allowedStates.length === 0 ? 'Any state (none selected).' : `${c.allowedStates.length} selected.`} Match your clinicians' licenses.</span>
            <div className="grid grid-cols-6 sm:grid-cols-9 gap-1.5">
              {d.options.states.map((s) => {
                const on = c.allowedStates.includes(s);
                return (
                  <button key={s} type="button" onClick={() => set('allowedStates', toggle(c.allowedStates, s).sort())} className="text-xs font-mono py-1.5 rounded-lg" style={{ background: on ? 'hsl(var(--primary) / 0.18)' : 'hsl(var(--surface-deeper))', color: on ? 'hsl(var(--primary))' : 'hsl(var(--text-dim))', border: `1px solid ${on ? 'hsl(var(--primary) / 0.5)' : 'hsl(var(--border-subtle))'}` }} aria-pressed={on}>
                    {s}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </Panel>
      <div className="lg:col-span-2 flex items-center gap-4">
        <PrimaryButton onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</PrimaryButton>
        {msg && <span className="text-sm" style={{ color: msg.ok ? 'hsl(var(--primary))' : 'hsl(var(--destructive))' }}>{msg.text}</span>}
      </div>
    </div>
  );
}

interface TeamData {
  members: { userId: string; name: string | null; email: string; role: Role; mfa: boolean; joinedAt: string | null; you: boolean }[];
  invites: { id: number; email: string; role: Role; expiresAt: string }[];
  role: Role;
}

function Team({ d }: { d: PracticeDetail }) {
  const [team, setTeam] = useState<TeamData | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('clinician');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; url?: string } | null>(null);
  const manage = manages(d.role);

  const load = useCallback(async () => {
    try {
      setTeam(await json<TeamData>(await fetch(`/api/practice/${d.practice.id}/team`)));
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  }, [d.practice.id]);
  useEffect(() => { void load(); }, [load]);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await json<{ url: string; emailed: boolean }>(
        await sensitiveFetch(`/api/practice/${d.practice.id}/invites`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, role }) }),
      );
      setMsg({ ok: true, text: r.emailed ? `Invite emailed to ${email}. You can also share this link:` : 'Invite created. Email isn’t set up, so share this link with them (it works for 7 days, for that email address only):', url: r.url });
      setEmail('');
      void load();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (target: string, label: string) => {
    if (!window.confirm(`Remove ${label}?`)) return;
    try {
      await json(await sensitiveFetch(`/api/practice/${d.practice.id}/members/${encodeURIComponent(target)}/remove`, { method: 'POST' }));
      void load();
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message });
    }
  };

  return (
    <div className="grid lg:grid-cols-3 gap-6">
      <Panel title="Team" className="lg:col-span-2">
        {!team ? (
          <p className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>Loading…</p>
        ) : (
          <ul className="divide-y" style={{ borderColor: 'hsl(var(--border-subtle))' }}>
            {team.members.map((m) => (
              <li key={m.userId} className="py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate" style={{ color: 'hsl(var(--foreground))' }}>{m.name ?? m.email}{m.you && <span style={{ color: 'hsl(var(--text-dimmer))' }}> (you)</span>}</div>
                  <div className="text-xs truncate" style={{ color: 'hsl(var(--text-dim))' }}>{m.email}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {!m.mfa && <Pill tone="var(--warning)">No 2-step</Pill>}
                  <Pill tone={m.role === 'clinician' ? 'var(--primary)' : 'var(--secondary)'}>{m.role}</Pill>
                  {manage && !m.you && <button type="button" className="text-xs underline" style={{ color: 'hsl(var(--text-dim))' }} onClick={() => remove(m.userId, m.name ?? m.email)}>Remove</button>}
                </div>
              </li>
            ))}
            {team.invites.map((i) => (
              <li key={`inv-${i.id}`} className="py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm truncate" style={{ color: 'hsl(var(--text-dim))' }}>{i.email}</div>
                  <div className="text-xs" style={{ color: 'hsl(var(--text-dimmer))' }}>Invited · expires {new Date(i.expiresAt).toLocaleDateString()}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Pill tone="var(--text-dim)">{i.role} · pending</Pill>
                  {manage && <button type="button" className="text-xs underline" style={{ color: 'hsl(var(--text-dim))' }} onClick={() => remove(`invite-${i.id}`, `the invite for ${i.email}`)}>Revoke</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {manage && (
        <Panel title="Invite someone">
          <form onSubmit={invite} className="space-y-3">
            <Field label="Email"><input type="email" required style={inputStyle} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="np.jones@clinic.com" /></Field>
            <Field label="Role" hint="Clinicians see intakes. Admins also manage settings, team and billing.">
              <select style={inputStyle} value={role} onChange={(e) => setRole(e.target.value as Role)}>
                <option value="clinician">Clinician</option>
                <option value="admin">Admin</option>
                {d.role === 'owner' && <option value="owner">Owner</option>}
              </select>
            </Field>
            <PrimaryButton type="submit" disabled={busy}>{busy ? 'Sending…' : 'Send invite'}</PrimaryButton>
          </form>
        </Panel>
      )}
      {msg && (
        <div className="lg:col-span-3 rounded-xl p-4 text-sm" style={{ background: msg.ok ? 'hsl(var(--primary) / 0.08)' : 'hsl(var(--destructive) / 0.08)', border: `1px solid ${msg.ok ? 'hsl(var(--primary) / 0.3)' : 'hsl(var(--destructive) / 0.3)'}`, color: 'hsl(var(--foreground))' }}>
          {msg.text}
          {msg.url && <input readOnly value={msg.url} style={{ ...inputStyle, marginTop: 8, fontFamily: 'var(--font-mono)', fontSize: 12 }} onFocus={(e) => e.currentTarget.select()} />}
        </div>
      )}
    </div>
  );
}

function Billing({ d }: { d: PracticeDetail }) {
  const b = d.practice.billing;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!b) return null;
  const go = async (path: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await json<{ url: string }>(await fetch(`/api/practice/${d.practice.id}/billing/${path}`, { method: 'POST' }));
      window.location.assign(r.url);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  const month = new Date(`${d.usage.periodStart}T12:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  return (
    <div className="grid lg:grid-cols-2 gap-6">
      <Panel title="Your plan">
        <div className="text-4xl font-bold mb-1" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>{usd(b.pricePerIntakeCents)}<span className="text-base font-normal" style={{ color: 'hsl(var(--text-dim))' }}> per completed intake</span></div>
        <p className="text-sm mb-5" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>
          {b.includedIntakesPerMonth > 0 ? `First ${b.includedIntakesPerMonth} intakes each month are included. ` : ''}No seat fees, no setup fee. Started-but-unfinished intakes and patients your gate turns away are never billed.
        </p>
        {d.practice.isDemo ? (
          <p className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>This is the demo practice — it's never billed.</p>
        ) : b.hasSubscription ? (
          <div className="flex items-center gap-3"><Pill>Billing active</Pill><GhostButton onClick={() => go('portal')} disabled={busy}>Manage billing & invoices</GhostButton></div>
        ) : b.available ? (
          <PrimaryButton onClick={() => go('checkout')} disabled={busy}>{busy ? 'Opening…' : 'Add a payment method'}</PrimaryButton>
        ) : (
          <p className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>Billing isn’t switched on yet — we’ll reach out before your first invoice. Usage is being tracked below.</p>
        )}
        {error && <p className="text-sm mt-3" style={{ color: 'hsl(var(--destructive))' }}>{error}</p>}
      </Panel>
      <Panel title={month}>
        <div className="grid grid-cols-3 gap-4">
          <div><div className="text-2xl font-bold" style={{ fontFamily: 'var(--font-heading)' }}>{d.usage.intakes}</div><div className="text-xs" style={{ color: 'hsl(var(--text-dim))' }}>Completed</div></div>
          <div><div className="text-2xl font-bold" style={{ fontFamily: 'var(--font-heading)' }}>{d.usage.billable ?? 0}</div><div className="text-xs" style={{ color: 'hsl(var(--text-dim))' }}>Billable</div></div>
          <div><div className="text-2xl font-bold" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--secondary))' }}>{usd(d.usage.estimatedCents ?? 0)}</div><div className="text-xs" style={{ color: 'hsl(var(--text-dim))' }}>Estimated so far</div></div>
        </div>
        {d.practice.status === 'trial' && d.practice.trialEndsAt && (
          <p className="text-xs mt-5" style={{ color: 'hsl(var(--text-dimmer))' }}>Trial through {new Date(d.practice.trialEndsAt).toLocaleDateString()}.</p>
        )}
      </Panel>
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

const TABS = [
  { id: 'overview', label: 'Overview', manage: false },
  { id: 'link', label: 'Intake link', manage: false },
  { id: 'team', label: 'Team', manage: false },
  { id: 'settings', label: 'Settings', manage: true },
  { id: 'billing', label: 'Billing', manage: true },
] as const;
type TabId = (typeof TABS)[number]['id'];

function PracticeHome() {
  const navigate = useNavigate();
  const { user } = useSession();
  const [params, setParams] = useSearchParams();
  const [list, setList] = useState<PracticeListItem[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [detail, setDetail] = useState<PracticeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tab = (params.get('tab') as TabId | null) ?? 'overview';
  const billingNotice = params.get('billing');

  const loadList = useCallback(async () => {
    try {
      const r = await json<{ practices: PracticeListItem[] }>(await fetch('/api/practice'));
      setList(r.practices);
      setSelected((cur) => cur ?? r.practices[0]?.id ?? null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  const loadDetail = useCallback(async () => {
    if (!selected) return;
    try {
      setDetail(await json<PracticeDetail>(await fetch(`/api/practice/${selected}`)));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [selected]);
  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { void loadDetail(); }, [loadDetail]);

  const setTab = (t: TabId) => setParams((p) => { p.set('tab', t); p.delete('billing'); return p; });
  const visibleTabs = TABS.filter((t) => !t.manage || (detail && manages(detail.role)));
  const statusTone = detail?.practice.status === 'active' ? 'var(--primary)' : detail?.practice.status === 'suspended' ? 'var(--destructive)' : 'var(--warning)';

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'hsl(var(--background))' }}>
      <IdleGuard />
      <header className="sticky top-0 z-40 px-6 py-4" style={{ background: 'hsl(var(--card) / 0.9)', borderBottom: '1px solid hsl(var(--border-subtle) / 0.4)', backdropFilter: 'blur(12px)' }}>
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/" aria-label="Acute Insight home" className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'hsl(var(--primary) / 0.15)', border: '1px solid hsl(var(--primary) / 0.3)' }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="hsl(var(--primary))" strokeWidth="2"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
            </Link>
            {list && list.length > 1 ? (
              <select value={selected ?? ''} onChange={(e) => { setDetail(null); setSelected(Number(e.target.value)); }} style={{ ...inputStyle, width: 'auto', padding: '6px 10px' }} aria-label="Choose practice">
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            ) : (
              <span className="text-sm font-semibold truncate" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>{detail?.practice.name ?? 'Clinic'}</span>
            )}
            {detail && <Pill tone={statusTone}>{detail.practice.isDemo ? 'demo' : detail.practice.status}</Pill>}
          </div>
          <div className="flex items-center gap-4">
            {detail && <Link to="/provider" className="text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: 'hsl(var(--primary) / 0.12)', color: 'hsl(var(--primary))', border: '1px solid hsl(var(--primary) / 0.35)', fontFamily: 'var(--font-heading)' }}>Intake inbox</Link>}
            <span className="text-xs hidden sm:block" style={{ color: 'hsl(var(--text-dim))' }}>{user?.name ?? user?.email}</span>
            <button onClick={async () => { await signOut(); navigate('/login'); }} className="text-xs" style={{ color: 'hsl(var(--text-dim))' }}>Sign out</button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl mx-auto w-full px-6 py-8">
        {error && <div className="rounded-xl p-4 mb-6 text-sm" style={{ background: 'hsl(var(--destructive) / 0.08)', border: '1px solid hsl(var(--destructive) / 0.3)' }}>{error}</div>}
        {list === null ? (
          <p style={{ color: 'hsl(var(--text-dim))' }}>Loading…</p>
        ) : list.length === 0 ? (
          <CreatePractice onCreated={() => { setSelected(null); void loadList(); }} />
        ) : !detail ? (
          <p style={{ color: 'hsl(var(--text-dim))' }}>Loading…</p>
        ) : (
          <>
            {billingNotice === 'done' && <div className="rounded-xl p-4 mb-6 text-sm" style={{ background: 'hsl(var(--primary) / 0.08)', border: '1px solid hsl(var(--primary) / 0.3)' }}>Payment method saved. Billing is active — it can take a minute to show here.</div>}
            {detail.practice.config.allowedStates.length === 0 && manages(detail.role) && (
              <div className="rounded-xl p-4 mb-6 text-sm" style={{ background: 'hsl(var(--warning) / 0.08)', border: '1px solid hsl(var(--warning) / 0.3)' }}>
                Your intake accepts patients in any state. Limit it to the states your clinicians are licensed in under <button className="underline" onClick={() => setTab('settings')}>Settings</button>.
              </div>
            )}
            <nav className="flex gap-1 mb-6 overflow-x-auto" aria-label="Clinic sections">
              {visibleTabs.map((t) => (
                <button key={t.id} onClick={() => setTab(t.id)} className="px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap" aria-current={tab === t.id ? 'page' : undefined} style={{ background: tab === t.id ? 'hsl(var(--primary) / 0.14)' : 'transparent', color: tab === t.id ? 'hsl(var(--primary))' : 'hsl(var(--text-dim))', fontFamily: 'var(--font-heading)' }}>
                  {t.label}
                </button>
              ))}
            </nav>
            {tab === 'overview' && <Overview d={detail} />}
            {tab === 'link' && <IntakeLink d={detail} />}
            {tab === 'team' && <Team d={detail} />}
            {tab === 'settings' && manages(detail.role) && <Settings key={detail.practice.id} d={detail} onSaved={loadDetail} />}
            {tab === 'billing' && manages(detail.role) && <Billing d={detail} />}
          </>
        )}
      </main>
    </div>
  );
}

export default function PracticePage() {
  return (
    <>
      <Helmet>
        <title>Clinic dashboard — Acute Insight AI</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <ProtectedRoute>
        <PracticeHome />
      </ProtectedRoute>
    </>
  );
}
