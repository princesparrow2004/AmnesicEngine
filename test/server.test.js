import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAmnesicServer, createProviderAdapters, loadSemanticIndex, openDatabase, storeEmbeddings } from '../src/index.js';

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

test('archive coverage confirms only exact active revisions for prompt trimming', async t => {
    const { base } = await runningServer(t);
    const post = (path, body) => fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const conversationId = 'coverage-chat';
    const archived = messages.slice(0, 4);
    const imported = await post('/v1/import', { conversationId, messages: archived });
    assert.equal(imported.status, 200);
    const coverage = await post('/v1/archive/coverage', {
        conversationId,
        messages: [
            { sequence: 0, speaker: 'Mira', content: archived[0].content },
            { sequence: 1, speaker: 'Jon', content: archived[1].content },
            { sequence: 2, speaker: 'Mira', content: 'edited after import' },
            { sequence: 9, speaker: 'Mira', content: 'not archived' }
        ]
    });
    assert.equal(coverage.status, 200);
    assert.deepEqual((await coverage.json()).archivedSequences, [0, 1]);
    const missing = await post('/v1/archive/coverage', { conversationId: 'not-imported', messages: archived });
    assert.deepEqual((await missing.json()).archivedSequences, []);
});

test('external SillyTavern scene analysis is not replaced by server heuristics and can be persisted', async t => {
    const { base } = await runningServer(t);
    const post = (path, body) => fetch(base + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const conversationId = 'st-profile-scene';
    const chat = messages.slice(0, 4).map(message => ({ ...message, conversation_id: conversationId }));
    const observed = await post('/v1/observe', {
        conversationId, messages: chat, generationTurn: 4, externalSceneAnalysis: true
    });
    assert.equal(observed.status, 200);
    assert.equal((await observed.json()).scene.refreshScheduled, true);
    await new Promise(resolve => setTimeout(resolve, 30));
    const before = await fetch(base + '/v1/state?conversationId=' + conversationId);
    assert.equal((await before.json()).version, 0);

    const state = {
        active_participants: ['Mira', 'Jon'],
        current_tension: 'Mira is concealing why she kept the letter.',
        unresolved_threads: ['Jon has not discovered the letter.'],
        emotional_register: 'guarded affection mixed with guilt'
    };
    const saved = await post('/v1/state/result', {
        conversationId, turn: 4, messages: chat, state, confidence: 0.8,
        provenance: { source: 'sillytavern-connection-profile', profileId: 'saved-profile' }
    });
    assert.equal(saved.status, 200);
    const savedData = await saved.json();
    assert.equal(savedData.state.current_tension, state.current_tension);
    assert.equal(savedData.provenance.source, 'sillytavern-connection-profile');

    const after = await fetch(base + '/v1/state?conversationId=' + conversationId);
    const afterData = await after.json();
    assert.equal(afterData.version, 1);
    assert.deepEqual(afterData.state, state);
});

test('swiping and editing replies across turns append immutable revisions without 409 or stale retrieval', async t => {
    const { service, base } = await runningServer(t);
    const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const first = [
        { message_id: 'st-0', sequence: 0, speaker: 'user', content: 'Are you still here?' },
        { message_id: 'st-1', sequence: 1, speaker: 'Mira', content: 'The original answer is gentle.' }
    ];
    assert.equal((await post('/v1/import', { conversationId: 'swipe-chat', messages: first })).status, 200);
    const swipe = [{ ...first[1], content: 'The alternate answer is furious.' }];
    assert.equal((await post('/v1/observe', { conversationId: 'swipe-chat', messages: swipe, query: 'furious', generationTurn: 1 })).status, 200);
    const nextTurn = [
        { message_id: 'st-2', sequence: 2, speaker: 'user', content: 'Why are you angry?' },
        { message_id: 'st-3', sequence: 3, speaker: 'Mira', content: 'I am trying to explain.' }
    ];
    assert.equal((await post('/v1/observe', { conversationId: 'swipe-chat', messages: nextTurn, query: 'furious', generationTurn: 2 })).status, 200);
    const editedReply = [{ ...nextTurn[1], content: 'The edited answer is quietly afraid.' }];
    assert.equal((await post('/v1/observe', { conversationId: 'swipe-chat', messages: editedReply, query: 'quietly afraid', generationTurn: 3 })).status, 200);
    const retry = await post('/v1/observe', { conversationId: 'swipe-chat', messages: editedReply, query: 'quietly afraid', generationTurn: 4 });
    assert.equal(retry.status, 200);
    const active = service.db.prepare('SELECT m.content FROM message_revision_heads h JOIN messages m ON m.id=h.message_id WHERE h.conversation_id=? AND h.sequence=1').get('swipe-chat');
    assert.equal(active.content, 'The alternate answer is furious.');
    const lexical = await post('/v1/retrieve', { conversationId: 'swipe-chat', query: 'gentle', limit: 10 });
    assert.equal((await lexical.json()).retrieval.rankedHits.length, 0);
    const current = await post('/v1/retrieve', { conversationId: 'swipe-chat', query: 'furious', limit: 10 });
    assert.ok((await current.json()).retrieval.rankedHits.length > 0);
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id=? AND sequence=1').get('swipe-chat').n, 2);
});

test('recent-turn cutoff excludes raw prompt buffer from hits and expanded windows', async t => {
    const { base } = await runningServer(t);
    const history = Array.from({ length: 12 }, (_, sequence) => ({ message_id: 'cut-' + sequence, sequence, speaker: 'Mira', content: sequence >= 9 ? 'needle recent buffer ' + sequence : 'needle archive memory ' + sequence }));
    await fetch(base + '/v1/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: 'cut-chat', messages: history }) });
    const response = await fetch(base + '/v1/retrieve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: 'cut-chat', query: 'needle', excludeRecentTurns: 3, limit: 20, windowSize: 5 }) });
    const data = await response.json();
    assert.ok(data.retrieval.rankedHits.every(hit => hit.sequence <= 8));
    assert.ok(data.retrieval.rankedHits.length > 0);
    assert.ok(data.assembly.slots.every(slot => slot.messages.every(message => message.sequence <= 8)));
    const explicit = await fetch(base + '/v1/retrieve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId: 'cut-chat', query: 'needle', maxTurn: 8, limit: 20, windowSize: 5 }) });
    const explicitData = await explicit.json();
    assert.equal(explicit.status, 200);
    assert.ok(explicitData.retrieval.rankedHits.every(hit => hit.sequence <= 8));
    assert.ok(explicitData.assembly.slots.every(slot => slot.messages.every(message => message.sequence <= 8)));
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
    assert.equal(capabilities.schemaVersion, 7);
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='message_embeddings'").get());
});

test('OpenAI-compatible embedding adapter uses the embeddings endpoint and parses vectors', async () => {
    let request;
    const adapters = createProviderAdapters({
        config: { profiles: {}, tasks: {} },
        fetchImpl: async (url, options) => {
            request = { url, options };
            return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.25, 0.75] }] }), { status: 200 });
        }
    });
    const vectors = await adapters.embedTexts(['Mira: Hello'], {
        provider: 'openai-compatible', baseUrl: 'https://provider.example/v1', model: 'embed-model', apiKey: 'private-token', retries: 0
    });
    assert.equal(request.url, 'https://provider.example/v1/embeddings');
    assert.equal(request.options.headers.Authorization, 'Bearer private-token');
    assert.deepEqual(vectors, [[0.25, 0.75]]);
});

