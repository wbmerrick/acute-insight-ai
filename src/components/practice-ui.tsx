import type { ReactNode } from 'react';
import type { Acuity } from '@/lib/clinical-brief';
import { acuityMeta } from '@/components/clinical-brief-view';

/* ────────────────────────────────────────────────────────────────────────────
   Building blocks shared by the clinic dashboard (/practice) and the public
   sales demo (/demo/clinic). Counts only — no clinical text lives here.
   ──────────────────────────────────────────────────────────────────────────── */

export interface PracticeStats {
  windowDays: number;
  completed: number;
  started: number;
  completionRate: number | null;
  byAcuity: Record<Acuity, number>;
  flagged: number;
  daily: { day: string; count: number }[];
}

export const ACUITY_ORDER: Acuity[] = ['emergency', 'urgent', 'telehealth', 'routine', 'selfcare'];

export function usd(cents: number): string {
  return cents % 100 === 0 ? `$${(cents / 100).toLocaleString()}` : `$${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function Panel({ title, action, children, className = '' }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-2xl p-5 ${className}`} style={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border-subtle))' }}>
      {(title || action) && (
        <div className="flex items-center justify-between gap-3 mb-4">
          {title && <h2 className="font-mono text-[11px] tracking-widest uppercase" style={{ color: 'hsl(var(--text-dimmer))' }}>{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function StatTile({ label, value, hint, tone = 'var(--primary)' }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="rounded-2xl p-5" style={{ background: 'hsl(var(--card))', border: `1px solid hsl(${tone} / 0.25)` }}>
      <div className="font-mono text-[11px] tracking-widest uppercase mb-2" style={{ color: 'hsl(var(--text-dimmer))' }}>{label}</div>
      <div className="text-3xl font-bold" style={{ fontFamily: 'var(--font-heading)', color: `hsl(${tone})` }}>{value}</div>
      {hint && <div className="text-xs mt-1.5" style={{ color: 'hsl(var(--text-dim))' }}>{hint}</div>}
    </div>
  );
}

export function StatRow({ stats, usage }: { stats: PracticeStats; usage?: { billable: number; estimatedCents: number } | null }) {
  const rate = stats.completionRate === null ? '—' : `${Math.round(stats.completionRate * 100)}%`;
  const urgentPlus = stats.byAcuity.emergency + stats.byAcuity.urgent;
  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
      <StatTile label={`Intakes · ${stats.windowDays} days`} value={String(stats.completed)} hint={`${stats.started} started`} />
      <StatTile label="Completion rate" value={rate} hint="Started → finished brief" />
      <StatTile label="Same-day or ER" value={String(urgentPlus)} hint={`${stats.byAcuity.emergency} sent to emergency care`} tone="var(--warning)" />
      {usage ? (
        <StatTile label="This month" value={usd(usage.estimatedCents)} hint={`${usage.billable} billable intake${usage.billable === 1 ? '' : 's'}`} tone="var(--secondary)" />
      ) : (
        <StatTile label="Safety flags" value={String(stats.flagged)} hint="Intakes with at least one flag" tone="var(--destructive)" />
      )}
    </div>
  );
}

export function AcuityBars({ byAcuity }: { byAcuity: Record<Acuity, number> }) {
  const total = ACUITY_ORDER.reduce((s, a) => s + byAcuity[a], 0);
  return (
    <div className="space-y-3">
      {ACUITY_ORDER.map((a) => {
        const m = acuityMeta(a);
        const n = byAcuity[a];
        const pct = total ? Math.round((n / total) * 100) : 0;
        return (
          <div key={a}>
            <div className="flex justify-between text-xs mb-1" style={{ fontFamily: 'var(--font-sans)' }}>
              <span style={{ color: 'hsl(var(--foreground))' }}>{m.tag}</span>
              <span style={{ color: 'hsl(var(--text-dim))' }}>{n} · {pct}%</span>
            </div>
            <div className="h-2 rounded-full overflow-hidden" style={{ background: 'hsl(var(--surface-deeper))' }}>
              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: `hsl(${m.h})`, opacity: a === 'routine' || a === 'selfcare' ? 0.65 : 1 }} />
            </div>
          </div>
        );
      })}
      {total === 0 && <p className="text-sm" style={{ color: 'hsl(var(--text-dim))' }}>No completed intakes yet.</p>}
    </div>
  );
}

export function DailyBars({ daily }: { daily: { day: string; count: number }[] }) {
  const max = Math.max(1, ...daily.map((d) => d.count));
  return (
    <div>
      <div className="flex items-end gap-[3px] h-28" role="img" aria-label={`Completed intakes per day, last ${daily.length} days`}>
        {daily.map((d) => (
          <div key={d.day} className="flex-1 rounded-t" title={`${d.day}: ${d.count}`} style={{ height: `${Math.max(4, (d.count / max) * 100)}%`, background: d.count ? 'hsl(var(--primary))' : 'hsl(var(--surface-deeper))' }} />
        ))}
      </div>
      <div className="flex justify-between mt-2 font-mono text-[10px]" style={{ color: 'hsl(var(--text-dimmer))' }}>
        <span>{daily[0]?.day.slice(5)}</span>
        <span>{daily[daily.length - 1]?.day.slice(5)}</span>
      </div>
    </div>
  );
}

export function Pill({ children, tone = 'var(--primary)' }: { children: ReactNode; tone?: string }) {
  return (
    <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold uppercase tracking-wide" style={{ background: `hsl(${tone} / 0.12)`, color: `hsl(${tone})`, border: `1px solid hsl(${tone} / 0.3)`, fontFamily: 'var(--font-sans)' }}>
      {children}
    </span>
  );
}

export const inputStyle: React.CSSProperties = {
  background: 'hsl(var(--surface-deeper))',
  border: '1px solid hsl(var(--border-subtle))',
  color: 'hsl(var(--foreground))',
  borderRadius: 10,
  padding: '10px 12px',
  fontSize: 14,
  width: '100%',
  fontFamily: 'var(--font-sans)',
};

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold mb-1.5" style={{ color: 'hsl(var(--foreground))', fontFamily: 'var(--font-sans)' }}>{label}</span>
      {children}
      {hint && <span className="block text-xs mt-1" style={{ color: 'hsl(var(--text-dimmer))' }}>{hint}</span>}
    </label>
  );
}

export function PrimaryButton({ children, onClick, disabled, type = 'button' }: { children: ReactNode; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit' }) {
  return (
    <button type={type} onClick={onClick} disabled={disabled} className="px-4 py-2.5 rounded-xl text-sm font-semibold transition-opacity disabled:opacity-50" style={{ background: 'hsl(var(--primary))', color: 'hsl(var(--primary-foreground))', fontFamily: 'var(--font-heading)' }}>
      {children}
    </button>
  );
}

export function GhostButton({ children, onClick, disabled }: { children: ReactNode; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="px-4 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-50" style={{ background: 'transparent', color: 'hsl(var(--foreground))', border: '1px solid hsl(var(--border-subtle))', fontFamily: 'var(--font-heading)' }}>
      {children}
    </button>
  );
}
