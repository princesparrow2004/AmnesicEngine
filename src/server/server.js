import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../db/database.js';
import { importJsonl } from '../archive/import-jsonl.js';
import { retrieve } from '../retrieval/index.js';
import { buildContextWindows } from '../retrieval/windows.js';
import { assembleStickySlots } from '../assembly/sticky-slots.js';
import { createSceneStateTracker, deriveLocalSceneSignals, detectMajorSceneShift } from '../scene/state-tracker.js';
import { createProviderAdapters, loadProviderConfig, loadSemanticIndex, storeEmbeddings } from './providers.js';

const MAX_BODY = 25 * 1024 * 1024;
const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

function json(res, status, value, cors = {}) {
    res.writeHead(status, { ...JSON_HEADERS, ...cors });
    res.end(JSON.stringify(value));
}

function allowedOrigin(origin, extra = []) {
    if (!origin) return null;
    try {
        const url = new URL(origin);
        if (['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname) || extra.includes(origin)) return origin;
    } catch {}
    return null;
}

async function readBody(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BODY) throw Object.assign(new Error('Request body exceeds 25 MB.'), { status: 413 });
        chunks.push(chunk);
    }
    if (!chunks.length) return {};
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 }); }
}

function requireString(value, name) {
    if (typeof value !== 'string' || !value.trim()) throw Object.assign(new Error(name + ' is required.'), { status: 400 });
    return value.trim();
}

async function importPayload(db, payload) {
    let jsonl;
    if (typeof payload.jsonl === 'string') jsonl = payload.jsonl;
    else if (Array.isArray(payload.messages)) {
        const conversationId = payload.conversationId ?? payload.messages[0]?.conversation_id ?? payload.messages[0]?.conversationId;
        const existing = conversationId ? db.prepare('SELECT metadata_json FROM conversations WHERE id=?').get(conversationId) : null;
        const conversationMetadata = payload.conversationMetadata ?? (existing ? JSON.parse(existing.metadata_json) : {});
        jsonl = payload.messages.map(message => JSON.stringify({
            conversation_id: message.conversation_id ?? message.conversationId ?? conversationId,
            message_id: message.message_id ?? message.messageId ?? message.id,
            sequence: message.sequence ?? message.turn_index ?? message.order,
            speaker: message.speaker ?? message.role ?? message.name,
            content: message.content ?? message.text,
            timestamp: message.timestamp ?? null,
            metadata: message.metadata ?? {},
            conversation_metadata: conversationMetadata
        })).join('\n');
    } else throw Object.assign(new Error('Provide a jsonl string or a messages array.'), { status: 400 });

    const dir = await mkdtemp(join(tmpdir(), 'amnesic-http-'));
    const filename = join(dir, 'import.jsonl');
    try {
        await writeFile(filename, jsonl, 'utf8');
        return await importJsonl(db, filename);
    } finally { await rm(dir, { recursive: true, force: true }); }
}

function providerIdentity(provider) {
    return provider.provider + '@' + provider.baseUrl;
}

async function embedMissing(db, adapters, override, conversationId = null, batchSize = 32) {
    const provider = adapters.resolve('embeddings', override);
    if (!provider) return { embedded: 0, remaining: 0, configured: false };
    const identity = providerIdentity(provider);
    const sql = 'SELECT m.conversation_id,m.source_message_id,m.speaker,m.content FROM messages m JOIN message_revision_heads h ON h.message_id=m.id LEFT JOIN message_embeddings e ON e.conversation_id=m.conversation_id AND e.source_message_id=m.source_message_id AND e.provider=? AND e.model=? WHERE e.source_message_id IS NULL' + (conversationId ? ' AND m.conversation_id=?' : '') + ' ORDER BY m.conversation_id,m.sequence LIMIT ?';
    const args = conversationId ? [identity, provider.model, conversationId, batchSize] : [identity, provider.model, batchSize];
    const rows = db.prepare(sql).all(...args);
    if (!rows.length) return { embedded: 0, remaining: 0, configured: true, provider: provider.provider, model: provider.model };
    const vectors = await adapters.embedTexts(rows.map(row => row.speaker + ': ' + row.content), override);
    storeEmbeddings(db, { provider: identity, model: provider.model, rows, vectors });
    const remaining = db.prepare('SELECT COUNT(*) AS count FROM messages m JOIN message_revision_heads h ON h.message_id=m.id LEFT JOIN message_embeddings e ON e.conversation_id=m.conversation_id AND e.source_message_id=m.source_message_id AND e.provider=? AND e.model=? WHERE e.source_message_id IS NULL' + (conversationId ? ' AND m.conversation_id=?' : '')).get(...(conversationId ? [identity, provider.model, conversationId] : [identity, provider.model])).count;
    return { embedded: rows.length, remaining, configured: true, provider: provider.provider, model: provider.model };
}

