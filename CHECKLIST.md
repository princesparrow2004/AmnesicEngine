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

**Baseline status:** Planning only. This file records the initial project direction; it does not claim that any feature has been implemented. Architecture and technology choices remain open until discussed and agreed.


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
