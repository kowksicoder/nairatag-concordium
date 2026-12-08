import React, { useState, useEffect, useCallback, useMemo } from 'react';

// Polyfill BigInt serialization for JSON.stringify across all RPC/wallet calls
if (typeof BigInt !== 'undefined' && !('toJSON' in BigInt.prototype)) {
  BigInt.prototype.toJSON = function () {
    return this.toString();
  };
}
import {
  Send,
  ArrowDown,
  ArrowRight,
  RefreshCw,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Copy,
  Zap,
  ShieldCheck,
  Clock,
  ChevronDown,
  Sliders,
  X,
  UserCheck,
  Check,
} from 'lucide-react';
import {
  SUPPORTED_CELO_STABLECOINS,
  prepareDirectSend,
  executeDirectSend,
  isValidEvmAddress,
} from '../services/unifiedPaymentEngine.js';
import {
  getLiveCorridorRate,
  getCorridorBalances,
  getIndicativePreview,
  requestFirmQuote,
  toAtomicUnits,
} from '../services/corridorService.js';
import {
  CELO_ATTRIBUTION_TAG,
  CELO_USDT_ADDRESS,
  CELO_CNGN_ADDRESS,
  CELO_CUSD_ADDRESS,
} from '../config/celo.js';
import { resolveTag } from '../services/nairatagResolver.js';
import { getEthereumProvider } from '../services/celoPayment.js';
import './swap/SwapWidget.css';

// ── Official Token SVG Icons & Assets ──
export function TokenIcon({ symbol, size = 24 }) {
  if (symbol === 'CCD') {
    return <span aria-label="CCD" style={{ width: size, height: size, borderRadius: '50%', display: 'grid', placeItems: 'center', background: '#4f46e5', color: '#fff', fontSize: Math.max(8, size * 0.32), fontWeight: 800 }}>CCD</span>;
  }
  if (symbol === 'USD₮' || symbol === 'USDT') {
    return (
      <img
        src="/tokens/usdt.svg"
        alt="USD₮"
        width={size}
        height={size}
        style={{ display: 'block', borderRadius: '50%', flexShrink: 0 }}
        onError={(e) => {
          e.target.onerror = null;
          e.target.src = 'https://raw.githubusercontent.com/spothq/cryptocurrency-icons/master/svg/color/usdt.svg';
        }}
      />
    );
  }
  if (symbol === 'cNGN') {
    return (
      <img
        src="/tokens/cngn.png"
        alt="cNGN"
        width={size}
        height={size}
        style={{ display: 'block', borderRadius: '50%', objectFit: 'contain', flexShrink: 0 }}
        onError={(e) => {
          e.target.onerror = null;
          e.target.src = 'https://celo-org.github.io/celo-token-list/assets/cngn.png';
        }}
      />
    );
  }
  if (symbol === 'CELO') {
    return (
      <img
        src="/tokens/celo.svg"
        alt="CELO"
        width={size}
        height={size}
        style={{ display: 'block', borderRadius: '50%', flexShrink: 0 }}
        onError={(e) => {
          e.target.onerror = null;
          e.target.src = 'https://celo-org.github.io/celo-token-list/assets/celo_logo.svg';
        }}
      />
    );
  }
  if (symbol === 'cUSD') {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
        <circle cx="16" cy="16" r="16" fill="#35D07F" />
        <text
          x="16"
          y="21"
          textAnchor="middle"
          fill="#064E3B"
          fontSize="14"
          fontWeight="800"
          fontFamily="system-ui, -apple-system, sans-serif"
        >
          $
        </text>
      </svg>
    );
  }
  if (symbol === 'IDRX') {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none">
        <circle cx="16" cy="16" r="16" fill="#DC2626" />
        <text x="16" y="21" textAnchor="middle" fill="white" fontSize="13" fontWeight="800">
          Rp
        </text>
      </svg>
    );
  }
  return (
    <img
      src="/tokens/celo.svg"
      alt={symbol}
      width={size}
      height={size}
      style={{ display: 'block', borderRadius: '50%', flexShrink: 0 }}
    />
  );
}

const TOKEN_LIST = [
  { symbol: 'USD₮', name: 'Tether USD', address: CELO_USDT_ADDRESS, decimals: 6 },
  { symbol: 'cNGN', name: 'Celo Naira', address: CELO_CNGN_ADDRESS, decimals: 6 },
  { symbol: 'cUSD', name: 'Celo Dollar', address: CELO_CUSD_ADDRESS, decimals: 18 },
  { symbol: 'IDRX', name: 'Indonesian Rupiah', address: '0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22', decimals: 6 },
  { symbol: 'wARS', name: 'Argentine Peso', address: '0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D', decimals: 6 },
  { symbol: 'wBRL', name: 'Brazilian Real', address: '0xD76f5Faf6888e24D9F04bF92a0c8B921FE4390e0', decimals: 6 },
  { symbol: 'wMXN', name: 'Mexican Peso', address: '0x337E7456B420bD3481e7FA61fA9850343d610d34', decimals: 6 },
  { symbol: 'wCOP', name: 'Colombian Peso', address: '0x8a1D45e102e886510e891d2Ec656a708991e2D76', decimals: 6 },
];