async function semanticContext(db, adapters, query, override, filters, semanticIndexes) {
    if (!query) return { queryVector: null, semanticIndex: null, embeddingError: null };
    let provider;
    try { provider = adapters.resolve('embeddings', override); }
    catch (error) { return { queryVector: null, semanticIndex: null, embeddingError: error.message }; }
    if (!provider) return { queryVector: null, semanticIndex: null, embeddingError: null };
    try {
        const vectors = await adapters.embedTexts([query], override);
        const queryVector = vectors?.[0];
        if (!Array.isArray(queryVector) || !queryVector.length) throw new Error('Embedding provider returned no vector.');
        const indexKey = providerIdentity(provider) + '\0' + provider.model;
        let index = semanticIndexes.get(indexKey);
        if (!index) { index = loadSemanticIndex(db, providerIdentity(provider), provider.model); semanticIndexes.set(indexKey, index); }
        return { queryVector, semanticIndex: index, embeddingError: null };
    } catch (error) { return { queryVector: null, semanticIndex: null, embeddingError: error.message }; }
}

function anchorCandidates(db, conversationId, anchorIds, windowSize = 5, maxSequence = null) {
    if (!Array.isArray(anchorIds) || !anchorIds.length) return [];
    const rows = [];
    const query = db.prepare('SELECT m.conversation_id,m.source_message_id,m.sequence FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE m.conversation_id=? AND m.source_message_id=? AND h.message_id=m.id AND (? IS NULL OR m.sequence<=?)');
    for (const id of anchorIds.slice(0, 100)) {
        if (typeof id !== 'string') continue;
        const row = query.get(conversationId, id, maxSequence, maxSequence);
        if (row) rows.push(row);
    }
    return buildContextWindows(db, rows, { windowSize, maxSequence });
}

