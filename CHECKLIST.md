# AmnesicEngine — Project Plan & Feature Checklist

> This document records the project's original intent and agreed direction from the initial planning conversation. It is the baseline for implementation. Do not silently replace these goals with a summary-first memory system or conflate this project with Mnemos.

## 1. Problem We Are Solving

In long-form roleplay, compressed summaries can preserve plot facts while losing the way characters actually speak, react, relate to one another, and change over time. When an AI only receives descriptions or summaries, it may reinvent dialogue and behavior instead of drawing on the original interactions.

**AmnesicEngine exists to retrieve relevant original conversation evidence**, so the active model can use actual historical messages rather than reconstructing everything from compressed descriptions.

## 2. Core Principles

- [ ] **Original messages are the source of truth.** Preserve exact message wording and the original speaker, timestamp, order, identifiers/references, and available metadata.
- [ ] **Retrieve; do not rewrite history.** The engine's primary job is finding and returning original messages, not generating replacement memories.
- [ ] **Evidence before interpretation.** Results should expose the actual messages supporting a claim or answer.
- [ ] **Character voice is demonstrated through examples.** Retrieve real dialogue, not merely fixed adjective lists or generated voice descriptions.
- [ ] **Preserve change over time.** Do not flatten a character's evolving voice, relationships, or behavior into a timeless profile.
- [ ] **Model/provider independence.** The core engine must not depend on one LLM vendor, embedding provider, or model.
- [ ] **Standalone first.** SillyTavern is an integration/client, not the engine itself.
- [ ] **Data integrity.** Never silently delete, rewrite, discard, or lose imported original messages.
- [ ] **No summary-first architecture.** Summaries may be optional navigation aids, but never become authoritative replacements for original evidence.
- [ ] **Hybrid retrieval.** Do not make vector search the whole system; combine complementary retrieval methods.

## 3. Planned Capabilities

### A. Original Conversation Archive
- [ ] Import and retain original conversation messages.
- [ ] Preserve exact text, speaker identity, timestamps, ordering, stable message references, and available source metadata.
- [ ] Keep the original archive independent from indexes, embeddings, summaries, and other derived data.
- [ ] Make indexing/re-indexing rebuildable from the preserved source records.
- [ ] Ensure derived-data failures cannot corrupt or erase source messages.
- [ ] Provide safe handling for duplicate imports and updates without silently overwriting conflicting source data.

### B. Multi-Method Retrieval
- [ ] Lexical/full-text search for exact words, phrases, names, and distinctive expressions.
- [ ] Semantic search for conceptually related passages even when wording differs.
- [ ] Metadata filters such as speaker/character, time range, conversation, topic, and event where available.
- [ ] Chronological retrieval to reconstruct what happened and in what order.
- [ ] Conversation-level context expansion: include nearby messages when an isolated hit would lose meaning.
- [ ] Combine and rank results from multiple retrieval methods rather than relying on one score or index.
- [ ] Return stable references to the original messages and make it possible to retrieve the exact source text again.

### C. Character Voice Retrieval
- [ ] Retrieve authentic examples of a character speaking.
- [ ] Find examples across different emotional and situational contexts (for example: angry, affectionate, embarrassed, evasive, sarcastic, uncertain).
- [ ] Surface characteristic vocabulary, phrasing, syntax, rhythm, and dialogue habits through original examples.
- [ ] Distinguish how a character speaks to different people or in different relationships.
- [ ] Preserve chronological context so voice and behavior changes can be observed over time.
- [ ] Avoid treating a character as having one fixed, unchanging voice profile.
- [ ] Return enough surrounding dialogue to understand the interaction, not just disconnected one-line quotations.

### D. Events, Relationships, and Continuity
- [ ] Retrieve historical interactions relevant to a person, relationship, topic, event, or callback.
- [ ] Reconstruct sequences of events from original messages in chronological order.
- [ ] Support small details and callbacks, not only major plot events.
- [ ] Show the evidence and its context so the consuming model can distinguish established events from uncertain interpretations.

### E. Evidence-Oriented Querying
- [ ] Accept natural-language retrieval requests through a replaceable query/interpreter layer.
- [ ] Translate a query into retrieval operations and filters without making the LLM the memory database.
- [ ] Return source messages, references, ordering, and relevant context.
- [ ] Keep interpretation separate from retrieved evidence; do not present generated inferences as verbatim historical facts.
- [ ] Allow a caller to inspect why a result was retrieved where practical.

