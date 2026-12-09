import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, ArrowUp, BadgeCheck, Bot, History, LoaderCircle, Tag, Wallet, X } from 'lucide-react';
import ConcordiumTagToTagSendCard from './ConcordiumTagToTagSendCard.jsx';
import { sendConcordiumChatTurn } from '../services/concordiumChat.js';

const QUICK_PROMPTS = [
  { label: 'Check my Concordium balance', icon: Wallet, color: '#2563eb' },
  { label: 'Is my tag verified?', icon: BadgeCheck, color: '#0f9f6e' },
  { label: 'Help me claim a tag', icon: Tag, color: '#d97706' },
  { label: 'Prepare a tag-to-tag swap', icon: ArrowLeftRight, color: '#7c3aed' },
];
const CHAT_STORAGE_KEY = 'nairatag-concordium-chat-v1';

function isTag(value) {
  return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9:_-]{0,198}[a-z0-9_])?$/.test(value);
}

function isAmount(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d*)(?:\.\d{1,12})?$/.test(value);
}

function sanitizeReceipt(receipt) {
  const hash = String(receipt?.transactionHash || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  return {
    transactionHash: hash,
    explorerUrl: `https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=${encodeURIComponent(hash)}`,
    tag: typeof receipt.tag === 'string' ? receipt.tag.slice(0, 40) : '',
    amount: typeof receipt.amount === 'string' ? receipt.amount.slice(0, 50) : '',
    asset: typeof receipt.asset === 'string' ? receipt.asset.slice(0, 24) : '',
    status: typeof receipt.status === 'string' ? receipt.status.slice(0, 24) : 'submitted',
    sponsored: receipt.sponsored === true,
  };
}

function sanitizeWidget(widget) {
  if (!widget || typeof widget !== 'object') return null;
  if (widget.type === 'balance') {
    if (!isAmount(widget.ccd) || (widget.ntag !== null && !isAmount(widget.ntag))) return null;
    return { type: 'balance', ccd: widget.ccd, ntag: widget.ntag };
  }
  if (widget.type === 'verification' && isTag(widget.tag)) {
    return {
      type: 'verification',
      tag: widget.tag,
      registered: widget.registered === true,
      verified: widget.verified === true,
      error: typeof widget.error === 'string' ? widget.error.slice(0, 300) : '',
    };
  }
  if (widget.type === 'claim' && isTag(widget.tag) && ['human', 'agent'].includes(widget.identityType)) {
    return { type: 'claim', tag: widget.tag, identityType: widget.identityType };
  }
  if (widget.type === 'swap' && isTag(widget.senderTag) && isTag(widget.recipientTag)
    && isAmount(widget.amount) && ['CCD', 'NTAG'].includes(widget.asset)) {
    return {
      type: 'swap',
      senderTag: widget.senderTag,
      recipientTag: widget.recipientTag,
      amount: widget.amount,
      asset: widget.asset,
    };
  }
  if (widget.type === 'tasks') return { type: 'tasks' };
  if (widget.type === 'receipts' && Array.isArray(widget.receipts)) {
    return { type: 'receipts', receipts: widget.receipts.map(sanitizeReceipt).filter(Boolean).slice(0, 5) };
  }
  return null;
}

function loadSavedChat() {
  try {
    const raw = window.localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return { messages: [], recentReceipts: [], error: '' };
    const saved = JSON.parse(raw);
    if (saved?.version !== 1 || !Array.isArray(saved.messages) || !Array.isArray(saved.recentReceipts)) {
      return { messages: [], recentReceipts: [], error: '' };
    }
    const messages = saved.messages.flatMap((message) => {
      if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') return [];
      return [{
        id: typeof message.id === 'string' ? message.id.slice(0, 80) : `${Date.now()}-saved`,
        role: message.role,
        content: message.content.slice(0, 2000),
        error: message.error === true,
        widgets: Array.isArray(message.widgets) ? message.widgets.map(sanitizeWidget).filter(Boolean).slice(0, 4) : [],
        toolEvents: Array.isArray(message.toolEvents)
          ? message.toolEvents.filter((event) => event && typeof event.name === 'string'
            && ['completed', 'failed'].includes(event.status))
            .slice(0, 8)
            .map((event) => ({ name: event.name.slice(0, 80), status: event.status }))
          : [],
      }];
    });
    const recentReceipts = saved.recentReceipts.map(sanitizeReceipt).filter(Boolean).slice(0, 5);
    return { messages, recentReceipts, error: '' };
  } catch {
    return { messages: [], recentReceipts: [], error: 'Could not load saved chat history on this device.' };
  }
}

function ChatWidget({ widget, onOpenClaim, onOpenTasks, onReceipt }) {
  if (widget.type === 'balance') {
    return (
      <section style={widgetStyle}>
        <div style={widgetEyebrow}>CONCORDIUM TESTNET · LIVE READ</div>
        <strong style={widgetTitle}>Wallet balance</strong>
        <div style={widgetRow}><span>CCD</span><strong>{widget.ccd}</strong></div>
        {widget.ntag !== null && <div style={widgetRow}><span>NTAG</span><strong>{widget.ntag}</strong></div>}
        {!widget.ntag && <div style={widgetNote}>NTAG balance is not configured for this server.</div>}
      </section>
    );
  }

  if (widget.type === 'verification') {
    return (
      <section style={widgetStyle}>
        <div style={widgetEyebrow}>CONCORDIUM ID + AGENT REGISTRY</div>
        <strong style={widgetTitle}>₦{String(widget.tag || '').toUpperCase()}</strong>
        <div style={widgetRow}><span>Registry badge</span><strong>{widget.registered ? 'Active' : 'Not registered'}</strong></div>
        <div style={widgetRow}><span>Human ID proof</span><strong>{widget.verified ? 'Verified' : 'Required'}</strong></div>
        {widget.error && <div style={widgetNote}>{widget.error}</div>}
      </section>
    );
  }

  if (widget.type === 'claim') {
    return (
      <section style={widgetStyle}>
        <div style={widgetEyebrow}>CLAIM REVIEW · CONCORDIUM TESTNET</div>
        <strong style={widgetTitle}>Claim ₦{String(widget.tag || '').toUpperCase()}</strong>
        <p style={widgetNote}>Claim as {widget.identityType}. This only opens the claim review flow. The tag must be available, then you review and sign the sponsored transaction in Concordium Wallet.</p>
        <button type="button" onClick={() => onOpenClaim(widget.tag, widget.identityType)} style={primaryButtonStyle}>
          Continue to claim review
        </button>
      </section>
    );
  }

  if (widget.type === 'swap') {
    return (
      <section style={{ ...widgetStyle, padding: 12 }}>
        <div style={{ ...widgetEyebrow, padding: '4px 5px 12px' }}>SWAP REVIEW · A2A · CONCORDIUM TESTNET</div>
        <ConcordiumTagToTagSendCard
          initialSenderTag={widget.senderTag}
          initialRecipient={widget.recipientTag}
          initialAmount={widget.amount}
          initialAsset={widget.asset}
          onReceipt={onReceipt}
        />
      </section>
    );
  }

  if (widget.type === 'tasks') {
    return (
      <section style={widgetStyle}>
        <div style={widgetEyebrow}>CONCORDIUM TESTNET</div>
        <strong style={widgetTitle}>Task center</strong>
        <p style={widgetNote}>Review tasks and their requirements. A task action needs your explicit Concordium Wallet signature.</p>
        <button type="button" onClick={onOpenTasks} style={primaryButtonStyle}>Open task center</button>
      </section>
    );
  }

  if (widget.type === 'receipts') {
    return (
      <section style={widgetStyle}>
        <div style={widgetEyebrow}>CONCORDIUM TESTNET</div>
        <strong style={widgetTitle}>Recent transactions</strong>
        {!widget.receipts?.length && <p style={widgetNote}>No saved transactions yet.</p>}
        {widget.receipts?.map((receipt) => (
          <div key={receipt.transactionHash} style={{ ...widgetRow, alignItems: 'flex-start', flexDirection: 'column', gap: 5 }}>
            <span>{receipt.amount && receipt.asset ? `${receipt.amount} ${receipt.asset}` : receipt.tag || 'Concordium transaction'} · {receipt.status}</span>
            {receipt.sponsored && <strong style={{ color: '#0f766e', fontSize: 12 }}>Sponsored by NairaTag</strong>}
            <a href={`https://testnet.ccdscan.io/transactions?dcount=1&dentity=transaction&dhash=${encodeURIComponent(receipt.transactionHash)}`} target="_blank" rel="noopener noreferrer" style={receiptLinkStyle}>
              View submitted transaction
            </a>
          </div>
        ))}
        <div style={widgetNote}>Submitted does not mean finalized; check the Testnet explorer for the current chain status.</div>
      </section>
    );
  }

  return null;
}

export default function ConcordiumAgenticChat({
  active = true,
  account,
  tag,
  recentReceipts: incomingReceipts = [],
  onOpenClaim,
  onOpenTasks,
  onReceipt,
}) {
  const [initialSavedChat] = useState(loadSavedChat);
  const [messages, setMessages] = useState(initialSavedChat.messages);
  const [recentReceipts, setRecentReceipts] = useState(initialSavedChat.recentReceipts);
  const [persistenceError, setPersistenceError] = useState(initialSavedChat.error);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const messageListRef = useRef(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify({
        version: 1,
        messages,
        recentReceipts: recentReceipts.slice(0, 5),
      }));
      setPersistenceError('');
    } catch {
      setPersistenceError('Chat history could not be saved on this device.');
    }
  }, [messages, recentReceipts]);

  useEffect(() => {
    if (!incomingReceipts.length) return;
    setRecentReceipts((current) => {
      const merged = [...incomingReceipts, ...current]
        .filter((receipt, index, list) => list.findIndex((item) => item.transactionHash === receipt.transactionHash) === index)
        .slice(0, 5);
      return JSON.stringify(merged) === JSON.stringify(current) ? current : merged;
    });
  }, [incomingReceipts]);

  useEffect(() => {
    if (!active || historyOpen) return;
    const messageList = messageListRef.current;
    if (messageList) messageList.scrollTop = messageList.scrollHeight;
  }, [active, historyOpen, messages, sending]);

  useEffect(() => {
    if (!historyOpen) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setHistoryOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [historyOpen]);

  const sendMessage = async (value) => {
    const text = String(value || '').trim();
    if (!text || sending) return;
    const userMessage = { id: `${Date.now()}-user`, role: 'user', content: text };
    const history = [...messages, userMessage];
    setMessages(history);
    setDraft('');
    setSending(true);

    try {
      const result = await sendConcordiumChatTurn({
        messages: history.slice(-12).map(({ role, content }) => ({ role, content })),
        account,
        tag,
        recentReceipts,
      });
      setMessages((current) => [...current, {
        id: `${Date.now()}-assistant`,
        role: 'assistant',
        content: result.reply,
        widgets: result.widgets,
        toolEvents: result.toolEvents,
      }]);
    } catch (error) {
      setMessages((current) => [...current, {
        id: `${Date.now()}-error`,
        role: 'assistant',
        content: error?.message || 'Concordium Chat could not complete that request.',
        error: true,
      }]);
    } finally {
      setSending(false);
    }
  };

  const recordReceipt = (receipt) => {
    const safeReceipt = sanitizeReceipt({
      transactionHash: receipt?.transactionHash,
      tag: receipt?.tag,
      amount: receipt?.amount,
      asset: receipt?.asset,
      sponsored: receipt?.sponsored,
      status: 'submitted',
    });
    if (safeReceipt) {
      setRecentReceipts((current) => [
        safeReceipt,
        ...current.filter((item) => item.transactionHash !== safeReceipt.transactionHash),
      ].slice(0, 5));
    }
    onReceipt?.(receipt);
  };

  return (
    <section
      className="concordium-chat-container"
      aria-label="NairaTag Concordium chat"
      aria-hidden={!active}
      style={{ display: active ? undefined : 'none' }}
    >
      <div className="concordium-chat-panel">
        <div className="concordium-chat-toolbar">
          <button type="button" className="concordium-chat-history-button" onClick={() => setHistoryOpen(true)}>
            <History size={16} aria-hidden="true" />
            <span>History</span>
          </button>
        </div>
        <div ref={messageListRef} aria-live="polite" className="concordium-chat-messages">
          {!messages.length ? (
            <div style={{ maxWidth: 560, margin: '26px auto', textAlign: 'center' }}>
              <span style={{ ...avatarStyle, margin: '0 auto 15px' }}><Bot size={23} /></span>
              <h2 style={{ margin: '0 0 8px', fontSize: 22 }}>
                Hi {tag
                  ? `₦${String(tag).replace(/^[₦$]/, '').toUpperCase()}`
                  : account
                    ? `${String(account).slice(0, 8)}…${String(account).slice(-6)}`
                    : 'there'}
              </h2>
              <p style={{ margin: '0 0 20px', color: '#64748b', fontSize: 13, lineHeight: 1.6 }}>
                Ask about your tag, balance, swaps, claims, or tasks.
              </p>
              <div style={{ display: 'flex', justifyContent: 'center', flexWrap: 'wrap', gap: 8 }}>
                {QUICK_PROMPTS.map(({ label, icon: Icon, color }) => (
                  <button key={label} type="button" onClick={() => sendMessage(label)} disabled={sending} style={promptButtonStyle}>
                    <Icon size={15} aria-hidden="true" style={{ color }} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : messages.map((message) => (
            <article key={message.id} style={{ display: 'flex', flexDirection: 'column', alignItems: message.role === 'user' ? 'flex-end' : 'stretch', marginBottom: 18 }}>
              <div style={{
                maxWidth: '90%',
                padding: '11px 14px',
                borderRadius: message.role === 'user' ? '15px 15px 4px 15px' : '15px 15px 15px 4px',
                background: message.role === 'user' ? '#e6f4f1' : message.error ? '#fff1f0' : '#f5f7fa',
                color: message.error ? '#a4261d' : '#17212b',
                fontSize: 14,
                lineHeight: 1.6,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}>{message.content}</div>
              {message.toolEvents?.length > 0 && (
                <div style={{ marginTop: 7, color: '#64748b', fontSize: 11 }}>
                  {message.toolEvents.map((event) => `${event.name}: ${event.status}`).join(' · ')}
                </div>
              )}
              {message.widgets?.map((widget, index) => (
                <div key={`${message.id}-widget-${index}`} style={{ width: '100%', marginTop: 10 }}>
                  <ChatWidget
                    widget={widget}
                    onOpenClaim={onOpenClaim}
                    onOpenTasks={onOpenTasks}
                    onReceipt={recordReceipt}
                  />
                </div>
              ))}
            </article>
          ))}
          {sending && (
            <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, color: '#64748b', fontSize: 13 }}>
              <span aria-label="Loading" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 2px' }}>
                <style>{`@keyframes concordiumDotBounce { 0%, 80%, 100% { transform: translateY(0); opacity: 0.4; } 40% { transform: translateY(-4px); opacity: 1; } }`}</style>
                {[0, 160, 320].map((delay) => (
                  <span
                    key={delay}
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: '9999px',
                      background: '#64748b',
                      display: 'inline-block',
                      animation: `concordiumDotBounce 1.2s infinite ease-in-out ${delay}ms`,
                    }}
                  />
                ))}
              </span>
            </div>
          )}
        </div>

        <div className="concordium-chat-composer">
          <form onSubmit={(event) => { event.preventDefault(); sendMessage(draft); }} style={{ display: 'flex', alignItems: 'flex-end', gap: 8 }}>
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value.slice(0, 2000))}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  sendMessage(draft);
                }
              }}
              rows={2}
              maxLength={2000}
              placeholder="Message your Concordium agent…"
              aria-label="Message your Concordium agent"
              style={inputStyle}
            />
            <button type="submit" disabled={sending || !draft.trim()} aria-label="Send message" style={{ ...sendButtonStyle, opacity: sending || !draft.trim() ? 0.55 : 1 }}>
              {sending ? <LoaderCircle size={18} className="animate-spin" /> : <ArrowUp size={19} />}
            </button>
          </form>
          {persistenceError && <div role="alert" style={{ margin: '8px 2px 0', color: '#b42318', fontSize: 11 }}>{persistenceError}</div>}
        </div>
      </div>
      {historyOpen && (
        <div className="concordium-chat-history-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setHistoryOpen(false);
        }}>
          <section className="concordium-chat-history-modal" role="dialog" aria-modal="true" aria-labelledby="concordium-chat-history-title">
            <header className="concordium-chat-history-header">
              <div>
                <h2 id="concordium-chat-history-title">Chat history</h2>
                <p>{messages.length} saved {messages.length === 1 ? 'message' : 'messages'}</p>
              </div>
              <button type="button" onClick={() => setHistoryOpen(false)} aria-label="Close chat history" className="concordium-chat-history-close">
                <X size={19} />
              </button>
            </header>
            <div className="concordium-chat-history-list">
              {!messages.length ? (
                <p className="concordium-chat-history-empty">No saved messages yet.</p>
              ) : messages.map((message) => (
                <article key={message.id} className={`concordium-chat-history-entry ${message.role === 'user' ? 'is-user' : 'is-assistant'}`}>
                  <div className="concordium-chat-history-role">{message.role === 'user' ? 'You' : 'Assistant'}</div>
                  <p>{message.content}</p>
                </article>
              ))}
            </div>
          </section>
        </div>
      )}
    </section>
  );
}

