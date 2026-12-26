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

## SillyTavern installation

### One-click Git installation (recommended)

1. Start SillyTavern and open **Extensions**.
2. Open **Install Extension** (in some versions this is under the Extensions menu).
3. Paste this repository URL exactly:

   `https://github.com/princesparrow2004/AmnesicEngine`

4. Install, then reload the SillyTavern page (or restart SillyTavern if it does not appear).
5. Open the **AmnesicEngine** section in the Extensions panel.

SillyTavern's Git installer requires Git to be installed on the device running the SillyTavern server. The repository root contains the extension manifest and entry points so the repository URL can be installed directly; do not paste the `extension/` subdirectory URL.

### Android / Termux backend

The SillyTavern extension and the AmnesicEngine HTTP service are two separate pieces. Installing the extension does **not** start the service.

In Termux, clone the repository into a separate directory (not inside SillyTavern's extension folder), install no extra packages, and start the service:

```sh
pkg install git nodejs-lts
git clone https://github.com/princesparrow2004/AmnesicEngine.git
cd AmnesicEngine
npm start
```

Keep this Termux session running. The default service address is `http://127.0.0.1:4317`. In the extension settings, use that address when SillyTavern and the engine run on the same Android device. If they run on different devices, configure a reachable LAN address and authentication; do not expose an unauthenticated service to the network.

### Manual installation

If the Git installer is unavailable, clone the repository into SillyTavern's current user's extension directory as `AmnesicEngine`, or use the all-users third-party extension directory. The root `manifest.json` is required for SillyTavern to detect it. Restart/reload SillyTavern after copying.

### First use

- Start the local service separately with `npm start`.
- In the AmnesicEngine extension panel, set the service URL to `http://127.0.0.1:4317` and select **Test Connection**.
- Use **Import Chat** once to archive the currently open conversation. Do not delete or clear the SillyTavern chat; import is non-destructive.
- The generation hooks then send a small recent-message window to `/v1/observe`.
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


## Episodic memory and evidence-grounded scene updates

Scene refreshes remain incremental; they do not send the entire chat to a model. When a refresh is due (the normal seven-turn interval or a detected scene shift), the server retrieves up to six historical context windows from the archived conversation, excluding the active recent-message window. The resulting evidence pack is capped at 24 original messages and is supplied to either the server-side scene provider or a selected SillyTavern Connection Profile.

Scene analysis is asked to maintain structured `events`, `relationships`, and `character_knowledge` alongside the current scene state. Event records retain participant names, facts, confidence, and source message IDs/sequences. Relationship and character-knowledge records retain their source sequences. These are stored in additive SQLite tables (`memory_events`, `memory_relationships`, and `character_knowledge`) and survive restarts.

Hybrid retrieval now includes event-index matches and resolves them back to active original archived messages. Event descriptions help connect a present-day question to an older event even when the original dialogue used different wording. Optional semantic embeddings remain useful for paraphrases that do not share event-description keywords; without an embedding provider, event, metadata, and lexical retrieval still operate.

The analyzer must cite source message IDs/sequences supplied in the evidence pack. It must not invent events or dialogue. Existing archives and immutable message revisions are not rewritten by this feature. Structured event records are populated as scene analysis produces them; this change does not perform a costly full-history LLM backfill.


Character-knowledge and relationship records also participate in retrieval. A query that matches a character's known fact or a relationship record can retrieve the original source messages, with the evidence explicitly labelled so the model can distinguish what a character knows from what is merely present in the archive. Source references resolve through the active revision head, so edited/swiped-out revisions are never returned.

Context assembly carries event/relationship/knowledge provenance alongside the original dialogue. Overlapping windows are merged, duplicate messages are emitted once, higher-priority evidence is formatted first, and the sticky-slot token budget uses a conservative character-based estimate. Prefix caching is not modified by the engine; injection remains a separate deterministic system message at the configured SillyTavern depth.

For paraphrases with little or no shared vocabulary, configure an embeddings provider and allow the background embedding job to index the archive. With embeddings disabled, retrieval still works through FTS5, metadata, and indexed episodic descriptions, but cannot guarantee semantic matching of completely unrelated wording. Existing archives are not automatically sent through a full-history LLM backfill; historical event records accumulate through evidence-grounded scene refreshes.