### F. SillyTavern Integration and Context Injection
- [ ] Provide a separate integration that can retrieve relevant history for an active roleplay turn.
- [ ] Inject retrieved original excerpts into a predictable, dedicated context section.
- [ ] Keep dynamic retrieval content after stable system, character, and lore instructions where the host's prompt layout permits.
- [ ] Avoid changing retrieved excerpts unnecessarily between generations when the same retrieval remains relevant.
- [ ] Make retrieval deterministic for the same query and conversation/index state where practical.
- [ ] Allow the integration to be disabled or disconnected without breaking the original chat or normal SillyTavern prompt construction.
- [ ] Keep the engine usable independently of SillyTavern.

## 4. Cache-Aware Design Requirements

Retrieval/indexing itself happens outside the model request and does not directly consume prompt tokens. **Injected excerpts do become part of the prompt** and can affect provider-side prompt/prefix caching.

- [ ] Separate the local retrieval-result cache from provider-side prompt caching.
- [ ] Keep stable prompt content ahead of dynamic retrieval content where possible.
- [ ] Use a predictable retrieval section and stable formatting.
- [ ] Make result ordering and selection deterministic for equivalent inputs and unchanged archive/index state.
- [ ] Avoid needless re-retrieval or replacement of still-relevant excerpts.
- [ ] Make retrieval cache invalidation explicit when the query, source data, or index changes.
- [ ] Measure token cost and context budget before injection; define truncation/selection behavior that does not corrupt stored source messages.
- [ ] Do not promise provider cache hits: cache behavior, prefix rules, minimum lengths, and TTLs are controlled by each provider and may differ.

## 5. Architectural Direction (Agreed So Far)

- [ ] Build an independent retrieval engine with its own archive/storage, indexes, and retrieval cache.
- [ ] Keep original source records separate from all derived representations (full-text indexes, embeddings, optional summaries, ranking metadata).
- [ ] Treat AI as an optional query interpreter and consumer of retrieved evidence, not as the authoritative memory store.
- [ ] Use a hybrid retrieval pipeline: lexical + semantic + metadata filtering + chronological/context expansion.
- [ ] Keep provider-specific integrations behind replaceable interfaces.
- [ ] Keep SillyTavern integration separate from the core engine.
- [ ] Prefer an architecture that can be operated and tested standalone before adding host integrations.

## 6. Explicit Non-Goals / Guardrails

- [ ] Do not turn AmnesicEngine into Mnemos or merge the two projects.
- [ ] Do not make generated summaries the canonical memory store.
- [ ] Do not replace original dialogue with paraphrases or generated character profiles.
- [ ] Do not make vector embeddings the sole search/retrieval mechanism.
- [ ] Do not make the core engine dependent on SillyTavern or a specific model/provider.
- [ ] Do not silently discard source data to satisfy an index, token, or storage limit.
- [ ] Do not inject retrieved history indiscriminately; retrieval must be relevant and budget-aware.

## 7. Decisions Still Open — Do Not Assume

These questions were not settled in the initial discussion and must be decided before committing to implementation choices:

- [ ] Supported import formats and the first source adapters.
- [ ] Storage/database technology and whether the first version is local-only or supports remote access.
- [ ] Embedding provider strategy, optionality, and local-model support.
- [ ] Exact retrieval ranking/fusion strategy and relevance evaluation method.
- [ ] Query interpreter design and whether/when an LLM is needed.
- [ ] Message identity and deduplication rules across imports and source updates.
- [ ] Context expansion defaults and configurable limits.
- [ ] Context-injection format and SillyTavern extension/API approach.
- [ ] Configuration/UI, operational interface, and deployment model.
- [ ] Privacy, encryption, backup, export, and retention controls.
- [ ] Performance targets and test datasets/benchmarks.

## 8. Development and Regression-Test Expectations

- [ ] Convert each accepted feature into an explicit implementation checklist item.
- [ ] Add regression tests for every implemented checklist item.
- [ ] Test exact source-text preservation and source-reference correctness.
- [ ] Test that re-indexing or embedding failures do not alter or lose archived messages.
- [ ] Test lexical, semantic, metadata, chronological, and context-expanded retrieval independently and in combination.
- [ ] Test character-voice retrieval across emotional contexts, interlocutors, and time periods.
- [ ] Test deterministic retrieval and cache invalidation.
- [ ] Test token-budget handling and context injection without modifying archived messages.
- [ ] Test standalone operation without SillyTavern and without any one provider.
- [ ] Update this document as decisions are made; distinguish agreed requirements from proposed or deferred features.

---

**Baseline status:** The initial project direction is implemented incrementally. Completed work and remaining gates are tracked in the milestone sections below.


## 9. Additional Roleplay Retrieval Requirements (Agreed)

