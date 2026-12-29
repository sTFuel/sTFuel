import { ethers } from 'ethers';

/** Length of an Elite Edge Node summary, as enforced by NodeManager.registerNode */
export const EEN_SUMMARY_BYTES = 261;

export class ExternalNodeError extends Error {
  constructor(message: string, public readonly statusCode: number = 400) {
    super(message);
  }
}

/** Validates a summary the way the contract does and returns it with the address it belongs to */
export const parseSummary = (raw: string): { summary: string; address: string } => {
  const compact = raw.trim();
  const summary = (/^0x/i.test(compact) ? `0x${compact.slice(2)}` : `0x${compact}`).toLowerCase();

  if (!/^0x[0-9a-f]*$/.test(summary)) {
    throw new ExternalNodeError('Summary must be a hex string');
  }
  if (summary.length !== 2 + EEN_SUMMARY_BYTES * 2) {
    throw new ExternalNodeError(
      `Summary must be ${EEN_SUMMARY_BYTES} bytes (${EEN_SUMMARY_BYTES * 2} hex characters), got ${summary.length - 2} hex characters`
    );
  }
  return { summary, address: summary.slice(0, 42) };
};

export const parseAddress = (raw: string): string => {
  const address = raw.trim();
  if (!address.startsWith('0x') || !ethers.isAddress(address)) {
    throw new ExternalNodeError('Invalid node address');
  }
  return address.toLowerCase();
};

/** Normalises the RPC URL of an edge node. "http://host:17888" becomes "http://host:17888/rpc" */
export const parseRpcUrl = (raw: string): string => {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ExternalNodeError('Invalid RPC URL, expected for example http://203.0.113.10:17888');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ExternalNodeError('RPC URL must start with http:// or https://');
  }
  if (url.username || url.password) {
    throw new ExternalNodeError('RPC URL must not contain credentials');
  }
  if (url.pathname === '/') {
    url.pathname = '/rpc';
  }
  url.hash = '';
  return url.toString();
};