export function createAmnesicServer({
    db = null,
    databasePath = process.env.AMNESIC_DB_PATH ?? './data/amnesic-engine.sqlite',
    host = process.env.AMNESIC_HOST ?? '127.0.0.1',
    port = Number(process.env.AMNESIC_PORT ?? 4317),
    providerConfig = loadProviderConfig(),
    fetchImpl = globalThis.fetch,
    corsOrigins = (process.env.AMNESIC_CORS_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean),
    logger = console
} = {}) {
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && process.env.AMNESIC_ALLOW_REMOTE !== '1') {
        throw new Error('Remote binding is disabled. Set AMNESIC_ALLOW_REMOTE=1 to bind beyond loopback.');
    }
    const opened = db ? null : openDatabase(databasePath);
    const database = db ?? opened.db;
    const adapters = createProviderAdapters({ config: providerConfig, fetchImpl });
    const remoteEnabled = process.env.AMNESIC_ALLOW_REMOTE === '1';
    const remoteToken = process.env.AMNESIC_BEARER_TOKEN ?? '';
    if (remoteEnabled && !remoteToken) logger.warn?.('[AmnesicEngine] WARNING: remote binding is enabled without AMNESIC_BEARER_TOKEN. The service is exposed to the LAN without authentication.');
    const sceneOverrides = new Map();
    const semanticIndexes = new Map();
    const embeddingJobs = new Map();
    function scheduleEmbeddingBackfill(override, conversationId = null) {
        let provider;
        try { provider = adapters.resolve('embeddings', override); } catch (error) { logger.warn?.('[AmnesicEngine] Embedding configuration:', error.message); return; }
        if (!provider) return;
        const key = providerIdentity(provider) + '\0' + provider.model + '\0' + (conversationId ?? '*');
        if (embeddingJobs.has(key)) return;
        const task = (async () => {
            try {
                let result;
                do {
                    result = await embedMissing(database, adapters, override, conversationId);
                    if (result.embedded) {
                        const resolved = adapters.resolve('embeddings', override);
                        if (resolved) semanticIndexes.delete(providerIdentity(resolved) + '\0' + resolved.model);
                    }
                    if (result.remaining) await new Promise(resolve => setImmediate(resolve));
                } while (result.remaining > 0);
            } catch (error) {
                logger.warn?.('[AmnesicEngine] Background embedding failed:', adapters.safeError(error, provider));
            } finally { embeddingJobs.delete(key); }
        })();
        embeddingJobs.set(key, task);
    }

    const tracker = createSceneStateTracker({
        db: database,
        analyzeState: async input => {
            const result = await adapters.analyzeState(input, sceneOverrides.get(input.conversationId));
            return result ?? { state: input.localSignals, confidence: 0.45, provenance: { source: 'local-heuristics', inferred: true } };
        }
    });

    async function handle(req, res) {
        const origin = req.headers.origin;
        const allowed = allowedOrigin(origin, corsOrigins);
        const cors = allowed ? { 'Access-Control-Allow-Origin': allowed, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', Vary: 'Origin' } : {};
        if (origin && !allowed) return json(res, 403, { error: 'Origin is not allowed.' });
        if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }

        let hostHeader = '';
        try { hostHeader = new URL('http://' + String(req.headers.host ?? '')).hostname.replace(/^\[|\]$/g, ''); } catch {}
        if (remoteEnabled && remoteToken && req.headers.authorization !== 'Bearer ' + remoteToken) return json(res, 401, { error: 'A valid bearer token is required.' }, cors);
        if (!['127.0.0.1', 'localhost', '::1'].includes(hostHeader) && process.env.AMNESIC_ALLOW_REMOTE !== '1') {
            return json(res, 403, { error: 'Host header is not allowed.' }, cors);
        }

        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        try {
            if (req.method === 'GET' && url.pathname === '/health') {
                return json(res, 200, { ok: true, service: 'AmnesicEngine', database: 'ready', providers: adapters.profileList().map(({ name, provider, model }) => ({ name, provider, model })) }, cors);
            }
            if (req.method === 'GET' && url.pathname === '/v1/providers') {
                const tasks = Object.fromEntries(Object.entries(providerConfig.tasks ?? {}).map(([key, value]) => [key, typeof value === 'string' ? value : { provider: value.provider ?? value.type ?? 'openai-compatible', model: value.model ?? '' }]));
                return json(res, 200, { profiles: adapters.profileList(), tasks }, cors);
            }
            if (req.method === 'GET' && url.pathname === '/v1/state') {
                const conversationId = requireString(url.searchParams.get('conversationId'), 'conversationId');
                return json(res, 200, tracker.getState(conversationId), cors);
            }

            if (req.method !== 'POST') return json(res, 404, { error: 'Route not found.' }, cors);
            const body = await readBody(req);

            if (url.pathname === '/v1/archive/coverage') {
                const conversationId = requireString(body.conversationId, 'conversationId');
                if (!Array.isArray(body.messages)) throw Object.assign(new Error('messages must be an array.'), { status: 400 });
                const conversation = database.prepare('SELECT id FROM conversations WHERE source_key=? OR id=? LIMIT 1').get(conversationId, conversationId);
                if (!conversation) return json(res, 200, { conversationId, archivedSequences: [], archivedCount: 0 }, cors);
                const active = database.prepare('SELECT m.speaker,m.content FROM message_revision_heads h JOIN messages m ON m.id=h.message_id WHERE h.conversation_id=? AND h.sequence=?');
                const archivedSequences = [];
                for (const message of body.messages) {
                    if (!Number.isSafeInteger(message?.sequence) || message.sequence < 0 || typeof message.speaker !== 'string' || typeof message.content !== 'string') continue;
                    const stored = active.get(conversation.id, message.sequence);
                    if (stored && stored.speaker === message.speaker && stored.content === message.content) archivedSequences.push(message.sequence);
                }
                return json(res, 200, { conversationId, archivedSequences, archivedCount: archivedSequences.length }, cors);
            }

            if (url.pathname === '/v1/import') {
                const result = await importPayload(database, body);
                let embeddings = { configured: false, embedded: 0, remaining: 0 };
                const importConversationId = body.conversationId ?? body.messages?.[0]?.conversation_id ?? body.messages?.[0]?.conversationId ?? null;
                try { embeddings = await embedMissing(database, adapters, body.providers?.embeddings, importConversationId); if (embeddings.embedded) { const resolved = adapters.resolve('embeddings', body.providers?.embeddings); if (resolved) semanticIndexes.delete(providerIdentity(resolved) + '\0' + resolved.model); } if (embeddings.remaining) scheduleEmbeddingBackfill(body.providers?.embeddings, importConversationId); }
                catch (error) { embeddings = { configured: true, error: error.message }; }
                return json(res, 200, { ...result, embeddings }, cors);
            }

            if (url.pathname === '/v1/providers/models') {
                const task = body.task === 'sceneAnalysis' ? 'sceneAnalysis' : 'embeddings';
                try { return json(res, 200, await adapters.listModels(task, body.provider), cors); }
                catch (error) { return json(res, 502, { error: error.message }, cors); }
            }

            if (url.pathname === '/v1/providers/test') {
                const task = body.task === 'sceneAnalysis' ? 'sceneAnalysis' : 'embeddings';
                try { return json(res, 200, await adapters.test(task, body.provider), cors); }
                catch (error) { return json(res, 502, { connected: false, error: error.message }, cors); }
            }

            if (url.pathname === '/v1/retrieve' || url.pathname === '/v1/observe') {
                const conversationId = requireString(body.conversationId, 'conversationId');
                let scene = null;
                if (url.pathname === '/v1/observe') {
                    if (Array.isArray(body.messages) && body.messages.length) {
                        await importPayload(database, { conversationId, messages: body.messages });
                        scheduleEmbeddingBackfill(body.providers?.embeddings, conversationId);
                    }
                    const turn = Number.isSafeInteger(body.generationTurn) && body.generationTurn >= 0 ? body.generationTurn : Math.max(0, Number(body.turn) || 0);
                    sceneOverrides.set(conversationId, body.providers?.sceneAnalysis ?? null);
                    const recent = Array.isArray(body.messages) ? body.messages.slice(-10) : [];
                    let historicalEvidence = [];
                    const cachedScene = tracker.getState(conversationId);
                    const refreshDue = cachedScene.lastUpdatedSequence === null
                        || Math.abs(turn - cachedScene.lastUpdatedSequence) >= 7
                        || detectMajorSceneShift(recent, cachedScene.state);
                    // Hydrate scene refreshes with a small evidence pack from the archive. The
                    // active prompt window is excluded so the analyzer sees older source dialogue.
                    if (refreshDue && recent.length) {
                        const latestSequence = Math.max(...recent.map((m, i) => Number.isSafeInteger(m.sequence) ? m.sequence : turn - (recent.length - i - 1)));
                        const evidenceQuery = (recent.map(m => String(m.content ?? '')).join(' ') + '\\nCurrent user question: ' + String(body.query ?? '')).slice(-4000);
                        const evidenceFilters = { conversationId, maxSequence: Math.max(0, latestSequence - recent.length) };
                        const evidenceSemantic = await semanticContext(database, adapters, evidenceQuery, body.providers?.embeddings, evidenceFilters, semanticIndexes);
                        const evidenceResult = await retrieve(database, {
                            query: evidenceQuery, queryVector: evidenceSemantic.queryVector,
                            semanticIndex: evidenceSemantic.semanticIndex, filters: evidenceFilters,
                            limit: 6, windowSize: 3
                        });
                        historicalEvidence = evidenceResult.windows.flatMap(window => window.messages)
                            .filter((message, index, all) => all.findIndex(item => item.sourceMessageId === message.sourceMessageId) === index)
                            .slice(0, 24);
                    }
                    scene = tracker.observe({ conversationId, turn, messages: recent, historicalEvidence, externalAnalysis: Boolean(body.externalSceneAnalysis) });
                }
                const query = typeof body.query === 'string' ? body.query.trim() : '';
                const filters = { ...(body.filters ?? {}), conversationId, ...((Number.isSafeInteger(body.maxSequence) || Number.isSafeInteger(body.maxTurn)) ? { maxSequence: body.maxSequence ?? body.maxTurn } : {}) };
                if (Number.isSafeInteger(body.excludeRecentTurns) && body.excludeRecentTurns > 0 && !Number.isSafeInteger(body.maxSequence) && !Number.isSafeInteger(body.maxTurn)) {
                    const latest = database.prepare('SELECT MAX(sequence) AS sequence FROM messages WHERE conversation_id=?').get(conversationId)?.sequence;
                    if (Number.isSafeInteger(latest)) filters.maxSequence = latest - body.excludeRecentTurns;
                }
                const semantic = await semanticContext(database, adapters, query, body.providers?.embeddings, filters, semanticIndexes);
                const result = query ? await retrieve(database, {
                    query, queryVector: semantic.queryVector, semanticIndex: semantic.semanticIndex,
                    filters, limit: body.limit ?? 20, windowSize: body.windowSize ?? 5
                }) : { query: '', rankedHits: [], windows: [], diagnostics: { layerA: 0, semantic: 0, windowCount: 0 } };
                let candidates = result.windows;
                if (!candidates.length && Array.isArray(body.anchorMessageIds)) candidates = anchorCandidates(database, conversationId, body.anchorMessageIds, body.windowSize ?? 5, filters.maxSequence);
                const generationTurn = Number.isSafeInteger(body.generationTurn) && body.generationTurn >= 0 ? body.generationTurn : Math.max(0, Number(body.turn) || 0);
                const assembly = assembleStickySlots(database, {
                    conversationId, candidates, generationTurn, sceneKey: body.sceneKey ?? null,
                    hardShift: Boolean(body.hardShift), options: body.assemblyOptions ?? {}
                });
                return json(res, 200, {
                    conversationId, retrieval: { rankedHits: result.rankedHits, diagnostics: { ...result.diagnostics, embeddingError: semantic.embeddingError } },
                    assembly, scene
                }, cors);
            }

            if (url.pathname === '/v1/state/result') {
                const conversationId = requireString(body.conversationId, 'conversationId');
                if (!Number.isSafeInteger(body.turn) || body.turn < 0) throw Object.assign(new Error('turn must be a non-negative safe integer.'), { status: 400 });
                if (!Array.isArray(body.messages)) throw Object.assign(new Error('messages must be an array.'), { status: 400 });
                if (!body.state || typeof body.state !== 'object' || Array.isArray(body.state)) throw Object.assign(new Error('state must be a JSON object.'), { status: 400 });
                const saved = await tracker.saveExternal({ conversationId, turn: body.turn, messages: body.messages.slice(-10), state: body.state, confidence: body.confidence, provenance: body.provenance });
                return json(res, 200, saved, cors);
            }

            if (url.pathname === '/v1/assemble') {
                const conversationId = requireString(body.conversationId, 'conversationId');
                const candidates = anchorCandidates(database, conversationId, body.anchorMessageIds ?? [], body.windowSize ?? 5, Number.isSafeInteger(body.maxSequence) ? body.maxSequence : (Number.isSafeInteger(body.maxTurn) ? body.maxTurn : null));
                const generationTurn = Number.isSafeInteger(body.generationTurn) && body.generationTurn >= 0 ? body.generationTurn : 0;
                const assembly = assembleStickySlots(database, {
                    conversationId, candidates, generationTurn, sceneKey: body.sceneKey ?? null,
                    hardShift: Boolean(body.hardShift), options: body.assemblyOptions ?? {}
                });
                return json(res, 200, { assembly }, cors);
            }

            if (url.pathname === '/v1/state') {
                const conversationId = requireString(body.conversationId, 'conversationId');
                if (Array.isArray(body.messages) && body.messages.length) {
                    await importPayload(database, { conversationId, messages: body.messages });
                }
                const turn = Number.isSafeInteger(body.turn) && body.turn >= 0 ? body.turn : 0;
                sceneOverrides.set(conversationId, body.providers?.sceneAnalysis ?? null);
                const result = tracker.observe({ conversationId, turn, messages: body.messages ?? [] });
                return json(res, 200, { ...result, cached: tracker.getState(conversationId) }, cors);
            }

            return json(res, 404, { error: 'Route not found.' }, cors);
        } catch (error) {
            const status = error.status ?? (/already exists|conflicting re-import|sequence .* already assigned/.test(error.message) ? 409 : /required|must be|invalid|expected|exceeds/.test(error.message) ? 400 : 500);
            logger.error?.('[AmnesicEngine] Request failed:', String(error.message).slice(0, 300));
            return json(res, status, { error: String(error.message ?? 'Internal server error.').slice(0, 500) }, cors);
        }
    }

    const server = createHttpServer((req, res) => { void handle(req, res); });
    return {
        server, db: database, adapters, host, port,
        listen: () => new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, host, () => { server.removeListener('error', reject); resolve(server.address()); });
        }),
        close: async () => {
            if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
            if (opened) database.close();
        }
    };
}
