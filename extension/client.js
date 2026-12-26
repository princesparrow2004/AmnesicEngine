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
        metadata: { is_user: Boolean(message.is_user), is_system: Boolean(message.is_system) }
    })).filter(message => message.content.length > 0);
}

export function formatStickySlots(slots = []) {
    return slots.map(slot => {
        const title = slot.header || ('Turns ' + slot.startSequence + '–' + slot.endSequence);
        const lines = (slot.messages ?? []).map(message => message.speaker + ': ' + message.content);
        return '[Retrieved original dialogue | ' + title + ']\n' + lines.join('\n');
    }).join('\n\n');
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
