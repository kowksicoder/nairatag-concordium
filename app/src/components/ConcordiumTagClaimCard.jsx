import React, { useEffect, useState } from 'react';
import { AlertCircle, Bot, CheckCircle2, ExternalLink, LoaderCircle, ShieldCheck, UserRound, Wallet } from 'lucide-react';
import { checkConcordiumClaimAvailability, confirmConcordiumTagClaim, getConcordiumClaimForAccount, normalizeConcordiumTag, requestConcordiumClaimPermit, submitConcordiumTagLink } from '../services/concordiumTagResolver.js';
import { CONCORDIUM_WALLET_SESSION_EVENT, connectConcordiumTestnetWallet, getActiveConcordiumWallet } from '../services/concordiumWallet.js';
import { CONCORDIUM_TESTNET, confirmConcordiumAgentTagRegistration, fetchConcordiumHumanProofStatus, requestConcordiumHumanProof, submitConcordiumAgentTagRegistration } from '../services/concordiumAgentRegistry.js';
import { getConfiguredConcordiumResolverVersion } from '../services/concordiumTagResolver.js';

const panelStyle = {
  padding: '15px',
  border: '1px solid var(--border-color, rgba(15, 23, 42, 0.12))',
  borderRadius: '18px',
  background: 'var(--surface-1, #fff)',
  boxShadow: '0 8px 24px rgba(15, 23, 42, 0.04)',
};

const buttonStyle = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  width: '100%',
  minHeight: '46px',
  marginTop: '13px',
  padding: '0 14px',
  border: 0,
  borderRadius: '12px',
  background: 'var(--accent-color, #0f766e)',
  color: '#fff',
  fontWeight: 750,
  cursor: 'pointer',
};

function identityChoiceStyle(selected, disabled) {
  return {
    display: 'flex',
    alignItems: 'center',
    gap: 9,
    minWidth: 0,
    minHeight: 66,
    padding: '9px 10px',
    border: selected ? '1.5px solid #0f766e' : '1px solid var(--border-color, rgba(15, 23, 42, 0.13))',
    borderRadius: 13,
    background: selected ? 'rgba(15, 118, 110, 0.08)' : 'var(--surface-1, #fff)',
    color: 'var(--privy-color-foreground, #0f172a)',
    textAlign: 'left',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.65 : 1,
  };
}

function shortAccount(account) {
  const value = String(account || '');
  return value.length > 22 ? value.slice(0, 10) + '…' + value.slice(-7) : value;
}

