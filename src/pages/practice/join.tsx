import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Helmet } from '@dr.pogodin/react-helmet';
import { useSession } from '@/lib/auth/auth-client';
import { PrimaryButton } from '@/components/practice-ui';

/** /practice/join?token=… — accept an invite to a clinic. */
export default function PracticeJoinPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const { user, isPending } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const here = `/practice/join?token=${encodeURIComponent(token)}`;

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/practice/invites/accept', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error ?? 'Could not accept the invite');
      navigate('/practice');
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center px-6" style={{ background: 'hsl(var(--background))' }}>
      <Helmet>
        <title>Join your clinic — Acute Insight AI</title>
        <meta name="robots" content="noindex" />
      </Helmet>
      <div className="max-w-md w-full rounded-2xl p-8" style={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border-subtle))' }}>
        <h1 className="text-2xl font-bold mb-2" style={{ fontFamily: 'var(--font-heading)', color: 'hsl(var(--foreground))' }}>Join your clinic on Acute Insight</h1>
        {!token ? (
          <p style={{ color: 'hsl(var(--text-dim))' }}>This link is missing its invite code. Ask your clinic to resend the invite.</p>
        ) : isPending ? (
          <p style={{ color: 'hsl(var(--text-dim))' }}>Checking your sign-in…</p>
        ) : !user ? (
          <>
            <p className="mb-6" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>Sign in or create an account <strong>with the email address the invite was sent to</strong>, then come back to this link.</p>
            <div className="flex gap-3">
              <Link to={`/login?from=${encodeURIComponent(here)}`} className="px-4 py-2.5 rounded-xl text-sm font-semibold" style={{ background: 'hsl(var(--primary))', color: 'hsl(var(--primary-foreground))', fontFamily: 'var(--font-heading)' }}>Sign in</Link>
              <Link to={`/signup?from=${encodeURIComponent(here)}`} className="px-4 py-2.5 rounded-xl text-sm font-semibold" style={{ border: '1px solid hsl(var(--border-subtle))', color: 'hsl(var(--foreground))', fontFamily: 'var(--font-heading)' }}>Create account</Link>
            </div>
          </>
        ) : (
          <>
            <p className="mb-6" style={{ color: 'hsl(var(--text-dim))', lineHeight: 1.6 }}>You're signed in as <strong>{user.email}</strong>. Accept to see your clinic's intakes.</p>
            <PrimaryButton onClick={accept} disabled={busy}>{busy ? 'Joining…' : 'Accept invite'}</PrimaryButton>
            {error && <p className="text-sm mt-4" style={{ color: 'hsl(var(--destructive))' }}>{error}</p>}
          </>
        )}
      </div>
    </div>
  );
}
