import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { run as upload } from '../lib/upload.mjs';

const base = 'https://test.ephemeral-files.appcache.net/v1/files/';
const gateway = 'https://gateway.ephemeral-files.appcache.net/v1/files/reserve';
const link = base + 'download?id=demo';

async function setup(t, bytes = Buffer.from('sales,öğeler\r\n')) {
  const dir = await mkdtemp(join(tmpdir(), 'ff-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'report'));
  const root = join(dir, 'report');
  const file = join(root, 'test.csv');
  await writeFile(file, bytes);
  const env = { PLUGIN_TOKEN: 'mock-token', PLUGIN_FILE: 'test.csv', PLUGIN_OUTPUT_FILE: 'fileferry-url.txt' };
  const seen = [];
  const api = { env, seen, root, file, bytes, run: input => upload(input, root) };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    const action = url.split('/').pop();
    seen.push({ action, body, url, key: options.headers['X-Api-Key'], redirect: options.redirect });
    if (api.error === action) return new Response('mock-token', { status: api.status || 500 });
    const ok = data => Response.json({ success: true, ...data });
    if (url === gateway) return ok({
      objectId: 'demo', satelliteToken: 'temp-token',
      satelliteUriToUploadParts: base + 'part', satelliteUriToCalculateHash: base + 'hash',
      satelliteUriToFinishUpload: base + 'finish', ...api.ticket
    });
    if (url === base + 'part') return ok();
    if (url === base + 'hash') {
      if (api.retry) { api.retry = false; return new Response('', { status: 503 }); }
      return ok({ hash: api.hash || createHash('sha256').update(bytes).digest('hex') });
    }
    if (url === base + 'finish') return ok({ downloadUri: api.url || link });
    throw new Error('Unexpected endpoint');
  });
  return api;
}

test('default one-day link, separate keys and exact binary chunks', async t => {
  const a = await setup(t, Buffer.alloc(4194304 + 17, 232));
  await a.run(a.env);
  assert.deepEqual(a.seen.map(x => x.action), ['reserve', 'part', 'part', 'hash', 'finish']);
  assert.deepEqual(a.seen[0].body, { fileName: 'test.csv', length: a.bytes.length, daysToExpire: 1, whiteLabelId: 'FileFerry' });
  assert.deepEqual(a.seen.map(x => x.key), ['mock-token', ...Array(4).fill('temp-token')]);
  assert.ok(a.seen.every(x => x.redirect === 'error'));
  const parts = a.seen.filter(x => x.action === 'part');
  assert.deepEqual(parts.map(p => p.body.offset), [0, 4194304]);
  assert.deepEqual(Buffer.concat(parts.map(p => Buffer.from(p.body.data, 'base64'))), a.bytes);
  assert.equal(await readFile(join(a.root, 'fileferry-url.txt'), 'utf8'), link + '\n');
});

test('password, branding, alternate output, direct mode and read-only retry', async t => {
  const a = await setup(t);
  a.retry = true;
  await a.run({ ...a.env, PLUGIN_KEEP_FOR_DAYS: '7', PLUGIN_PASSWORD: 'secret', PLUGIN_DIRECT_DOWNLOAD: 'true',
    PLUGIN_LOGO_URL: 'https://example.org/icon.svg', PLUGIN_OUTPUT_FILE: 'link.txt' });
  assert.deepEqual(a.seen[0].body, { fileName: 'test.csv', length: a.bytes.length,
    daysToExpire: 7, password: 'secret', logoUri: 'https://example.org/icon.svg' });
  assert.deepEqual(a.seen.map(x => x.action), ['reserve', 'part', 'hash', 'hash', 'finish']);
  assert.equal(await readFile(join(a.root, 'link.txt'), 'utf8'), link + '\n');
});

test('reject invalid inputs, paths and output collisions before reservation', async t => {
  const a = await setup(t);
  await writeFile(join(a.root, 'empty'), '');
  await writeFile(join(a.root, '..', 'outside'), 'unrelated');
  if (process.platform !== 'win32') {
    await symlink('../outside', join(a.root, 'alias'));
    await assert.rejects(a.run({ ...a.env, PLUGIN_FILE: 'alias' }));
  }
  for (const input of [{ PLUGIN_FILE: '../outside' }, { PLUGIN_FILE: 'empty' }, { PLUGIN_FILE: a.file },
    { PLUGIN_PASSWORD: '' }, { PLUGIN_PASSWORD: ' ' }, { PLUGIN_PASSWORD: 'mock-token' }, { PLUGIN_TOKEN: '' }, { PLUGIN_OUTPUT_FILE: 'test.csv' },
    { PLUGIN_OUTPUT_FILE: '../overwrite' }, { PLUGIN_KEEP_FOR_DAYS: '0' }, { PLUGIN_KEEP_FOR_DAYS: '366' },
    { PLUGIN_LOGO_URL: 'http://test.example' }, { PLUGIN_LOGO_URL: 'https://bad@example.org/' }, { PLUGIN_DIRECT_DOWNLOAD: 'on' }])
    await assert.rejects(a.run({ ...a.env, ...input }));
  assert.equal(a.seen.length, 0);
  assert.deepEqual(await readFile(a.file), a.bytes);
});

test('reject unexpected destinations and reused account key', async t => {
  const a = await setup(t);
  for (a.ticket of [{ satelliteUriToUploadParts: 'https://example.com/part' },
    { satelliteUriToFinishUpload: base + 'wrong' }, { satelliteToken: 'mock-token' }])
    await assert.rejects(a.run(a.env), /ticket/);
  assert.ok(a.seen.every(x => x.action === 'reserve'));
});

test('hash mismatch blocks finalization and removes output', async t => {
  const a = await setup(t);
  a.hash = 'wrong';
  await assert.rejects(a.run(a.env), /SHA-256/);
  assert.equal(a.seen.at(-1).action, 'hash');
  await assert.rejects(readFile(join(a.root, 'fileferry-url.txt')), { code: 'ENOENT' });
});

test('failed POSTs never replay or leak error bodies', async t => {
  const a = await setup(t);
  for (const [action, status] of [['reserve', 401], ['reserve', 402], ['part', 503], ['finish', 502]]) {
    a.seen.length = 0;
    Object.assign(a, { error: action, status });
    await assert.rejects(a.run(a.env), e => !e.message.includes('mock-token'));
    assert.equal(a.seen.filter(x => x.action === action).length, 1);
  }
});

test('absent password and empty logo on a 30-day share', async t => {
  const a = await setup(t);
  await a.run({ ...a.env, PLUGIN_LOGO_URL: '', PLUGIN_KEEP_FOR_DAYS: '30', PLUGIN_DIRECT_DOWNLOAD: 'false' });
  assert.deepEqual(a.seen[0].body, { fileName: 'test.csv', length: a.bytes.length,
    daysToExpire: 30, whiteLabelId: 'FileFerry' });
});

test('a forged download location is never saved', async t => {
  const a = await setup(t);
  a.url = 'https://example.org/untrusted';
  await assert.rejects(a.run(a.env), /Unexpected download URL/);
  await assert.rejects(readFile(join(a.root, 'fileferry-url.txt')), { code: 'ENOENT' });
});

test('a share without output-file leaves no link in the checkout', async t => {
  const a = await setup(t);
  delete a.env.PLUGIN_OUTPUT_FILE;
  await a.run(a.env);
  assert.equal(a.seen.at(-1).action, 'finish');
  await assert.rejects(readFile(join(a.root, 'fileferry-url.txt')), { code: 'ENOENT' });
});
