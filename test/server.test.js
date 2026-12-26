import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAmnesicServer, createProviderAdapters, openDatabase } from '../src/index.js';

async function runningServer(t, options = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'amnesic-http-test-'));
    const service = createAmnesicServer({
        databasePath: join(dir, 'archive.sqlite'), host: '127.0.0.1', port: 0,
        logger: { error() {}, warn() {} }, ...options
    });
    const address = await service.listen();
    t.after(async () => { await service.close(); await rm(dir, { recursive: true, force: true }); });
    return { service, base: 'http://127.0.0.1:' + address.port };
}
const messages = Array.from({ length: 8 }, (_, i) => ({
    message_id: 'm' + i, sequence: i, speaker: i % 2 ? 'Jon' : 'Mira',
    content: i === 2 ? 'The rain stopped above the rooftop.' : 'Original dialogue line ' + i,
    timestamp: '2026-12-25T10:00:00Z'
}));

test('HTTP lifecycle exposes health and closes cleanly', async t => {
    const { service, base } = await runningServer(t);
    const response = await fetch(base + '/health');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
    assert.equal(service.server.listening, true);
});

test('HTTP import, lexical retrieval, sticky assembly and state routes work without providers', async t => {
    const { service, base } = await runningServer(t);
    const imported = await fetch(base + '/v1/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'chat-1', messages })
    });
    assert.equal(imported.status, 200);
    const importData = await imported.json();
    assert.equal(importData.imported, 8);
    assert.equal(importData.embeddings.configured, false);

    const retrieved = await fetch(base + '/v1/retrieve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'chat-1', query: 'rain rooftop', generationTurn: 8 })
    });
    assert.equal(retrieved.status, 200);
    const retrievalData = await retrieved.json();
    assert.ok(retrievalData.retrieval.rankedHits.length > 0);
    assert.ok(retrievalData.assembly.slots.length > 0);
    assert.equal(retrievalData.assembly.slots[0].messages.some(m => m.content.includes('rain stopped')), true);

    const assembled = await fetch(base + '/v1/assemble', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'chat-1', anchorMessageIds: ['m2'], generationTurn: 9 })
    });
    assert.equal(assembled.status, 200);
    assert.ok((await assembled.json()).assembly.slots.length > 0);

    const observed = await fetch(base + '/v1/observe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'chat-1', messages: messages.slice(-3), query: 'rain rooftop', generationTurn: 10 })
    });
    assert.equal(observed.status, 200);
    assert.equal((await observed.json()).scene.refreshScheduled, true);

    await new Promise(resolve => setTimeout(resolve, 30));
    const state = await fetch(base + '/v1/state?conversationId=chat-1');
    assert.equal(state.status, 200);
    assert.ok((await state.json()).version >= 1);
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 8);
});

test('HTTP import rejects malformed payloads without partial archive writes', async t => {
    const { service, base } = await runningServer(t);
    const response = await fetch(base + '/v1/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ message_id: 'bad', sequence: -1, speaker: 'Mira', content: 'bad' }], conversationId: 'bad-chat' })
    });
    assert.equal(response.status, 400);
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 0);
});

test('server binds loopback by default and rejects remote binding without opt-in', () => {
    assert.throws(() => createAmnesicServer({ host: '0.0.0.0', port: 0 }), /Remote binding is disabled/);
});

test('provider profile diagnostics never expose API keys', async t => {
    const secret = 'super-secret-token';
    const { base } = await runningServer(t, {
        providerConfig: { profiles: { localProfile: { provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1', model: 'test-model', apiKey: secret } }, tasks: { embeddings: 'localProfile' } }
    });
    const response = await fetch(base + '/v1/providers');
    const body = await response.text();
    assert.equal(body.includes(secret), false);
    assert.equal(body.includes('localProfile'), true);
});

test('provider adapter redacts credentials from network errors', async () => {
    const secret = 'api-key-that-must-not-leak';
    const adapters = createProviderAdapters({
        config: { profiles: {}, tasks: {} },
        fetchImpl: async () => { throw new Error('connection failed with token ' + secret); }
    });
    await assert.rejects(
        adapters.test('embeddings', { provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', model: 'embed', apiKey: secret, retries: 0 }),
        error => { assert.equal(error.message.includes(secret), false); assert.match(error.message, /REDACTED/); return true; }
    );
});

test('provider timeout is bounded and produces a safe diagnostic', async () => {
    const adapters = createProviderAdapters({
        config: { profiles: {}, tasks: {} },
        fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
            options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        })
    });
    await assert.rejects(
        adapters.test('embeddings', { provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', model: 'embed', apiKey: 'secret', timeoutMs: 1000, retries: 0 }),
        /timed out/i
    );
});

test('schema migration creates a separate optional embedding index', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'amnesic-schema-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { db, capabilities } = openDatabase(join(dir, 'archive.sqlite'));
    t.after(() => db.close());
    assert.equal(capabilities.schemaVersion, 5);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='message_embeddings'").get());
});
