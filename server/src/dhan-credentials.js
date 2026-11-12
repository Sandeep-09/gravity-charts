import fs from 'node:fs';
import { CONFIG } from './config.js';
// Only return credentials to server-side transports. Never serialize these values.
export function credentials() {
  const out = {};
  for (let line of fs.readFileSync(CONFIG.dhanCredentials, 'utf8').split(/\r?\n/)) {
    line = line.trim().replace(/^export\s+/, '');
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
  if (!out.DHAN_CLIENT_ID || !out.DHAN_ACCESS_TOKEN) throw new Error('Dhan credentials unavailable');
  return { id: out.DHAN_CLIENT_ID, token: out.DHAN_ACCESS_TOKEN };
}
