export async function requestEngine(baseUrl, path, body = {}, timeoutMs = 1800, fetchImpl = globalThis.fetch) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(250, timeoutMs));
    try {
        const response = await fetchImpl(baseUrl.replace(/\/+$/, '') + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) return { ok: false, error: data.error ?? ('HTTP ' + response.status), status: response.status };
        return { ok: true, data };
    } catch (error) {
        return { ok: false, error: error.name === 'AbortError' ? 'Connection timed out.' : 'Engine unavailable.' };
    } finally {
        clearTimeout(timer);
    }
}

export function buildMessageSnapshot(chat = [], conversationId = 'active-chat', limit = Infinity) {
    const start = Math.max(0, chat.length - limit);
    return chat.slice(start).map((message, offset) => ({
        message_id: 'st-' + (start + offset),
        sequence: start + offset,
        speaker: message.is_user ? 'user' : (message.name ?? (message.is_system ? 'system' : 'assistant')),
        content: String(message.mes ?? message.content ?? ''),
        timestamp: message.send_date ?? null,
        metadata: { is_user: Boolean(message.is_user), is_system: Boolean(message.is_system), is_hidden: Boolean(message.is_system) }
    })).filter((message, offset) => message.content.length > 0 && !(chat[start + offset]?.is_system && !chat[start + offset]?.is_user && !chat[start + offset]?.name));
}

export function formatStickySlots(slots = []) {
    const seen = new Set();
    return [...slots].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || (a.startSequence ?? 0) - (b.startSequence ?? 0)).map(slot => {
        const title = slot.header || ('Turns ' + slot.startSequence + '–' + slot.endSequence);
        const evidence = (slot.evidence ?? []).map(item => item.type === 'event'
            ? 'Event evidence: ' + item.description + (item.participants?.length ? ' (' + item.participants.join(', ') + ')' : '')
            : item.type === 'character-knowledge'
                ? 'Character knowledge: ' + item.character + ' — ' + item.fact + ' [' + item.status + ']'
                : item.type === 'relationship'
                    ? 'Relationship evidence: ' + item.characters.join(' / ') + ' — ' + JSON.stringify(item.relationship)
                    : null).filter(Boolean);
        const lines = (slot.messages ?? []).filter(message => {
            const key = message.sourceMessageId ?? (message.sequence + ':' + message.speaker);
            if (seen.has(key)) return false;
            seen.add(key); return true;
        }).map(message => message.speaker + ': ' + message.content);
        if (!lines.length) return '';
        return '[Retrieved original dialogue | ' + title + ']\n' + (evidence.length ? evidence.join('\n') + '\n' : '') + lines.join('\n');
    }).filter(Boolean).join('\n\n');
}

export function insertPromptAtDepth(prompt, chat = [], depth = 3, content = '') {
    if (typeof prompt !== 'string' || !content || !Array.isArray(chat) || !chat.length) return prompt;
    const target = chat[Math.max(0, chat.length - Math.max(1, depth))];
    const anchor = String(target?.mes ?? target?.content ?? '');
    if (!anchor) return prompt;
    const index = prompt.lastIndexOf(anchor);
    if (index < 0) return prompt;
    return prompt.slice(0, index) + content + '\n\n' + prompt.slice(index);
}

