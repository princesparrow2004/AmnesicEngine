import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initializeSchema, verifySQLiteCapabilities } from './schema.js';
export function openDatabase(filename) {
 const path = resolve(filename); mkdirSync(dirname(path), { recursive: true });
 const db = new DatabaseSync(path);
 db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA recursive_triggers=ON;');
 try { initializeSchema(db); const capabilities = verifySQLiteCapabilities(db); return { db, path, capabilities }; }
 catch (error) { db.close(); throw error; }
}
