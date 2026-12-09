import React, { useState } from 'react';
import {
  AccountTransactionType,
  CcdAmount,
  ConcordiumGRPCWebClient,
  ContractName,
  Energy,
  ModuleReference,
  TransactionHash,
  serializeInitContractParameters,
} from '@concordium/web-sdk';
import { CheckCircle2, ExternalLink, LoaderCircle, ShieldCheck, Wallet } from 'lucide-react';
import { connectConcordiumTestnetWallet } from '../services/concordiumWallet.js';
import { CONCORDIUM_TESTNET, concordiumTransactionExplorerUrl } from '../services/concordiumAgentRegistry.js';

const GRPC_HOST = 'https://grpc.testnet.concordium.com';
const GRPC_PORT = 20000;
const RESOLVERS = {
  v3: {
    contractName: 'nairatag_resolver_v3',
    moduleUrl: '/concordium/nairatag_resolver_v3.wasm',
    schemaUrl: '/concordium/nairatag_resolver_v3.schema.bin',
    moduleReference: import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_MODULE_REFERENCE || '',
  },
  v1: {
    contractName: 'nairatag_resolver',
    moduleUrl: '/concordium/nairatag_resolver.wasm',
    schemaUrl: '/concordium/nairatag_resolver.schema.bin',
    moduleReference: import.meta.env.VITE_CONCORDIUM_RESOLVER_MODULE_REFERENCE || '',
  },
  v2: {
    contractName: 'nairatag_resolver_v2',
    moduleUrl: '/concordium/nairatag_resolver_v2.wasm',
    schemaUrl: '/concordium/nairatag_resolver_v2.schema.bin',
    moduleReference: import.meta.env.VITE_CONCORDIUM_RESOLVER_V2_MODULE_REFERENCE || '',
  },
};

const pageStyle = {
  minHeight: '100vh',
  padding: '32px 18px',
  background: '#f3f7f7',
  color: '#14211f',
  fontFamily: 'Inter, system-ui, sans-serif',
};

const cardStyle = {
  width: 'min(100%, 760px)',
  margin: '0 auto',
  padding: '24px',
  border: '1px solid #dce7e5',
  borderRadius: '18px',
  background: '#fff',
  boxShadow: '0 16px 48px rgba(20, 50, 46, .08)',
};

const buttonStyle = {
  display: 'inline-flex',
  justifyContent: 'center',
  alignItems: 'center',
  gap: '8px',
  minHeight: '44px',
  padding: '0 16px',
  border: 0,
  borderRadius: '10px',
  background: '#087e72',
  color: '#fff',
  fontSize: '14px',
  fontWeight: 700,
  cursor: 'pointer',
};

function short(value) {
  const text = String(value || '');
  return text.length > 22 ? `${text.slice(0, 10)}…${text.slice(-8)}` : text;
}

function getExistingDeployment() {
  const index = String(import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_INDEX || '').trim();
  const subindex = String(import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_SUBINDEX || '0').trim();
  const moduleReference = String(import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_MODULE_REFERENCE || '').trim().toLowerCase();
  const transactionHash = String(import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_INITIALIZATION_TX_HASH || '').trim().toLowerCase();
  if (!/^\d+$/.test(index) || !/^\d+$/.test(subindex) || !/^[0-9a-f]{64}$/.test(moduleReference)) return null;
  return {
    resolverVersion: 'v3',
    index,
    subindex,
    moduleReference,
    transactionHash,
    explorerUrl: /^[0-9a-f]{64}$/.test(transactionHash) ? concordiumTransactionExplorerUrl(transactionHash) : CONCORDIUM_TESTNET.explorer,
  };
}

function errorMessage(error, fallback) {
  const candidates = [
    typeof error === 'string' ? error : '',
    error?.message,
    error?.reason,
    error?.details,
    error?.error?.message,
    error?.cause?.message,
  ];
  const message = candidates.find((candidate) => typeof candidate === 'string' && candidate.trim());
  if (message) return message.trim();
  if (error && typeof error === 'object') {
    const code = error.code ?? error.errorCode;
    if (code !== undefined) return `The request failed (code ${String(code)}).`;
  }
  return fallback;
}

