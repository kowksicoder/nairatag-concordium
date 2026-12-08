import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, Send, Wallet } from 'lucide-react';
import { connectConcordiumTestnetWallet, getActiveConcordiumWallet } from '../services/concordiumWallet.js';
import { getConcordiumNtagState, transferConcordiumNtag } from '../services/concordiumNtagPlt.js';

export default function ConcordiumNtagRewards() {
  const [session, setSession] = useState(() => getActiveConcordiumWallet());
  const [state, setState] = useState({ status: 'loading' });
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [agentBadge, setAgentBadge] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [rewardResult, setRewardResult] = useState(null);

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
      const result = await transferConcordiumNtag({ session, recipient, amount });
      setMessage(`Transfer submitted: ${result.transactionHash}`);
      setAmount('');
      await refresh();
    } catch (error) {
      setMessage(error.message || 'The NTAG transfer was not submitted.');
    } finally {
      setBusy(false);
    }
  }

  async function verifyAgent(event) {
    event.preventDefault();
    setBusy(true);
    setMessage('Checking the Concordium Agent Registry…');
    setRewardResult(null);
    try {
      const response = await fetch('/api/concordium/agent-verification-reward', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ badge: agentBadge.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || 'Agent verification reward could not be recorded.');
      setAgentBadge('');
      if (!result.rewardId) {
        setMessage(result.message || 'The verified activity did not create a reward record.');
        return;
      }

      setMessage('Verified activity recorded. Requesting a sponsored NTAG mint…');
      try {
        let payout = {};
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const payoutResponse = await fetch('/api/concordium/ntag-reward-claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-store',
            body: JSON.stringify({ rewardId: result.rewardId }),
          });
          payout = await payoutResponse.json().catch(() => ({}));
          if (!payoutResponse.ok && payoutResponse.status !== 202) break;
          if (payout.status !== 'queued' && payout.status !== 'pending') break;
          setMessage(payout.message || 'Waiting for the sponsored NTAG transaction…');
          if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, payout.status === 'queued' ? 2500 : 4000));
        }
        setRewardResult(payout);
        if (payout.status === 'minted') {
          setMessage(payout.message || 'NTAG reward minted and transferred. NairaTag paid the CCD fee.');
        } else if (payout.status === 'pending' || payout.status === 'queued') {
          setMessage(payout.message || 'NTAG reward is queued for sponsored minting. You do not pay CCD fees.');
        } else if (payout.status === 'failed') {
          setMessage('Concordium rejected this sponsored mint. The reward was not marked as paid; the project needs to resolve the transaction before retrying.');
        } else {
          setMessage(`The verified reward is recorded. Its sponsored NTAG mint is waiting for service configuration (${payout.code || 'MINT_NOT_READY'}).`);
        }
      } catch {
        setMessage('The verified reward is recorded. Its sponsored NTAG mint is waiting for the reward service. The user does not pay CCD fees.');
      }
      await refresh();
    } catch (error) {
      setMessage(error.message || 'Agent verification could not be completed.');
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
                <label>Recipient Concordium account
                  <input autoComplete="off" value={recipient} onChange={(event) => setRecipient(event.target.value)} required minLength={50} maxLength={50} placeholder="Base58 Concordium account" />
                </label>
                <label>Amount
                  <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} required placeholder="0.00" />
                </label>
                <button type="submit" disabled={busy}><Send size={15} /> Review NTAG transfer</button>
                <small>Transfers require explicit wallet approval and CCD for network fees.</small>
              </form>
            )}
            <form onSubmit={verifyAgent} className="ntag-transfer-form">
              <label>Concordium Testnet Agent badge
                <input autoComplete="off" value={agentBadge} onChange={(event) => setAgentBadge(event.target.value)} required minLength={10} maxLength={64} placeholder="Agent Registry CIS-2 badge ID" />
              </label>
              <button type="submit" disabled={busy}>Verify agent for NTAG reward</button>
              <small>The badge is checked against the public Testnet registry; the reward destination comes from the on-chain agent owner.</small>
            </form>
            <p><small>NTAG rewards are minted and transferred by the project governance account in a sponsored transaction. Eligible users do not need CCD or a wallet transaction approval to receive a reward. Direct NTAG transfers still use the connected wallet.</small></p>
          </>
        )}
        {state.status === 'connect-wallet' && (
          <button type="button" onClick={connect} disabled={busy}><Wallet size={15} /> {busy ? 'Connecting…' : 'Connect Concordium wallet'}</button>
        )}
        <button type="button" className="quick-chip-btn" onClick={() => refresh()} disabled={busy}><RefreshCw size={14} /> Refresh on-chain state</button>
        {message && <p role="status">{message}</p>}
        {rewardResult?.explorerUrl && (
          <p><a href={rewardResult.explorerUrl} target="_blank" rel="noreferrer">View sponsored reward transaction <ExternalLink size={13} /></a></p>
        )}
      </article>
    </section>
  );
}
