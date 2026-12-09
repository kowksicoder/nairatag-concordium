import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, ExternalLink, LoaderCircle, ShieldCheck, Wallet } from 'lucide-react';
import { connectConcordiumTestnetWallet, getActiveConcordiumWallet } from '../services/concordiumWallet.js';
import { getConcordiumClaimForAccount, normalizeConcordiumTag, resolveConcordiumTag } from '../services/concordiumTagResolver.js';
import { checkConcordiumTagEligibility, CONCORDIUM_SEND_ASSETS, sendConcordiumTagPayment } from '../services/concordiumSponsoredTransfer.js';

const cardStyle = {
  width: 'min(100%, 600px)',
  margin: '0 auto',
  padding: '20px',
  border: '1px solid var(--border-color, rgba(15, 23, 42, 0.12))',
  borderRadius: '18px',
  background: 'var(--surface-1, #fff)',
  boxShadow: '0 12px 32px rgba(15, 23, 42, 0.07)',
};

const fieldStyle = {
  width: '100%',
  minHeight: '52px',
  boxSizing: 'border-box',
  border: '1px solid rgba(226, 232, 240, 0.85)',
  borderRadius: '18px',
  padding: '0 14px',
  background: '#ffffff',
  color: '#0f172a',
  font: 'inherit',
  boxShadow: '0 2px 10px rgba(15, 23, 42, 0.03)',
  outlineColor: '#2563eb',
};

const buttonStyle = {
  width: '100%',
  minHeight: '52px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  border: 0,
  borderRadius: '9999px',
  padding: '0 18px',
  background: 'linear-gradient(135deg, #2563eb 0%, #3b82f6 50%, #1d4ed8 100%)',
  color: '#fff',
  fontSize: '15px',
  fontWeight: 600,
  boxShadow: '0 10px 24px -6px rgba(37, 99, 235, 0.45)',
  cursor: 'pointer',
};

function shorten(address) {
  const value = String(address || '');
  return value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;
}

