import React, { useEffect, useState } from 'react';
import { usePrivy } from '@privy-io/react-auth';
import { CheckCircle2, ExternalLink, Link2, LoaderCircle, ShieldCheck, Wallet } from 'lucide-react';
import { normalizeConcordiumTag, requestConcordiumLinkPermit, submitConcordiumTagLink } from '../services/concordiumTagResolver.js';
import { connectConcordiumTestnetWallet, getActiveConcordiumWallet } from '../services/concordiumWallet.js';

const cardStyle = {
  width: 'min(100%, 680px)',
  margin: '14px auto 0',
  padding: '16px',
  border: '1px solid var(--border-color, rgba(15, 23, 42, 0.12))',
  borderRadius: '16px',
  background: 'var(--surface-1, #fff)',
  boxShadow: '0 8px 24px rgba(15, 23, 42, 0.06)',
};

const actionStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  minHeight: '42px',
  padding: '0 14px',
  border: 0,
  borderRadius: '10px',
  background: 'var(--accent-color, #0f766e)',
  color: '#fff',
  fontWeight: 700,
  cursor: 'pointer',
};

function shorten(value) {
  const text = String(value || '');
  return text.length > 18 ? `${text.slice(0, 9)}…${text.slice(-6)}` : text;
}

export default function ConcordiumTagLinkCard({ initialTag = '' }) {
  const { authenticated, getAccessToken, login } = usePrivy();
  const [tag, setTag] = useState(String(initialTag || '').replace(/^[$₦]/, ''));
  const [session, setSession] = useState(() => getActiveConcordiumWallet());
  const [connecting, setConnecting] = useState(false);
  const [linking, setLinking] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [linked, setLinked] = useState(null);

  useEffect(() => {
    if (initialTag) setTag(String(initialTag).replace(/^[$₦]/, ''));
  }, [initialTag]);

  const connectWallet = async () => {
    setConnecting(true);
    setError('');
    setLinked(null);
    try {
      const connected = await connectConcordiumTestnetWallet({
        onAccountChanged: (account) => {
          if (!account) setSession(null);
          else setSession((current) => current ? { ...current, account } : current);
        },
        onChainChanged: (genesisHash) => {
          if (genesisHash?.toLowerCase() !== '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796') {
            setError('Switch the Concordium Wallet to Concordium Testnet to link this tag.');
          }
        },
      });
      setSession(connected);
    } catch (connectionError) {
      setError(connectionError?.message || 'Could not connect the Concordium Testnet wallet.');
    } finally {
      setConnecting(false);
    }
  };

  const linkTag = async () => {
    if (!authenticated) {
      login();
      return;
    }
    if (!session?.connection || !session.account) {
      setError('Connect your Concordium Testnet wallet first.');
      return;
    }

    setLinking(true);
    setError('');
    setLinked(null);
    try {
      const cleanTag = normalizeConcordiumTag(tag);
      setStage('Confirming NairaTag account ownership…');
      const accessToken = await getAccessToken();
      if (!accessToken) throw new Error('Your NairaTag sign-in expired. Sign in again, then retry.');

      const authorization = await requestConcordiumLinkPermit({
        tag: cleanTag,
        controller: session.account,
        accessToken,
      });
      setStage('Review and approve the link transaction in Concordium Wallet…');
      const result = await submitConcordiumTagLink({ session, tag: cleanTag, authorization });
      setLinked(result);
      setStage('Tag linked and confirmed on Concordium Testnet.');
    } catch (linkError) {
      setError(linkError?.message || 'Could not link this NairaTag to Concordium.');
      setStage('');
    } finally {
      setLinking(false);
    }
  };

  const busy = connecting || linking;

  return (
    <section style={cardStyle} aria-labelledby="concordium-tag-link-title">
      <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
        <div style={{ width: '38px', height: '38px', borderRadius: '12px', display: 'grid', placeItems: 'center', background: 'rgba(15, 118, 110, 0.1)', color: '#0f766e', flexShrink: 0 }}>
          <Link2 size={19} />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h3 id="concordium-tag-link-title" style={{ margin: '0 0 4px', fontSize: '16px' }}>Link your NairaTag to Concordium</h3>
          <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: '13px', lineHeight: 1.5 }}>
            Your NairaTag stays your identity. Link it to a Concordium Testnet account so the native resolver can return that account.
          </p>
        </div>
      </div>

      <label htmlFor="concordium-link-tag" style={{ display: 'block', margin: '14px 0 6px', fontSize: '12px', fontWeight: 700 }}>Claimed NairaTag</label>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 180px', display: 'flex', alignItems: 'center', gap: '7px', padding: '0 11px', minHeight: '42px', border: '1px solid var(--border-color, #cbd5e1)', borderRadius: '10px', background: 'var(--surface-1, #fff)' }}>
          <span aria-hidden="true" style={{ color: '#0f766e', fontWeight: 800 }}>₦</span>
          <input
            id="concordium-link-tag"
            value={tag}
            onChange={(event) => { setTag(event.target.value); setError(''); setLinked(null); }}
            placeholder="your claimed tag"
            autoComplete="off"
            spellCheck="false"
            disabled={busy || Boolean(linked)}
            aria-describedby="concordium-link-help"
            style={{ width: '100%', border: 0, outline: 0, background: 'transparent', color: 'inherit', font: 'inherit' }}
          />
        </div>
        {session?.account ? (
          <button type="button" onClick={linkTag} disabled={busy || Boolean(linked)} style={actionStyle}>
            {linking ? <LoaderCircle size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
            {linking ? 'Linking…' : authenticated ? 'Link tag' : 'Sign in to link'}
          </button>
        ) : (
          <button type="button" onClick={connectWallet} disabled={busy} style={actionStyle}>
            {connecting ? <LoaderCircle size={16} className="animate-spin" /> : <Wallet size={16} />}
            {connecting ? 'Connecting…' : 'Connect Concordium wallet'}
          </button>
        )}
      </div>
      <p id="concordium-link-help" style={{ margin: '7px 0 0', color: 'var(--text-muted, #64748b)', fontSize: '11px', lineHeight: 1.5 }}>
        NairaTag verifies ownership server-side. Your Concordium Wallet shows the contract call and asks you to approve it; the app never receives your wallet keys.
      </p>

      {session?.account && (
        <div style={{ marginTop: '10px', display: 'flex', alignItems: 'center', gap: '6px', color: 'var(--text-muted, #64748b)', fontSize: '11px' }}>
          <Wallet size={13} /> Concordium Testnet · {shorten(session.account)}
        </div>
      )}
      {stage && <div role="status" style={{ marginTop: '11px', display: 'flex', alignItems: 'center', gap: '7px', color: '#0f766e', fontSize: '12px', fontWeight: 600 }}>
        {linked ? <CheckCircle2 size={15} /> : linking ? <LoaderCircle size={15} className="animate-spin" /> : null}
        <span>{stage}</span>
      </div>}
      {error && <div role="alert" style={{ marginTop: '10px', color: '#b42318', fontSize: '12px', lineHeight: 1.5 }}>{error}</div>}
      {linked?.explorerUrl && <a href={linked.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '10px', color: '#0f766e', fontSize: '12px', fontWeight: 700 }}>
        View confirmed transaction <ExternalLink size={13} />
      </a>}
    </section>
  );
}
