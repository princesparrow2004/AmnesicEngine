export const SCHEMA_VERSION = 1;
export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, source_key TEXT NOT NULL UNIQUE, title TEXT, created_at TEXT, imported_at TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT, source_message_id TEXT NOT NULL, sequence INTEGER NOT NULL, speaker TEXT NOT NULL, content TEXT NOT NULL, timestamp TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', content_sha256 TEXT NOT NULL, imported_at TEXT NOT NULL, UNIQUE(conversation_id,source_message_id), UNIQUE(conversation_id,sequence));
CREATE INDEX IF NOT EXISTS idx_messages_conversation_sequence ON messages(conversation_id,sequence);
CREATE INDEX IF NOT EXISTS idx_messages_speaker ON messages(conversation_id,speaker,sequence);
CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(conversation_id,timestamp);
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(content,speaker,content='messages',content_rowid='id',tokenize='unicode61');
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid,content,speaker) VALUES(new.id,new.content,new.speaker); END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts,rowid,content,speaker) VALUES('delete',old.id,old.content,old.speaker); END;
CREATE TRIGGER IF NOT EXISTS messages_immutable_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT,'archived messages are immutable'); END;
CREATE TRIGGER IF NOT EXISTS messages_immutable_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT,'archived messages are immutable'); END;
CREATE TABLE IF NOT EXISTS scene_blocks(id INTEGER PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,start_sequence INTEGER NOT NULL,end_sequence INTEGER NOT NULL,label TEXT,metadata_json TEXT NOT NULL DEFAULT '{}',provenance_json TEXT NOT NULL DEFAULT '{}',created_at TEXT NOT NULL,CHECK(start_sequence<=end_sequence),UNIQUE(conversation_id,start_sequence,end_sequence));
CREATE INDEX IF NOT EXISTS idx_scene_blocks_range ON scene_blocks(conversation_id,start_sequence,end_sequence);
CREATE TABLE IF NOT EXISTS scene_states(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE RESTRICT,version INTEGER NOT NULL DEFAULT 0,source_start_sequence INTEGER,source_end_sequence INTEGER,last_updated_sequence INTEGER,state_json TEXT NOT NULL DEFAULT '{}',confidence REAL,provenance_json TEXT NOT NULL DEFAULT '{}',updated_at TEXT NOT NULL);
INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
`;
export function initializeSchema(db) { db.exec(SCHEMA_SQL); db.prepare('SELECT rowid FROM messages_fts LIMIT 0').all(); }
export function verifySQLiteCapabilities(db) {
 const version = db.prepare('SELECT sqlite_version() AS version').get().version;
 try { db.prepare('SELECT rowid FROM messages_fts LIMIT 0').all(); } catch (error) { throw new Error('SQLite ' + version + ' lacks required FTS5 support. Use a Node.js build with FTS5 enabled.', { cause: error }); }
 return { sqliteVersion: version, fts5: true };
}
