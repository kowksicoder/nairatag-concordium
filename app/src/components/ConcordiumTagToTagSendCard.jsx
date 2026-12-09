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
  minHeight: '46px',
  boxSizing: 'border-box',
  border: '1px solid var(--border-color, #cbd5e1)',
  borderRadius: '11px',
  padding: '0 12px',
  background: 'var(--surface-1, #fff)',
  color: 'inherit',
  font: 'inherit',
  outlineColor: '#0f766e',
};

const buttonStyle = {
  width: '100%',
  minHeight: '46px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  border: 0,
  borderRadius: '11px',
  padding: '0 14px',
  background: '#0f766e',
  color: '#fff',
  fontWeight: 750,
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
    <section style={cardStyle} aria-labelledby="concordium-tag-send-title">
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', marginBottom: '18px' }}>
        <div style={{ width: 42, height: 42, flexShrink: 0, borderRadius: 13, display: 'grid', placeItems: 'center', color: '#0f766e', background: 'rgba(15, 118, 110, 0.1)' }}>
          <ArrowRight size={20} />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 id="concordium-tag-send-title" style={{ margin: '0 0 5px', fontSize: 19 }}>Send tag to tag</h2>
          <p style={{ margin: 0, color: 'var(--text-muted, #64748b)', fontSize: 13, lineHeight: 1.5 }}>
            Both tags must have an active Agent Registry badge and Concordium ID proof. The recipient agent checks the offer over A2A, then you review the sponsored transfer in your wallet.
          </p>
        </div>
      </div>

      <form onSubmit={handleSend}>
        <label htmlFor="concordium-send-sender-tag" style={{ display: 'block', margin: '0 0 6px', fontSize: 12, fontWeight: 750 }}>Your linked tag</label>
        <div style={{ position: 'relative', marginBottom: 15 }}>
          <span aria-hidden="true" style={{ position: 'absolute', top: 12, left: 13, color: '#0f766e', fontWeight: 800 }}>₦</span>
          <input
            id="concordium-send-sender-tag"
            value={senderTag}
            onChange={(event) => { setSenderTag(cleanInputTag(event.target.value)); setSenderTagLookupStatus(''); setError(''); setReceipt(null); }}
            placeholder="your claimed and linked tag"
            autoComplete="off"
            spellCheck="false"
            style={{ ...fieldStyle, paddingLeft: 31 }}
          />
        </div>
        {senderTagLookupStatus === 'loading' && <div role="status" style={{ marginTop: -9, marginBottom: 12, color: 'var(--text-muted, #64748b)', fontSize: 11 }}>Looking up the tag linked to your Concordium wallet…</div>}
        {senderTagLookupStatus === 'missing' && !cleanInputTag(senderTag) && <div role="status" style={{ marginTop: -9, marginBottom: 12, color: 'var(--text-muted, #64748b)', fontSize: 11 }}>No claimed tag was found for this wallet. Claim a tag first, or enter your linked tag.</div>}
        {senderTagLookupStatus === 'unavailable' && !cleanInputTag(senderTag) && <div role="status" style={{ marginTop: -9, marginBottom: 12, color: 'var(--text-muted, #64748b)', fontSize: 11 }}>Could not load your tag automatically. You can enter it here.</div>}
        {senderVerification?.status === 'checking' && <div role="status" style={{ marginTop: -9, marginBottom: 12, color: 'var(--text-muted, #64748b)', fontSize: 11 }}>Checking your Registry badge and Concordium ID proof…</div>}
        {senderVerification?.status === 'verified' && <div role="status" style={{ marginTop: -9, marginBottom: 12, color: '#0f766e', fontSize: 11 }}>Your tag is registered and ID verified.</div>}
        {(senderVerification?.status === 'required' || senderVerification?.status === 'unavailable') && <div role="status" style={{ marginTop: -9, marginBottom: 12, color: '#9a3412', fontSize: 11, lineHeight: 1.4 }}>{senderVerification.error || 'Register this tag and verify its human owner with Concordium ID before swapping.'}</div>}

        <label htmlFor="concordium-send-recipient" style={{ display: 'block', margin: '0 0 6px', fontSize: 12, fontWeight: 750 }}>Recipient tag</label>
        <div style={{ position: 'relative' }}>
          <span aria-hidden="true" style={{ position: 'absolute', top: 12, left: 13, color: '#0f766e', fontWeight: 800 }}>₦</span>
          <input
            id="concordium-send-recipient"
            value={recipientTag}
            onChange={(event) => { setRecipientTag(cleanInputTag(event.target.value)); setError(''); setReceipt(null); }}
            placeholder="nairatag"
            autoComplete="off"
            spellCheck="false"
            style={{ ...fieldStyle, paddingLeft: 31 }}
          />
        </div>
        {resolving && <div role="status" style={{ marginTop: 6, color: '#64748b', fontSize: 12 }}>Checking Concordium resolver…</div>}
        {resolvedRecipient && !resolving && <div role="status" style={{ marginTop: 7, color: '#0f766e', fontSize: 12, lineHeight: 1.45 }}>
          <CheckCircle2 size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
          ₦{resolvedRecipient.cleanTag.toUpperCase()} resolves to {shorten(resolvedRecipient.accountAddress)}
        </div>}
        {recipientVerification?.status === 'checking' && <div role="status" style={{ marginTop: 6, color: 'var(--text-muted, #64748b)', fontSize: 11 }}>Checking recipient Registry badge and Concordium ID proof…</div>}
        {recipientVerification?.status === 'verified' && <div role="status" style={{ marginTop: 6, color: '#0f766e', fontSize: 11 }}>Recipient tag is registered and ID verified.</div>}
        {(recipientVerification?.status === 'required' || recipientVerification?.status === 'unavailable') && <div role="status" style={{ marginTop: 6, color: '#9a3412', fontSize: 11, lineHeight: 1.4 }}>{recipientVerification.error || 'Recipient must register this tag and verify its human owner with Concordium ID before receiving swaps.'}</div>}
        {!resolvedRecipient && resolutionError && !resolving && <div role="status" style={{ marginTop: 7, color: '#9a3412', fontSize: 12, lineHeight: 1.45 }}>{resolutionError}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.35fr) minmax(110px, 0.65fr)', gap: 10, marginTop: 16 }}>
          <div>
            <label htmlFor="concordium-send-amount" style={{ display: 'block', margin: '0 0 6px', fontSize: 12, fontWeight: 750 }}>Amount</label>
            <input
              id="concordium-send-amount"
              value={amount}
              onChange={(event) => { setAmount(event.target.value); setError(''); setReceipt(null); }}
              inputMode="decimal"
              placeholder="0.00"
              style={fieldStyle}
            />
          </div>
          <div>
            <label htmlFor="concordium-send-asset" style={{ display: 'block', margin: '0 0 6px', fontSize: 12, fontWeight: 750 }}>Asset</label>
            <select id="concordium-send-asset" value={asset} onChange={(event) => { setAsset(event.target.value); setError(''); setReceipt(null); }} style={fieldStyle}>
              <option value="CCD">CCD</option>
              <option value="USDT" disabled={!CONCORDIUM_SEND_ASSETS.find((item) => item.id === 'USDT')?.enabled}>USDT{CONCORDIUM_SEND_ASSETS.find((item) => item.id === 'USDT')?.enabled ? '' : ' · unavailable'}</option>
              <option value="NTAG" disabled={!CONCORDIUM_SEND_ASSETS.find((item) => item.id === 'NTAG')?.enabled}>NTAG{CONCORDIUM_SEND_ASSETS.find((item) => item.id === 'NTAG')?.enabled ? '' : ' · unavailable'}</option>
            </select>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '13px 0 15px', padding: '10px 11px', borderRadius: 11, background: 'rgba(15, 118, 110, 0.07)', color: '#0f766e', fontSize: 12, lineHeight: 1.45 }}>
          <ShieldCheck size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>NairaTag sponsors the network fee. A2A verifies the counterparty; you approve the transfer in Concordium Wallet. Protocol-level escrow is not live on Testnet yet.</span>
        </div>

        {session?.account ? (
          <div style={{ marginBottom: 12, color: 'var(--text-muted, #64748b)', fontSize: 11 }}>
            <Wallet size={13} style={{ verticalAlign: '-2px', marginRight: 5 }} />
            Sender · {shorten(session.account)} · Concordium Testnet
          </div>
        ) : null}

        {!session?.account ? (
          <button type="button" onClick={connectWallet} disabled={connecting} style={buttonStyle}>
            {connecting ? <LoaderCircle size={17} className="animate-spin" /> : <Wallet size={17} />}
            {connecting ? 'Connecting…' : 'Connect Concordium wallet'}
          </button>
        ) : (
          <button type="submit" disabled={!canSend} style={{ ...buttonStyle, opacity: canSend ? 1 : 0.55, cursor: canSend ? 'pointer' : 'not-allowed' }}>
            {sending ? <LoaderCircle size={17} className="animate-spin" /> : <ArrowRight size={17} />}
            {sending ? 'Preparing transfer…' : `Review & send ${asset}`}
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
