import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, Send, Wallet } from 'lucide-react';
import { connectConcordiumTestnetWallet, getActiveConcordiumWallet } from '../services/concordiumWallet.js';
import { getConcordiumNtagState, transferConcordiumNtag } from '../services/concordiumNtagPlt.js';

export default function ConcordiumNtagRewards({ ownerTag = '' }) {
  const [session, setSession] = useState(() => getActiveConcordiumWallet());
  const [state, setState] = useState({ status: 'loading' });
  const [recipient, setRecipient] = useState('');
  const [recipientTag, setRecipientTag] = useState('');
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const refresh = useCallback(async (account = session?.account || null) => {
    setState({ status: 'loading' });
    try {
      setState(await getConcordiumNtagState(account));
    } catch (error) {
      setState({ status: 'error', message: error.message });
    }
  }, [session?.account]);

  useEffect(() => { refresh(); }, [refresh]);

  async function connect() {
    setBusy(true);
    setMessage('');
    try {
      const connected = await connectConcordiumTestnetWallet();
      setSession(connected);
      await refresh(connected.account);
    } catch (error) {
      setMessage(error.message || 'Could not connect the Concordium wallet.');
    } finally {
      setBusy(false);
    }
  }

  async function send(event) {
    event.preventDefault();
    if (!window.confirm(`Review in Concordium Wallet: send ${amount} NTAG to ${recipient}? You will pay the network fee in CCD.`)) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await transferConcordiumNtag({ session, recipient, amount, ownerTag, recipientTag });
      setMessage(`Transfer submitted: ${result.transactionHash}`);
      setAmount('');
      await refresh();
    } catch (error) {
      setMessage(error.message || 'The NTAG transfer was not submitted.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="account-dashboard" aria-labelledby="concordium-ntag-title">
      <article className="account-wallet-card">
        <span className="account-dashboard-eyebrow">CONCORDIUM TESTNET · PROTOCOL LEVEL TOKEN</span>
        <h2 id="concordium-ntag-title">NairaTag rewards</h2>
        {state.status === 'loading' && <p>Reading finalized token state from Concordium…</p>}
        {state.status === 'not-issued' && (
          <div role="status">
            <p><strong>NTAG is not issued on Testnet yet.</strong> No balance or reward is shown until Concordium issues the PLT and its token ID is configured.</p>
            <p>The metadata and issuance request are prepared. Rewards will only appear after a verified activity is recorded and its mint is confirmed on-chain.</p>
          </div>
        )}
        {state.status === 'connect-wallet' && <p>Connect a Concordium Testnet wallet to read its on-chain NTAG balance.</p>}
        {state.status === 'error' && <p role="alert">{state.message}</p>}
        {state.status === 'ready' && (
          <>
            <div className="account-stats-grid">
              <div><span>NTAG balance</span><strong>{state.balance} NTAG</strong></div>
              <div><span>Issued supply</span><strong>{state.totalSupply} NTAG</strong></div>
            </div>
            <p>{state.name} · Token ID <code>{state.tokenId}</code> · {state.decimals} decimals</p>
            <a href={state.tokenExplorerUrl} target="_blank" rel="noreferrer">View token <ExternalLink size={14} /></a>
            {session?.account && <p>Connected account: <code>{session.account}</code></p>}
            {session && (
              <form onSubmit={send} className="ntag-transfer-form">
                <label>Your verified NairaTag
                  <input autoComplete="off" value={ownerTag} readOnly placeholder="Claim a tag first" />
                </label>
                <label>Recipient NairaTag
                  <input autoComplete="off" value={recipientTag} onChange={(event) => setRecipientTag(event.target.value)} required minLength={3} maxLength={32} placeholder="Verified recipient tag" />
                </label>
                <label>Recipient Concordium account
                  <input autoComplete="off" value={recipient} onChange={(event) => setRecipient(event.target.value)} required minLength={50} maxLength={50} placeholder="Base58 Concordium account" />
                </label>
                <label>Amount
                  <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} required placeholder="0.00" />
                </label>
                <button type="submit" disabled={busy}><Send size={15} /> Review NTAG transfer</button>
                <small>Both tags must be registered and Concordium ID-verified. Transfers require explicit wallet approval and CCD for network fees.</small>
              </form>
            )}
            <p><small>NTAG reward minting is paused until rewards can be prepared for owner review and signing. Direct NTAG transfers still require explicit approval in the connected Concordium Wallet.</small></p>
          </>
        )}
        {state.status === 'connect-wallet' && (
          <button type="button" onClick={connect} disabled={busy}><Wallet size={15} /> {busy ? 'Connecting…' : 'Connect Concordium wallet'}</button>
        )}
        <button type="button" className="quick-chip-btn" onClick={() => refresh()} disabled={busy}><RefreshCw size={14} /> Refresh on-chain state</button>
        {message && <p role="status">{message}</p>}
      </article>
    </section>
  );
}
