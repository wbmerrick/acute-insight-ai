import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Helmet } from '@dr.pogodin/react-helmet';
import type { ClinicalBrief } from '@/lib/clinical-brief';
import { ProviderNote, acuityMeta } from '@/components/clinical-brief-view';
import { AcuityBars, DailyBars, Panel, Pill, StatRow, usd, ACUITY_ORDER, type PracticeStats } from '@/components/practice-ui';

/* ────────────────────────────────────────────────────────────────────────────
   /demo/clinic — the sales demo. A fictional clinic's real dashboard and inbox,
   signed out, read-only. Data comes from /api/demo/practice, which can only
   return seeded sample rows (npm run demo:seed).
   ──────────────────────────────────────────────────────────────────────────── */

interface DemoIntake {
  id: number;
  chiefComplaint: string | null;
  aiSummary: string | null;
  aiFlags: string[] | null;
  aiBrief: ClinicalBrief | null;
  responses: { question: string; answer: string }[] | null;
  createdAt: string;
  patientName: string | null;
  profile: { dateOfBirth: string | null; gender: string | null; conditions: string[] | null; medications: string[] | null; allergies: string[] | null } | null;
}

interface DemoData {
  practice: { name: string; slug: string; pricePerIntakeCents: number; includedIntakesPerMonth: number };
  stats: PracticeStats;
  usage: { intakes: number; billable: number; estimatedCents: number };
  intakes: DemoIntake[];
}

