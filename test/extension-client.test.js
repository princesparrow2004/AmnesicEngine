import test from 'node:test';
import assert from 'node:assert/strict';
import { requestEngine, buildMessageSnapshot, formatStickySlots, insertPromptAtDepth, trimArchivedPromptMessages, trimArchivedPromptInBatches, insertMessageAtDepth } from '../extension/client.js';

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

test('archived prompt trimming removes only exact archived old dialogue and keeps recent messages', () => {
    const chat = [
        { is_user: true, mes: 'old question' },
        { name: 'Mira', mes: 'old answer' },
        { is_user: true, mes: 'recent question' },
        { name: 'Mira', mes: 'recent answer' }
    ];
    const prompt = [
        { role: 'system', content: 'Character card and static lore' },
        { role: 'user', content: 'old question' },
        { role: 'assistant', content: 'old answer' },
        { role: 'user', content: 'recent question' },
        { role: 'assistant', content: 'recent answer' }
    ];
    const result = trimArchivedPromptMessages(prompt, chat, [0, 1], 2);
    assert.equal(result.removed, 2);
    assert.deepEqual(result.messages.map(message => message.content), ['Character card and static lore', 'recent question', 'recent answer']);
    assert.equal(prompt.length, 5, 'the source outgoing array is not mutated by the pure filter');
});

test('unarchived, mismatched, system and tool prompt messages fail open individually', () => {
    const chat = [
        { is_user: true, mes: 'old question' },
        { name: 'Mira', mes: 'old answer' },
        { is_user: true, mes: 'new question' }
    ];
    const prompt = [
        { role: 'system', content: 'prefix' },
        { role: 'user', content: 'old question' },
        { role: 'assistant', content: 'edited answer not in archive' },
        { role: 'tool', content: 'tool output' },
        { role: 'user', content: 'new question' }
    ];
    const result = trimArchivedPromptMessages(prompt, chat, [0], 1);
    assert.deepEqual(result.messages, [prompt[0], prompt[2], prompt[3], prompt[4]]);
});

test('hidden character messages are archived as dialogue while system banners are excluded', () => {
    const snapshot = buildMessageSnapshot([
        { is_system: true, name: 'Mira', mes: 'Hidden dialogue that should be archived.' },
        { is_system: true, mes: 'System notification banner.' },
        { is_user: true, mes: 'Visible user line.' }
    ], 'hidden-chat');
    assert.equal(snapshot.length, 2);
    assert.equal(snapshot[0].speaker, 'Mira');
    assert.equal(snapshot[0].metadata.is_hidden, true);
    assert.equal(snapshot[1].content, 'Visible user line.');
});

test('retrieved context can be inserted at depth zero after the recent prompt suffix', () => {
    const prompt = [{ role: 'system', content: 'prefix' }, { role: 'user', content: 'recent' }];
    insertMessageAtDepth(prompt, '[retrieved]', 0);
    assert.deepEqual(prompt.map(message => message.content), ['prefix', 'recent', '[retrieved]']);
});

test('duplicate dialogue fails open rather than risking removal of a newer identical turn', () => {
    const chat = [
        { is_user: true, mes: 'same line' },
        { is_user: true, mes: 'same line' }
    ];
    const prompt = [{ role: 'user', content: 'same line' }];
    const result = trimArchivedPromptMessages(prompt, chat, [0], 1);
    assert.equal(result.removed, 0);
    assert.deepEqual(result.messages, prompt);
});

test('server-offline archive verification leaves the outgoing prompt untouched', async () => {
    const prompt = [{ role: 'user', content: 'old line' }, { role: 'assistant', content: 'recent line' }];
    const chat = [{ is_user: true, mes: 'old line' }, { name: 'Mira', mes: 'recent line' }];
    const coverage = await requestEngine('http://127.0.0.1:4317', '/v1/archive/coverage', {
        conversationId: 'offline-chat', messages: []
    }, 250, async () => { throw new Error('offline'); });
    const outgoing = coverage.ok
        ? trimArchivedPromptMessages(prompt, chat, coverage.data.archivedSequences, 1).messages
        : prompt;
    assert.equal(coverage.ok, false);
    assert.deepEqual(outgoing, prompt);
});


test('batch trimming removes complete archived turns at threshold and preserves static prefix', () => {
    const chat = [], prompt = [{ role: 'system', content: 'static prefix' }];
    for (let turn = 0; turn < 56; turn++) {
        chat.push({ is_user: true, mes: 'user turn ' + turn }, { name: 'Mira', mes: 'assistant turn ' + turn });
        prompt.push({ role: 'user', content: 'user turn ' + turn }, { role: 'assistant', content: 'assistant turn ' + turn });
    }
    const archived = Array.from({ length: 32 }, (_, i) => i);
    const result = trimArchivedPromptInBatches(prompt, chat, archived, 40, 15);
    assert.equal(result.removed, 32);
    assert.equal(result.trimmed, true);
    assert.equal(result.messages[0].content, 'static prefix');
    assert.equal(result.messages.length, 81);
    assert.equal(prompt.length, 113, 'pure helper never mutates the original prompt');
});

test('batch trimming does nothing at or below target plus batch threshold', () => {
    const chat = [], prompt = [{ role: 'system', content: 'prefix' }];
    for (let turn = 0; turn < 55; turn++) {
        chat.push({ is_user: true, mes: 'u' + turn }, { name: 'Mira', mes: 'a' + turn });
        prompt.push({ role: 'user', content: 'u' + turn }, { role: 'assistant', content: 'a' + turn });
    }
    const result = trimArchivedPromptInBatches(prompt, chat, Array.from({ length: 30 }, (_, i) => i), 40, 15);
    assert.equal(result.removed, 0);
    assert.equal(result.trimmed, false);
    assert.deepEqual(result.messages, prompt);
});

test('batch trimming fails open if any message in an old turn is not archived', () => {
    const chat = [], prompt = [{ role: 'system', content: 'prefix' }];
    for (let turn = 0; turn < 56; turn++) {
        chat.push({ is_user: true, mes: 'unique user ' + turn }, { name: 'Mira', mes: 'unique reply ' + turn });
        prompt.push({ role: 'user', content: 'unique user ' + turn }, { role: 'assistant', content: 'unique reply ' + turn });
    }
    const result = trimArchivedPromptInBatches(prompt, chat, Array.from({ length: 31 }, (_, i) => i), 40, 15);
    assert.equal(result.removed, 0);
    assert.deepEqual(result.messages, prompt);
});
