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
test('edited source appends immutable revision and advances active head',async t=>{
 const {db,inputPath}=await fixture(t,[rows[0]]);await importJsonl(db,inputPath);
 const edited=inputPath+'.edit';await writeFile(edited,JSON.stringify({...rows[0],content:'You always change the subject.'}));
 assert.deepEqual(await importJsonl(db,edited),{imported:1,skipped:0,lines:1});
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id=? AND sequence=1').get('chat-a').n,2);
 const active=db.prepare('SELECT m.content,m.revision FROM message_revision_heads h JOIN messages m ON m.id=h.message_id WHERE h.conversation_id=? AND h.sequence=1').get('chat-a');
 assert.equal(active.content,'You always change the subject.');assert.equal(active.revision,2);
 assert.equal(db.prepare('SELECT content FROM messages WHERE source_message_id=?').get('m1').content,'You always do that.');
 await rm(edited);
});
test('changed content appends a new revision and later records import normally',async t=>{
 const {db,inputPath}=await fixture(t,rows); await importJsonl(db,inputPath);
 const conflict=inputPath+'.conflict'; await writeFile(conflict,[JSON.stringify({...rows[0],content:'changed'}),JSON.stringify({...rows[1],message_id:'new',sequence:4})].join('\n'));
 assert.deepEqual(await importJsonl(db,conflict),{imported:2,skipped:0,lines:2}); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,5); await rm(conflict);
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

test('strictly rejects coerced or unsafe sequence values before writing',async t=>{
 const {db,inputPath}=await fixture(t,rows), bad=inputPath+'.bad';
 for(const sequence of ['',[],true,-1,1.5,'1x',Number.MAX_SAFE_INTEGER+1]){
  await writeFile(bad,JSON.stringify({...rows[0],sequence}));
  await assert.rejects(importJsonl(db,bad),/sequence must be a non-negative safe integer/);
 }
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,0);await rm(bad);
});
test('REPLACE cannot bypass immutable message triggers or desynchronize FTS',async t=>{
 const {db,inputPath}=await fixture(t,rows);await importJsonl(db,inputPath);
 assert.throws(()=>db.prepare("INSERT OR REPLACE INTO messages(id,conversation_id,source_message_id,sequence,speaker,content,timestamp,metadata_json,content_sha256,imported_at) SELECT id,conversation_id,source_message_id,sequence,speaker,'rewritten',timestamp,metadata_json,content_sha256,imported_at FROM messages WHERE source_message_id='m1'").run(),/archived messages are immutable|already exists/);
 assert.equal(db.prepare("SELECT content FROM messages WHERE source_message_id='m1'").get().content,'You always do that.');
 assert.equal(db.prepare("SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'rewritten'").get().n,0);
});
test('metadata key order does not create false duplicate conflicts',async t=>{
 const {db,inputPath}=await fixture(t,[{...rows[0],metadata:{z:1,a:{y:2,x:3}}}]);await importJsonl(db,inputPath);
 const reordered=inputPath+'.reordered';await writeFile(reordered,JSON.stringify({...rows[0],metadata:{a:{x:3,y:2},z:1}}));
 assert.deepEqual(await importJsonl(db,reordered),{imported:0,skipped:1,lines:1});await rm(reordered);
});
test('strips a leading UTF-8 BOM',async t=>{
 const {db,inputPath}=await fixture(t,rows), bom=inputPath+'.bom';await writeFile(bom,String.fromCharCode(0xFEFF)+JSON.stringify(rows[0]));
 assert.equal((await importJsonl(db,bom)).imported,1);await rm(bom);
});
test('rejects invalid UTF-8, malformed metadata, NUL and lone surrogates without writes',async t=>{
 const {db,inputPath}=await fixture(t,rows), bad=inputPath+'.bad';
 const {writeFile:writeBytes}=await import('node:fs/promises');
 await writeBytes(bad,Buffer.from([0x7b,0x22,0x78,0x22,0x3a,0xff,0x7d]));
 await assert.rejects(importJsonl(db,bad),/not valid UTF-8/);
 for(const record of [{...rows[0],metadata:[]},{...rows[0],metadata:null},{...rows[0],content:'a'+String.fromCharCode(0)+'b'},{...rows[0],content:String.fromCharCode(0xD800)}]){
  await writeFile(bad,JSON.stringify(record));await assert.rejects(importJsonl(db,bad),/metadata must be|NUL character|unpaired UTF-16 surrogate/);
 }
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,0);await rm(bad);
});
test('changed conversation title is rejected instead of silently ignored',async t=>{
 const {db,inputPath}=await fixture(t,rows);await importJsonl(db,inputPath);
 const changed=inputPath+'.title';await writeFile(changed,JSON.stringify({...rows[0],conversation_title:'Different title'}));
 await assert.rejects(importJsonl(db,changed),/conflicting conversation title/);await rm(changed);
});
test('FTS integrity check detects an index that no longer matches the archive',async t=>{
 const {db,inputPath}=await fixture(t,rows);await importJsonl(db,inputPath);
 db.exec("INSERT INTO messages_fts(messages_fts) VALUES('delete-all')");
 assert.throws(()=>db.exec("INSERT INTO messages_fts(messages_fts,rank) VALUES('integrity-check',1)"));
 assert.deepEqual(rebuildIndexes(db),{messages:3,ftsRows:3});
});
test('import completes its transaction before yielding control to other connection work',async t=>{
 const {db,inputPath}=await fixture(t,rows);
 const pending=importJsonl(db,inputPath);
 db.prepare("INSERT INTO conversations(id,source_key,imported_at) VALUES('other','other','now')").run();
 assert.deepEqual(await pending,{imported:3,skipped:0,lines:3});
 assert.ok(db.prepare("SELECT id FROM conversations WHERE id='other'").get());
});
