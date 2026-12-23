import { useEffect, useState, type ReactNode } from 'react';
import { SESSION_EXPIRED, isSignedIn, redeem } from '../lib/auth';

type GateState = 'checking' | 'locked' | 'open' | { error: string };

/**
 * Renders the dashboard only for a browser holding a session. Everything under
 * /api/* is refused without one, so this is the UI half of the gate, not the
 * security boundary.
 */
export function AccessGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>('checking');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    isSignedIn()
      .then((ok) => setState(ok ? 'open' : 'locked'))
      .catch((err: Error) => setState({ error: err.message }));

    const lock = () => setState('locked');
    window.addEventListener(SESSION_EXPIRED, lock);
    return () => window.removeEventListener(SESSION_EXPIRED, lock);
  }, []);

  async function submit() {
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await redeem(code.trim());
      setCode('');
      setState('open');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  if (state === 'open') return <>{children}</>;
  if (state === 'checking') return <div className="status-message">Loading…</div>;
  if (typeof state === 'object') {
    return <div className="status-message status-error">{state.error}</div>;
  }

  return (
    <main className="access-gate">
      <h1>Appliance Parts</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label htmlFor="access-code">Enter the access code</label>
        <input
          id="access-code"
          className="access-code-input"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="XXXXX-XXXXX"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
        />
        <button type="submit" disabled={busy || !code.trim()}>
          {busy ? 'Checking…' : 'Continue'}
        </button>
        {error && (
          <p className="status-error" role="alert">
            {error}
          </p>
        )}
      </form>
      <p className="access-gate-help">
        Need a code? Email <a href="mailto:anvar.akhi@fixappai.dev">anvar.akhi@fixappai.dev</a>
      </p>
    </main>
  );
}
