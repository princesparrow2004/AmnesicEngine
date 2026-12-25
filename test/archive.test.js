import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase,importJsonl,rebuildIndexes} from '../src/index.js';
async function fixture(t,records) {
 const dir=await mkdtemp(join(tmpdir(),'amnesic-engine-')); t.after(()=>rm(dir,{recursive:true,force:true}));
 const inputPath=join(dir,'chat.jsonl'); await writeFile(inputPath,records.map(x=>JSON.stringify(x)).join('\n')+'\n');
 const opened=openDatabase(join(dir,'archive.sqlite')); t.after(()=>opened.db.close()); return {...opened,inputPath};
}
const rows=[
 {conversation_id:'chat-a',message_id:'m1',sequence:1,speaker:'Mira',content:'You always do that.',timestamp:'2026-01-01T00:00:00Z'},
 {conversation_id:'chat-a',message_id:'m2',sequence:2,speaker:'Jon',content:'Only when you are watching.',timestamp:'2026-01-01T00:00:02Z'},
 {conversation_id:'chat-a',message_id:'m3',sequence:3,speaker:'Mira',content:'That is not an answer.',timestamp:'2026-01-01T00:00:04Z'}
];
test('schema includes FTS5 and scene foundation tables',async t=>{
 const {db,capabilities}=await fixture(t,rows); assert.equal(capabilities.fts5,true);
 for(const name of ['scene_blocks','scene_states']) assert.ok(db.prepare('SELECT name FROM sqlite_master WHERE name=?').get(name));
});
test('imports exact messages in source order',async t=>{
 const {db,inputPath}=await fixture(t,rows); assert.deepEqual(await importJsonl(db,inputPath),{imported:3,skipped:0,lines:3});
 assert.deepEqual(db.prepare('SELECT source_message_id,sequence,speaker,content FROM messages ORDER BY sequence').all().map(m=>[m.source_message_id,m.sequence,m.speaker,m.content]),[['m1',1,'Mira','You always do that.'],['m2',2,'Jon','Only when you are watching.'],['m3',3,'Mira','That is not an answer.']]);
});
test('re-import is idempotent',async t=>{
 const {db,inputPath}=await fixture(t,rows); await importJsonl(db,inputPath);
 assert.deepEqual(await importJsonl(db,inputPath),{imported:0,skipped:3,lines:3}); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,3);
});
test('conflicting duplicate rolls back whole transaction',async t=>{
 const {db,inputPath}=await fixture(t,rows); await importJsonl(db,inputPath);
 const conflict=inputPath+'.conflict'; await writeFile(conflict,[JSON.stringify({...rows[0],content:'changed'}),JSON.stringify({...rows[1],message_id:'new',sequence:4})].join('\n'));
 await assert.rejects(importJsonl(db,conflict),/conflicting re-import/); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,3); await rm(conflict);
});
test('malformed JSON and missing identity fail without partial writes',async t=>{
 const {db,inputPath}=await fixture(t,rows), bad=inputPath+'.bad';
 await writeFile(bad,JSON.stringify(rows[0])+'\n{bad json}\n'); await assert.rejects(importJsonl(db,bad),/Line 2: invalid JSON/);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,0);
 const missing={...rows[0]}; delete missing.message_id; await writeFile(bad,JSON.stringify(missing));
 await assert.rejects(importJsonl(db,bad),/message_id.*required/); await rm(bad);
});
test('FTS5 search works and index can be rebuilt',async t=>{
 const {db,inputPath}=await fixture(t,rows); await importJsonl(db,inputPath);
 const hit=db.prepare("SELECT m.source_message_id FROM messages_fts f JOIN messages m ON m.id=f.rowid WHERE messages_fts MATCH 'watching'").get(); assert.equal(hit.source_message_id,'m2');
 assert.deepEqual(rebuildIndexes(db),{messages:3,ftsRows:3});
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'watching'").get().n,1);
});

test('archived source messages cannot be updated or deleted',async t=>{
 const {db,inputPath}=await fixture(t,rows); await importJsonl(db,inputPath);
 assert.throws(()=>db.prepare("UPDATE messages SET content='rewritten' WHERE source_message_id='m1'").run(),/archived messages are immutable/);
 assert.throws(()=>db.prepare("DELETE FROM messages WHERE source_message_id='m1'").run(),/archived messages are immutable/);
 assert.equal(db.prepare("SELECT content FROM messages WHERE source_message_id='m1'").get().content,'You always do that.');
});