The following requirements were added in the follow-up architecture discussion. They refine the retrieval pipeline and SillyTavern integration; they do not replace the original-message-first principles above.

### A. Contiguous Context Windows
- [ ] Treat a search hit as an anchor into the conversation, not as a standalone retrieval result.
- [ ] Return a contiguous context window around each anchor; default to 3–5 consecutive messages, with five as the initial default.
- [ ] Include source turn/message range and scene label when known (for example: `Turns 840–844 | Rainy Rooftop`).
- [ ] Preserve each message's speaker, exact text, and original ordering.
- [ ] Expand beyond the default window when needed to avoid cutting off a meaningful exchange or scene boundary.
- [ ] Merge overlapping or adjacent windows and deduplicate messages before context assembly.
- [ ] Keep window boundaries configurable; do not assume every scene or conversational exchange has a fixed length.

### B. Scene/Topic Metadata Index
- [ ] Add a lightweight metadata index alongside lexical and semantic indexes.
- [ ] Initially derive metadata for configurable blocks, with 15–20 messages as the starting target rather than a rigid boundary.
- [ ] Track available/inferred present characters, location, emotional tone, key objects, events, and topics.
- [ ] Preserve links from each metadata block to its exact underlying message range.
- [ ] Treat inferred tags as uncertain metadata, not as authoritative facts; retain provenance/confidence where practical.
- [ ] Allow scene boundaries and block sizes to adapt when a scene changes before or after the target block size.
- [ ] Combine BM25 lexical results, metadata-tag results, and semantic-embedding results using Reciprocal Rank Fusion (RRF) as the agreed initial fusion approach.
- [ ] Keep character, relationship, chronological, and event filters available to refine candidate retrieval.
- [ ] Evaluate false positives and retrieval quality; RRF combines rankings but does not itself guarantee correct emotional or scene interpretation.

### C. Sticky, Cache-Aware SillyTavern Injection
- [ ] Support a SillyTavern adapter that can inject retrieved verbatim windows at configurable insertion depth.
- [ ] Use depth 3–4 as the initial proposed/default integration target, subject to validation against SillyTavern's actual prompt ordering and extension APIs.
- [ ] Aim to leave the system prompt, character card, and approximately the top 35 raw-history messages unchanged by retrieval injection, where the host prompt layout permits.
- [ ] Give each retrieved window an independent sticky lifetime of three subsequent generation turns by default.
- [ ] Track window identity, first retrieval turn, last relevance, remaining TTL, and source message range.
- [ ] Keep a still-relevant window stable during its TTL instead of replacing the retrieval set on every generation.
- [ ] Do not extend TTL merely because a window was retrieved again; define explicit relevance/refresh rules to prevent indefinite retention.
- [ ] Separate maintaining existing sticky windows from discovering new windows as the scene evolves.
- [ ] Permit urgent new evidence to enter while respecting the context budget and avoiding needless churn.
- [ ] Make TTL, insertion depth, protected raw-history region, and retrieval budget configurable.
- [ ] Treat cache preservation as an optimization, not a guarantee: provider-side cache hits depend on provider-specific prefix, prompt, minimum-size, and TTL behavior.

### D. Regression Tests for These Requirements
- [ ] A hit at a known message returns the expected contiguous 3–5-message window with correct speakers and ordering.
- [ ] Context expansion includes enough adjacent messages to preserve an exchange when the default window would cut it off.
- [ ] Overlapping/adjacent windows merge without duplicate messages or reordered dialogue.
- [ ] Scene/metadata blocks link to the correct original message ranges.
- [ ] Metadata uncertainty/provenance is retained and inferred tags are not exposed as certain historical facts.
- [ ] BM25, semantic, and metadata rankings are fused through RRF deterministically for unchanged inputs.
- [ ] Retrieval tests include emotional-subtext queries, synonym queries, exact phrase queries, and hard negative/false-positive cases.
- [ ] Sticky windows remain stable for their configured three-generation TTL when still relevant.
- [ ] Expired or irrelevant windows are removed according to explicit rules; repeated retrieval does not silently make TTL infinite.
- [ ] New scene topics can discover new windows without needlessly replacing still-relevant sticky windows.
- [ ] SillyTavern injection depth and protected-history behavior are tested against supported host versions.
- [ ] Prompt/cache tests verify stable prompt sections remain byte-for-byte stable where expected, without claiming provider cache hits.


## 10. Hot-Path, Storage, and Assembly Refinements (Agreed)

These requirements refine the retrieval architecture and the earlier cache-aware injection requirements. They are intended to keep ordinary roleplay turns fast while preserving contextual quality.

