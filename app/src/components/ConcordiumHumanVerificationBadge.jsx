import React from 'react';

const statusCopy = {
  verified: {
    label: 'Verified by Concordium',
    background: '#ecfdf3',
    border: '#bbf7d0',
    color: '#15803d',
  },
  unverified: {
    label: 'Concordium ID · Not verified',
    background: '#f1f5f9',
    border: '#cbd5e1',
    color: '#475569',
  },
  checking: {
    label: 'Concordium ID · Checking',
    background: '#eff6ff',
    border: '#bfdbfe',
    color: '#1d4ed8',
  },
  unavailable: {
    label: 'Concordium ID · Status unavailable',
    background: '#fff7ed',
    border: '#fed7aa',
    color: '#9a3412',
  },
};

const concordiumBadgeUrl = 'https://agent-registry.concordium.com/Badge_Light_Square_Logomark.svg';

export default function ConcordiumHumanVerificationBadge({ status = 'checking', compact = false }) {
  const state = statusCopy[status] ? status : 'unavailable';
  const copy = statusCopy[state];
  const verified = state === 'verified';
  const badgeSize = compact ? 16 : 20;

  return (
    <span
      className={'concordium-human-verification-badge concordium-human-verification-badge--' + state}
      title="This status reflects a Concordium account identity age proof bound to the active Agent Registry badge."
      aria-label={copy.label}
      data-status={state}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 0,
        padding: compact ? '3px 7px' : '5px 9px',
        border: '1px solid ' + copy.border,
        borderRadius: 999,
        background: copy.background,
        color: copy.color,
        fontSize: compact ? 10 : 11,
        fontWeight: 700,
        lineHeight: 1.2,
        whiteSpace: 'nowrap',
      }}
    >
      <img
        src={concordiumBadgeUrl}
        alt=""
        aria-hidden="true"
        draggable="false"
        style={{
          display: 'block',
          width: badgeSize,
          height: badgeSize,
          flexShrink: 0,
          objectFit: 'contain',
          filter: verified ? 'none' : 'blur(1.5px) grayscale(0.45)',
          opacity: verified ? 1 : 0.55,
          transition: 'filter 180ms ease, opacity 180ms ease',
        }}
      />
    </span>
  );
}
