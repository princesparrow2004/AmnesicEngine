import { renderExtensionTemplateAsync } from '../../../../scripts/extensions.js';
import { buildMessageSnapshot, formatStickySlots, insertPromptAtDepth, requestEngine } from './client.js';

const MODULE = 'amnesic_engine';
const TEMPLATE = 'third-party/AmnesicEngine';
const DEFAULTS = Object.freeze({
    enabled: true, serverUrl: 'http://127.0.0.1:4317', timeoutMs: 1800,
    depth: 3, windowSize: 5, embeddingsProfile: '', sceneProfile: '',
    embeddingsProvider: 'openai-compatible', embeddingsUrl: '', embeddingsModel: '',
    sceneProvider: 'openai-compatible', sceneUrl: '', sceneModel: ''
});
const runtimeKeys = { embeddings: '', sceneAnalysis: '' };
let root = null;
let boundEvents = null;
let lastResultKey = '';
let lastResultPromise = null;

function tr(value) { return SillyTavern.getContext().t(value); }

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
    if (profile) return { profile };
    const provider = embedding ? s.embeddingsProvider : s.sceneProvider;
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
        generationTurn: Math.max(0, (ctx.chat ?? []).filter(message => !message.is_user && !message.is_system).length), windowSize: s.windowSize,
        providers: { ...(embeddings ? { embeddings } : {}), ...(sceneAnalysis ? { sceneAnalysis } : {}) }
    };
}
async function getInjection(ctx) {
    const s = settings();
    if (!s.enabled || !(ctx.chat ?? []).length) return '';
    const body = retrievalBody(ctx), key = body.conversationId + ':' + body.generationTurn + ':' + body.query;
    if (key === lastResultKey && lastResultPromise) return lastResultPromise;
    lastResultKey = key;
    lastResultPromise = (async () => {
        const result = await requestEngine(s.serverUrl, '/v1/observe', body, s.timeoutMs);
        if (!result.ok) { updateStatus(ctx.t(result.error), 'error'); return ''; }
        updateStatus(tr('Connected'), 'ok');
        return formatStickySlots(result.data.assembly?.slots ?? []);
    })();
    return lastResultPromise;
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
    }, settings().timeoutMs);
    if (!result.ok) { updateStatus(result.error, 'error'); return showModal('Import Failed', result.error); }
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
async function refreshProfiles() {
    try {
        const data = await requestJson('/v1/providers');
        for (const id of ['ae-embedding-profile', 'ae-scene-profile']) {
            const select = root.querySelector('#' + id);
            const key = id === 'ae-embedding-profile' ? 'embeddingsProfile' : 'sceneProfile';
            const selected = settings()[key] ?? select.value;
            select.replaceChildren(new Option(tr('Server default'), ''));
            for (const profile of data.profiles ?? []) select.add(new Option(profile.name + ' · ' + profile.provider, profile.name));
            select.value = selected;
        }
    } catch {}
}
async function testProvider(task) {
    const config = providerConfig(task);
    if (!config) return showModal('Provider', tr('Select a profile or enter a model.'));
    const result = await requestEngine(settings().serverUrl, '/v1/providers/test', { task, provider: config }, settings().timeoutMs);
    showModal(result.ok ? 'Provider Ready' : 'Provider Failed', result.ok ? JSON.stringify(result.data, null, 2) : result.error);
}
function bindField(id, key, transform = value => value) {
    const element = root.querySelector('#' + id);
    if (element.type === 'checkbox') element.checked = Boolean(settings()[key]);
    else element.value = settings()[key] ?? element.value;
    element.addEventListener('change', () => {
        settings()[key] = transform(element.type === 'checkbox' ? element.checked : element.value);
        SillyTavern.getContext().saveSettingsDebounced();
    });
}
async function onActivate() {
    if (root) return;
    const ctx = SillyTavern.getContext();
    ctx.extensionSettings[MODULE] = { ...DEFAULTS, ...(ctx.extensionSettings[MODULE] ?? {}) };
    const html = await renderExtensionTemplateAsync(TEMPLATE, 'settings');
    const target = document.querySelector('#extensions_settings2') ?? document.querySelector('#extensions_settings');
    target?.insertAdjacentHTML('beforeend', html);
    root = document.querySelector('#amnesic-engine-settings');
    if (!root) return;
    for (const [id, key, transform] of [
        ['ae-enabled', 'enabled', Boolean], ['ae-server-url', 'serverUrl'], ['ae-timeout', 'timeoutMs', Number],
        ['ae-depth', 'depth', Number], ['ae-window', 'windowSize', Number],
        ['ae-embedding-profile', 'embeddingsProfile'], ['ae-scene-profile', 'sceneProfile'],
        ['ae-embedding-provider', 'embeddingsProvider'], ['ae-embedding-url', 'embeddingsUrl'], ['ae-embedding-model', 'embeddingsModel'],
        ['ae-scene-provider', 'sceneProvider'], ['ae-scene-url', 'sceneUrl'], ['ae-scene-model', 'sceneModel']
    ]) bindField(id, key, transform);
    root.querySelector('#ae-embedding-key').addEventListener('input', event => { runtimeKeys.embeddings = event.target.value; });
    root.querySelector('#ae-scene-key').addEventListener('input', event => { runtimeKeys.sceneAnalysis = event.target.value; });
    root.querySelectorAll('.ae-tab').forEach(tab => tab.addEventListener('click', () => {
        root.querySelectorAll('.ae-tab').forEach(item => item.classList.toggle('active', item === tab));
        root.querySelectorAll('.ae-panel').forEach(panel => panel.classList.toggle('active', panel.dataset.panel === tab.dataset.tab));
    }));
    root.querySelector('#ae-import-chat').addEventListener('click', () => void importCurrentChat());
    root.querySelector('#ae-test-server').addEventListener('click', () => void testServer());
    root.querySelector('#ae-refresh-status').addEventListener('click', () => void testServer());
    root.querySelector('#ae-test-embedding').addEventListener('click', () => void testProvider('embeddings'));
    root.querySelector('#ae-test-scene').addEventListener('click', () => void testProvider('sceneAnalysis'));
    root.querySelector('#ae-refresh-models').addEventListener('click', async () => {
        const config = providerConfig('embeddings', true);
        if (!config) return showModal('Models', tr('Select a provider profile or enter a model endpoint.'));
        const result = await requestEngine(settings().serverUrl, '/v1/providers/models', { task: 'embeddings', provider: config }, settings().timeoutMs);
        showModal('Available Models', result.ok ? (result.data.models ?? []).join('\n') : result.error);
    });
    root.querySelector('#ae-clear-keys').addEventListener('click', () => {
        runtimeKeys.embeddings = ''; runtimeKeys.sceneAnalysis = '';
        root.querySelector('#ae-embedding-key').value = ''; root.querySelector('#ae-scene-key').value = '';
        showModal('API Keys', tr('Direct API keys cleared.'));
    });
    root.querySelector('.ae-modal-close').addEventListener('click', hideModal);
    root.querySelector('.ae-modal').addEventListener('click', event => { if (event.target.classList.contains('ae-modal')) hideModal(); });
    void refreshProfiles();
    const { eventSource, eventTypes } = ctx;
    boundEvents = { eventSource, eventTypes };
    eventSource.on(eventTypes.CHAT_COMPLETION_PROMPT_READY, onChatPromptReady);
    eventSource.on(eventTypes.GENERATE_AFTER_DATA, onGenerateAfterData);
    void testServer(false);
}
function onClean() {
    const ctx = SillyTavern.getContext();
    if (boundEvents) {
        boundEvents.eventSource.removeListener(boundEvents.eventTypes.CHAT_COMPLETION_PROMPT_READY, onChatPromptReady);
        boundEvents.eventSource.removeListener(boundEvents.eventTypes.GENERATE_AFTER_DATA, onGenerateAfterData);
        boundEvents = null;
    }
    root?.remove();
    root = null;
    delete ctx.extensionSettings[MODULE];
    ctx.saveSettingsDebounced();
    runtimeKeys.embeddings = ''; runtimeKeys.sceneAnalysis = '';
}
export { onActivate, onClean };
