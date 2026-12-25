export {openDatabase} from './db/database.js';
export {initializeSchema,verifySQLiteCapabilities,SCHEMA_VERSION} from './db/schema.js';
export {importJsonl} from './archive/import-jsonl.js';
export {rebuildIndexes} from './archive/rebuild-indexes.js';

export {retrieve,searchLexical,searchMetadata,InMemoryCosineIndex,cosineSimilarity,reciprocalRankFusion,buildContextWindows} from './retrieval/index.js';
