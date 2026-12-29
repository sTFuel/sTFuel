/**
 * Servers are stored as "host" or "host:port", reached over http, or as a full
 * https:// URL for a manager behind TLS.
 */
export function parseServerAddress(value: unknown): string {
  const input = typeof value === 'string' ? value.trim() : '';
  let url: URL;
  try {
    url = new URL(input.includes('://') ? input : `http://${input}`);
  } catch {
    throw new Error('Server address must be a host, host:port or https:// URL');
  }
  const { protocol, host, pathname, search, hash, username, password } = url;
  if (!['http:', 'https:'].includes(protocol) || pathname !== '/' || search || hash || username || password) {
    throw new Error('Server address must be a host, host:port or https:// URL');
  }
  return protocol === 'https:' ? `https://${host}` : host;
}

export function serverBaseUrl(address: string): string {
  return address.includes('://') ? address : `http://${address}`;
}