function ago(iso: string): string {
  const mins = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function age(dob: string | null | undefined): number | null {
  if (!dob) return null;
  const d = new Date(`${dob}T12:00:00Z`);
  if (isNaN(d.getTime())) return null;
  const now = new Date();
  let a = now.getUTCFullYear() - d.getUTCFullYear();
  if (now.getUTCMonth() < d.getUTCMonth() || (now.getUTCMonth() === d.getUTCMonth() && now.getUTCDate() < d.getUTCDate())) a--;
  return a;
}

const rank = (i: DemoIntake) => ACUITY_ORDER.indexOf(i.aiBrief?.disposition.level ?? 'routine');

export default function DemoClinicPage() {
  const [data, setData] = useState<DemoData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);

  useEffect(() => {
    fetch('/api/demo/practice')
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((body as { error?: string }).error ?? 'Demo unavailable');
        setData(body as DemoData);
      })
      .catch((e: Error) => setError(e.message));
  }, []);

  // Triage order: most acute first, then newest — what a clinician should open first.
  const inbox = useMemo(() => (data ? [...data.intakes].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt)) : []), [data]);
  const current = inbox.find((i) => i.id === selected) ?? inbox[0] ?? null;

  return (
    <div className="min-h-screen" style={{ background: 'hsl(var(--background))' }}>
      <Helmet>
        <title>Demo clinic dashboard — Acute Insight AI</title>
        <meta name="description" content="See what a clinic's team sees with Acute Insight: AI-triaged patient intakes with an inverted-SOAP draft note, ready before the visit. Sample clinic, fictional patients." />
      </Helmet>

      <div className="px-6 py-2 text-center text-xs" style={{ background: 'hsl(var(--warning) / 0.12)', color: 'hsl(var(--foreground))', borderBottom: '1px solid hsl(var(--warning) / 0.3)' }}>
        Sample clinic · fictional patients · not medical advice
      </div>

      <header className="sticky top-0 z-40 px-6 py-4" style={{ background: 'hsl(var(--card) / 0.9)', borderBottom: '1px solid hsl(var(--border-subtle) / 0.4)', backdropFilter: 'blur(12px)' }}>
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <Link to="/" aria-label="Acute Insight home" className="w-7 h-7 rounded-lg flex items-center justify-center" style={{ background: 'hsl(var(--primary) / 0.15)', border: '1px solid hsl(var(--primary) / 0.3)' }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="hsl(var(--primary))" strokeWidth="2"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
            </Link>
            <span className="text-sm font-semibold" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>{data?.practice.name ?? 'Demo clinic'}</span>
            <Pill tone="var(--warning)">demo</Pill>
          </div>
          <div className="flex items-center gap-3">
            <Link to={`/p/${data?.practice.slug ?? 'demo-clinic'}`} className="text-xs font-semibold px-3 py-1.5 rounded-full" style={{ border: '1px solid hsl(var(--border-subtle))', color: 'hsl(var(--foreground))', fontFamily: 'var(--font-heading)' }}>Try the patient side</Link>
            <Link to="/signup?from=%2Fpractice" className="text-xs font-semibold px-3 py-1.5 rounded-full" style={{ background: 'hsl(var(--primary))', color: 'hsl(var(--primary-foreground))', fontFamily: 'var(--font-heading)' }}>Start your clinic</Link>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-10 space-y-8">
        <div className="max-w-3xl">
          <h1 className="display text-foreground mb-3" style={{ fontSize: 'clamp(2.2rem,5vw,3.4rem)' }}>The visit, triaged before it starts.</h1>
          <p className="text-base md:text-lg" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>
            Patients use your clinic’s link to talk or type with Ace. Your team gets a triaged inbox — emergencies on top — with a draft note in inverted SOAP, a differential, and a suggested workup. This is a live demo of that dashboard.
          </p>
        </div>

        {error && <div className="rounded-xl p-4 text-sm" style={{ background: 'hsl(var(--destructive) / 0.08)', border: '1px solid hsl(var(--destructive) / 0.3)' }}>{error}</div>}
        {!data && !error && <p style={{ color: 'hsl(var(--text-dim))' }}>Loading the demo clinic…</p>}

        {data && (
          <>
            <StatRow stats={data.stats} usage={data.usage} />

            <div className="grid lg:grid-cols-[360px_1fr] gap-6 items-start">
              <Panel title={`Intake inbox · ${inbox.length}`}>
                <ul className="space-y-2">
                  {inbox.map((i) => {
                    const level = i.aiBrief?.disposition.level ?? 'routine';
                    const m = acuityMeta(level);
                    const on = current?.id === i.id;
                    return (
                      <li key={i.id}>
                        <button type="button" onClick={() => { setSelected(i.id); setShowTranscript(false); }} className="w-full text-left rounded-xl p-3 transition-colors" aria-current={on ? 'true' : undefined} style={{ background: on ? 'hsl(var(--primary) / 0.08)' : 'hsl(var(--surface-deeper))', border: `1px solid ${on ? 'hsl(var(--primary) / 0.4)' : 'hsl(var(--border-subtle))'}` }}>
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <span className="text-sm font-semibold truncate" style={{ color: 'hsl(var(--foreground))' }}>{i.patientName}</span>
                            <span className="text-[11px] shrink-0" style={{ color: 'hsl(var(--text-dimmer))' }}>{ago(i.createdAt)}</span>
                          </div>
                          <div className="text-xs truncate mb-2" style={{ color: 'hsl(var(--text-dim))' }}>{i.chiefComplaint}</div>
                          <div className="flex items-center gap-2">
                            <Pill tone={m.h}>{m.tag}</Pill>
                            {i.aiFlags && i.aiFlags.length > 0 && <span className="text-[11px]" style={{ color: 'hsl(var(--warning))' }}>⚑ {i.aiFlags.length} flag{i.aiFlags.length > 1 ? 's' : ''}</span>}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </Panel>

              {current && current.aiBrief && (
                <div className="space-y-4">
                  <Panel>
                    <div className="flex items-start justify-between gap-4 flex-wrap">
                      <div>
                        <div className="text-xl font-bold" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>{current.patientName}</div>
                        <div className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>
                          {[age(current.profile?.dateOfBirth) !== null ? `${age(current.profile?.dateOfBirth)} y` : null, current.profile?.gender].filter(Boolean).join(' · ')} · submitted {ago(current.createdAt)}
                        </div>
                      </div>
                      <div className="text-xs space-y-1 text-right" style={{ color: 'hsl(var(--text-dim))' }}>
                        <div><span style={{ color: 'hsl(var(--text-dimmer))' }}>Meds: </span>{current.profile?.medications?.length ? current.profile.medications.join(', ') : 'none'}</div>
                        <div><span style={{ color: 'hsl(var(--text-dimmer))' }}>Allergies: </span>{current.profile?.allergies?.length ? current.profile.allergies.join(', ') : 'NKDA'}</div>
                      </div>
                    </div>
                  </Panel>
                  <ProviderNote brief={current.aiBrief} />
                  {current.responses && current.responses.length > 0 && (
                    <Panel title="Patient’s own words" action={<button type="button" className="text-xs underline" style={{ color: 'hsl(var(--text-dim))' }} onClick={() => setShowTranscript((v) => !v)}>{showTranscript ? 'Hide' : 'Show'} transcript</button>}>
                      {showTranscript ? (
                        <dl className="space-y-3">
                          {current.responses.map((r, idx) => (
                            <div key={idx}>
                              <dt className="text-xs font-semibold" style={{ color: 'hsl(var(--primary))' }}>{r.question}</dt>
                              <dd className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>{r.answer}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>“{current.chiefComplaint}”</p>
                      )}
                    </Panel>
                  )}
                </div>
              )}
            </div>

            <div className="grid lg:grid-cols-3 gap-6">
              <Panel title={`Completed intakes per day · ${data.stats.windowDays} days`} className="lg:col-span-2">
                <DailyBars daily={data.stats.daily} />
              </Panel>
              <Panel title="Triage mix">
                <AcuityBars byAcuity={data.stats.byAcuity} />
              </Panel>
            </div>

            <section className="rounded-2xl p-8 grid md:grid-cols-[1fr_auto] gap-6 items-center" style={{ background: 'linear-gradient(135deg, hsl(var(--primary) / 0.14), hsl(var(--secondary) / 0.10))', border: '1px solid hsl(var(--primary) / 0.35)' }}>
              <div>
                <div className="font-mono text-[11px] tracking-widest uppercase mb-2" style={{ color: 'hsl(var(--primary))' }}>Pricing</div>
                <div className="text-3xl md:text-4xl font-bold mb-2" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>{usd(data.practice.pricePerIntakeCents)} per completed intake.</div>
                <p className="text-sm md:text-base" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>
                  No seats, no setup fee, no contract. Unfinished intakes and patients your eligibility rules turn away are never billed. This demo clinic’s month so far would be {usd(data.usage.estimatedCents)}.
                </p>
              </div>
              <div className="flex flex-col gap-3">
                <Link to="/signup?from=%2Fpractice" className="px-6 py-3 rounded-xl text-sm font-semibold text-center" style={{ background: 'hsl(var(--primary))', color: 'hsl(var(--primary-foreground))', fontFamily: 'var(--font-heading)' }}>Start your clinic</Link>
                <Link to="/providers" className="px-6 py-3 rounded-xl text-sm font-semibold text-center" style={{ border: '1px solid hsl(var(--border-subtle))', color: 'hsl(var(--foreground))', fontFamily: 'var(--font-heading)' }}>Talk to us</Link>
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
