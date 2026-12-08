import React, { useState } from 'react';
import {
  AccountTransactionType,
  CcdAmount,
  ConcordiumGRPCWebClient,
  ContractName,
  Energy,
  ModuleReference,
  serializeInitContractParameters,
} from '@concordium/web-sdk';
import { CheckCircle2, ExternalLink, LoaderCircle, ShieldCheck, Wallet } from 'lucide-react';
import { connectConcordiumTestnetWallet } from '../services/concordiumWallet.js';
import { CONCORDIUM_TESTNET } from '../services/concordiumAgentRegistry.js';

const GRPC_HOST = 'https://grpc.testnet.concordium.com';
const GRPC_PORT = 20000;
const CONTRACT_NAME = 'nairatag_resolver';
const MODULE_URL = '/concordium/nairatag_resolver.wasm';
const SCHEMA_URL = '/concordium/nairatag_resolver.schema.bin';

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
  const [attestorKey, setAttestorKey] = useState(import.meta.env.VITE_CONCORDIUM_RESOLVER_ATTESTOR_PUBLIC_KEY || '');
  const [moduleReference, setModuleReference] = useState('');
  const [moduleTransactionHash, setModuleTransactionHash] = useState('');
  const [deployment, setDeployment] = useState(null);
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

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
    if (!/^[0-9a-f]{64}$/.test(key)) return setError('Enter the 32-byte Ed25519 public key as 64 hex characters.');

    setBusy('module');
    setError('');
    setStatus('Preparing the compiled resolver module.');
    try {
      const [wasm, schema] = await Promise.all([fetchBinary(MODULE_URL), fetchBinary(SCHEMA_URL)]);
      if (wasm.byteLength < 8 || schema.byteLength < 3) throw new Error('The compiled resolver module or schema is empty.');

      setStatus('Review and approve the module deployment in Concordium Wallet.');
      const transactionHash = await session.connection.signAndSendTransaction(
        session.account,
        AccountTransactionType.DeployModule,
        { source: new Uint8Array(wasm) },
      );
      setModuleTransactionHash(String(transactionHash));
      setStatus('Module transaction submitted. Waiting for Testnet finalization.');

      const rpc = new ConcordiumGRPCWebClient(GRPC_HOST, GRPC_PORT);
      const finalized = await rpc.waitForTransactionFinalization(transactionHash, 120_000);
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
      setStatus('Resolver module deployed. Next, initialize the NairaTag resolver.');
    } catch (deployError) {
      setError(deployError?.message || 'Could not deploy the resolver module.');
      setStatus('');
    } finally {
      setBusy('');
    }
  };

  const initializeResolver = async () => {
    if (!session?.connection || !session.account) return setError('Connect the Testnet wallet first.');
    if (!moduleReference) return setError('Deploy and finalize the resolver module first.');
    const key = attestorKey.trim().replace(/^0x/i, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(key)) return setError('Enter the 32-byte Ed25519 public key as 64 hex characters.');

    setBusy('init');
    setError('');
    setStatus('Preparing resolver initialization with the attestor public key.');
    try {
      const schema = await fetchBinary(SCHEMA_URL);
      const parameter = serializeInitContractParameters(
        ContractName.fromString(CONTRACT_NAME),
        { attestor_key: key },
        schema,
      );
      const schemaBase64 = encodeSchemaBase64(schema);
      const typedParams = {
        parameters: { attestor_key: key },
        schema: { type: 'ModuleSchema', value: { toString: () => schemaBase64 } },
      };

      setStatus('Review and approve resolver initialization in Concordium Wallet. This is a second Testnet transaction.');
      const transactionHash = await session.connection.signAndSendTransaction(
        session.account,
        AccountTransactionType.InitContract,
        {
          amount: CcdAmount.zero(),
          moduleRef: ModuleReference.fromJSON(moduleReference),
          initName: ContractName.fromString(CONTRACT_NAME),
          param: parameter,
          maxContractExecutionEnergy: Energy.create(300_000),
        },
        typedParams,
      );
      setStatus('Initialization transaction submitted. Waiting for Testnet finalization.');

      const rpc = new ConcordiumGRPCWebClient(GRPC_HOST, GRPC_PORT);
      const finalized = await rpc.waitForTransactionFinalization(transactionHash, 120_000);
      if (finalized?.summary?.transactionType !== 'initContract') {
        throw new Error('Resolver initialization did not finalize successfully.');
      }

      const address = finalized.summary.contractInitialized?.address;
      if (!address) throw new Error('Testnet finalized initialization, but the contract address could not be read.');

      setDeployment({
        index: String(address.index),
        subindex: String(address.subindex),
        moduleReference,
        transactionHash: String(transactionHash),
        explorerUrl: `${CONCORDIUM_TESTNET.explorer}/transaction/${encodeURIComponent(String(transactionHash))}`,
      });
      setStatus('Resolver initialized on Concordium Testnet.');
    } catch (initError) {
      setError(initError?.message || 'Could not initialize the resolver contract.');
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
          This local-only setup page deploys the compiled native resolver. Concordium Wallet will show two separate transactions; the connected account pays the Testnet CCD fees and must approve both.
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

        <label htmlFor="attestor-public-key" style={{ display: 'block', margin: '19px 0 6px', fontWeight: 700, fontSize: 13 }}>Attestor public key (32-byte Ed25519 hex)</label>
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
            <p style={{ margin: '6px 0 12px', color: '#586a67', fontSize: 12, lineHeight: 1.5 }}>Publish the compiled `nairatag_resolver` Wasm module to Testnet.</p>
            <button type="button" onClick={deployModule} disabled={Boolean(busy || moduleReference || deployment || !session?.account)} style={{ ...buttonStyle, width: '100%', opacity: busy || moduleReference || deployment || !session?.account ? .55 : 1 }}>
              {busy === 'module' ? <LoaderCircle size={16} className="animate-spin" /> : moduleReference ? <CheckCircle2 size={16} /> : null}
              {busy === 'module' ? 'Deploying…' : moduleReference ? 'Module finalized' : 'Deploy module'}
            </button>
          </div>
          <div style={{ padding: 14, border: '1px solid #e4ecea', borderRadius: 12 }}>
            <strong style={{ display: 'block', fontSize: 13 }}>2 · Initialize resolver</strong>
            <p style={{ margin: '6px 0 12px', color: '#586a67', fontSize: 12, lineHeight: 1.5 }}>Set the public attestor key and create the resolver instance.</p>
            <button type="button" onClick={initializeResolver} disabled={Boolean(busy || !moduleReference || deployment || !session?.account)} style={{ ...buttonStyle, width: '100%', opacity: busy || !moduleReference || deployment || !session?.account ? .55 : 1 }}>
              {busy === 'init' ? <LoaderCircle size={16} className="animate-spin" /> : deployment ? <CheckCircle2 size={16} /> : null}
              {busy === 'init' ? 'Initializing…' : deployment ? 'Resolver initialized' : 'Initialize resolver'}
            </button>
          </div>
        </div>

        {moduleReference && <div style={{ marginTop: 13, padding: 11, borderRadius: 9, background: '#f1f8f6', fontSize: 12, overflowWrap: 'anywhere' }}>
          Module reference: <code>{moduleReference}</code>
          {moduleTransactionHash && <div style={{ marginTop: 5 }}>Deployment tx: <code>{short(moduleTransactionHash)}</code></div>}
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
          <pre style={{ margin: '12px 0', padding: 11, borderRadius: 9, background: '#fff', overflowX: 'auto', fontSize: 11 }}>{`VITE_CONCORDIUM_RESOLVER_INDEX=${deployment.index}\nVITE_CONCORDIUM_RESOLVER_SUBINDEX=${deployment.subindex}\nCONCORDIUM_RESOLVER_INDEX=${deployment.index}\nCONCORDIUM_RESOLVER_SUBINDEX=${deployment.subindex}\nCONCORDIUM_RESOLVER_ATTESTOR_PUBLIC_KEY=${attestorKey.trim().replace(/^0x/i, '').toLowerCase()}`}</pre>
          <a href={deployment.explorerUrl} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#087e72', fontWeight: 700, fontSize: 12 }}>
            View initialization transaction <ExternalLink size={13} />
          </a>
        </div>}
      </section>
    </main>
  );
}
