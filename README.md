# AmnesicEngine

Evidence-first retrieval for long-form conversations. Original dialogue is the source of truth; derived indexes are rebuildable.

## Current implementation: Milestones 1, 2, and 3
- Node.js built-in `node:sqlite`; no ORM or native addon.
- SQLite relational archive and FTS5 full-text index.
- Transactional, idempotent JSONL importer with conflicting-source detection.
- Rebuildable FTS index.
- Foundational `scene_blocks` and `scene_states` tables for later milestones.

## Requirements
Node.js 22.13.0 or newer and a Node.js distribution whose bundled SQLite includes FTS5. There are no third-party runtime dependencies.

## JSONL format
One message per line; required fields:
```json
{"conversation_id":"chat-1","message_id":"msg-1","sequence":1,"speaker":"Mira","content":"You always do that.","timestamp":"2026-01-01T00:00:00Z","metadata":{"channel":"dialogue"}}
```
Aliases: `conversationId` / `chat_id`; `messageId` / `id`; `turn_index` / `order`; `role` / `name`; `text`.

Stable conversation and message IDs plus a sequence are mandatory. Identity is never guessed from message text. Identical re-imports are skipped; a conflicting re-import aborts the entire transaction rather than overwriting history. Malformed records also abort without partial writes.

## Library usage
```js
import {openDatabase,importJsonl,rebuildIndexes} from './src/index.js';
const {db,capabilities}=openDatabase('./data/archive.sqlite');
try {
 console.log(capabilities);
 console.log(await importJsonl(db,'./exports/conversation.jsonl'));
 console.log(rebuildIndexes(db));
} finally { db.close(); }
```

Run tests with `npm test`. Tests use Node's built-in runner.

## Milestone 2 retrieval API

The retrieval pipeline is exported from `src/index.js`:

```js
import {openDatabase, retrieve, InMemoryCosineIndex} from './src/index.js';
const {db}=openDatabase('./data/archive.sqlite');
const vectors=new InMemoryCosineIndex();
// Vectors are supplied by an optional embedding adapter; the engine does not call an LLM.
vectors.add({conversationId:'chat-1',messageId:'msg-42',sequence:42,speaker:'Mira',participants:['Jon'],vector:[0.2,0.8]});
const result=await retrieve(db,{
  query:'the promise she made',
  queryVector:[0.2,0.8],
  semanticIndex:vectors,
  filters:{conversationId:'chat-1',speakers:['Mira'],tags:['argument']},
  limit:12,
  windowSize:5
});
console.log(result.rankedHits, result.windows);
db.close();
```

Any semantic adapter can replace `InMemoryCosineIndex` by implementing an async `search({queryVector, conversationId, participants, limit})` method and returning ranked records with `conversationId`, `messageId`, `sequence`, `score`, and `rank`. No embedding provider is bundled or required. The included cosine index is a portable in-memory reference backend, not a persistent vector database.

Layer A combines FTS5/BM25 and scene-block metadata candidates. Speaker, participant, conversation, timestamp, and sequence constraints are applied before fusion. Layer A and the optional semantic Layer B are fused with deterministic RRF. Metadata filters constrain lexical and semantic candidates as well as metadata candidates.

Each hit is expanded into a contiguous five-message window by default. Overlapping and adjacent windows merge; exact message text and stable source IDs are retained. An optional `expandIf({side, boundary, window, anchor})` callback lets a host-specific boundary detector expand an exchange before final merging.

## Milestone 3: sticky assembly and scene state

`assembleStickySlots(db, {conversationId, candidates, generationTurn, sceneKey, hardShift, options})` keeps retrieved windows in deterministic slots. The default TTL is four generation turns (configurable to the agreed 3–5 range); retrieving the same window updates its relevance marker but never extends its original expiry. Slot state stores stable message references and lightweight window metadata, not a second copy of dialogue. Returned excerpts are rehydrated from the immutable archive. Slot count, estimated token budget, and replacement priorities are configurable.

`createSceneStateTracker({db, analyzeState, refreshEveryTurns})` exposes a non-blocking `observe()` hot path, cached state, local signals from the last three messages, and an optional asynchronous analysis callback. The default refresh interval is seven turns; major scene-shift patterns can schedule an earlier refresh. Failed analysis leaves the last valid state available. Writes are transactional and monotonic by source turn, so stale completions cannot overwrite newer state.

## Scope boundary
HTTP endpoints and the thin SillyTavern extension remain later milestones. The semantic cosine index included here is an in-memory reference backend, not persistent vector storage. Prompt placement and host-specific In-Chat depth semantics must be validated in the integration milestone.