### A. Decoupled Asynchronous Scene State Tracking
- [ ] Keep rich scene-state analysis out of the generation hot path; ordinary retrieval/generation must not wait for an LLM scene-analysis call.
- [ ] Maintain a compact cached scene state with, at minimum: `active_participants`, `current_tension`, `unresolved_threads`, and `emotional_register`.
- [ ] Refresh the richer scene state asynchronously every configurable 5–10 turns by default.
- [ ] Trigger an earlier asynchronous refresh when local detection identifies a major scene/location/participant shift.
- [ ] On intermediate turns, combine the cached scene state with fast local heuristics, including entity/character matching and lightweight pattern matching over the last three messages, to form immediate retrieval queries.
- [ ] Ensure a failed, delayed, or unavailable background refresh never blocks ordinary retrieval or generation; continue with the last valid state and local signals.
- [ ] Track scene-state version, source turn/range, last-updated turn, and confidence/provenance so stale or inferred state is not silently treated as certain fact.
- [ ] Apply completed background updates atomically; never expose partially updated scene state.
- [ ] Prevent overlapping background refresh jobs from racing or overwriting a newer state with an older result.
- [ ] Make refresh interval and shift-detection policy configurable.

### B. Two Physical Index Layers (Conceptual Retrieval Capabilities Remain Separate)
- [ ] Use a SQLite relational layer with FTS5 as the initial Layer A for original message records and structured metadata.
- [ ] Layer A must support lexical/BM25 search, speaker and participant filtering, chronological queries, and scene/topic metadata filtering through relational columns and indexes.
- [ ] Keep stable references from every indexed record to the immutable original message archive.
- [ ] Use a separate vector index as Layer B for semantic similarity over messages and/or context windows.
- [ ] Pre-filter semantic candidates by conversation and, when useful, character/participant constraints to reduce out-of-character results.
- [ ] Fuse Layer A and Layer B results using the agreed ranking/fusion policy (initially RRF), then apply context-window expansion, merging, and deduplication.
- [ ] Keep the five conceptual retrieval capabilities (lexical, semantic, character/relationship, chronological, metadata/scene) even though they share two physical index layers.
- [ ] Benchmark SQLite-vec against an alternative local cosine-search implementation before selecting the vector backend; do not treat the specific extension/library as settled.
- [ ] Validate Android/Termux compatibility, database portability, index rebuildability, performance on large chats, and behavior when vector indexing is unavailable.
- [ ] Ensure vector/index failures degrade retrieval capability without corrupting or losing original messages.

### C. Stage 6 — Assembly Cache & Stability Guardrail
- [ ] Add an explicit cache/stability guardrail to Stage 6 (context assembly).
- [ ] Use slot-based sticky injection: assign stable slots/identities to retrieved context windows so small ranking fluctuations do not reorder or replace the prompt section every turn.
- [ ] Give each injected window a configurable 3–5 generation-turn TTL by default; retain a still-relevant window in its slot until expiry or a defined hard topic/scene shift.
- [ ] Define hard topic-shift invalidation explicitly; do not evict windows on minor wording or query fluctuations.
- [ ] Allow genuinely important new evidence to enter without unnecessarily reshuffling existing sticky slots; enforce a deterministic replacement policy when the context budget is full.
- [ ] Keep injection at configurable low depth, initially targeting SillyTavern In-Chat depth 3–4, positioned immediately before the final 3–4 raw messages where the host API/order permits.
- [ ] Aim to keep the system prompt, character card, and approximately the first 35 raw-history messages unchanged by dynamic retrieval injection.
- [ ] Verify actual SillyTavern depth semantics and prompt ordering against supported versions; do not assume depth numbers map identically across host versions or APIs.
- [ ] Keep dynamic retrieval content out of the stable prompt prefix wherever possible. Treat cache preservation as best-effort, not a guarantee of DeepSeek or any other provider cache hit.
- [ ] Make slot count, TTL, insertion depth, protected history region, and context budget configurable.
- [ ] Record assembly decisions (retained, added, replaced, expired, or invalidated windows) for diagnostics without logging or rewriting source dialogue.