test('OpenAI-compatible scene adapter calls chat completions and parses JSON state', async () => {
    let request;
    const adapters = createProviderAdapters({
        config: { profiles: {}, tasks: {} },
        fetchImpl: async (url, options) => {
            request = { url, options };
            return new Response(JSON.stringify({ choices: [{ message: { content: '{"active_participants":["Mira"],"current_tension":false,"unresolved_threads":[],"emotional_register":"calm"}' } }] }), { status: 200 });
        }
    });
    const result = await adapters.analyzeState({ previousState: {}, localSignals: {}, messages: [] }, {
        provider: 'openai-compatible', baseUrl: 'https://provider.example/v1', model: 'scene-model', apiKey: 'private-token', retries: 0
    });
    assert.equal(request.url, 'https://provider.example/v1/chat/completions');
    assert.equal(request.options.headers.Authorization, 'Bearer private-token');
    assert.equal(result.state.active_participants[0], 'Mira');
});

test('Ollama model discovery uses the local tags endpoint', async () => {
    let request;
    const adapters = createProviderAdapters({
        config: { profiles: {}, tasks: {} },
        fetchImpl: async (url, options) => {
            request = { url, options };
            return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }, { name: 'nomic-embed-text' }] }), { status: 200 });
        }
    });
    const result = await adapters.listModels('embeddings', {
        provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', retries: 0
    });
    assert.equal(request.url, 'http://127.0.0.1:11434/api/tags');
    assert.deepEqual(result.models, ['nomic-embed-text', 'qwen2.5:7b']);
});

test('Gemini REST embedding adapter sends batchEmbedContents and parses values', async () => {
    let request;
    const adapters = createProviderAdapters({
        config: { profiles: {}, tasks: {} },
        fetchImpl: async (url, options) => {
            request = { url, options };
            return new Response(JSON.stringify({ embeddings: [{ values: [0.1, 0.9] }] }), { status: 200 });
        }
    });
    const vectors = await adapters.embedTexts(['line'], {
        provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'text-embedding-004', apiKey: 'gemini-secret', retries: 0
    });
    assert.match(request.url, /batchEmbedContents/);
    assert.match(request.url, /key=gemini-secret/);
    assert.deepEqual(vectors, [[0.1, 0.9]]);
});