async function fetchBinary(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not load ${url} (${response.status}).`);
  return response.arrayBuffer();
}

function encodeSchemaBase64(schema) {
  const bytes = new Uint8Array(schema);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

export default function ResolverDeployPage() {
  const [session, setSession] = useState(null);
  const [resolverVersion, setResolverVersion] = useState('v3');
  const [attestorKey, setAttestorKey] = useState(import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_ATTESTOR_PUBLIC_KEY || '');
  const [moduleReference, setModuleReference] = useState(RESOLVERS.v3.moduleReference);
  const [moduleTransactionHash, setModuleTransactionHash] = useState('');
  const [deployment, setDeployment] = useState(getExistingDeployment);
  const [initializationTransactionHash, setInitializationTransactionHash] = useState(() => getExistingDeployment()?.transactionHash || '');
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const resolver = RESOLVERS[resolverVersion];
  const normalizedModuleReference = moduleReference.trim().replace(/^0x/i, '').toLowerCase();
  const hasValidModuleReference = /^[0-9a-f]{64}$/.test(normalizedModuleReference);

  const changeResolverVersion = (nextVersion) => {
    setResolverVersion(nextVersion);
    setModuleReference(RESOLVERS[nextVersion]?.moduleReference || '');
    setModuleTransactionHash('');
    const attestorPublicKey = nextVersion === 'v3'
      ? import.meta.env.VITE_CONCORDIUM_RESOLVER_V3_ATTESTOR_PUBLIC_KEY
      : nextVersion === 'v2'
        ? import.meta.env.VITE_CONCORDIUM_RESOLVER_V2_ATTESTOR_PUBLIC_KEY
        : import.meta.env.VITE_CONCORDIUM_RESOLVER_ATTESTOR_PUBLIC_KEY;
    setAttestorKey(attestorPublicKey || '');
    setError('');
  };

  const connect = async () => {
    setBusy('connect');
    setError('');
    try {
      setSession(await connectConcordiumTestnetWallet());
      setStatus('Connected to Concordium Testnet.');
    } catch (connectError) {
      setError(connectError?.message || 'Could not connect Concordium Wallet.');
    } finally {
      setBusy('');
    }
  };

  const deployModule = async () => {
    if (!session?.connection || !session.account) return setError('Connect the Testnet wallet first.');
    const key = attestorKey.trim().replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(key) || /^0{64}$/.test(key)) return setError('Enter a non-zero 32-byte Ed25519 public key as 64 hex characters.');

    setBusy('module');
    setError('');
    setStatus(`Preparing the compiled ${resolver.contractName} module.`);
    let deployStage = 'loading the compiled module';
    let submittedHash = '';
    try {
      const [wasm, schema] = await Promise.all([fetchBinary(resolver.moduleUrl), fetchBinary(resolver.schemaUrl)]);
      if (wasm.byteLength < 8 || schema.byteLength < 3) throw new Error('The compiled resolver module or schema is empty.');

      deployStage = 'wallet approval and submission';
      setStatus('Review and approve the module deployment in Concordium Wallet.');
      const transactionHash = await session.connection.signAndSendTransaction(
        session.account,
        AccountTransactionType.DeployModule,
        { source: new Uint8Array(wasm) },
      );
      submittedHash = String(transactionHash);
      setModuleTransactionHash(String(transactionHash));
      setStatus('Module transaction submitted. Waiting for Testnet finalization.');

      deployStage = 'Testnet finalization';
      const rpc = new ConcordiumGRPCWebClient(GRPC_HOST, GRPC_PORT);
      const finalized = await rpc.waitForTransactionFinalization(
        TransactionHash.fromHexString(String(transactionHash)),
        120_000,
      );
      if (finalized?.summary?.transactionType !== 'deployModule') {
        throw new Error('The resolver module deployment did not finalize successfully.');
      }

      const deployedModule = finalized.summary.moduleDeployed?.contents;
      const reference = typeof deployedModule === 'string'
        ? deployedModule
        : deployedModule?.moduleRef || deployedModule?.toString?.();
      if (!reference || !/^[0-9a-f]{64}$/i.test(String(reference))) {
        throw new Error('Testnet finalized the module, but the module reference could not be read.');
      }

      setModuleReference(String(reference).toLowerCase());
      setStatus(`${resolver.contractName} module deployed. Next, initialize the resolver.`);
    } catch (deployError) {
      const detail = errorMessage(deployError, 'The wallet or Testnet returned no error details.');
      setError(submittedHash
        ? `The module transaction was submitted, but the deployment could not be confirmed as successful: ${detail} Check its transaction status and reject reason before trying again.`
        : `Module deployment stopped during ${deployStage}: ${detail}`);
      setStatus('');
    } finally {
      setBusy('');
    }
  };

  const initializeResolver = async () => {
    if (!session?.connection || !session.account) return setError('Connect the Testnet wallet first.');
    if (!hasValidModuleReference) return setError('Use a valid 32-byte module reference or deploy the resolver module first.');
    const key = attestorKey.trim().replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(key) || /^0{64}$/.test(key)) return setError('Enter a non-zero 32-byte Ed25519 public key as 64 hex characters.');

    setBusy('init');
    setError('');
    setStatus('Preparing resolver initialization with the attestor public key.');
    let initStage = 'parameter preparation';
    let submittedHash = '';
    try {
      const schema = await fetchBinary(resolver.schemaUrl);
      const parameter = serializeInitContractParameters(
        ContractName.fromString(resolver.contractName),
        { attestor_key: key },
        schema,
      );
      const schemaBase64 = encodeSchemaBase64(schema);
      const typedParams = {
        parameters: { attestor_key: key },
        schema: { type: 'ModuleSchema', value: { toString: () => schemaBase64 } },
      };

      initStage = 'wallet approval and submission';
      setStatus('Review and approve resolver initialization in Concordium Wallet. This is a second Testnet transaction.');
      const transactionHash = await session.connection.signAndSendTransaction(
        session.account,
        AccountTransactionType.InitContract,
        {
          amount: CcdAmount.zero(),
          // Explorer refs are raw 32-byte hex. fromJSON expects the SDK's
          // length-prefixed JSON encoding and would drop the first 4 bytes.
          moduleRef: ModuleReference.fromHexString(normalizedModuleReference),
          initName: ContractName.fromString(resolver.contractName),
          param: parameter,
          maxContractExecutionEnergy: Energy.create(300_000),
        },
        typedParams,
      );
      submittedHash = String(transactionHash);
      setInitializationTransactionHash(submittedHash);
      setStatus('Initialization transaction submitted. Waiting for Testnet finalization.');

      initStage = 'Testnet finalization';
      const rpc = new ConcordiumGRPCWebClient(GRPC_HOST, GRPC_PORT);
      const finalized = await rpc.waitForTransactionFinalization(
        TransactionHash.fromHexString(submittedHash),
        120_000,
      );
      if (finalized?.summary?.transactionType !== 'initContract') {
        throw new Error('Resolver initialization did not finalize successfully.');
      }

      const address = finalized.summary.contractInitialized?.address;
      if (!address) throw new Error('Testnet finalized initialization, but the contract address could not be read.');

      setDeployment({
        resolverVersion,
        index: String(address.index),
        subindex: String(address.subindex),
        moduleReference: normalizedModuleReference,
        transactionHash: String(transactionHash),
        explorerUrl: concordiumTransactionExplorerUrl(transactionHash),
      });
      setStatus(`${resolver.contractName} initialized on Concordium Testnet.`);
    } catch (initError) {
      const detail = errorMessage(initError, 'The wallet or Testnet returned no error details.');
      setError(submittedHash
        ? `Initialization transaction ${short(submittedHash)} was submitted, but its success could not be confirmed: ${detail} Check its status before trying again.`
        : `Resolver initialization stopped during ${initStage}: ${detail}`);
      setStatus('');
    } finally {
      setBusy('');
    }
  };

  return (
    <main style={pageStyle}>
      <section style={cardStyle}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '6px 9px', borderRadius: 99, background: '#e4f4f0', color: '#087e72', fontSize: 11, fontWeight: 800, letterSpacing: '.04em', textTransform: 'uppercase' }}>
          <ShieldCheck size={14} /> Testnet deployment setup
        </div>
        <h1 style={{ margin: '14px 0 7px', fontSize: 'clamp(24px, 5vw, 34px)', letterSpacing: '-.035em' }}>NairaTag Concordium Resolver</h1>
        <p style={{ margin: 0, color: '#586a67', lineHeight: 1.55 }}>
          This local-only setup page prepares a native resolver deployment. Concordium Wallet will show two separate transactions; the connected account pays the Testnet CCD fees and must approve both.
        </p>

        <div style={{ marginTop: 17, padding: 12, borderRadius: 11, background: '#fff8e8', color: '#77541b', fontSize: 12, lineHeight: 1.55 }}>
          Use Concordium Testnet only. The public key goes into the contract. The matching private key must stay server-side and must never be pasted here or committed.
        </div>

        <div style={{ display: 'flex', gap: 9, flexWrap: 'wrap', marginTop: 16 }}>
          <button type="button" onClick={connect} disabled={Boolean(busy)} style={buttonStyle}>
            {busy === 'connect' ? <LoaderCircle size={16} className="animate-spin" /> : <Wallet size={16} />}
            {session?.account ? `Connected ${short(session.account)}` : busy === 'connect' ? 'Connecting…' : 'Connect Concordium Wallet'}
          </button>
          <span style={{ alignSelf: 'center', color: '#586a67', fontSize: 12 }}>Network: {CONCORDIUM_TESTNET.name}</span>
        </div>

        <label htmlFor="resolver-version" style={{ display: 'block', margin: '19px 0 6px', fontWeight: 700, fontSize: 13 }}>Resolver version</label>
        <select
          id="resolver-version"
          value={resolverVersion}
          onChange={(event) => changeResolverVersion(event.target.value)}
          disabled={Boolean(moduleReference || deployment || busy)}
          style={{ boxSizing: 'border-box', width: '100%', minHeight: 44, padding: '10px 12px', border: '1px solid #cbd8d5', borderRadius: 10, background: '#fff', fontSize: 13 }}
        >
          <option value="v3">V3 — recoverable attestor, human and agent tags</option>
          <option value="v2">V2 — human and agent tags</option>
          <option value="v1">V1 — legacy human tags</option>
        </select>

        <label htmlFor="attestor-public-key" style={{ display: 'block', margin: '19px 0 6px', fontWeight: 700, fontSize: 13 }}>Attestor public key for {resolverVersion.toUpperCase()} (32-byte Ed25519 hex)</label>
        <input
          id="attestor-public-key"
          value={attestorKey}
          onChange={(event) => { setAttestorKey(event.target.value); setError(''); }}
          placeholder="64 hex characters"
          autoComplete="off"
          spellCheck="false"
          disabled={Boolean(moduleReference || deployment || busy)}
          style={{ boxSizing: 'border-box', width: '100%', minHeight: 44, padding: '10px 12px', border: '1px solid #cbd8d5', borderRadius: 10, fontFamily: 'ui-monospace, monospace', fontSize: 13 }}
        />

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12, marginTop: 15 }}>
          <div style={{ padding: 14, border: '1px solid #e4ecea', borderRadius: 12 }}>
            <strong style={{ display: 'block', fontSize: 13 }}>1 · Deploy module</strong>
            <p style={{ margin: '6px 0 12px', color: '#586a67', fontSize: 12, lineHeight: 1.5 }}>Publish the compiled `{resolver.contractName}` Wasm module to Testnet.</p>
            <button type="button" onClick={deployModule} disabled={Boolean(busy || hasValidModuleReference || deployment || !session?.account)} style={{ ...buttonStyle, width: '100%', opacity: busy || hasValidModuleReference || deployment || !session?.account ? .55 : 1 }}>
              {busy === 'module' ? <LoaderCircle size={16} className="animate-spin" /> : hasValidModuleReference ? <CheckCircle2 size={16} /> : null}
              {busy === 'module' ? 'Deploying…' : hasValidModuleReference ? 'Module already deployed' : 'Deploy module'}
            </button>
          </div>
          <div style={{ padding: 14, border: '1px solid #e4ecea', borderRadius: 12 }}>
            <strong style={{ display: 'block', fontSize: 13 }}>2 · Initialize resolver</strong>
            <p style={{ margin: '6px 0 12px', color: '#586a67', fontSize: 12, lineHeight: 1.5 }}>Set the public attestor key and create the resolver instance.</p>
            <button type="button" onClick={initializeResolver} disabled={Boolean(busy || !hasValidModuleReference || deployment || initializationTransactionHash || !session?.account)} style={{ ...buttonStyle, width: '100%', opacity: busy || !hasValidModuleReference || deployment || initializationTransactionHash || !session?.account ? .55 : 1 }}>
              {busy === 'init' ? <LoaderCircle size={16} className="animate-spin" /> : deployment ? <CheckCircle2 size={16} /> : null}
              {busy === 'init' ? 'Initializing…' : deployment ? 'Resolver initialized' : 'Initialize resolver'}
            </button>
          </div>
        </div>

        {(moduleReference || moduleTransactionHash) && <div style={{ marginTop: 13, padding: 11, borderRadius: 9, background: '#f1f8f6', fontSize: 12, overflowWrap: 'anywhere' }}>
          {moduleReference && <div>Module reference: <code>{moduleReference}</code></div>}
          {moduleTransactionHash && <>
            <div style={{ marginTop: moduleReference ? 5 : 0 }}>Deployment tx: <code>{short(moduleTransactionHash)}</code></div>
            <a href={concordiumTransactionExplorerUrl(moduleTransactionHash)} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginTop: 7, color: '#087e72', fontWeight: 700 }}>
              Check deployment transaction <ExternalLink size={13} />
            </a>
          </>}
        </div>}

        {initializationTransactionHash && !deployment && <div style={{ marginTop: 13, padding: 11, borderRadius: 9, background: '#f1f8f6', fontSize: 12, overflowWrap: 'anywhere' }}>
          Initialization tx: <code>{short(initializationTransactionHash)}</code>
          <a href={concordiumTransactionExplorerUrl(initializationTransactionHash)} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginLeft: 8, color: '#087e72', fontWeight: 700 }}>
            Check initialization transaction <ExternalLink size={13} />
          </a>
        </div>}

        {status && <div role="status" style={{ marginTop: 14, color: '#087e72', fontSize: 13, fontWeight: 700 }}>{status}</div>}
        {error && <div role="alert" style={{ marginTop: 12, color: '#b42318', fontSize: 13, lineHeight: 1.5 }}>{error}</div>}

        {deployment && <div style={{ marginTop: 17, padding: 15, borderRadius: 12, background: '#eaf7f2', border: '1px solid #cce8de' }}>
          <h2 style={{ margin: '0 0 10px', fontSize: 16 }}>Resolver is on Testnet</h2>
          <div style={{ display: 'grid', gap: 7, fontSize: 12, overflowWrap: 'anywhere' }}>
            <div>Contract index: <code>{deployment.index}</code></div>
            <div>Contract subindex: <code>{deployment.subindex}</code></div>
            <div>Module reference: <code>{deployment.moduleReference}</code></div>
            <div>Init transaction: <code>{short(deployment.transactionHash)}</code></div>
          </div>
          <pre style={{ margin: '12px 0', padding: 11, borderRadius: 9, background: '#fff', overflowX: 'auto', fontSize: 11 }}>{(() => {
            const versionSuffix = deployment.resolverVersion === 'v1' ? '' : `_${deployment.resolverVersion.toUpperCase()}`;
            return `VITE_CONCORDIUM_RESOLVER${versionSuffix}_INDEX=${deployment.index}\nVITE_CONCORDIUM_RESOLVER${versionSuffix}_SUBINDEX=${deployment.subindex}\nCONCORDIUM_RESOLVER${versionSuffix}_INDEX=${deployment.index}\nCONCORDIUM_RESOLVER${versionSuffix}_SUBINDEX=${deployment.subindex}\nCONCORDIUM_RESOLVER${versionSuffix}_ATTESTOR_PUBLIC_KEY=${attestorKey.trim().replace(/^0x/i, '').toLowerCase()}`;
          })()}</pre>
          <a href={deployment.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#087e72', fontWeight: 700, fontSize: 12 }}>
            View initialization transaction <ExternalLink size={13} />
          </a>
        </div>}
      </section>
    </main>
  );
}