### D. Regression Tests for These Refinements
- [ ] Verify that ordinary turns use cached state and local heuristics without waiting for a background LLM call.
- [ ] Verify scheduled refresh occurs at the configured 5–10-turn interval and major scene shifts can trigger an earlier refresh.
- [ ] Verify refresh failure/latency leaves the last valid state usable and does not block retrieval.
- [ ] Verify atomic state updates and protection against stale background jobs overwriting newer state.
- [ ] Verify all Layer A retrieval functions work through SQLite/FTS5 and structured SQL filters.
- [ ] Verify Layer B semantic search respects conversation and optional character pre-filters.
- [ ] Verify retrieval remains useful and safe when vector indexing is disabled or unavailable.
- [ ] Benchmark indexing and query latency on representative large roleplay archives, including Android/Termux targets.
- [ ] Verify small score/rank fluctuations do not change sticky slot contents or ordering within the TTL.
- [ ] Verify a hard topic/scene shift invalidates only the windows covered by the explicit policy.
- [ ] Verify TTL expiry, deterministic replacement under budget pressure, and no duplicate context windows.
- [ ] Verify injection position relative to the final raw messages and protected prompt sections using actual supported SillyTavern prompt layouts.
- [ ] Verify the stable prompt prefix remains unchanged where expected; do not assert that a provider cache hit is guaranteed.


## 11. Recommended Incremental Implementation Order (Agreed)

Implementation should proceed through four gated milestones. Each milestone must ship its regression tests and pass them before work advances to the next milestone. Keep the scope incremental; do not build all layers at once.

### Milestone 1 — Immutable Archive and JSONL Importer
- [x] Define the initial SQLite schema for `conversations`, `messages`, `messages_fts`, `scene_blocks`, and `scene_states`.
- [x] Preserve imported source messages immutably, including exact text, speaker, ordering, timestamps, stable source identifiers, and available metadata.
- [x] Implement an idempotent `.jsonl` importer: importing the same source again must not create duplicate messages or silently overwrite conflicting source records.
- [x] Implement rebuildable full-text and structured-index routines from the preserved archive.
- [x] Keep scene-block and scene-state tables available in the foundational schema, even though their active population/update workflows arrive in later milestones.
- [x] Add tests for schema constraints, exact message preservation, ordering, stable identity, repeat imports, conflicting duplicates, malformed input handling, and safe index rebuilds.
- [x] **Milestone gate:** all archive/import/index regression tests pass; derived-index failures cannot corrupt source records.

### Milestone 2 — Hybrid Retrieval, RRF Fusion, and Contiguous Window Builder
- [ ] Implement Layer A retrieval using SQLite FTS5/BM25 plus metadata, speaker/participant, conversation, and chronological filters.
- [ ] Define a pluggable Layer B cosine-similarity interface so the vector backend can be selected or replaced independently.
- [ ] Combine Layer A and Layer B rankings with deterministic Reciprocal Rank Fusion (RRF).
- [ ] Expand each selected hit into a five-message contiguous context window by default, preserving exact source messages and their order.
- [ ] Merge overlapping/adjacent windows and deduplicate by stable source-message identity.
- [ ] Preserve source ranges/references and expand windows when necessary to avoid cutting off a meaningful exchange.
- [ ] Add tests for each retrieval path independently, filters, cosine-provider substitution, deterministic RRF, context expansion, overlap merging, deduplication, and source-reference fidelity.
- [ ] **Milestone gate:** hybrid retrieval and window-builder regression tests pass, including hard negatives and deterministic repeatability.

### Milestone 3 — Stage 6 Slot-Based Sticky Assembler and Asynchronous Scene Tracker
- [ ] Implement a deterministic slot manager for retrieved context windows, with configurable sticky TTL (initial target: 3–5 generation turns).
- [ ] Preserve slot identity/order across small ranking fluctuations; do not reset TTL merely because the same window is retrieved again.
- [ ] Implement explicit hard scene/topic-shift invalidation, deterministic slot replacement, and context/token-budget enforcement.
- [ ] Implement the non-blocking background Scene State Tracker, refreshing on its configured turn interval or detected major scene shifts.
- [ ] Use cached state and fast local signals on the generation hot path; background analysis must never block ordinary retrieval or generation.
- [ ] Apply state refreshes through atomic, versioned writes and prevent stale jobs from overwriting newer state.
- [ ] Add tests for slot stability, TTL lifecycle, hard-shift invalidation, deterministic budget replacement, asynchronous refresh scheduling, fallback on refresh failure, atomic writes, and stale-job races.
- [ ] **Milestone gate:** assembly and scene-tracker regression tests pass; the hot path remains independent of slow/background analysis.

