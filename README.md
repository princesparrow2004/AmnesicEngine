# AmnesicEngine

Evidence-first retrieval for long-form conversations. Original dialogue is the source of truth; derived indexes are rebuildable.

## Current implementation: Milestone 1 foundation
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

## Scope boundary
Hybrid/vector retrieval, RRF, context windows, sticky assembly, background scene tracking, HTTP endpoints, and the SillyTavern extension are later milestones and are not claimed as implemented.