function cleanInputTag(value) {
  return String(value || '').trim().replace(/^[₦@#]/, '');
}

export default function ConcordiumTagToTagSendCard({
  initialSenderTag = '',
  initialRecipient = '',
  initialAmount = '1',
  initialAsset = 'CCD',
  onReceipt,
}) {
  const [senderTag, setSenderTag] = useState(cleanInputTag(initialSenderTag));
  const [recipientTag, setRecipientTag] = useState(cleanInputTag(initialRecipient));
  const [amount, setAmount] = useState(String(initialAmount));
  const [asset, setAsset] = useState(initialAsset);
  const [session, setSession] = useState(() => getActiveConcordiumWallet());
  const [connecting, setConnecting] = useState(false);
  const [senderTagLookupStatus, setSenderTagLookupStatus] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolvedRecipient, setResolvedRecipient] = useState(null);
  const [resolutionError, setResolutionError] = useState('');
  const [senderVerification, setSenderVerification] = useState(null);
  const [recipientVerification, setRecipientVerification] = useState(null);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);

  useEffect(() => {
    setSenderTag(cleanInputTag(initialSenderTag));
  }, [initialSenderTag]);

  useEffect(() => {
    setRecipientTag(cleanInputTag(initialRecipient));
  }, [initialRecipient]);

  useEffect(() => {
    setAmount(String(initialAmount));
  }, [initialAmount]);

  useEffect(() => {
    if (CONCORDIUM_SEND_ASSETS.some((item) => item.id === initialAsset && item.enabled)) {
      setAsset(initialAsset);
    } else {
      setAsset('CCD');
    }
  }, [initialAsset]);

  useEffect(() => {
    let cancelled = false;
    if (!session?.account || cleanInputTag(senderTag)) return () => { cancelled = true; };

    setSenderTagLookupStatus('loading');
    getConcordiumClaimForAccount(session.account)
      .then((claim) => {
        if (cancelled) return;
        if (claim?.cleanTag) {
          setSenderTag((current) => current || cleanInputTag(claim.cleanTag));
          setSenderTagLookupStatus('found');
        } else {
          setSenderTagLookupStatus('missing');
        }
      })
      .catch(() => {
        if (!cancelled) setSenderTagLookupStatus('unavailable');
      });

    return () => { cancelled = true; };
  }, [senderTag, session?.account]);

  useEffect(() => {
    const rawTag = cleanInputTag(recipientTag);
    if (!rawTag) {
      setResolvedRecipient(null);
      setResolutionError('');
      setResolving(false);
      return undefined;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      setResolving(true);
      setResolvedRecipient(null);
      setResolutionError('');
      try {
        const normalizedTag = normalizeConcordiumTag(rawTag);
        const result = await resolveConcordiumTag(normalizedTag);
        if (cancelled) return;
        if (!result?.accountAddress) {
          setResolutionError(`₦${normalizedTag.toUpperCase()} has not been linked to a Concordium Testnet account.`);
          return;
        }
        setResolvedRecipient({ ...result, cleanTag: normalizedTag });
      } catch (cause) {
        if (!cancelled) setResolutionError(cause?.message || 'Could not resolve this NairaTag on Concordium Testnet.');
      } finally {
        if (!cancelled) setResolving(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [recipientTag]);

  useEffect(() => {
    const cleanTag = cleanInputTag(senderTag);
    if (!session?.account || !cleanTag) {
      setSenderVerification(null);
      return undefined;
    }
    const controller = new AbortController();
    setSenderVerification({ status: 'checking' });
    checkConcordiumTagEligibility(cleanTag, session.account, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setSenderVerification({ ...result, status: result.verified ? 'verified' : 'required' });
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setSenderVerification({ status: 'unavailable', error: cause?.message || 'Could not check this tag.' });
      });
    return () => controller.abort();
  }, [senderTag, session?.account]);

  useEffect(() => {
    if (!resolvedRecipient?.cleanTag) {
      setRecipientVerification(null);
      return undefined;
    }
    const controller = new AbortController();
    setRecipientVerification({ status: 'checking' });
    checkConcordiumTagEligibility(resolvedRecipient.cleanTag, null, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setRecipientVerification({ ...result, status: result.verified ? 'verified' : 'required' });
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setRecipientVerification({ status: 'unavailable', error: cause?.message || 'Could not check this tag.' });
      });
    return () => controller.abort();
  }, [resolvedRecipient?.cleanTag]);

  const selectedAsset = useMemo(
    () => CONCORDIUM_SEND_ASSETS.find((item) => item.id === asset) || CONCORDIUM_SEND_ASSETS[0],
    [asset],
  );

  const connectWallet = async () => {
    setConnecting(true);
    setError('');
    try {
      const connected = await connectConcordiumTestnetWallet({
        onAccountChanged: (account) => {
          setSession((current) => account ? { ...(current || getActiveConcordiumWallet()), account } : null);
        },
        onChainChanged: (genesisHash) => {
          setSession((current) => current ? { ...current, genesisHash } : current);
        },
      });
      setSession(connected);
    } catch (cause) {
      setError(cause?.message || 'Could not connect the Concordium Testnet wallet.');
    } finally {
      setConnecting(false);
    }
  };

  const handleSend = async (event) => {
    event.preventDefault();
    if (!session?.account) {
      await connectWallet();
      return;
    }
    if (!resolvedRecipient || resolving) {
      setError('Enter a tag that is linked to a Concordium Testnet account.');
      return;
    }

    setSending(true);
    setError('');
    setReceipt(null);
    setStatus('Preparing the sponsor-paid transfer…');
    try {
      const result = await sendConcordiumTagPayment({
        session,
        senderTag,
        tag: resolvedRecipient.cleanTag,
        amount,
        asset,
        onA2ARequest: () => setStatus('Contacting the recipient agent over A2A…'),
        onWalletApprovalRequired: () => setStatus('Review and approve the sponsored transfer in Concordium Wallet…'),
      });
      setReceipt(result);
      setStatus('Transaction submitted to Concordium Testnet.');
      onReceipt?.(result);
    } catch (cause) {
      setStatus('');
      setError(cause?.message || 'Could not submit the sponsored transfer.');
    } finally {
      setSending(false);
    }
  };

  const canSend = Boolean(session?.account && cleanInputTag(senderTag) && resolvedRecipient && !resolving && !sending
    && selectedAsset.enabled && senderVerification?.status === 'verified' && recipientVerification?.status === 'verified');

  return (
    <section
      aria-labelledby="concordium-tag-send-title"
      style={{
        maxWidth: 420,
        margin: '0 auto',
        background: 'transparent',
        padding: '8px 0',
      }}
    >
      {/* Top Centered Tabs: Swap / Buy / Stake */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 20, marginBottom: 16 }}>
        <div
          id="concordium-tag-send-title"
          style={{
            background: '#ffffff',
            color: '#0f172a',
            padding: '8px 22px',
            borderRadius: 9999,
            fontSize: 14,
            fontWeight: 600,
            boxShadow: '0 2px 10px rgba(15, 23, 42, 0.06)',
          }}
        >
          Swap
        </div>
        <span style={{ fontSize: 14, fontWeight: 500, color: '#94a3b8', cursor: 'default' }} title="Coming soon">Buy</span>
        <span style={{ fontSize: 14, fontWeight: 500, color: '#94a3b8', cursor: 'default' }} title="Coming soon">Stake</span>
      </div>

      <form onSubmit={handleSend}>
        {/* Pay / Sender Card */}
        <div
          style={{
            background: '#ffffff',
            border: '1px solid rgba(226, 232, 240, 0.75)',
            borderRadius: 22,
            padding: '18px 20px',
            boxShadow: '0 4px 18px rgba(15, 23, 42, 0.03)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <label htmlFor="concordium-send-amount" style={{ fontSize: 13, fontWeight: 500, color: '#64748b' }}>Pay</label>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 9999, padding: '4px 10px' }}>
              <span aria-hidden="true" style={{ color: '#2563eb', fontWeight: 700, fontSize: 12 }}>₦</span>
              <input
                id="concordium-send-sender-tag"
                value={senderTag}
                onChange={(event) => { setSenderTag(cleanInputTag(event.target.value)); setSenderTagLookupStatus(''); setError(''); setReceipt(null); }}
                placeholder="your tag"
                autoComplete="off"
                spellCheck="false"
                style={{ border: 0, background: 'transparent', outline: 'none', width: 96, fontSize: 12, fontWeight: 600, color: '#0f172a' }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <input
              id="concordium-send-amount"
              value={amount}
              onChange={(event) => { setAmount(event.target.value); setError(''); setReceipt(null); }}
              inputMode="decimal"
              placeholder="0.00"
              style={{
                width: '100%',
                minWidth: 0,
                border: 0,
                background: 'transparent',
                outline: 'none',
                fontSize: 34,
                fontWeight: 700,
                letterSpacing: '-0.025em',
                color: '#0f172a',
                padding: 0,
              }}
            />
            <select
              id="concordium-send-asset"
              value={asset}
              onChange={(event) => { setAsset(event.target.value); setError(''); setReceipt(null); }}
              style={{
                flexShrink: 0,
                background: '#f1f5f9',
                border: 0,
                borderRadius: 9999,
                padding: '9px 14px',
                fontSize: 14,
                fontWeight: 600,
                color: '#0f172a',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              <option value="CCD">CCD</option>
              <option value="USDT" disabled={!CONCORDIUM_SEND_ASSETS.find((item) => item.id === 'USDT')?.enabled}>USDT</option>
              <option value="NTAG" disabled={!CONCORDIUM_SEND_ASSETS.find((item) => item.id === 'NTAG')?.enabled}>NTAG</option>
            </select>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, fontSize: 12, color: '#64748b' }}>
            <span>
              {senderVerification?.status === 'verified'
                ? 'ID verified'
                : senderVerification?.status === 'checking'
                  ? 'Checking ID…'
                  : senderTagLookupStatus === 'loading'
                    ? 'Looking up tag…'
                    : 'Concordium Testnet'}
            </span>
            <span>{session?.account ? shorten(session.account) : 'Wallet not connected'}</span>
          </div>
        </div>

        {/* Centered Overlapping Swap Direction Badge */}
        <div style={{ display: 'flex', justifyContent: 'center', margin: '-16px 0', position: 'relative', zIndex: 2 }}>
          <div
            aria-hidden="true"
            style={{
              width: 40,
              height: 40,
              borderRadius: 9999,
              background: '#ffffff',
              border: '4px solid #f1f5f9',
              boxShadow: '0 2px 8px rgba(15, 23, 42, 0.06)',
              display: 'grid',
              placeItems: 'center',
              color: '#0f172a',
            }}
          >
            <ArrowRight size={16} style={{ transform: 'rotate(90deg)' }} />
          </div>
        </div>

        {/* Receive / Recipient Card */}
        <div
          style={{
            background: '#ffffff',
            border: '1px solid rgba(226, 232, 240, 0.75)',
            borderRadius: 22,
            padding: '18px 20px',
            boxShadow: '0 4px 18px rgba(15, 23, 42, 0.03)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <label htmlFor="concordium-send-recipient" style={{ fontSize: 13, fontWeight: 500, color: '#64748b' }}>Receive</label>
            {resolvedRecipient && !resolving ? (
              <span style={{ fontSize: 12, fontWeight: 600, color: '#0f766e' }}>
                <CheckCircle2 size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                {shorten(resolvedRecipient.accountAddress)}
              </span>
            ) : (
              <span style={{ fontSize: 12, color: '#94a3b8' }}>{resolving ? 'Resolving…' : 'Recipient tag'}</span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span aria-hidden="true" style={{ fontSize: 24, fontWeight: 700, color: '#2563eb' }}>₦</span>
            <input
              id="concordium-send-recipient"
              value={recipientTag}
              onChange={(event) => { setRecipientTag(cleanInputTag(event.target.value)); setError(''); setReceipt(null); }}
              placeholder="nairatag"
              autoComplete="off"
              spellCheck="false"
              style={{
                width: '100%',
                border: 0,
                background: 'transparent',
                outline: 'none',
                fontSize: 26,
                fontWeight: 700,
                letterSpacing: '-0.02em',
                color: '#0f172a',
                padding: 0,
              }}
            />
          </div>

          <div style={{ marginTop: 10, fontSize: 12, color: recipientVerification?.status === 'verified' ? '#0f766e' : '#64748b' }}>
            {recipientVerification?.status === 'verified'
              ? 'Recipient registered & ID verified'
              : recipientVerification?.error || resolutionError || 'A2A verifies recipient before wallet signing'}
          </div>
        </div>

        {/* Compact Sponsored Fee Note */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 6px', fontSize: 12, color: '#64748b' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <ShieldCheck size={14} color="#2563eb" />
            Sponsored network fee
          </span>
          <span>1 {asset} · Testnet</span>
        </div>

        {!session?.account ? (
          <button type="button" onClick={connectWallet} disabled={connecting} style={buttonStyle}>
            {connecting ? <LoaderCircle size={17} className="animate-spin" /> : <Wallet size={17} />}
            {connecting ? 'Connecting…' : 'Connect Concordium wallet'}
          </button>
        ) : (
          <button type="submit" disabled={!canSend} style={{ ...buttonStyle, opacity: canSend ? 1 : 0.55, cursor: canSend ? 'pointer' : 'not-allowed' }}>
            {sending ? <LoaderCircle size={17} className="animate-spin" /> : <ArrowRight size={17} />}
            {sending ? 'Preparing transfer…' : `Swap ${asset}`}
          </button>
        )}
      </form>

      {status && <div role="status" style={{ marginTop: 12, color: '#0f766e', fontSize: 12, fontWeight: 650 }}>{status}</div>}
      {receipt?.a2aTaskId && <div role="status" style={{ marginTop: 8, color: 'var(--text-muted, #64748b)', fontSize: 11 }}>A2A agent preflight · {receipt.a2aTaskId}</div>}
      {receipt?.sponsored && <div role="status" style={{ marginTop: 8, padding: '7px 9px', borderRadius: 9, background: 'rgba(15, 118, 110, 0.07)', color: '#0f766e', fontSize: 11, lineHeight: 1.4 }}>
        Sponsored by NairaTag{receipt.sponsor ? ` · ${String(receipt.sponsor).slice(0, 9)}…${String(receipt.sponsor).slice(-7)}` : ''} · fee paid
      </div>}
      {error && <div role="alert" style={{ marginTop: 12, color: '#b42318', fontSize: 12, lineHeight: 1.5 }}>{error}</div>}
      {receipt?.explorerUrl && <a href={receipt.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 11, color: '#0f766e', fontSize: 12, fontWeight: 750 }}>
        View submitted transaction on CCDScan <ExternalLink size={13} />
      </a>}
    </section>
  );
}
