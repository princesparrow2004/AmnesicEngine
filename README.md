# AmnesicEngine

Evidence-first retrieval for long-form conversations. Original dialogue is the source of truth; derived indexes are rebuildable.

## Runtime

- Node.js 22.13 or newer with built-in `node:sqlite` and FTS5.
- Zero third-party runtime dependencies; HTTP uses `node:http`.
- Default database: `./data/amnesic-engine.sqlite`.
- Default bind: `127.0.0.1:4317`. Remote binding requires `AMNESIC_ALLOW_REMOTE=1`; set `AMNESIC_BEARER_TOKEN` to require authentication. Without a token, startup prints a prominent LAN-exposure warning.

Start the service:

```sh
npm start
```

The service creates the database and applies schema migrations automatically.

## Optional provider configuration

The engine works without providers. Lexical retrieval, archive import, sticky assembly, and local scene heuristics remain available with no external API.

Configure named server-side profiles through `AMNESIC_PROVIDER_CONFIG`. Keep this value and all API keys out of source control:

```sh
export AMNESIC_PROVIDER_CONFIG='{
  "profiles": {
    "embeddings": {
      "provider": "openai-compatible",
      "baseUrl": "https://api.openai.com/v1",
      "model": "text-embedding-3-small",
      "apiKey": "YOUR_API_KEY"
    },
    "scene": {
      "provider": "ollama",
      "baseUrl": "http://127.0.0.1:11434/v1",
      "model": "qwen2.5:7b"
    }
  },
  "tasks": {
    "embeddings": "embeddings",
    "sceneAnalysis": "scene"
  }
}'
npm start
```

Supported adapters:
- OpenAI-compatible `POST /embeddings` and `POST /chat/completions`.
- Ollama's OpenAI-compatible `/v1` endpoints; model discovery uses `/api/tags`.
- Gemini REST batch embeddings and `generateContent`.

A profile is a named server-side provider configuration. Direct provider settings may be sent per request for local testing or extension use; direct API keys are not written to extension settings, chat metadata, archive records, or request logs. Provider timeouts are bounded and transient failures use a small retry budget. Embeddings are stored separately in the derived `message_embeddings` table, keyed by provider and model.

## Immutable message revisions

Schema version 6 adds an active-revision head for each `(conversation_id, sequence)`. Imported dialogue rows are never edited or deleted: when a swipe or edit changes a turn, the importer appends a new row with an incremented revision and advances the separate `message_revision_heads` pointer in the same transaction. Previous source text remains in the archive for audit and export.

Lexical FTS, semantic retrieval, metadata retrieval, context-window expansion, and sticky-slot rehydration resolve through the active head. Superseded text is preserved but is not eligible for memory retrieval or prompt injection. Existing schema-v5 archives are migrated transactionally; source row IDs, FTS rowids, and persisted embeddings are retained.

## HTTP API

All routes return JSON. The default server accepts loopback clients; browser CORS is restricted to loopback origins unless an exact origin is added to `AMNESIC_CORS_ORIGINS` (comma-separated exact origins). For Android/LAN browser access, add the SillyTavern page origin, e.g. `http://192.168.1.20:8000`, and bind to the LAN interface with `AMNESIC_HOST=0.0.0.0 AMNESIC_ALLOW_REMOTE=1`. Set `AMNESIC_BEARER_TOKEN` and configure the extension/client to send `Authorization: Bearer <token>` before exposing the service beyond loopback. Never expose an unauthenticated engine to an untrusted network.

| Route | Method | Purpose |
|---|---|---|
| `/health` | GET | Service and configured-profile status |
| `/v1/import` | POST | Import JSONL text or a messages array |
| `/v1/retrieve` | POST | Hybrid retrieval and sticky-slot assembly |
| `/v1/assemble` | POST | Assemble slots from archived message IDs |
| `/v1/observe` | POST | Import recent messages, update scene state asynchronously, retrieve and assemble |
| `/v1/state` | GET/POST | Read cached state or submit an observation |
| `/v1/providers` | GET | List redacted provider profile names |
| `/v1/providers/test` | POST | Test an embedding or scene-analysis provider |
| `/v1/providers/models` | POST | List provider models |

Example:

```sh
curl -X POST http://127.0.0.1:4317/v1/import \
  -H 'Content-Type: application/json' \
  -d '{"jsonl":"{\\"conversation_id\\":\\"chat-1\\",\\"message_id\\":\\"m1\\",\\"sequence\\":1,\\"speaker\\":\\"Mira\\",\\"content\\":\\"You always do that.\\"}"}'
```

For `/v1/import`, send either `{"jsonl":"..."}` or `{"conversationId":"chat-1","messages":[{"message_id":"m1","sequence":1,"speaker":"Mira","content":"..."}]}`. Message IDs and sequence values should remain stable across calls. Re-importing unchanged content is idempotent; changed content at an existing turn appends an immutable revision and advances that turn's active head.

## SillyTavern extension

The thin client is in `extension/`:
- `manifest.json`, `index.js`, `settings.html`, `style.css`, and transport helpers in `client.js`.
- Copy the folder to `data/<user>/extensions/third-party/AmnesicEngine` in SillyTavern, then reload extensions.
- Start the local service separately with `npm start`.
- Use **Import Chat** once to archive the current conversation. The generation hooks then send a small recent-message window to `/v1/observe`.
- Chat Completion uses `CHAT_COMPLETION_PROMPT_READY`; Text Completion uses `GENERATE_AFTER_DATA`. Retrieved excerpts are inserted at the configured In-Chat depth (default 3) immediately before the matching recent message anchor. If the anchor is unavailable, injection is skipped.
- If the service is offline or times out, the extension skips retrieval and normal generation continues.

The extension stores only non-secret connection fields in SillyTavern extension settings. Direct API keys stay in page memory until reload. Server-side profiles should be preferred for persistent provider configuration.

## Archive and retrieval library

The core public API is exported from `src/index.js`:

```js
import { openDatabase, importJsonl, retrieve, assembleStickySlots } from './src/index.js';

const { db } = openDatabase('./data/amnesic-engine.sqlite');
try {
    await importJsonl(db, './exports/conversation.jsonl');
    const result = await retrieve(db, { query: 'the promise she made', filters: { conversationId: 'chat-1' } });
    const assembled = assembleStickySlots(db, {
        conversationId: 'chat-1',
        candidates: result.windows,
        generationTurn: 12
    });
    console.log(assembled.slots);
} finally {
    db.close();
}
```

Original messages are immutable. FTS5 and embeddings are derived indexes; the archive remains the source of truth. The semantic index is optional and provider/model-specific. A provider outage degrades retrieval to lexical and metadata search.

Run the full regression suite with `npm test`. CI covers Node.js 22 and 24.