export default function ConcordiumTagClaimCard({ tag, initialIdentityType = 'human', canClaim = false, onClaimed, onExistingClaim, onBusyChange, onAgentRegistrationUpdate, onAgentRegistrationRetryReady }) {
  const [session, setSession] = useState(() => getActiveConcordiumWallet());
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');
  const [error, setError] = useState('');
  const [pendingSync, setPendingSync] = useState(null);
  const [agentClaimRecord, setAgentClaimRecord] = useState(null);
  const [agentRegistrationStatus, setAgentRegistrationStatus] = useState('idle');
  const [agentRegistrationError, setAgentRegistrationError] = useState('');
  const [agentRegistrationBusy, setAgentRegistrationBusy] = useState(false);
  const [pendingRegistrationHash, setPendingRegistrationHash] = useState('');
  const [registryBadge, setRegistryBadge] = useState('');
  const [identityProofStatus, setIdentityProofStatus] = useState('idle');
  const [identityProofError, setIdentityProofError] = useState('');
  const [identityProofBusy, setIdentityProofBusy] = useState(false);
  const [identityType, setIdentityType] = useState(initialIdentityType);
  const [claimEligibility, setClaimEligibility] = useState(null);
  const resolverVersion = getConfiguredConcordiumResolverVersion();
  const identityAwareResolverEnabled = resolverVersion !== 'v1';

  useEffect(() => {
    const syncWalletSession = () => setSession(getActiveConcordiumWallet());
    window.addEventListener(CONCORDIUM_WALLET_SESSION_EVENT, syncWalletSession);
    syncWalletSession();
    return () => window.removeEventListener(CONCORDIUM_WALLET_SESSION_EVENT, syncWalletSession);
  }, []);

  useEffect(() => {
    if (initialIdentityType === 'human' || initialIdentityType === 'agent') {
      setIdentityType(initialIdentityType);
    }
  }, [initialIdentityType]);

  useEffect(() => {
    let active = true;
    if (!canClaim || !identityAwareResolverEnabled) {
      setClaimEligibility(null);
      return () => { active = false; };
    }
    if (!session?.account) {
      setClaimEligibility({ status: 'connect' });
      return () => { active = false; };
    }

    setClaimEligibility({ status: 'checking' });
    checkConcordiumClaimAvailability({ tag, controller: session.account, identityType })
      .then((result) => {
        if (active) setClaimEligibility({ ...result, status: result.available ? 'eligible' : 'blocked' });
      })
      .catch((error) => {
        if (active) setClaimEligibility({ status: 'unavailable', error: error?.message || 'Could not check claim eligibility.' });
      });
    return () => { active = false; };
  }, [canClaim, identityType, session?.account, tag, identityAwareResolverEnabled]);

  const refreshIdentityProofStatus = async (claimRecord, badge) => {
    setRegistryBadge(badge || '');
    setIdentityProofError('');
    if (!badge) {
      setIdentityProofStatus('required');
      return null;
    }
    setIdentityProofStatus('checking');
    try {
      const proof = await fetchConcordiumHumanProofStatus(claimRecord.accountAddress, {
        subjectRef: claimRecord.cleanTag,
        badge,
      });
      setIdentityProofStatus(proof?.verified === true ? 'verified' : 'required');
      return proof;
    } catch (proofError) {
      setIdentityProofStatus('unavailable');
      setIdentityProofError(proofError?.message || 'Could not load Concordium ID verification status.');
      return null;
    }
  };

  const verifyHumanOwner = async () => {
    const activeSession = session || getActiveConcordiumWallet();
    if (!activeSession?.connection || !activeSession.account) {
      setIdentityProofError('Connect the Concordium Wallet that owns this tag first.');
      return;
    }
    if (!agentClaimRecord || activeSession.account !== agentClaimRecord.accountAddress || !registryBadge) {
      setIdentityProofError('Register this tag first, then connect its Concordium owner account.');
      return;
    }
    setIdentityProofBusy(true);
    setIdentityProofError('');
    setIdentityProofStatus('checking');
    try {
      const proof = await requestConcordiumHumanProof(activeSession.connection, activeSession.account, {
        subjectRef: agentClaimRecord.cleanTag,
        badge: registryBadge,
      });
      setIdentityProofStatus(proof?.verified === true ? 'verified' : 'required');
      if (proof?.verified === true && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('concordium-human-proof-updated', {
          detail: { subjectRef: agentClaimRecord.cleanTag, badge: registryBadge },
        }));
      }
    } catch (proofError) {
      setIdentityProofStatus('required');
      setIdentityProofError(proofError?.message || 'Could not verify the human owner with Concordium ID.');
    } finally {
      setIdentityProofBusy(false);
    }
  };

  const checkPendingAgentRegistration = async (claimRecord, transactionHash) => {
    setAgentRegistrationBusy(true);
    setAgentRegistrationError('');
    try {
      const registration = await confirmConcordiumAgentTagRegistration({
        tag: claimRecord.cleanTag,
        accountAddress: claimRecord.accountAddress,
        transactionHash,
      });
      if (registration.status === 'indexing') {
        const message = registration.error || 'Concordium is still indexing this registration.';
        setAgentRegistrationStatus('indexing');
        setAgentRegistrationError(message);
        onAgentRegistrationUpdate?.({ tag: claimRecord.cleanTag, status: 'indexing', transactionHash, error: message });
        onAgentRegistrationRetryReady?.(() => checkPendingAgentRegistration(claimRecord, transactionHash));
        return registration;
      }
      setAgentRegistrationStatus('registered');
      setAgentRegistrationError('');
      await refreshIdentityProofStatus(claimRecord, registration.badge);
      onAgentRegistrationUpdate?.({
        tag: claimRecord.cleanTag,
        status: 'registered',
        tokenId: registration.tokenId,
        badge: registration.badge,
        transactionHash: registration.transactionHash,
        explorerUrl: registration.explorerUrl,
        agentUri: registration.agentUri,
      });
      onAgentRegistrationRetryReady?.(null);
      return registration;
    } catch (registrationError) {
      const message = registrationError?.message || 'The registration status is not available yet.';
      setAgentRegistrationStatus('indexing');
      setAgentRegistrationError(message);
      onAgentRegistrationUpdate?.({ tag: claimRecord.cleanTag, status: 'indexing', transactionHash, error: message });
      onAgentRegistrationRetryReady?.(() => checkPendingAgentRegistration(claimRecord, transactionHash));
      return null;
    } finally {
      setAgentRegistrationBusy(false);
    }
  };

  const registerClaimedAgentTag = async (activeSession, claimRecord) => {
    if (!activeSession?.connection || !claimRecord?.cleanTag) return null;
    setAgentRegistrationBusy(true);
    setAgentRegistrationError('');
    setAgentRegistrationStatus('preparing');
    setStage('Preparing your Agent Registry identity…');
    onAgentRegistrationUpdate?.({ tag: claimRecord.cleanTag, status: 'preparing' });
    try {
      setAgentRegistrationStatus('awaiting-approval');
      setStage('Review the sponsored Agent Registry transaction in Concordium Wallet…');
      const registration = await submitConcordiumAgentTagRegistration({ session: activeSession, tag: claimRecord.cleanTag });
      if (registration.status === 'indexing') {
        setPendingRegistrationHash(registration.transactionHash || '');
        const message = registration.error || 'The transaction finalized. Concordium is indexing your agent identity.';
        setAgentRegistrationStatus('indexing');
        setAgentRegistrationError(message);
        setStage('Agent Registry registration submitted · confirming…');
        onAgentRegistrationUpdate?.({
          tag: claimRecord.cleanTag,
          status: 'indexing',
          transactionHash: registration.transactionHash,
          sponsor: registration.sponsor,
          sponsored: registration.sponsored === true,
          error: message,
        });
        onAgentRegistrationRetryReady?.(() => checkPendingAgentRegistration(claimRecord, registration.transactionHash));
        return registration;
      }
      setAgentRegistrationStatus('registered');
      setAgentRegistrationError('');
      setStage('Tag registered in the Concordium Agent Registry.');
      await refreshIdentityProofStatus(claimRecord, registration.badge);
      onAgentRegistrationUpdate?.({
        tag: claimRecord.cleanTag,
        status: 'registered',
        tokenId: registration.tokenId,
        badge: registration.badge,
        transactionHash: registration.transactionHash,
        sponsor: registration.sponsor,
        sponsored: registration.sponsored === true,
        explorerUrl: registration.explorerUrl,
        agentUri: registration.agentUri,
      });
      onAgentRegistrationRetryReady?.(null);
      return registration;
    } catch (registrationError) {
      const message = registrationError?.message || 'Agent Registry registration needs another wallet approval.';
      setAgentRegistrationStatus('approval-required');
      setAgentRegistrationError(message);
      setStage('Tag claimed · Agent Registry step pending');
      onAgentRegistrationUpdate?.({ tag: claimRecord.cleanTag, status: 'approval-required', error: message });
      onAgentRegistrationRetryReady?.(() => registerClaimedAgentTag(activeSession, claimRecord));
      return null;
    } finally {
      setAgentRegistrationBusy(false);
    }
  };

  const syncConfirmedClaim = async (claim, activeSession) => {
    setStage('Syncing claim…');
    const record = await confirmConcordiumTagClaim({
      tag: claim.cleanTag,
      controller: claim.accountAddress,
      transactionHash: claim.transactionHash,
      identityType: claim.identityType || identityType,
      resolverVersion: claim.resolverVersion || resolverVersion,
    });
    const confirmedClaim = {
      ...record,
      sponsored: claim.sponsored === true,
      sponsor: claim.sponsor || null,
    };
    setPendingSync(null);
    setAgentClaimRecord(confirmedClaim);
    onClaimed?.(confirmedClaim);
    await registerClaimedAgentTag(activeSession, confirmedClaim);
  };

  const claimTag = async () => {
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    setStage('');
    let activeSession = session || getActiveConcordiumWallet();
    let confirmedOnChain = null;
    try {
      if (!activeSession?.connection || !activeSession.account) {
        setStage('Connecting wallet…');
        activeSession = await connectConcordiumTestnetWallet({
          onAccountChanged: (account) => setSession((current) => current ? { ...current, account } : current),
          onChainChanged: (genesisHash) => {
            if (genesisHash?.toLowerCase() !== CONCORDIUM_TESTNET.genesisHash) {
              setError('Switch to Concordium Testnet to claim.');
            }
          },
        });
        setSession(activeSession);
      }

      if (identityType === 'human' && !identityAwareResolverEnabled) {
        try {
          const existingClaim = await getConcordiumClaimForAccount(activeSession.account);
          if (existingClaim) {
            onExistingClaim?.(existingClaim);
            return;
          }
        } catch (lookupError) {
          console.warn('[Concordium claim account lookup]', lookupError?.message || lookupError);
        }
      }
      if (!canClaim) {
        const existingClaim = await getConcordiumClaimForAccount(activeSession.account).catch(() => null);
        if (existingClaim) {
          setAgentClaimRecord(existingClaim);
          onExistingClaim?.(existingClaim);
          setStage('Checking required registry and ID verification…');
          await registerClaimedAgentTag(activeSession, existingClaim);
        } else {
          setStage('Wallet connected.');
        }
        return;
      }
      const cleanTag = normalizeConcordiumTag(tag);
      if (identityAwareResolverEnabled) {
        const eligibility = await checkConcordiumClaimAvailability({
          tag: cleanTag,
          controller: activeSession.account,
          identityType,
        });
        setClaimEligibility({ ...eligibility, status: eligibility.available ? 'eligible' : 'blocked' });
        if (!eligibility.available) throw new Error(eligibility.error || 'This account cannot claim this tag yet.');
      }
      setStage('Checking availability…');
      const authorization = await requestConcordiumClaimPermit({
        tag: cleanTag,
        controller: activeSession.account,
        identityType,
        resolverVersion,
      });
      setStage('Waiting for wallet approval…');
      confirmedOnChain = await submitConcordiumTagLink({
        session: activeSession,
        tag: cleanTag,
        authorization,
        identityType,
        resolverVersion,
      });
      setPendingSync(confirmedOnChain);
      await syncConfirmedClaim(confirmedOnChain, activeSession);
    } catch (claimError) {
      if (confirmedOnChain) {
        setPendingSync(confirmedOnChain);
        setStage('Claim confirmed · syncing…');
        setError(claimError?.message || 'Retry syncing the account record. Do not submit the claim again.');
      } else {
        setStage('');
        setError(claimError?.message || 'Could not claim this NairaTag on Concordium.');
      }
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const retrySync = async () => {
    if (!pendingSync) return;
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    try {
      await syncConfirmedClaim(pendingSync, session || getActiveConcordiumWallet());
    } catch (syncError) {
      setStage('Claim confirmed · sync pending');
      setError(syncError?.message || 'Could not sync the claim record yet.');
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const identityOption = (value, title, subtitle, Icon) => {
    const selected = identityType === value;
    return (
      <button
        key={value}
        type="button"
        aria-pressed={selected}
        aria-label={title + ' tag'}
        onClick={() => setIdentityType(value)}
        disabled={busy || Boolean(pendingSync)}
        style={identityChoiceStyle(selected, busy || Boolean(pendingSync))}
      >
        <span style={{
          width: 34,
          height: 34,
          display: 'grid',
          placeItems: 'center',
          flexShrink: 0,
          borderRadius: 10,
          background: selected ? 'rgba(15, 118, 110, 0.13)' : 'rgba(100, 116, 139, 0.08)',
          color: selected ? '#0f766e' : 'var(--text-muted, #64748b)',
        }}>
          <Icon size={17} />
        </span>
        <span style={{ display: 'grid', gap: 2, minWidth: 0, flex: 1 }}>
          <strong style={{ fontSize: 13, lineHeight: 1.2 }}>{title}</strong>
          <small style={{ color: 'var(--text-muted, #64748b)', fontSize: 11, lineHeight: 1.2 }}>{subtitle}</small>
        </span>
        {selected && <CheckCircle2 size={16} style={{ color: '#0f766e', flexShrink: 0 }} />}
      </button>
    );
  };

  const cleanTag = String(tag || '').replace(/^[$₦]/, '').toUpperCase();

  return (
    <section style={panelStyle} aria-labelledby="concordium-claim-title">
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ minWidth: 0 }}>
          <h3 id="concordium-claim-title" style={{ margin: 0, fontSize: 16, lineHeight: 1.25 }}>
            {canClaim ? 'Claim ₦' + cleanTag : 'Your Concordium identity'}
          </h3>
          {canClaim ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 7 }}>
              <span style={{ padding: '4px 8px', borderRadius: 999, background: 'rgba(15, 118, 110, 0.08)', color: '#0f766e', fontSize: 10, fontWeight: 750 }}>On-chain</span>
              <span style={{ padding: '4px 8px', borderRadius: 999, background: 'rgba(15, 118, 110, 0.08)', color: '#0f766e', fontSize: 10, fontWeight: 750 }}>Gas sponsored</span>
            </div>
          ) : (
            <p style={{ margin: '5px 0 0', color: 'var(--text-muted, #64748b)', fontSize: 12 }}>
              Use the Concordium Wallet button in the header to load your tag.
            </p>
          )}
        </div>
        {canClaim && <ShieldCheck size={19} style={{ color: '#0f766e', flexShrink: 0, marginTop: 1 }} />}
      </div>

      {session?.account && (
        <div style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          maxWidth: '100%',
          marginTop: 11,
          padding: '6px 9px',
          border: '1px solid var(--border-color, rgba(15, 23, 42, 0.1))',
          borderRadius: 999,
          color: 'var(--text-muted, #64748b)',
          fontSize: 11,
        }}>
          <Wallet size={13} style={{ flexShrink: 0 }} />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Concordium Testnet · {shortAccount(session.account)}
          </span>
        </div>
      )}

      {identityAwareResolverEnabled && canClaim && (
        <div style={{ marginTop: 14 }}>
          <div style={{ marginBottom: 7, color: 'var(--text-muted, #64748b)', fontSize: 10, fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            Claim as
          </div>
          <div role="group" aria-label="Tag identity type" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            {identityOption('human', 'Human', 'Primary tag', UserRound)}
            {identityOption('agent', 'Agent', 'Agent identity', Bot)}
          </div>
        </div>
      )}

      {identityAwareResolverEnabled && canClaim && (
        <div role="status" aria-live="polite" style={{ marginTop: 9, color: claimEligibility?.status === 'blocked' || claimEligibility?.status === 'unavailable' ? '#b42318' : 'var(--text-muted, #64748b)', fontSize: 11, lineHeight: 1.4 }}>
          {!session?.account || claimEligibility?.status === 'connect'
            ? 'Connect with the Concordium Wallet button in the header to check this account.'
            : claimEligibility?.status === 'checking'
              ? 'Checking tag and account eligibility…'
              : claimEligibility?.status === 'eligible'
                ? claimEligibility.message || 'This account can claim this tag.'
                : claimEligibility?.error || 'Claim eligibility could not be checked.'}
        </div>
      )}

      {session?.account && (
        <button type="button" style={buttonStyle} onClick={pendingSync ? retrySync : claimTag} disabled={busy}>
          {busy ? <LoaderCircle size={17} className="animate-spin" /> : pendingSync ? <AlertCircle size={17} /> : <ShieldCheck size={17} />}
          {busy ? 'Working…' : pendingSync ? 'Retry sync' : canClaim ? 'Review & claim' : 'Check account'}
        </button>
      )}
      {!session?.account && pendingSync && (
        <p role="status" style={{ margin: '12px 0 0', color: 'var(--text-muted, #64748b)', fontSize: 11 }}>
          Reconnect with the Concordium Wallet button in the header to retry the claim sync.
        </p>
      )}

      {stage && (
        <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 10, color: pendingSync ? '#9a6700' : '#0f766e', fontSize: 11, fontWeight: 650 }}>
          {!busy && !pendingSync ? <CheckCircle2 size={14} /> : null}
          <span>{stage}</span>
        </div>
      )}
      {error && (
        <div role="alert" style={{ display: 'flex', gap: 7, marginTop: 9, color: '#b42318', fontSize: 12, lineHeight: 1.45 }}>
          <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{error}</span>
        </div>
      )}
      {agentClaimRecord && (
        <div role="status" aria-live="polite" style={{ display: 'grid', gap: 7, marginTop: 11, padding: 10, borderRadius: 11, border: '1px solid rgba(15, 118, 110, 0.16)', background: 'rgba(15, 118, 110, 0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <strong style={{ fontSize: 12 }}>Agent Registry + Concordium ID</strong>
            <span style={{ color: agentRegistrationStatus === 'registered' ? '#0f766e' : 'var(--text-muted, #64748b)', fontSize: 11, fontWeight: 700 }}>
              {agentRegistrationBusy ? 'Working…' : agentRegistrationStatus === 'registered' ? 'Registry active' : 'Required for swaps'}
            </span>
          </div>
          <div style={{ color: 'var(--text-muted, #64748b)', fontSize: 11, lineHeight: 1.45 }}>
            Register this tag on CIS-8004, then prove its human owner is 18+ with Concordium ID. Both tags need these checks before a swap.
          </div>
          {agentRegistrationError && <div style={{ color: '#b42318', fontSize: 11, lineHeight: 1.4 }}>{agentRegistrationError}</div>}
          {agentRegistrationStatus === 'approval-required' && (
            <button
              type="button"
              className="quick-chip-btn"
              disabled={agentRegistrationBusy}
              onClick={() => registerClaimedAgentTag(session || getActiveConcordiumWallet(), agentClaimRecord)}
              style={{ justifyContent: 'center' }}
            >
              {agentRegistrationBusy ? 'Preparing…' : 'Finish sponsored registration'}
            </button>
          )}
          {agentRegistrationStatus === 'indexing' && pendingRegistrationHash && (
            <button
              type="button"
              className="quick-chip-btn"
              disabled={agentRegistrationBusy}
              onClick={() => checkPendingAgentRegistration(agentClaimRecord, pendingRegistrationHash)}
              style={{ justifyContent: 'center' }}
            >
              {agentRegistrationBusy ? 'Checking…' : 'Check registration status'}
            </button>
          )}
          {agentRegistrationStatus === 'registered' && registryBadge && (
            <>
              <div role="status" style={{ color: identityProofStatus === 'verified' ? '#0f766e' : 'var(--text-muted, #64748b)', fontSize: 11, fontWeight: 700 }}>
                Concordium ID · {identityProofStatus === 'verified' ? 'Verified' : identityProofStatus === 'checking' ? 'Checking…' : identityProofStatus === 'unavailable' ? 'Status unavailable' : 'Not verified'}
              </div>
              {identityProofError && <div style={{ color: '#b42318', fontSize: 11, lineHeight: 1.4 }}>{identityProofError}</div>}
              {identityProofStatus !== 'verified' && (
                <button
                  type="button"
                  className="quick-chip-btn"
                  disabled={identityProofBusy || agentRegistrationBusy}
                  onClick={verifyHumanOwner}
                  style={{ justifyContent: 'center' }}
                >
                  {identityProofBusy ? 'Verifying…' : 'Verify with Concordium ID'}
                </button>
              )}
            </>
          )}
        </div>
      )}
      {pendingSync?.explorerUrl && (
        <a href={pendingSync.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 9, color: '#0f766e', fontSize: 11, fontWeight: 700 }}>
          View confirmed transaction <ExternalLink size={13} />
        </a>
      )}
    </section>
  );
}