### Milestone 4 — Local HTTP REST Service and Thin SillyTavern Client Extension
- [x] Implement the standalone `node:http` service in `src/server/`, with loopback binding by default and an explicit opt-in for remote binding.
- [x] Expose JSON routes: `GET /health`, `POST /v1/import`, `POST /v1/retrieve`, `POST /v1/assemble`, `POST /v1/observe`, and `GET/POST /v1/state`.
- [x] Add provider profile discovery and test/model routes without returning credentials.
- [x] Add `npm start` CLI startup and graceful SIGINT/SIGTERM shutdown.
- [x] Add optional OpenAI-compatible embedding and chat-completion adapters, Ollama-compatible routing, and Gemini REST support.
- [x] Persist optional vectors in a separate schema-v5 derived table keyed by provider/model; do not duplicate or mutate archived source messages.
- [x] Keep provider calls optional; no-provider operation retains archive, FTS5 retrieval, sticky assembly, and local scene-state heuristics.
- [x] Build the thin extension in `extension/` with manifest, settings, client helpers, AMOLED styling, compact tabs/action strip, and centered dark result modal.
- [x] Hook `CHAT_COMPLETION_PROMPT_READY` and `GENERATE_AFTER_DATA`; insert excerpts at configurable In-Chat depth using recent-message anchors.
- [x] Skip injection on server offline, timeout, malformed responses, or missing text-completion anchors.
- [x] Keep direct API keys in page memory only; keep server-profile secrets out of diagnostics, health output, extension settings, and chat/archive metadata.
- [x] Add node:test coverage for HTTP lifecycle/routes, no-provider operation, timeout/offline fallback, credential redaction, schema migration, and prompt insertion.
- [x] Run the complete suite on Node.js 22 and 24; CI run #51894665119 passed both jobs with 69 tests and zero failures, including extension module syntax validation.
- [x] Add adapter success tests for OpenAI-compatible embeddings/chat completions, Ollama model discovery, Gemini embeddings, derived vector persistence, and semantic retrieval through the HTTP route.
- [x] Verify the required prompt event names, payload shapes, awaited listener behavior, template renderer, and context helpers against SillyTavern 1.19.1 source.
- [x] Fix SillyTavern tagged-template translation: use `ctx.translate(value)` when available and fall back to the raw string; never call `ctx.t(plainString)`.
- [x] Add schema-v6 immutable per-turn revisions and a separate `message_revision_heads` table; preserve all previous rows and advance active heads transactionally on swipe/edit imports.
- [x] Exclude superseded revisions from lexical FTS, semantic candidate resolution, metadata retrieval, context-window construction, and sticky-slot rehydration.
- [x] Exclude the recent raw prompt buffer using `excludeRecentTurns`, `maxSequence`, or `maxTurn`, including context-window expansion and explicit anchor assembly.
- [x] Prefer newer equal-priority evidence when replacing full sticky slots; merge overlapping and adjacent candidate windows before slot assignment.
- [x] Increase extension retrieval timeout to 15 seconds and full-chat import timeout to 120 seconds; remove turn-result caching so failed lookups and swipes/regenerations are retried.
- [x] Parse bracketed IPv6 Host headers, support bearer-token protection for remote binding, warn when remote binding is enabled without a token, and document Android/LAN `AMNESIC_CORS_ORIGINS` setup.
- [x] Add regression tests for the strict tagged-template SillyTavern mock, swipe/edit revisions across turns, superseded-text exclusion across retrieval layers, recent-turn cutoff, and equal-score newer slot replacement.
- [x] Run the full suite and extension syntax check on Node.js 22 and 24; CI run #51896654391 passed both jobs (75 tests, zero failures).
- [ ] **Milestone gate:** code and automated regression gate passed; live narrow-screen SillyTavern UI validation and live provider interoperability remain manual acceptance checks.

#### UI design language — adapted from NexusMemory and Mnemos
- [x] Use an AMOLED-friendly near-black foundation with theme-aware text, cyan/blue primary accents, and orange/amber attention states.
- [x] Keep settings compact and mobile-first with horizontal feature tabs, a primary action strip, and grouped collapsible sections.
- [x] Use a centered dark modal with a dim overlay, clear close affordance, independently scrollable content, and mobile sizing.
- [ ] Verify visual layout, focus behavior, and popup scrolling in an actual narrow-screen SillyTavern session.

#### Network and model configuration
- [x] Keep provider configuration optional and separate Embeddings from Scene Analysis task routing.
- [x] Support named server-side Connection Profiles, direct provider request configuration, OpenAI-compatible endpoints, Gemini REST, and local Ollama.
- [x] Expose endpoint, model, masked API key, timeout, bounded retry, provider test, and model discovery controls.
- [x] Redact credentials and avoid storing direct API keys in browser settings or archive data.
- [ ] Verify provider interoperability against live OpenAI-compatible, Gemini, and Ollama endpoints.