export default function TagToTagSendCard({
  walletAddress,
  onConnectWallet,
  initialRecipient = '',
  initialAmount = '20.00',
  onPaymentSuccess = () => {},
  readOnlyNotice = '',
}) {
  // ── Form State ──
  const [recipientInput, setRecipientInput] = useState(initialRecipient);
  const [amountIn, setAmountIn] = useState(initialAmount);
  const [sourceToken, setSourceToken] = useState(readOnlyNotice ? 'CCD' : 'USD₮');
  const [targetToken, setTargetToken] = useState(readOnlyNotice ? 'CCD' : 'cNGN');
  const [memoInput, setMemoInput] = useState('');
  const [showMemoField, setShowMemoField] = useState(false);

  // ── Resolution State ──
  const [resolvedRecipient, setResolvedRecipient] = useState(null);
  const [isResolving, setIsResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState('');

  // ── Pricing & Balances ──
  const [rates, setRates] = useState({ rateUsdtToCngn: 1445.5, rateCngnToUsdt: 0.000692 });
  const [balances, setBalances] = useState({ usdt: '0.00', cngn: '0.00', celo: '0.00' });
  const [isLoadingRates, setIsLoadingRates] = useState(false);

  // ── Quote State (Textile FX) ──
  const [indicativeData, setIndicativeData] = useState(null);
  const [firmQuote, setFirmQuote] = useState(null);
  const [isRequestingFirmQuote, setIsRequestingFirmQuote] = useState(false);
  const [quoteSecondsLeft, setQuoteSecondsLeft] = useState(null);

  // ── Settings & Micro-interactions ──
  const [showSettings, setShowSettings] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [slippageTolerance, setSlippageTolerance] = useState('0.5');
  const [tokenModalMode, setTokenModalMode] = useState(null); // 'source' | 'target' | null
  const [copiedKey, setCopiedKey] = useState(null);

  // ── Execution State ──
  const [isExecuting, setIsExecuting] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [completedReceipt, setCompletedReceipt] = useState(null);

  const isCrossToken = useMemo(() => {
    return !readOnlyNotice && sourceToken !== targetToken;
  }, [sourceToken, targetToken, readOnlyNotice]);

  // Dynamic Recipient Label for Received Card
  const recipientReceivesLabel = useMemo(() => {
    if (resolvedRecipient?.displayName) {
      return `${resolvedRecipient.displayName} Receives`;
    }
    const clean = (recipientInput || '').trim().replace(/^[$@#]/, '');
    if (clean) {
      const formatted = clean.startsWith('₦') ? clean : `₦${clean.toUpperCase()}`;
      return `${formatted} Receives`;
    }
    return 'Recipient Receives';
  }, [resolvedRecipient, recipientInput]);

  // Active Sender Balance
  const activeSenderBalance = useMemo(() => {
    if (sourceToken === 'USD₮' || sourceToken === 'USDT') return balances.usdt;
    if (sourceToken === 'cNGN') return balances.cngn;
    return '0.00';
  }, [sourceToken, balances]);

  const activeSenderBalanceNum = useMemo(() => {
    const clean = String(activeSenderBalance).replace(/,/g, '');
    return parseFloat(clean) || 0;
  }, [activeSenderBalance]);

  // ── Fetch Corridor Balances & Rate ──
  const fetchRatesAndBalances = useCallback(async () => {
    setIsLoadingRates(true);
    try {
      const liveRates = await getLiveCorridorRate();
      setRates(liveRates);
      if (walletAddress) {
        const liveBals = await getCorridorBalances(walletAddress);
        setBalances(liveBals);
      }
    } catch (err) {
      console.warn('Error fetching corridor data:', err);
    } finally {
      setIsLoadingRates(false);
    }
  }, [walletAddress]);

  useEffect(() => {
    if (readOnlyNotice) {
      setIsLoadingRates(false);
      return undefined;
    }
    fetchRatesAndBalances();
    const interval = setInterval(fetchRatesAndBalances, 25000);
    return () => clearInterval(interval);
  }, [fetchRatesAndBalances, readOnlyNotice]);

  // ── Real-time Recipient Resolution ──
  useEffect(() => {
    if (readOnlyNotice) {
      setResolvedRecipient(null);
      setResolutionError('Concordium tag resolution will be connected in the next feature step.');
      setIsResolving(false);
      return undefined;
    }
    const raw = recipientInput.trim();
    if (!raw) {
      setResolvedRecipient(null);
      setResolutionError('');
      setIsResolving(false);
      return;
    }

    const timer = setTimeout(async () => {
      setIsResolving(true);
      setResolutionError('');
      try {
        if (isValidEvmAddress(raw)) {
          setResolvedRecipient({
            address: raw,
            tag: null,
            displayName: `${raw.slice(0, 6)}...${raw.slice(-4)}`,
            preferredToken: 'cNGN',
          });
        } else {
          const cleanTag = raw.replace(/^[₦@#]/, '').toLowerCase();
          const res = await resolveTag(cleanTag);
          if (res.success && res.resolvedAddress) {
            setResolvedRecipient({
              address: res.resolvedAddress,
              tag: `₦${cleanTag.toUpperCase()}`,
              displayName: `₦${cleanTag.toUpperCase()}`,
              preferredToken: 'cNGN',
            });
            // Auto-align target token to recipient's local stablecoin
            setTargetToken('cNGN');
          } else {
            setResolvedRecipient(null);
            setResolutionError(res.error || `₦${cleanTag} is not registered`);
          }
        }
      } catch (err) {
        setResolvedRecipient(null);
        setResolutionError(err.message || 'Unable to resolve tag');
      } finally {
        setIsResolving(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [recipientInput, readOnlyNotice]);

  // ── Debounced Textile FX Indicative Preview on Cross-Token ──
  useEffect(() => {
    setFirmQuote(null);
    setQuoteSecondsLeft(null);
    setError('');

    const clean = String(amountIn).trim();
    if (!clean || isNaN(Number(clean)) || Number(clean) <= 0 || !isCrossToken) {
      setIndicativeData(null);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const sellDesc = TOKEN_LIST.find((t) => t.symbol === sourceToken) || TOKEN_LIST[0];
        const buyDesc = TOKEN_LIST.find((t) => t.symbol === targetToken) || TOKEN_LIST[1];
        const sellAmountAtomic = toAtomicUnits(clean, sellDesc.decimals);

        const preview = await getIndicativePreview({
          sellToken: sellDesc.address,
          buyToken: buyDesc.address,
          sellAmount: sellAmountAtomic,
        });
        setIndicativeData(preview);
      } catch (err) {
        console.warn('[Indicative preview error]', err.message);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [amountIn, sourceToken, targetToken, isCrossToken]);

  // ── Quote Expiry Timer ──
  useEffect(() => {
    if (!firmQuote?.expiresAtTimestamp) return;

    const tick = () => {
      const msLeft = firmQuote.expiresAtTimestamp - Date.now();
      const secLeft = Math.max(0, Math.floor(msLeft / 1000));
      setQuoteSecondsLeft(secLeft);
      if (secLeft <= 0) {
        setError('Firm quote expired. Please refresh quote before sending.');
      }
    };

    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [firmQuote]);

  // ── Request Firm Quote with EIP-712 TakerControl ──
  const handleRequestFirmQuote = async () => {
    if (readOnlyNotice) {
      setError(readOnlyNotice);
      return;
    }
    if (!walletAddress) {
      if (onConnectWallet) onConnectWallet();
      return;
    }

    const clean = String(amountIn).trim();
    if (!clean || Number(clean) <= 0) {
      setError('Please enter a valid amount.');
      return;
    }

    if (!resolvedRecipient) {
      setError('Please provide a valid recipient ₦Tag or Celo address.');
      return;
    }

    setIsRequestingFirmQuote(true);
    setError('');
    setStatusMessage('Sign proof of wallet control in your wallet...');

    try {
      const provider = getEthereumProvider(null, walletAddress);
      if (!provider) throw new Error('No EVM wallet detected.');

      // Proactively ensure accounts are authorized on this provider
      let authorizedAccounts = [];
      try {
        if (typeof provider.request === 'function') {
          authorizedAccounts = await provider.request({ method: 'eth_accounts' });
          if (!authorizedAccounts || authorizedAccounts.length === 0) {
            authorizedAccounts = await provider.request({ method: 'eth_requestAccounts' });
          }
        }
      } catch (authReqErr) {
        console.warn('[handleRequestFirmQuote] eth_requestAccounts check:', authReqErr);
      }

      // Detect account mismatch if user switched accounts in their wallet extension
      if (authorizedAccounts && authorizedAccounts.length > 0) {
        const hasMatch = authorizedAccounts.some(
          (a) => a.toLowerCase() === walletAddress.toLowerCase()
        );
        if (!hasMatch) {
          throw new Error(
            `Wallet account mismatch: Your wallet is currently set to ${authorizedAccounts[0].slice(0, 6)}...${authorizedAccounts[0].slice(-4)}, but this app is connected to ${walletAddress.slice(0, 6)}...${walletAddress.slice(-4)}. Please switch to your connected account in your wallet extension.`
          );
        }
      }

      const { createWalletClient, custom, getAddress } = await import('viem');
      const { celoMainnet } = await import('../config/celo.js');
      const activeAccount = getAddress(walletAddress);
      const walletClient = createWalletClient({
        chain: celoMainnet,
        transport: custom(provider),
      });

      const sellDesc = TOKEN_LIST.find((t) => t.symbol === sourceToken) || TOKEN_LIST[0];
      const buyDesc = TOKEN_LIST.find((t) => t.symbol === targetToken) || TOKEN_LIST[1];
      const sellAmountAtomic = toAtomicUnits(clean, sellDesc.decimals);

      const quote = await requestFirmQuote({
        takerAddress: activeAccount,
        sellToken: sellDesc.address,
        buyToken: buyDesc.address,
        sellAmount: sellAmountAtomic,
        signTypedDataFn: async (args) => {
          try {
            return await walletClient.signTypedData({ ...args, account: activeAccount });
          } catch (signErr) {
            console.warn('[signTypedData] walletClient error, attempting direct RPC fallback:', signErr);
            if (provider && typeof provider.request === 'function') {
              try {
                const payload = JSON.stringify(
                  {
                    types: args.types,
                    domain: args.domain,
                    primaryType: args.primaryType,
                    message: args.message,
                  },
                  (key, value) => (typeof value === 'bigint' ? value.toString() : value)
                );
                const directSig = await provider.request({
                  method: 'eth_signTypedData_v4',
                  params: [activeAccount, payload],
                });
                if (directSig) return directSig;
              } catch (directErr) {
                console.error('[signTypedData] Direct fallback failed:', directErr);
                if (
                  directErr?.message?.includes('not been authorized') ||
                  directErr?.code === 4100 ||
                  directErr?.cause?.code === 4100
                ) {
                  throw new Error(
                    `Wallet authorization required: Please open your wallet (MetaMask / Rabby), approve the connection to this site for ${activeAccount.slice(0, 6)}...${activeAccount.slice(-4)}, and confirm the signature prompt.`
                  );
                }
                if (signErr?.message?.includes('onMessage') || directErr?.message?.includes('onMessage')) {
                  throw new Error('Wallet extension conflict. Please open your wallet (MetaMask / Rabby) and confirm the signature prompt.');
                }
                throw directErr;
              }
            }
            if (
              signErr?.message?.includes('not been authorized') ||
              signErr?.code === 4100 ||
              signErr?.cause?.code === 4100
            ) {
              throw new Error(
                `Wallet authorization required: Please open your wallet (MetaMask / Rabby), approve the connection to this site for ${activeAccount.slice(0, 6)}...${activeAccount.slice(-4)}, and confirm the signature prompt.`
              );
            }
            throw signErr;
          }
        },
      });

      if (!quote.isFirm) {
        setError(`Textile: ${quote.reason}`);
        setFirmQuote(null);
      } else {
        setFirmQuote(quote);
        setStatusMessage('Firm quote secured! Ready to convert & deliver.');
      }
    } catch (err) {
      console.error('Firm quote request failed:', err);
      setError(err.message || 'Failed to obtain firm quote from Textile FX.');
    } finally {
      setIsRequestingFirmQuote(false);
    }
  };

  // ── Execute Tag-to-Tag Send (Same-Token or 2-Step Textile Corridor) ──
  const handleExecuteSend = async () => {
    if (readOnlyNotice) {
      setError(readOnlyNotice);
      return;
    }
    if (!walletAddress) {
      if (onConnectWallet) onConnectWallet();
      return;
    }

    if (!resolvedRecipient) {
      setError('Please provide a valid recipient.');
      return;
    }

    if (isCrossToken && (!firmQuote || !firmQuote.isFirm)) {
      setError('A valid firm quote is required before authorizing cross-currency settlement.');
      return;
    }

    if (isCrossToken && quoteSecondsLeft !== null && quoteSecondsLeft <= 0) {
      setError('This quote has expired. Please refresh the quote.');
      return;
    }

    setIsExecuting(true);
    setError('');
    setStatusMessage(isCrossToken ? 'Step 1/2: Authorizing Textile FX conversion...' : 'Authorizing direct transfer...');

    try {
      const prepared = await prepareDirectSend({
        recipientTagOrAddress: resolvedRecipient.address,
        amount: String(amountIn).trim(),
        sourceToken,
        targetToken,
        senderAddress: walletAddress,
      });

      const receipt = await executeDirectSend({
        preparedSend: prepared,
        firmQuoteRecord: isCrossToken ? firmQuote : null,
        fromAddress: walletAddress,
        onStatusUpdate: ({ message }) => setStatusMessage(message),
      });

      setCompletedReceipt(receipt);
      setStatusMessage('Payment successfully delivered to recipient!');
      setFirmQuote(null);
      setAmountIn('');
      await fetchRatesAndBalances();
      if (onPaymentSuccess) onPaymentSuccess(receipt);
    } catch (err) {
      console.error('Execution failed:', err);
      setError(err.message || 'Transaction failed or was rejected.');
    } finally {
      setIsExecuting(false);
    }
  };

  // Calculated Delivery Amount
  const estimatedDisplay = useMemo(() => {
    if (!isCrossToken) return amountIn || '0.00';
    if (firmQuote) return firmQuote.formattedBuyAmount;
    if (indicativeData) return indicativeData.formattedBuyAmount;
    if (amountIn && Number(amountIn) > 0) {
      const isUsdtIn = sourceToken === 'USD₮' || sourceToken === 'USDT';
      const num = Number(amountIn) * (isUsdtIn ? rates.rateUsdtToCngn : rates.rateCngnToUsdt);
      return num.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: isUsdtIn ? 2 : 4,
      });
    }
    return '0.00';
  }, [isCrossToken, amountIn, firmQuote, indicativeData, sourceToken, rates]);

  // Minimum Received after Slippage
  const minimumReceived = useMemo(() => {
    const rawOut = parseFloat(String(estimatedDisplay).replace(/,/g, '')) || 0;
    if (rawOut <= 0) return '0.00';
    const slip = parseFloat(slippageTolerance) || 0.5;
    const min = rawOut * (1 - slip / 100);
    return min.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }, [estimatedDisplay, slippageTolerance]);

  const isInsufficientBalance = useMemo(() => {
    const entered = parseFloat(amountIn) || 0;
    return entered > 0 && walletAddress && entered > activeSenderBalanceNum;
  }, [amountIn, walletAddress, activeSenderBalanceNum]);

  const copyText = (key, text) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  return (
    <div className="swap-widget-card" style={{ maxWidth: '412px' }}>
      {readOnlyNotice && (
        <div role="status" style={{ margin: '0 0 12px', padding: '10px 12px', borderRadius: '12px', background: 'rgba(124, 58, 237, 0.08)', color: '#6d28d9', fontSize: '12px', lineHeight: 1.5 }}>
          {readOnlyNotice} This preview uses Concordium Testnet labels and submits no transaction.
        </div>
      )}
      {/* ── Top Header: Send to ₦Tag ── */}
      <div className="swap-widget-header">
        <div className="swap-widget-title-wrap">
          <div
            style={{
              width: '26px',
              height: '26px',
              borderRadius: '7px',
              background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
              color: '#ffffff',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Send size={13} />
          </div>
          <span style={{ fontSize: '15px', fontWeight: 800, color: 'var(--privy-color-foreground, #111111)' }}>
            Send to ₦Tag
          </span>
        </div>

        <div className="swap-header-controls">
          <span className="swap-route-badge" style={{ fontSize: '10px', padding: '3px 7px' }}>
            <span className="swap-pulse-dot" />
            <span>{readOnlyNotice ? 'Concordium Testnet' : 'Celo'}</span>
          </span>
          {isCrossToken && (
            <button
              type="button"
              className={`swap-icon-btn ${showSettings ? 'active' : ''}`}
              onClick={() => setShowSettings(!showSettings)}
              title="Slippage settings"
            >
              <Sliders size={13} />
            </button>
          )}
          <button
            type="button"
            className="swap-icon-btn"
            onClick={() => { if (readOnlyNotice) setError(readOnlyNotice); else fetchRatesAndBalances(); }}
            disabled={Boolean(readOnlyNotice)}
            title="Refresh rates & balances"
          >
            <RefreshCw size={13} className={isLoadingRates ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {/* ── Slippage Drawer Popover (When Settings Open) ── */}
      {showSettings && isCrossToken && (
        <div className="swap-slippage-popover">
          <span style={{ fontWeight: 600, color: 'var(--privy-color-foreground-2, #6b7280)' }}>
            Slippage:
          </span>
          <div className="swap-slippage-pill-group">
            {['0.1', '0.5', '1.0'].map((val) => (
              <button
                key={val}
                type="button"
                onClick={() => setSlippageTolerance(val)}
                className={`swap-slippage-chip ${slippageTolerance === val ? 'active' : ''}`}
              >
                {val}% {val === '0.5' ? '(Auto)' : ''}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── SECTION 1: RECIPIENT ── */}
      <div className="swap-card-box">
        <div className="swap-card-top-row">
          <span className="swap-card-label">To</span>
          {resolvedRecipient && (
            <span style={{ fontSize: '10.5px', color: '#059669', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '3px' }}>
              <Check size={11} /> Resolved
            </span>
          )}
        </div>

        <div className="swap-recipient-input-wrap" style={{ marginTop: '2px' }}>
          <span className="swap-recipient-tag-prefix">₦</span>
          <input
            type="text"
            className="swap-recipient-input"
            placeholder={readOnlyNotice ? 'Enter a NairaTag' : 'SEGUN, BLOOM, or 0x...'}
            value={recipientInput.replace(/^[$₦]/, '')}
            onChange={(e) => setRecipientInput(e.target.value)}
            disabled={isExecuting}
            autoComplete="off"
            autoCorrect="off"
          />
          {isResolving && (
            <RefreshCw
              size={13}
              className="animate-spin"
              style={{ position: 'absolute', right: '10px' }}
              color="#10b981"
            />
          )}
        </div>

        {/* Suggestion Chips: only show when input is empty */}
        {!recipientInput && !readOnlyNotice && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginTop: '2px' }}>
            {['segun', 'bloom', 'alice'].map((tag) => (
              <button
                key={tag}
                type="button"
                className="swap-slippage-chip"
                style={{ padding: '2px 7px', fontSize: '10.5px', borderRadius: '9999px' }}
                onClick={() => setRecipientInput(`₦${tag}`)}
              >
                ₦{tag}
              </button>
            ))}
          </div>
        )}

        {/* Verified Recipient Address Preview */}
        {resolvedRecipient && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '4px 8px',
              borderRadius: '8px',
              background: 'rgba(16, 185, 129, 0.07)',
              marginTop: '3px',
              fontSize: '11px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <span style={{ fontWeight: 800, color: '#047857' }}>{resolvedRecipient.displayName}</span>
              <span style={{ color: 'var(--privy-color-foreground-3)', fontFamily: 'monospace', fontSize: '10.5px' }}>
                ({resolvedRecipient.address.slice(0, 6)}...{resolvedRecipient.address.slice(-4)})
              </span>
            </div>
            <button
              type="button"
              className="swap-icon-btn"
              style={{ width: '22px', height: '22px' }}
              onClick={() => copyText('recip_addr', resolvedRecipient.address)}
              title="Copy address"
            >
              {copiedKey === 'recip_addr' ? <Check size={11} color="#10b981" /> : <Copy size={11} />}
            </button>
          </div>
        )}

        {resolutionError && (
          <div style={{ fontSize: '11px', color: '#dc2626', display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px' }}>
            <AlertCircle size={11} />
            <span>{resolutionError}</span>
          </div>
        )}
      </div>

      {/* ── SECTION 2: YOU PAY ── */}
      <div className="swap-card-box">
        <div className="swap-card-top-row">
          <span className="swap-card-label">You Pay</span>
          <div className="swap-balance-row">
            <span>Bal: {activeSenderBalance}</span>
            {walletAddress && activeSenderBalanceNum > 0 && (
              <button
                type="button"
                className="swap-max-btn"
                onClick={() => setAmountIn(String(activeSenderBalanceNum))}
                title="Send max balance"
              >
                MAX
              </button>
            )}
          </div>
        </div>

        <div className="swap-card-main-row">
          <input
            type="number"
            step="any"
            placeholder="0.00"
            value={amountIn}
            onChange={(e) => setAmountIn(e.target.value)}
            disabled={isExecuting || isRequestingFirmQuote}
            className="swap-number-input"
            autoComplete="off"
            autoCorrect="off"
          />

          <button
            type="button"
            className="swap-token-pill"
            onClick={() => setTokenModalMode('source')}
            title="Change token"
            disabled={Boolean(readOnlyNotice)}
          >
            <div className="swap-token-badge-icon">
              <TokenIcon symbol={sourceToken} size={22} />
            </div>
            <div className="swap-token-info-stack">
              <span className="swap-token-symbol">{sourceToken}</span>
            </div>
            <ChevronDown size={13} className="swap-token-chevron" />
          </button>
        </div>

        <div className="swap-card-bottom-row">
          <span>{readOnlyNotice ? 'CCD on Concordium Testnet' : `≈ $${parseFloat(amountIn || '0').toFixed(2)}`}</span>
          {isInsufficientBalance && (
            <span className="swap-card-warning">Exceeds balance</span>
          )}
        </div>
      </div>

      {/* ── Central Switcher Arrow ── */}
      <div className="swap-flip-divider-wrap">
        <button
          type="button"
          className="swap-flip-circle-btn"
          onClick={() => {
            const prevSource = sourceToken;
            setSourceToken(targetToken);
            setTargetToken(prevSource);
          }}
          title="Switch currencies"
        >
          <ArrowDown size={14} />
        </button>
      </div>

      {/* ── SECTION 3: RECIPIENT RECEIVES ── */}
      <div className="swap-card-box">
        <div className="swap-card-top-row">
          <span className="swap-card-label">{recipientReceivesLabel}</span>
          {firmQuote && quoteSecondsLeft !== null && (
            <div className={`swap-countdown-pill ${quoteSecondsLeft <= 10 ? 'urgent' : ''}`} style={{ fontSize: '10px', padding: '1px 6px' }}>
              <Clock size={9} />
              <span>{quoteSecondsLeft}s</span>
            </div>
          )}
        </div>

        <div className="swap-card-main-row">
          <div
            className={`swap-number-output ${
              !amountIn || Number(amountIn) <= 0 ? 'empty' : ''
            }`}
          >
            {estimatedDisplay}
          </div>

          <button
            type="button"
            className="swap-token-pill"
            onClick={() => setTokenModalMode('target')}
            title="Change delivered token"
            disabled={Boolean(readOnlyNotice)}
          >
            <div className="swap-token-badge-icon">
              <TokenIcon symbol={targetToken} size={22} />
            </div>
            <div className="swap-token-info-stack">
              <span className="swap-token-symbol">{targetToken}</span>
            </div>
            <ChevronDown size={13} className="swap-token-chevron" />
          </button>
        </div>

        <div className="swap-card-bottom-row">
          <span>{readOnlyNotice ? 'CCD' : targetToken === 'cNGN' ? `₦${estimatedDisplay}` : `≈ $${parseFloat(amountIn || '0').toFixed(2)}`}</span>
          {isCrossToken && (
            <span style={{ fontSize: '10.5px', color: '#059669', fontWeight: 600 }}>
              Textile FX Corridor
            </span>
          )}
        </div>
      </div>

      {/* ── Live Rate Bar & Collapsed Details ── */}
      {isCrossToken && (
        <div className="swap-rate-intelligence-strip">
          <div
            className="swap-rate-summary-bar"
            onClick={() => setShowDetails(!showDetails)}
            title="Toggle corridor details"
            style={{ cursor: 'pointer', padding: '5px 8px' }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px' }}>
              <span className="swap-pulse-dot" />
              <span style={{ fontWeight: 600, color: 'var(--privy-color-foreground-2)' }}>
                1 {sourceToken} ≈ {(firmQuote?.effectiveRate || rates.rateUsdtToCngn).toLocaleString('en-US', { maximumFractionDigits: 2 })} {targetToken}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <span style={{ fontSize: '10px', color: '#059669', fontWeight: 700 }}>Textile FX</span>
              <ChevronDown
                size={12}
                style={{
                  transform: showDetails ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 0.2s ease',
                  color: 'var(--privy-color-foreground-3, #9ca3af)',
                }}
              />
            </div>
          </div>

          {showDetails && (
            <div className="swap-breakdown-table" style={{ padding: '4px 8px 6px' }}>
              <div className="swap-breakdown-row">
                <span>Min Received</span>
                <span>{minimumReceived} {targetToken}</span>
              </div>
              <div className="swap-breakdown-row">
                <span>Slippage</span>
                <span>{slippageTolerance}% (Auto)</span>
              </div>
              <div className="swap-breakdown-row">
                <span>Network Fee</span>
                <span>&lt; 0.0001 CELO</span>
              </div>
              <div className="swap-breakdown-row">
                <span>Attribution</span>
                <span style={{ fontSize: '10px', color: '#059669', fontWeight: 700 }}>
                  celo_9f7deabd99a6
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Optional Memo / Note ── */}
      <div style={{ padding: '0 2px' }}>
        <button
          type="button"
          style={{
            background: 'none',
            border: 'none',
            color: '#059669',
            fontSize: '11px',
            fontWeight: 600,
            cursor: 'pointer',
            padding: 0,
          }}
          onClick={() => setShowMemoField(!showMemoField)}
        >
          {showMemoField ? '− Remove memo' : '+ Add memo'}
        </button>
        {showMemoField && (
          <input
            type="text"
            className="swap-recipient-input"
            style={{ marginTop: '4px', paddingLeft: '8px', fontSize: '12px' }}
            placeholder="e.g. Design milestone / Lunch"
            value={memoInput}
            onChange={(e) => setMemoInput(e.target.value)}
          />
        )}
      </div>

      {/* ── Primary Action Button ── */}
      {readOnlyNotice ? (
        <button type="button" className="swap-primary-action-btn" disabled>
          <span>Concordium tag payment setup next</span>
        </button>
      ) : !walletAddress ? (
        <button type="button" className="swap-primary-action-btn" onClick={onConnectWallet}>
          <span>Connect Wallet</span>
        </button>
      ) : !recipientInput.trim() ? (
        <button type="button" className="swap-primary-action-btn" disabled>
          <span>Enter Recipient</span>
        </button>
      ) : isResolving ? (
        <button type="button" className="swap-primary-action-btn" disabled>
          <RefreshCw size={14} className="animate-spin" />
          <span>Resolving ₦Tag...</span>
        </button>
      ) : !resolvedRecipient ? (
        <button type="button" className="swap-primary-action-btn" disabled>
          <span>Invalid Recipient Tag</span>
        </button>
      ) : !amountIn || Number(amountIn) <= 0 ? (
        <button type="button" className="swap-primary-action-btn" disabled>
          <span>Enter Amount</span>
        </button>
      ) : isInsufficientBalance ? (
        <button type="button" className="swap-primary-action-btn" disabled>
          <span>Insufficient {sourceToken} Balance</span>
        </button>
      ) : isCrossToken && !firmQuote ? (
        <button
          type="button"
          className="swap-primary-action-btn"
          disabled={isRequestingFirmQuote}
          onClick={handleRequestFirmQuote}
        >
          {isRequestingFirmQuote ? (
            <>
              <RefreshCw size={15} className="animate-spin" />
              <span>Getting Textile Quote…</span>
            </>
          ) : (
            <>
              <ShieldCheck size={15} />
              <span>Review Textile Quote</span>
            </>
          )}
        </button>
      ) : (
        <button
          type="button"
          className="swap-primary-action-btn"
          disabled={isExecuting || (isCrossToken && quoteSecondsLeft !== null && quoteSecondsLeft <= 0)}
          onClick={handleExecuteSend}
        >
          {isExecuting ? (
            <>
              <RefreshCw size={15} className="animate-spin" />
              <span>{statusMessage || 'Settling on Celo…'}</span>
            </>
          ) : (
            <>
              <Send size={14} />
              <span>
                {isCrossToken
                  ? `Send ${firmQuote?.formattedBuyAmount || estimatedDisplay} ${targetToken} to ${resolvedRecipient.displayName}`
                  : `Send ${amountIn} ${sourceToken} to ${resolvedRecipient.displayName}`}
              </span>
            </>
          )}
        </button>
      )}

      {/* ── Error Banner ── */}
      {error && (
        <div
          style={{
            padding: '8px 12px',
            borderRadius: '10px',
            background: 'rgba(239, 68, 68, 0.08)',
            border: '1px solid rgba(239, 68, 68, 0.25)',
            color: '#dc2626',
            fontSize: '11.5px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            animation: 'modalSlideUp 0.18s ease',
          }}
        >
          <AlertCircle size={14} style={{ flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}

      {/* ── Verifiable Receipt Card ── */}
      {completedReceipt && (
        <div
          style={{
            padding: '12px',
            borderRadius: '14px',
            background: 'rgba(5, 150, 105, 0.08)',
            border: '1px solid rgba(5, 150, 105, 0.3)',
            fontSize: '12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '7px',
            animation: 'modalSlideUp 0.22s ease',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <CheckCircle2 size={16} color="#059669" />
              <span style={{ fontWeight: 800, color: '#059669', fontSize: '13px' }}>
                Payment Settled to Recipient!
              </span>
            </div>
            <button
              type="button"
              onClick={() => setCompletedReceipt(null)}
              style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#6b7280' }}
            >
              <X size={14} />
            </button>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', color: '#374151', fontSize: '11.5px' }}>
            <span>Delivered:</span>
            <span style={{ fontWeight: 700, color: '#111827' }}>
              {completedReceipt.amountDelivered || completedReceipt.amountSent}{' '}
              {completedReceipt.tokenDelivered || completedReceipt.tokenSent} to{' '}
              {completedReceipt.recipientTag || resolvedRecipient?.displayName}
            </span>
          </div>

          {completedReceipt.swapTxHash && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px' }}>
              <span style={{ color: '#6b7280' }}>1. Textile Conversion:</span>
              <a
                href={completedReceipt.swapExplorerUrl || `https://celoscan.io/tx/${completedReceipt.swapTxHash}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#059669', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: 700 }}
              >
                <span>CeloScan</span>
                <ExternalLink size={10} />
              </a>
            </div>
          )}

          {(completedReceipt.transferTxHash || completedReceipt.payoutTxHash) && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px' }}>
              <span style={{ color: '#6b7280' }}>2. Recipient Payout:</span>
              <a
                href={completedReceipt.transferExplorerUrl || `https://celoscan.io/tx/${completedReceipt.transferTxHash || completedReceipt.payoutTxHash}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#059669', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '3px', fontWeight: 700 }}
              >
                <span>CeloScan</span>
                <ExternalLink size={10} />
              </a>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: '4px', borderTop: '1px dashed rgba(5, 150, 105, 0.2)', fontSize: '10px', color: '#6b7280' }}>
            <span>Attribution Tag:</span>
            <span style={{ fontWeight: 700, color: '#059669' }}>celo_9f7deabd99a6 (ERC-8021)</span>
          </div>
        </div>
      )}

      {/* ── Token Selector Modal ── */}
      {tokenModalMode && (
        <div className="swap-modal-backdrop" onClick={() => setTokenModalMode(null)}>
          <div className="swap-token-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="swap-token-modal-header">
              <span className="swap-token-modal-title">
                {tokenModalMode === 'source' ? 'Select Source Token' : 'Select Delivered Token'}
              </span>
              <button
                type="button"
                className="swap-icon-btn"
                onClick={() => setTokenModalMode(null)}
              >
                <X size={15} />
              </button>
            </div>

            <div className="swap-token-list">
              {TOKEN_LIST.map((token) => (
                <button
                  key={token.symbol}
                  type="button"
                  className={`swap-token-item ${
                    (tokenModalMode === 'source' && sourceToken === token.symbol) ||
                    (tokenModalMode === 'target' && targetToken === token.symbol)
                      ? 'selected'
                      : ''
                  }`}
                  onClick={() => {
                    if (tokenModalMode === 'source') setSourceToken(token.symbol);
                    else setTargetToken(token.symbol);
                    setTokenModalMode(null);
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <TokenIcon symbol={token.symbol} size={24} />
                    <div style={{ textAlign: 'left', lineHeight: 1.1 }}>
                      <div style={{ fontWeight: 700, fontSize: '13px', color: 'var(--privy-color-foreground, #111111)' }}>
                        {token.symbol}
                      </div>
                      <div style={{ fontSize: '10px', color: 'var(--privy-color-foreground-3, #9ca3af)' }}>
                        {token.name}
                      </div>
                    </div>
                  </div>
                  {((tokenModalMode === 'source' && sourceToken === token.symbol) ||
                    (tokenModalMode === 'target' && targetToken === token.symbol)) && (
                    <Check size={14} color="#10b981" />
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
