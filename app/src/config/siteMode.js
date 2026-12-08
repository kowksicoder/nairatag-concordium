// This is an independent Concordium deployment. Keep it in Concordium mode on
// preview URLs too; behavior must never depend on the current hostname.
export const IS_CONCORDIUM_SITE = true;

export const CONCORDIUM_SITE = Object.freeze({
  networkName: 'Concordium Testnet',
  explorerUrl: 'https://testnet.ccdscan.io',
  registryUrl: 'https://testnet.ccdscan.io',
  cardPath: (tag) => {
    const cleanTag = String(tag || '').replace(/^[₦$@#]/, '').toLowerCase();
    return cleanTag === 'nairatag' ? '/agents/1470.json' : `/agents/${encodeURIComponent(cleanTag)}.json`;
  },
});

export const activeSiteNetworkLabel = CONCORDIUM_SITE.networkName;
