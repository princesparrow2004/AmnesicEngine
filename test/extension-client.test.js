import test from 'node:test';
import assert from 'node:assert/strict';
import { requestEngine, buildMessageSnapshot, formatStickySlots, insertPromptAtDepth } from '../extension/client.js';

test('extension skips cleanly when the local service is offline', async () => {
    const result = await requestEngine('http://127.0.0.1:4317', '/v1/observe', {}, 250, async () => { throw new Error('offline'); });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'Engine unavailable.');
});

test('extension request timeout degrades to a skipped injection', async () => {
    const result = await requestEngine('http://127.0.0.1:4317', '/v1/observe', {}, 250, async (_url, options) => new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }));
    assert.equal(result.ok, false);
    assert.equal(result.error, 'Connection timed out.');
});

test('snapshot preserves stable source IDs, sequence and exact text', () => {
    const chat = [{ is_user: true, mes: 'Exact user line' }, { name: 'Mira', mes: 'Exact reply' }];
    const snapshot = buildMessageSnapshot(chat, 'chat-a');
    assert.deepEqual(snapshot.map(m => m.message_id), ['st-0', 'st-1']);
    assert.deepEqual(snapshot.map(m => m.sequence), [0, 1]);
    assert.equal(snapshot[1].content, 'Exact reply');
});

test('sticky excerpts preserve message order and exact dialogue', () => {
    const text = formatStickySlots([{ header: 'Turns 2–3', messages: [{ speaker: 'Mira', content: 'First line' }, { speaker: 'Jon', content: 'Second line' }] }]);
    assert.ok(text.indexOf('Mira: First line') < text.indexOf('Jon: Second line'));
});

test('text-completion insertion targets the configured chat depth', () => {
    const chat = [{ mes: 'one' }, { mes: 'two' }, { mes: 'three' }, { mes: 'four' }];
    const prompt = 'one\ntwo\nthree\nfour';
    const updated = insertPromptAtDepth(prompt, chat, 2, '[retrieved]');
    assert.ok(updated.indexOf('[retrieved]') < updated.indexOf('three'));
    assert.ok(updated.startsWith('one\ntwo\n'));
});

test('extension module loads against tagged-template-only SillyTavern translation mock', async t => {
    const previous = globalThis.SillyTavern;
    const calls = [];
    const context = {
        t(strings, ...values) {
            calls.push(strings);
            return strings.reduce((out, part, index) => out + part + (values[index] ?? ''), '');
        },
        extensionSettings: {}
    };
    globalThis.SillyTavern = { getContext: () => context };
    t.after(() => { if (previous === undefined) delete globalThis.SillyTavern; else globalThis.SillyTavern = previous; });
    const extension = await import('../extension/index.js?tagged-template-contract');
    assert.equal(extension.tr('Connection timed out.'), 'Connection timed out.');
    assert.equal(calls.length, 0, 'plain strings must not be passed to ctx.t');
    context.translate = value => 'translated:' + value;
    assert.equal(extension.tr('Connected'), 'translated:Connected');
});
