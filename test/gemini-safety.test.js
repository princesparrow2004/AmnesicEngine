import test from 'node:test';
import assert from 'node:assert/strict';
import { createProviderAdapters } from '../src/server/providers.js';

test('Gemini scene analysis explicitly sets BLOCK_NONE for every supported safety category', async () => {
    let requestBody;
    const adapters = createProviderAdapters({
        config: { profiles: { gemini: {
            provider: 'gemini',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            model: 'gemini-2.5-flash',
            apiKey: 'test-key',
            retries: 0
        } }, tasks: { sceneAnalysis: 'gemini' } },
        fetchImpl: async (_url, options) => {
            requestBody = JSON.parse(options.body);
            return {
                ok: true,
                status: 200,
                text: async () => JSON.stringify({
                    candidates: [{ content: { parts: [{ text: JSON.stringify({
                        active_participants: ['Mira'],
                        current_tension: 'Uncertain',
                        unresolved_threads: [],
                        emotional_register: 'Tense'
                    }) }] } }]
                })
            };
        }
    });

    const result = await adapters.analyzeState({
        previousState: {},
        localSignals: {},
        messages: [{ speaker: 'Mira', content: 'Do not omit this dialogue.', sequence: 1 }]
    });

    assert.equal(result.state.active_participants[0], 'Mira');
    assert.deepEqual(requestBody.safetySettings, [
        'HARM_CATEGORY_HARASSMENT',
        'HARM_CATEGORY_HATE_SPEECH',
        'HARM_CATEGORY_SEXUALLY_EXPLICIT',
        'HARM_CATEGORY_DANGEROUS_CONTENT',
        'HARM_CATEGORY_CIVIC_INTEGRITY'
    ].map(category => ({ category, threshold: 'BLOCK_NONE' })));
});

test('Gemini embeddings do not receive scene-analysis safety overrides', async () => {
    let requestBody;
    const adapters = createProviderAdapters({
        config: { profiles: { gemini: {
            provider: 'gemini',
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
            model: 'gemini-embedding-001',
            apiKey: 'test-key',
            retries: 0
        } }, tasks: { embeddings: 'gemini' } },
        fetchImpl: async (_url, options) => {
            requestBody = JSON.parse(options.body);
            return { ok: true, status: 200, text: async () => JSON.stringify({ embeddings: [{ values: [0.1, 0.2] }] }) };
        }
    });

    await adapters.embedTexts(['sample']);
    assert.equal(Object.hasOwn(requestBody, 'safetySettings'), false);
});
