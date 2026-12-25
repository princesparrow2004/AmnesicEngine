export function rebuildIndexes(db) {
 db.exec('BEGIN IMMEDIATE');
 try {
  db.exec("INSERT INTO messages_fts(messages_fts) VALUES('rebuild'); INSERT INTO messages_fts(messages_fts,rank) VALUES('integrity-check',1);");
  db.exec('COMMIT');
  return {messages:db.prepare('SELECT COUNT(*) AS count FROM messages').get().count,ftsRows:db.prepare('SELECT COUNT(*) AS count FROM messages_fts').get().count};
 } catch(error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
}
