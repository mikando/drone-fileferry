import { createHash } from 'node:crypto';
import { open, realpath, stat, unlink } from 'node:fs/promises';
import { basename, isAbsolute, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export class Failure extends Error {}
const gateway = 'https://gateway.ephemeral-files.appcache.net/v1/files/';

async function request(url, key, action, data) {
  // Reservations, part writes and finalization must never be replayed.
  const readOnly = action === 'Hash';
  for (let attempt = 0; ; attempt++) {
    const retry = readOnly && attempt < 2;
    let response;
    try {
      response = await fetch(url, {
        method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(120000),
        headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
    } catch {
      if (!retry) throw new Failure(action + ' failed. Check network access and Shared files before retrying.');
      await sleep(500 * 2 ** attempt);
      continue;
    }
    if (retry && [429, 502, 503, 504].includes(response.status)) {
      const delay = Number(response.headers.get('retry-after') || 0) * 1000;
      if (Number.isFinite(delay) && delay <= 30000) {
        await response.body?.cancel();
        await sleep(Math.max(delay, 500 * 2 ** attempt));
        continue;
      }
    }
    if ([401, 403].includes(response.status)) throw new Failure(action + ' denied. Check token access and expiry.');
    if (response.status === 402) throw new Failure('Insufficient FileFerry credits. Check Usage.');
    if (!response.ok) throw new Failure(action + ' failed (HTTP ' + response.status + ').');
    const result = await response.json().catch(() => null);
    if (result?.success !== true) throw new Failure('FileFerry did not confirm ' + action + '.');
    return result;
  }
}

function settings(env, token) {
  const days = env.PLUGIN_KEEP_FOR_DAYS ?? '1';
  const daysToExpire = Number(days);
  const direct = (env.PLUGIN_DIRECT_DOWNLOAD ?? 'false').toLowerCase();
  if (!/^\d+$/.test(days) || daysToExpire < 1 || daysToExpire > 365)
    throw new Failure('Retention must be an integer from 1 to 365.');
  if (!['true', 'false'].includes(direct)) throw new Failure('Set Direct download to true or false.');
  const password = env.PLUGIN_PASSWORD;
  if (password !== undefined && (!password.trim() || password.trim() === token))
    throw new Failure('Set the download password to a separate non-empty secret or omit it.');
  const logoUri = env.PLUGIN_LOGO_URL?.trim() || undefined;
  if (logoUri) {
    const url = URL.parse(logoUri);
    if (!url || !/^https:\/\//i.test(logoUri) || /[\x00-\x20\\]/.test(logoUri) || url.username || url.password)
      throw new Failure('Use a public HTTPS logo URL without embedded credentials.');
  }
  return { daysToExpire, password, logoUri, whiteLabelId: direct === 'true' ? undefined : 'FileFerry' };
}

async function upload(env, root, token, options) {
  const invalid = 'Select one non-empty regular file inside the project directory.';
  if (!env.PLUGIN_FILE || isAbsolute(env.PLUGIN_FILE)) throw new Failure(invalid);
  const path = await realpath(resolve(root, env.PLUGIN_FILE)).catch(() => null);
  if (!path || !path.startsWith(root + sep) || !(await stat(path)).isFile()) throw new Failure(invalid);
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    const length = before.size;
    if (!before.isFile() || !Number.isSafeInteger(length) || length < 1) throw new Failure(invalid);
    const ticket = await request(gateway + 'reserve', token, 'Reservation', {
      fileName: basename(env.PLUGIN_FILE), length, ...options
    });
    const { satelliteToken: key, objectId, satelliteUriToUploadParts: part } = ticket;
    const base = typeof part === 'string' &&
      /^(https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ephemeral-files\.appcache\.net\/v1\/files\/)part$/.exec(part)?.[1];
    if (!base || key === token || ticket.satelliteUriToCalculateHash !== base + 'hash' ||
        ticket.satelliteUriToFinishUpload !== base + 'finish' ||
        ![key, objectId].every(v => typeof v === 'string' && /^[A-Za-z0-9_.-]+$/.test(v)))
      throw new Failure('Invalid FileFerry upload ticket or destination.');

    const digest = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(length, 4 * 1024 * 1024));
    const changed = 'The file changed during upload. Finish building it before sharing.';
    for (let offset = 0; offset < length;) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, length - offset), offset);
      if (!bytesRead) throw new Failure(changed);
      const chunk = buffer.subarray(0, bytesRead);
      digest.update(chunk);
      await request(base + 'part', key, 'Part upload', { objectId, offset, data: chunk.toString('base64') });
      offset += bytesRead;
    }
    const after = await file.stat();
    if (after.size !== length || after.mtimeMs !== before.mtimeMs) throw new Failure(changed);
    const { hash } = await request(base + 'hash', key, 'Hash', { objectId });
    if (typeof hash !== 'string' || hash.toLowerCase() !== digest.digest('hex'))
      throw new Failure('SHA-256 mismatch. Upload was not finalized.');
    const { downloadUri } = await request(base + 'finish', key, 'Publication', { objectId });
    if (downloadUri !== base + 'download?id=' + objectId)
      throw new Failure('Unexpected download URL. Check Shared files before retrying.');
    return downloadUri;
  } finally {
    await file.close();
  }
}

export async function run(env, workspace = process.cwd()) {
  const token = (env.PLUGIN_TOKEN || '').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(token)) throw new Failure('Set token from a FileFerry upload secret.');
  const options = settings(env, token);
  const root = await realpath(workspace);
  const output = env.PLUGIN_OUTPUT_FILE;
  if (output === undefined) {
    await upload(env, root, token, options);
    return;
  }
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,119}$/.test(output))
    throw new Failure('Use a simple output file name in the working directory.');
  const target = resolve(root, output);
  // Check write access before using credits. Never follow a pre-existing link.
  const report = await open(target, 'wx', 0o600).catch(() => {
    throw new Failure('Choose an unused, writable output file in the working directory.');
  });
  let complete = false;
  try {
    const url = await upload(env, root, token, options);
    await report.writeFile(url + '\n');
    complete = true;
  } finally {
    await report.close();
    if (!complete) await unlink(target);
  }
}