function promptContent(message) {
    if (typeof message?.content === 'string') return message.content;
    if (typeof message?.mes === 'string') return message.mes;
    return null;
}
function promptRole(message) {
    if (message?.is_user || message?.role === 'user') return 'user';
    if (message?.is_system || message?.role === 'system' || message?.role === 'developer') return 'system';
    if (message?.role === 'assistant' || (!message?.is_user && !message?.is_system && message?.mes !== undefined)) return 'assistant';
    return String(message?.role ?? '');
}
export function trimArchivedPromptMessages(promptMessages, chat, archivedSequences, recentMessageCount = 40) {
    if (!Array.isArray(promptMessages) || !Array.isArray(chat) || !Array.isArray(archivedSequences)) {
        return { messages: promptMessages, removed: 0 };
    }
    const keep = Math.max(0, Number.isFinite(Number(recentMessageCount)) ? Math.floor(Number(recentMessageCount)) : 40);
    const cutoff = Math.max(0, chat.length - keep);
    const archived = new Set(archivedSequences.filter(Number.isSafeInteger));
    const queues = new Map(), totalOccurrences = new Map();
    for (let sequence = 0; sequence < chat.length; sequence++) {
        const source = chat[sequence];
        if (!source || source.is_system && !source.is_user && !source.name) continue;
        const content = String(source.mes ?? source.content ?? '');
        if (!content) continue;
        const role = source.is_user ? 'user' : (source.is_system ? 'system' : 'assistant');
        const key = role + '\\0' + content;
        totalOccurrences.set(key, (totalOccurrences.get(key) ?? 0) + 1);
        if (sequence < cutoff) {
            if (!queues.has(key)) queues.set(key, []);
            queues.get(key).push(sequence);
        }
    }
    const consumed = new Map();
    let removed = 0;
    const messages = promptMessages.filter(message => {
        const content = promptContent(message), role = promptRole(message);
        if (content === null || !['user', 'assistant'].includes(role)) return true;
        const key = role + '\\0' + content, queue = queues.get(key);
        if (!queue?.length || totalOccurrences.get(key) !== 1) return true;
        const offset = consumed.get(key) ?? 0;
        if (offset >= queue.length) return true;
        const sequence = queue[offset];
        consumed.set(key, offset + 1);
        if (archived.has(sequence)) { removed++; return false; }
        return true;
    });
    return { messages, removed, cutoff };
}
export function insertMessageAtDepth(messages, content, depth = 0) {
    if (!Array.isArray(messages) || !content) return messages;
    const safeDepth = Math.max(0, Math.min(20, Number(depth) || 0));
    messages.splice(Math.max(0, messages.length - safeDepth), 0, { role: 'system', content });
    return messages;
}


/**
 * Batch-trims only complete older turns whose every source message is
 * confirmed in the local archive. The caller supplies the archive coverage.
 */
export function trimArchivedPromptInBatches(promptMessages, chat, archivedSequences, targetActiveTurns = 40, trimBatchSize = 15) {
    if (!Array.isArray(promptMessages) || !Array.isArray(chat) || !Array.isArray(archivedSequences)) {
        return { messages: promptMessages, removed: 0, trimmed: false };
    }
    const target = Math.max(1, Math.floor(Number(targetActiveTurns) || 40));
    const batch = Math.max(1, Math.floor(Number(trimBatchSize) || 15));
    const turns = [];
    for (let sequence = 0; sequence < chat.length; sequence++) {
        const source = chat[sequence];
        if (!source || (source.is_system && !source.is_user && !source.name)) continue;
        if (source.is_user) turns.push({ sequences: [sequence] });
        else if (turns.length) turns[turns.length - 1].sequences.push(sequence);
        else turns.push({ sequences: [sequence] });
    }
    if (turns.length <= target + batch) return { messages: promptMessages, removed: 0, trimmed: false, turnCount: turns.length };
    const oldTurns = turns.slice(0, Math.max(0, turns.length - target));
    const eligible = oldTurns.flatMap(turn => turn.sequences);
    const archived = new Set(archivedSequences.filter(Number.isSafeInteger));
    // Never partially trim a turn: all of its source messages must be archived.
    const completeArchived = new Set(oldTurns.filter(turn => turn.sequences.length && turn.sequences.every(sequence => archived.has(sequence))).flatMap(turn => turn.sequences));
    if (!completeArchived.size) return { messages: promptMessages, removed: 0, trimmed: false, turnCount: turns.length };
    const safe = trimArchivedPromptMessages(promptMessages, chat, [...completeArchived], chat.length - turns[Math.max(0, turns.length - target)].sequences[0]);
    return { ...safe, trimmed: safe.removed > 0, turnCount: turns.length, eligibleCount: eligible.length };
}
