// Automatic updates: deploy from GitHub, and the NAS picks it up within a few minutes.
//
// Every couple of minutes, ask GitHub's container registry whether the published
// ":latest" image differs from the one this server is running (its ":<commit>" tag).
// If so, and no service or rehearsal is on, ask the Watchtower sidecar to install it.
// Watchtower pulls the new image and restarts this container; screens reload by themselves.
import * as store from './store.js';
import * as sync from './sync.js';

const IMAGE = process.env.APP_IMAGE || 'ghcr.io/gpproduction/greenroomdashboard';
const COMMIT = process.env.APP_COMMIT || '';
const CHECK_MS = 2 * 60_000;
const ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

const status = { enabled: false, lastCheck: null, available: false, waiting: null, lastInstall: null, error: null };
export const getStatus = () => ({ ...status, commit: COMMIT.slice(0, 7) || null });

/** Registry host + repository path from "ghcr.io/owner/name". */
function parseImage(image) {
  const [host, ...rest] = image.split('/');
  return { host, repo: rest.join('/') };
}

/** Digest of a tag, or null if the tag doesn't exist. `registry` lets tests point elsewhere. */
export async function tagDigest(tag, { image = IMAGE, registry } = {}) {
  const { host, repo } = parseImage(image);
  const base = registry || `https://${host}`;
  const tokenRes = await fetch(`${base}/token?scope=repository:${repo}:pull&service=${host}`, { signal: AbortSignal.timeout(15_000) });
  if (!tokenRes.ok) throw new Error(`registry token: ${tokenRes.status}`);
  const { token } = await tokenRes.json();
  const res = await fetch(`${base}/v2/${repo}/manifests/${tag}`, {
    method: 'HEAD',
    headers: { Authorization: `Bearer ${token}`, Accept: ACCEPT },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`registry ${tag}: ${res.status}`);
  return res.headers.get('docker-content-digest');
}

/**
 * Is a service or rehearsal on (or about to be)? Updates wait until 30 minutes before
 * any plan time has passed and 15 minutes after it ends.
 */
export function busyWith(times, now = Date.now()) {
  for (const t of times || []) {
    if (t.type !== 'service' && t.type !== 'rehearsal') continue;
    const start = Date.parse(t.startsAt);
    const end = Date.parse(t.endsAt || t.startsAt) || start;
    if (now >= start - 30 * 60_000 && now <= end + 15 * 60_000) return t;
  }
  return null;
}

async function trigger() {
  const url = process.env.UPDATER_URL;
  // Watchtower may replace this container while answering, so don't wait on the reply.
  fetch(`${url.replace(/\/$/, '')}/v1/update`, {
    headers: { Authorization: `Bearer ${process.env.UPDATER_TOKEN || ''}` },
    signal: AbortSignal.timeout(10 * 60_000),
  }).then((r) => console.log(`[autoupdate] updater answered ${r.status}`)).catch((err) => console.log(`[autoupdate] ${err.message}`));
}

export async function check({ now = Date.now(), registry } = {}) {
  status.lastCheck = now;
  const latest = await tagDigest('latest', { registry });
  const mine = await tagDigest(COMMIT, { registry });
  status.error = null;
  // Our own build isn't in the registry (local build): only update if latest exists and differs.
  status.available = Boolean(latest && latest !== mine);
  if (!status.available) { status.waiting = null; return status; }
  const busy = busyWith(sync.getActive()?.plan?.times, now);
  if (busy) {
    status.waiting = `${busy.type === 'service' ? 'a service' : 'a rehearsal'} is on`;
    return status;
  }
  // Don't ask twice in a row while Watchtower is busy swapping containers.
  if (status.lastInstall && now - status.lastInstall < 10 * 60_000) return status;
  status.waiting = null;
  status.lastInstall = now;
  console.log(`[autoupdate] new version published (${latest.slice(7, 19)}) — installing`);
  await trigger();
  return status;
}

export function start() {
  status.enabled = Boolean(process.env.UPDATER_URL && COMMIT);
  if (!status.enabled) return;
  const loop = async () => {
    if (store.get().settings.updates?.auto !== false) {
      try { await check(); } catch (err) { status.error = err.message; }
    }
    setTimeout(loop, CHECK_MS);
  };
  setTimeout(loop, 30_000); // first check shortly after starting
}