test('stored embeddings remain derived data and can rebuild the semantic search index', async t => {
    const { service, base } = await runningServer(t);
    await fetch(base + '/v1/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'vector-chat', messages: [{ message_id: 'v1', sequence: 1, speaker: 'Mira', content: 'A source line.' }] })
    });
    storeEmbeddings(service.db, {
        provider: 'openai-compatible@https://provider.example/v1', model: 'embed-model',
        rows: [{ conversation_id: 'vector-chat', source_message_id: 'v1' }], vectors: [[1, 0]]
    });
    const index = loadSemanticIndex(service.db, 'openai-compatible@https://provider.example/v1', 'embed-model');
    const hits = await index.search({ queryVector: [1, 0], conversationId: 'vector-chat' });
    assert.equal(hits[0].messageId, 'v1');
    assert.equal(service.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n, 1);
});

test('HTTP retrieval uses optional persisted semantic embeddings when configured', async t => {
    const { base } = await runningServer(t, {
        fetchImpl: async (url, options) => {
            assert.equal(url, 'http://provider.test/v1/embeddings');
            const input = JSON.parse(options.body).input;
            return new Response(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [1, 0] })) }), { status: 200 });
        }
    });
    const provider = { provider: 'openai-compatible', baseUrl: 'http://provider.test/v1', model: 'embed-model', apiKey: 'private-token', retries: 0 };
    const imported = await fetch(base + '/v1/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'semantic-chat', messages: [{ message_id: 's1', sequence: 1, speaker: 'Mira', content: 'A semantic source passage.' }], providers: { embeddings: provider } })
    });
    assert.equal(imported.status, 200);
    const retrieved = await fetch(base + '/v1/retrieve', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'semantic-chat', query: 'related passage', generationTurn: 2, providers: { embeddings: provider } })
    });
    assert.equal(retrieved.status, 200);
    const data = await retrieved.json();
    assert.ok(data.retrieval.rankedHits.length > 0);
});


test('scene-analysis provider receives historical evidence and requests episodic character memory', async () => {
    let request;
    const adapters = createProviderAdapters({
        config: { profiles: { scene: { provider: 'openai-compatible', baseUrl: 'https://provider.example/v1', model: 'scene-model' } }, tasks: { sceneAnalysis: 'scene' } },
        fetchImpl: async (url, options) => {
            request = { url, body: JSON.parse(options.body) };
            return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ active_participants: ['Hana'], events: [], relationships: [], character_knowledge: [] }) } }] }), { status: 200 });
        }
    });
    await adapters.analyzeState({
        previousState: {}, localSignals: {}, messages: [{ speaker: 'user', content: 'Do you remember our first meeting?' }],
        historicalEvidence: [{ sourceMessageId: 'm1', sequence: 1, speaker: 'Hana', content: 'I helped you with your suitcase at the academy.' }]
    });
    const prompt = request.body.messages[1].content;
    assert.match(prompt, /historicalEvidence/);
    assert.match(prompt, /helped you with your suitcase/);
    assert.match(prompt, /character_knowledge/);
    assert.match(prompt, /source_message_ids/);
});


test('observe hydrates incremental scene analysis with historical event evidence from the archive', async t => {
    const { service, base } = await runningServer(t);
    const history = Array.from({ length: 20 }, (_, sequence) => ({
        message_id: 'episodic-' + sequence, sequence, speaker: sequence % 2 ? 'Hana' : 'user',
        content: sequence === 1 ? 'I helped you with your suitcase when you arrived at the academy.' : 'Recent ordinary dialogue ' + sequence
    }));
    const imported = await fetch(base + '/v1/import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: 'episodic-observe', messages: history })
    });
    assert.equal(imported.status, 200);
    service.db.prepare('INSERT INTO memory_events(conversation_id,event_key,description,participants_json,facts_json,source_sequences_json,source_message_ids_json,confidence,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run('episodic-observe', 'first-meeting', 'Hana first met the user at the academy entrance', JSON.stringify(['Hana', 'user']), JSON.stringify(['helped with suitcase']), JSON.stringify([1]), JSON.stringify(['episodic-1']), 0.95, new Date().toISOString());
    const response = await fetch(base + '/v1/observe', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            conversationId: 'episodic-observe', messages: history.slice(-10),
            query: 'Do you remember our first meeting?', generationTurn: 19, externalSceneAnalysis: true
        })
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.scene.refreshScheduled, true);
    assert.ok(data.scene.historicalEvidence.some(message => message.sourceMessageId === 'episodic-1'));
});