### Cross-Milestone Delivery Rules
- [ ] Every milestone includes its regression tests in the same delivery; do not defer tests to a later milestone.
- [ ] Do not start the next milestone until the current milestone's tests pass.
- [ ] Preserve all original archive data across migrations, index rebuilds, and milestone transitions.
- [ ] Update this checklist with implementation status, test coverage, and any explicitly deferred decisions as each milestone is completed.



## 12. Runtime and Dependency Constraint (Agreed)

- [ ] Implement the engine in **Node.js**, using the built-in `node:sqlite` module for the relational archive and SQLite FTS5 layer.
- [ ] Keep the installation free of native C/C++ build dependencies: no required `node-gyp`, compiler toolchain, native addon compilation, or platform-specific binary build step.
- [ ] Prefer Node.js built-ins and portable JavaScript packages; every third-party dependency must be justified against the zero-native-build requirement.
- [ ] Treat the vector/cosine Layer B backend as pluggable, but do not select a backend that makes native compilation a mandatory install prerequisite. Evaluate a portable pure-JavaScript implementation first; remote/provider-backed embeddings may remain optional adapters, not runtime requirements.
- [ ] Do not assume that the presence of `node:sqlite` guarantees every desired SQLite feature. At startup/initialization, verify the runtime's SQLite version and required FTS5 capabilities, and fail with a clear actionable diagnostic if unavailable.
- [ ] Define and document the minimum supported Node.js version based on the actual `node:sqlite` API and tested runtime matrix; verify Android/Termux compatibility as part of the project test matrix.
- [ ] Add CI checks that install and run the project without a compiler toolchain or native addon build step, and test archive/FTS5 behavior on supported Node.js versions.
- [ ] Keep the archive readable and exportable through standard SQLite tooling; do not make proprietary/native vector extensions necessary to recover source messages.

**Implementation consequence:** Milestone 1 uses Node.js `node:sqlite` directly. Milestone 2's vector layer must preserve the no-native-build constraint; benchmarking may compare portable implementations, but a native extension such as sqlite-vec cannot become a mandatory dependency.



## 13. Implementation Progress

### Milestone 1 — Complete
- [x] Node.js `node:sqlite` schema and FTS5 archive foundation implemented.
- [x] Original message rows protected by SQLite triggers against update and deletion.
- [x] Transactional, idempotent JSONL importer implemented with stable identity and conflict rollback.
- [x] Rebuildable FTS5 index routine implemented.
- [x] Regression tests cover schema, exact source preservation/order, idempotency, conflict rollback, malformed input, FTS search/rebuild, and archive immutability.
- [x] GitHub Actions passed on Node.js 22 and 24 without native dependencies.
- [x] **Milestone 1 gate passed.**