const avatarStyle = {
  display: 'grid',
  placeItems: 'center',
  width: 42,
  height: 42,
  flexShrink: 0,
  borderRadius: 14,
  background: 'rgba(15, 118, 110, .1)',
  color: '#0f766e',
};
const widgetStyle = {
  width: '100%',
  maxWidth: 600,
  marginTop: 2,
  padding: 15,
  border: '1px solid rgba(15, 118, 110, .19)',
  borderRadius: 15,
  background: 'var(--surface-1, #fff)',
};
const widgetEyebrow = { color: '#0f766e', fontSize: 9, fontWeight: 800, letterSpacing: '.08em' };
const widgetTitle = { display: 'block', margin: '6px 0 10px', fontSize: 15 };
const widgetRow = { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderTop: '1px solid rgba(15, 23, 42, .08)', fontSize: 12 };
const widgetNote = { margin: '7px 0 0', color: '#64748b', fontSize: 11, lineHeight: 1.55, overflowWrap: 'anywhere' };
const primaryButtonStyle = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minHeight: 40, marginTop: 12, padding: '0 14px', border: 0, borderRadius: 10, background: '#0f766e', color: '#fff', fontSize: 12, fontWeight: 750, cursor: 'pointer' };
const receiptLinkStyle = { color: '#0f766e', fontSize: 11, fontWeight: 750, textDecoration: 'underline' };
const promptButtonStyle = { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 38, padding: '8px 13px', border: '1px solid rgba(15, 23, 42, .13)', borderRadius: 999, background: '#fff', color: '#334155', fontSize: 11, cursor: 'pointer' };
const inputStyle = { width: '100%', minHeight: 46, maxHeight: 160, resize: 'vertical', padding: '11px 12px', border: '1px solid rgba(15, 23, 42, .15)', borderRadius: 12, background: 'var(--surface-1, #fff)', color: 'inherit', font: 'inherit', fontSize: 13, lineHeight: 1.45, outlineColor: '#0f766e' };
const sendButtonStyle = { display: 'grid', placeItems: 'center', width: 42, height: 42, flexShrink: 0, border: 0, borderRadius: 12, background: '#0f766e', color: '#fff', cursor: 'pointer' };
