export const SCHEMA_VERSION = 7;
const BASE_SCHEMA_SQL = `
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
`;
const MIGRATIONS=[
 {version:1,apply(db){db.exec(BASE_SCHEMA_SQL);}},
 {version:2,apply(db){db.exec(`
 CREATE TRIGGER IF NOT EXISTS messages_reject_replacement BEFORE INSERT ON messages
 WHEN EXISTS(SELECT 1 FROM messages WHERE (conversation_id=NEW.conversation_id AND source_message_id=NEW.source_message_id) OR (conversation_id=NEW.conversation_id AND sequence=NEW.sequence))
 BEGIN SELECT RAISE(ABORT,'archived message identity or sequence already exists'); END;`);}},
 {version:3,apply(db){db.exec(`
 CREATE TABLE IF NOT EXISTS assembly_slots(conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,slot_index INTEGER NOT NULL CHECK(slot_index>=0),window_key TEXT NOT NULL,scene_key TEXT,message_ids_json TEXT NOT NULL,window_meta_json TEXT NOT NULL,first_turn INTEGER NOT NULL CHECK(first_turn>=0),last_relevant_turn INTEGER NOT NULL CHECK(last_relevant_turn>=0),expires_at_turn INTEGER NOT NULL CHECK(expires_at_turn>first_turn),priority REAL NOT NULL DEFAULT 0,token_cost INTEGER NOT NULL CHECK(token_cost>0),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(conversation_id,slot_index),UNIQUE(conversation_id,window_key));
 CREATE INDEX IF NOT EXISTS idx_assembly_slots_expiry ON assembly_slots(conversation_id,expires_at_turn);`);}},
 {version:4,apply(db){db.exec(`
 CREATE TABLE IF NOT EXISTS assembly_cooldowns(conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,window_key TEXT NOT NULL,cooldown_until_turn INTEGER NOT NULL,PRIMARY KEY(conversation_id,window_key));
 CREATE INDEX IF NOT EXISTS idx_assembly_cooldowns_expiry ON assembly_cooldowns(conversation_id,cooldown_until_turn);`);}},
 {version:5,apply(db){db.exec(`
 CREATE TABLE IF NOT EXISTS message_embeddings(conversation_id TEXT NOT NULL,source_message_id TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,dimensions INTEGER NOT NULL CHECK(dimensions>0),vector_json TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(conversation_id,source_message_id,provider,model),FOREIGN KEY(conversation_id,source_message_id) REFERENCES messages(conversation_id,source_message_id) ON DELETE RESTRICT);
 CREATE INDEX IF NOT EXISTS idx_message_embeddings_provider ON message_embeddings(provider,model,conversation_id);`);}},
 {version:6,apply(db){db.exec(`
 DROP TRIGGER IF EXISTS messages_reject_replacement;
 DROP TRIGGER IF EXISTS messages_immutable_update;
 DROP TRIGGER IF EXISTS messages_immutable_delete;
 DROP TRIGGER IF EXISTS messages_ai;
 DROP TRIGGER IF EXISTS messages_ad;
 DROP INDEX IF EXISTS idx_messages_conversation_sequence;
 DROP INDEX IF EXISTS idx_messages_speaker;
 DROP INDEX IF EXISTS idx_messages_timestamp;
 CREATE TABLE messages_revision_migration(
  id INTEGER PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
  source_message_id TEXT NOT NULL,
  logical_message_id TEXT NOT NULL,
  sequence INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  speaker TEXT NOT NULL,content TEXT NOT NULL,timestamp TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',content_sha256 TEXT NOT NULL,imported_at TEXT NOT NULL,
  UNIQUE(conversation_id,source_message_id),
  UNIQUE(conversation_id,sequence,revision)
 );
 INSERT INTO messages_revision_migration(id,conversation_id,source_message_id,logical_message_id,sequence,revision,speaker,content,timestamp,metadata_json,content_sha256,imported_at)
 SELECT id,conversation_id,source_message_id,source_message_id,sequence,1,speaker,content,timestamp,metadata_json,content_sha256,imported_at FROM messages;
 DROP TABLE messages;
 ALTER TABLE messages_revision_migration RENAME TO messages;
 CREATE INDEX idx_messages_conversation_sequence ON messages(conversation_id,sequence,revision);
 CREATE INDEX idx_messages_speaker ON messages(conversation_id,speaker,sequence,revision);
 CREATE INDEX idx_messages_timestamp ON messages(conversation_id,timestamp);
 CREATE TABLE message_revision_heads(
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL,
  message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision>=1),
  PRIMARY KEY(conversation_id,sequence)
 );
 INSERT INTO message_revision_heads(conversation_id,sequence,message_id,revision)
 SELECT conversation_id,sequence,id,revision FROM messages;
 CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid,content,speaker) VALUES(new.id,new.content,new.speaker); END;
 CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts,rowid,content,speaker) VALUES('delete',old.id,old.content,old.speaker); END;
 CREATE TRIGGER messages_immutable_update BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT,'archived messages are immutable'); END;
 CREATE TRIGGER messages_immutable_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT,'archived messages are immutable'); END;
 CREATE TRIGGER messages_reject_replacement BEFORE INSERT ON messages
 WHEN EXISTS(SELECT 1 FROM messages WHERE conversation_id=NEW.conversation_id AND source_message_id=NEW.source_message_id)
 BEGIN SELECT RAISE(ABORT,'archived message identity already exists'); END;
`);}},
 {version:7,apply(db){db.exec(`
 CREATE TABLE IF NOT EXISTS memory_events(
  id INTEGER PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
  event_key TEXT NOT NULL,description TEXT NOT NULL,participants_json TEXT NOT NULL DEFAULT '[]',
  facts_json TEXT NOT NULL DEFAULT '[]',source_sequences_json TEXT NOT NULL DEFAULT '[]',
  source_message_ids_json TEXT NOT NULL DEFAULT '[]',confidence REAL,updated_at TEXT NOT NULL,
  UNIQUE(conversation_id,event_key)
 );
 CREATE INDEX IF NOT EXISTS idx_memory_events_conversation ON memory_events(conversation_id);
 CREATE TABLE IF NOT EXISTS memory_relationships(
  id INTEGER PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
  character_a TEXT NOT NULL,character_b TEXT NOT NULL,relationship_json TEXT NOT NULL,
  source_sequences_json TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL,
  UNIQUE(conversation_id,character_a,character_b)
 );
 CREATE TABLE IF NOT EXISTS character_knowledge(
  id INTEGER PRIMARY KEY,conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE RESTRICT,
  character TEXT NOT NULL,fact_key TEXT NOT NULL,fact TEXT NOT NULL,known_status TEXT NOT NULL DEFAULT 'known',
  source_sequences_json TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL,
  UNIQUE(conversation_id,character,fact_key)
 );
 `);}},
]; 
export function initializeSchema(db){
 db.exec('PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=ON;');
 const existing=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get();
 if(!existing){try{db.exec("CREATE VIRTUAL TABLE temp.__amnesic_fts_probe USING fts5(value); DROP TABLE temp.__amnesic_fts_probe;");}catch(error){const version=db.prepare('SELECT sqlite_version() AS version').get().version;throw new Error('SQLite '+version+' lacks required FTS5 support. Use a Node.js build with FTS5 enabled.',{cause:error});}}
 db.exec('BEGIN IMMEDIATE');
 db.exec('PRAGMA defer_foreign_keys=ON;')
 try{
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);');
  const current=db.prepare('SELECT COALESCE(MAX(version),0) AS version FROM schema_migrations').get().version;
  if(current>SCHEMA_VERSION)throw new Error('Database schema version '+current+' is newer than this AmnesicEngine version ('+SCHEMA_VERSION+'). Upgrade the application; refusing to modify the database.');
  for(const migration of MIGRATIONS){if(!db.prepare('SELECT 1 FROM schema_migrations WHERE version=?').get(migration.version)){migration.apply(db);db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES(?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))").run(migration.version);}}
  db.exec('COMMIT');
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
}
export function verifySQLiteCapabilities(db){
 const version=db.prepare('SELECT sqlite_version() AS version').get().version;
 try{db.prepare('SELECT rowid FROM messages_fts LIMIT 0').all();}catch(error){throw new Error('SQLite '+version+' lacks required FTS5 support. Use a Node.js build with FTS5 enabled.',{cause:error});}
 const recursive=db.prepare('PRAGMA recursive_triggers').get().recursive_triggers;
 if(recursive!==1)throw new Error('SQLite recursive triggers are required to protect the immutable archive.');
 return {sqliteVersion:version,fts5:true,recursiveTriggers:true,schemaVersion:SCHEMA_VERSION};
}