Implementation PR: [#1 — Milestone 1: immutable archive and JSONL importer](https://github.com/princesparrow2004/AmnesicEngine/pull/1)

**Boundary:** Milestone 1 was merged into `main` in PR #1. Its initial implementation is now receiving the separate integrity-hardening pass in Milestone 1.1. Milestone 2 remains open and must not merge until the hardening gate passes.


## 14. Milestone 1.1 — Archive Integrity Hardening

- [x] Enable recursive SQLite triggers and add a schema-level BEFORE INSERT guard against identity/sequence replacement.
- [x] Add schema migration tracking/enforcement and reject databases created by a newer application version.
- [x] Validate FTS5 before creating a new persistent schema and return an actionable capability error.
- [x] Validate sequence values without JavaScript coercion; reject unsafe numeric IDs and require large IDs as strings.
- [x] Complete file decoding and record validation before opening a transaction on the caller-owned connection.
- [x] Strip an initial UTF-8 BOM and reject malformed UTF-8, unpaired surrogates, and NUL text that SQLite TEXT/FTS cannot safely round-trip.
- [x] Reject malformed metadata instead of silently replacing it with an empty object.
- [x] Canonicalize nested metadata keys for stable message hashes.
- [x] Reject conflicting conversation titles rather than silently retaining stale metadata.
- [x] Verify FTS index integrity against the external-content archive; do not treat external-content row counts as proof of index health.
- [x] Add regression tests for replacement attacks, coercive sequences, metadata key ordering, BOM/encoding/text edge cases, title conflicts, FTS corruption, and transaction interleaving.
- [x] Run the full regression suite on Node.js 22.24 and 24.24; all 15 archive tests pass on both versions (CI run 51813285834).
- [x] Review Milestone 2 against the hardened schema; preserve the Milestone 1.1 archive implementation while integrating retrieval.
- [ ] **Combined gate:** archive integrity and retrieval regression suites must pass together on Node.js 22 and 24 before PR #2 can merge.

**Implementation branch:** `milestone-1.1-archive-integrity`.

**Important import constraint:** the importer currently buffers and validates the JSONL input before its synchronous transaction. This intentionally prevents an asynchronous read from holding a transaction open on a shared connection. Very large-file streaming with a dedicated staging connection is deferred until it can preserve that isolation guarantee without unbounded memory use.


## 15. Milestone 2 — Hybrid Retrieval Implementation

- [x] SQLite FTS5/BM25 lexical retrieval with conversation, speaker, timestamp, sequence, participant, and scene-tag filters.
- [x] Pluggable semantic-search interface and portable pure-JavaScript in-memory cosine reference backend.
- [x] Deterministic Reciprocal Rank Fusion across lexical, metadata, and semantic rankings.
- [x] Five-message contiguous context windows with source references, expansion, overlap merging, and deduplication.
- [x] Retrieval regression tests for individual paths, filters, cosine adapter substitution, RRF, context windows, and archive source fidelity.
- [x] Preserve Milestone 1.1 schema, importer, archive triggers, FTS integrity checks, and strict validation; do not restore the pre-hardening archive files from the feature branch.
- [x] Combined Node.js 22 and 24 CI verification against hardened `main` (CI run #51; both jobs passed).
- [x] Merge PR #2 into `main` (merge commit `b8e98f589a1a7453cf6bea231f205039c5b3f746`).

Implementation branch: `milestone-2-hybrid-retrieval`.


## 16. Milestone 3 — Stage 6 Slot-Based Sticky Assembler & Asynchronous Scene Tracker

- [x] Add a versioned SQLite migration for persistent sticky-slot identities and source-message references; do not duplicate archived dialogue into the slot cache.
- [x] Implement deterministic slot assignment, stable ordering, configurable slot count/TTL/token budget, and exact-source rehydration.
- [x] Keep TTL fixed from initial insertion; retrieval refreshes relevance diagnostics but never silently extends expiry.
- [x] Implement explicit hard-shift and scene-key invalidation, expiry cleanup, and deterministic priority-based replacement.
- [x] Record retained/added/replaced/expired/invalidated/evicted decisions for diagnostics.
- [x] Implement a non-blocking Scene State Tracker with cached compact state, last-three-message local signals, configurable interval (default seven turns), and early major-shift detection.
- [x] Keep rich analysis behind an optional asynchronous provider callback; local fallback remains available and generation never waits for it.
- [x] Persist scene state atomically with monotonic turn/version guards; ignore stale completions and preserve last valid state on failure.
- [x] Add regression tests for lexical multi-token matching, explicit quoted phrases, conversation-window reuse, stable anchor identity across context-window changes, slot stability/TTL/invalidation/budget replacement, asynchronous scheduling/failure, and stale-job protection.
- [x] Run combined Node.js 22 and 24 CI (run #64; both jobs passed, including the superseded-refresh race regression) and preserve archive integrity.
- [x] **Milestone 3 gate:** all Stage 6 and prior archive/retrieval tests pass on Node.js 22 and 24 after stress-audit fixes.

Implementation branch: `milestone-3-sticky-assembler-scene-tracker`.

**Milestone 3 boundary:** this stage provides the standalone engine's deterministic assembler and asynchronous state tracker. SillyTavern prompt placement/depth validation and the thin client extension remain in Milestone 4; no provider cache-hit guarantee is made.


## 17. Milestone 3 Stress-Audit Hardening (PR #4 follow-up)

- [x] Carry the fused RRF score onto each context window so normal `retrieve()` results can compete for sticky slots.
- [x] Save completed scene analyses before coalescing the newest pending observation; never discard useful results solely because a later observation arrived.
- [x] Add an expiry cooldown so an expired candidate cannot be reinserted in the same turn.
- [x] Reject oversized candidates before any slot eviction; retain existing slots when the new candidate cannot fit.
- [x] Use OR token matching for ordinary unquoted multi-word questions while preserving explicitly quoted phrase semantics.
- [x] Merge overlapping candidate windows before slot assignment.
- [x] Refresh priority for retained slots without resetting their original TTL.
- [x] Catch database-read failures inside the scene refresh lifecycle and allow later refreshes to recover.
- [x] Supply deterministic sequence fallbacks for scene-state source ranges when messages omit sequence.
- [x] Support host rewind/branch turns without treating lower turn numbers as stale writes.
- [x] Add end-to-end `retrieve() → assembleStickySlots()` coverage and regression tests for each reproduced stress case.
- [x] Run the full suite on Node.js 22 and 24 (CI run #75; both jobs passed).
- [x] **Stress-audit gate:** all blockers and reproduced secondary cases pass on both supported Node versions.
