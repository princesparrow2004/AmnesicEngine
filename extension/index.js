import { buildMessageSnapshot, formatStickySlots, insertPromptAtDepth, requestEngine } from './client.js';

const MODULE = 'amnesic_engine';
const TEMPLATE = 'third-party/AmnesicEngine';
const DEFAULTS = Object.freeze({
    enabled: true, serverUrl: 'http://127.0.0.1:4317', timeoutMs: 15000, importTimeoutMs: 120000, retrievalTimeoutMs: 15000, rawContextWindow: 40,
    depth: 3, windowSize: 5, embeddingsProfile: '', sceneProfile: '',
    embeddingsProvider: 'disabled', embeddingsUrl: '', embeddingsModel: '',
    sceneProvider: 'disabled', sceneUrl: '', sceneModel: ''
});
const runtimeKeys = { embeddings: '', sceneAnalysis: '' };
let serverProviderTasks = {};
let connectionProfiles = [];
let root = null;
let boundEvents = null;

function tr(value) {
    const ctx = SillyTavern.getContext();
    try { return typeof ctx.translate === 'function' ? ctx.translate(value) : value; } catch { return value; }
}

function settings() {
    const ctx = SillyTavern.getContext();
    ctx.extensionSettings[MODULE] = { ...DEFAULTS, ...(ctx.extensionSettings[MODULE] ?? {}) };
    return ctx.extensionSettings[MODULE];
}
function currentConversation(ctx) {
    const id = ctx.getCurrentChatId?.() ?? ctx.chatId ?? ctx.chatMetadata?.chat_id ?? 'active-chat';
    return 'st:' + String(id);
}
function providerConfig(task, allowEmptyModel = false) {
    const s = settings(), embedding = task === 'embeddings';
    const profile = embedding ? s.embeddingsProfile : s.sceneProfile;
    if (profile?.startsWith('server:')) return { profile: profile.slice(7) };
    const provider = embedding ? s.embeddingsProvider : s.sceneProvider;
    if (profile?.startsWith('st:')) return { provider, baseUrl: embedding ? s.embeddingsUrl || undefined : s.sceneUrl || undefined, model: embedding ? s.embeddingsModel : s.sceneModel, apiKey: runtimeKeys[task] || undefined, timeoutMs: s.timeoutMs };
    if (!profile && serverProviderTasks[task]) return undefined;
    if (provider === 'disabled') return null;
    if (!profile) return null;
    const baseUrl = embedding ? s.embeddingsUrl : s.sceneUrl;
    const model = embedding ? s.embeddingsModel : s.sceneModel;
    const apiKey = runtimeKeys[task];
    if (!model && !allowEmptyModel) return null;
    return { provider, baseUrl: baseUrl || undefined, model, apiKey: apiKey || undefined, timeoutMs: s.timeoutMs };
}
function updateStatus(message, state = '') {
    const element = root?.querySelector('#ae-status');
    if (!element) return;
    element.textContent = message;
    element.classList.remove('ok', 'error');
    if (state) element.classList.add(state);
    const diagnostics = root?.querySelector('.ae-diagnostics');
    if (diagnostics) diagnostics.textContent = message;
}
function showModal(title, message) {
    const modal = root?.querySelector('.ae-modal');
    if (!modal) return;
    modal.querySelector('.ae-modal-title').textContent = tr(title);
    modal.querySelector('.ae-modal-body').textContent = message;
    modal.hidden = false;
}
function hideModal() { const modal = root?.querySelector('.ae-modal'); if (modal) modal.hidden = true; }
async function requestJson(path, body = null) {
    const s = settings(), controller = new AbortController(), timer = setTimeout(() => controller.abort(), s.timeoutMs);
    try {
        const response = await fetch(s.serverUrl.replace(/\/+$/, '') + path, {
            method: body === null ? 'GET' : 'POST',
            headers: body === null ? {} : { 'Content-Type': 'application/json' },
            body: body === null ? undefined : JSON.stringify(body), signal: controller.signal
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error ?? ('HTTP ' + response.status));
        return data;
    } finally { clearTimeout(timer); }
}
function snapshot(ctx, limit = Infinity) {
    return buildMessageSnapshot(Array.isArray(ctx.chat) ? ctx.chat : [], currentConversation(ctx), limit);
}
function retrievalBody(ctx) {
    const s = settings(), messages = snapshot(ctx, 12);
    const latestUser = [...(ctx.chat ?? [])].reverse().find(message => message.is_user);
    const embeddings = providerConfig('embeddings'), sceneAnalysis = providerConfig('sceneAnalysis');
    return {
        conversationId: currentConversation(ctx), messages, query: String(latestUser?.mes ?? ''),
        generationTurn: Math.max(0, (ctx.chat ?? []).filter(message => !message.is_user && !message.is_system).length), windowSize: s.windowSize, excludeRecentTurns: s.rawContextWindow, maxSequence: Math.max(-1, (ctx.chat ?? []).length - s.rawContextWindow - 1),
        providers: { ...(embeddings ? { embeddings } : {}), ...(sceneAnalysis ? { sceneAnalysis } : {}) }
    };
}
async function getInjection(ctx) {
    const s = settings();
    if (!s.enabled || !(ctx.chat ?? []).length) return '';
    const body = retrievalBody(ctx);
    const result = await requestEngine(s.serverUrl, '/v1/observe', body, Number(s.retrievalTimeoutMs) || 15000);
    if (!result.ok) { updateStatus(tr(result.error), 'error'); return ''; }
    updateStatus(tr('Connected'), 'ok');
    return formatStickySlots(result.data.assembly?.slots ?? []);
}
async function onChatPromptReady(eventData) {
    const ctx = SillyTavern.getContext();
    if (eventData?.dryRun || !Array.isArray(eventData?.chat)) return;
    const content = await getInjection(ctx);
    if (!content || !Array.isArray(eventData.chat)) return;
    const depth = Math.max(1, Math.min(20, Number(settings().depth) || 3));
    eventData.chat.splice(Math.max(0, eventData.chat.length - depth), 0, { role: 'system', content });
}
async function onGenerateAfterData(generateData, dryRun) {
    const ctx = SillyTavern.getContext();
    if (dryRun || !generateData || typeof generateData.prompt !== 'string') return;
    const content = await getInjection(ctx);
    if (!content || typeof generateData.prompt !== 'string') return;
    const depth = Math.max(1, Math.min(20, Number(settings().depth) || 3));
    const updated = insertPromptAtDepth(generateData.prompt, ctx.chat ?? [], depth, content);
    if (updated !== generateData.prompt) generateData.prompt = updated;
}

async function importCurrentChat() {
    const ctx = SillyTavern.getContext(), messages = snapshot(ctx);
    if (!messages.length) return showModal('Import Chat', tr('No chat messages found.'));
    updateStatus(tr('Importing chat…'));
    const embeddings = providerConfig('embeddings');
    const result = await requestEngine(settings().serverUrl, '/v1/import', {
        conversationId: currentConversation(ctx), messages,
        ...(embeddings ? { providers: { embeddings } } : {})
    }, Number(settings().importTimeoutMs) || 120000);
    if (!result.ok) { updateStatus(tr(result.error), 'error'); return showModal('Import Failed', result.error); }
    const data = result.data;
    updateStatus(tr('Chat imported'), 'ok');
    const summary = tr('Imported') + ': ' + data.imported + '\n' + tr('Skipped') + ': ' + data.skipped + '\n' + tr('Embeddings') + ': ' + (data.embeddings?.embedded ?? 0) + '\n' + tr('Pending embeddings') + ': ' + (data.embeddings?.remaining ?? 0);
    showModal('Import Complete', summary);
}
async function testServer(showResult = true) {
    try {
        await requestJson('/health');
        updateStatus(tr('Connected'), 'ok');
        if (showResult) showModal('Engine', tr('Service ready.'));
    } catch (error) {
        updateStatus(error.message, 'error');
        if (showResult) showModal('Connection Failed', error.message);
    }
}
function normalizeConnectionProfiles(raw) {
    const entries = Array.isArray(raw) ? raw.map((profile, index) => [profile?.id ?? profile?.name ?? String(index), profile])
        : Object.entries(raw ?? {});
    return entries.filter(([, profile]) => profile && typeof profile === 'object').map(([id, profile]) => ({
        id: String(profile.id ?? id),
        name: String(profile.name ?? profile.title ?? id),
        api: String(profile.api ?? profile.provider ?? profile.type ?? ''),
        baseUrl: String(profile.baseUrl ?? profile.base_url ?? profile.url ?? profile.server ?? ''),
        model: String(profile.model ?? profile.model_name ?? '')
    }));
}
function providerForConnectionApi(api) {
    const value = String(api ?? '').toLowerCase();
    if (value.includes('ollama')) return 'ollama';
    if (value.includes('gemini') || value.includes('google') || value.includes('maker')) return 'gemini';
    return 'openai-compatible';
}
function applyConnectionProfile(task, profile) {
    const s = settings(), embedding = task === 'embeddings';
    const prefix = embedding ? 'embeddings' : 'scene';
    s[prefix + 'Profile'] = 'st:' + profile.id;
    s[prefix + 'Provider'] = providerForConnectionApi(profile.api);
    s[prefix + 'Url'] = profile.baseUrl;
    s[prefix + 'Model'] = profile.model;
    for (const [suffix, value] of [['provider', s[prefix + 'Provider']], ['url', profile.baseUrl], ['model', profile.model]]) {
        const field = root.querySelector('#ae-' + (embedding ? 'embedding' : 'scene') + '-' + suffix);
        if (field) field.value = value;
    }
    SillyTavern.getContext().saveSettingsDebounced();
}
async function refreshProfiles() {
    const ctx = SillyTavern.getContext();
    connectionProfiles = normalizeConnectionProfiles(ctx.extensionSettings?.connectionManager?.profiles);
    let serverProfiles = [], tasks = {};
    try {
        const data = await requestJson('/v1/providers');
        serverProfiles = data.profiles ?? [];
        tasks = data.tasks ?? {};
    } catch {}
    serverProviderTasks = tasks;
    for (const task of ['embeddings', 'sceneAnalysis']) {
        const embedding = task === 'embeddings', id = embedding ? 'ae-embedding-profile' : 'ae-scene-profile';
        const key = embedding ? 'embeddingsProfile' : 'sceneProfile';
        const providerKey = embedding ? 'embeddingsProvider' : 'sceneProvider';
        const select = root.querySelector('#' + id);
        const selected = settings()[key] ?? '';
        select.replaceChildren(new Option(tr('Disabled / None'), 'disabled'), new Option(tr('Server default'), ''));
        for (const profile of serverProfiles) select.add(new Option('Server · ' + profile.name + ' · ' + profile.provider, 'server:' + profile.name));
        for (const profile of connectionProfiles) select.add(new Option('SillyTavern · ' + profile.name + ' · ' + (profile.api || 'API'), 'st:' + profile.id));
        const serverDefaultAvailable = Boolean(tasks[task]);
        if (selected === '' && !serverDefaultAvailable && settings()[providerKey] === 'disabled') {
            settings()[key] = 'disabled';
            select.value = 'disabled';
        } else {
            select.value = selected;
            if (select.value !== selected) select.value = selected === '' && serverDefaultAvailable ? '' : 'disabled';
        }
        select.onchange = () => {
            const value = select.value;
            settings()[key] = value;
            if (value === 'disabled') settings()[providerKey] = 'disabled';
            else if (value.startsWith('st:')) {
                const profile = connectionProfiles.find(item => 'st:' + item.id === value);
                if (profile) applyConnectionProfile(task, profile);
            }
            SillyTavern.getContext().saveSettingsDebounced();
        };
    }
}
