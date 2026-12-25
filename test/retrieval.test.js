import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase,importJsonl,searchLexical,searchMetadata,InMemoryCosineIndex,cosineSimilarity,reciprocalRankFusion,buildContextWindows,retrieve} from '../src/index.js';
const records=[
 ['m1','Mira','The rain has stopped.'],
 ['m2','Jon','You promised you would stay.'],
 ['m3','Mira','I remember every promise.'],
 ['m4','Jon','I did not say I would leave.'],
 ['m5','Mira','That is exactly what you implied.'],
 ['m6','Jon','The rooftop is not a courtroom.'],
 ['m7','Mira','Then stop putting me on trial.'],
 ['m8','Jon','I am trying to explain.']
].map(([message_id,speaker,content],i)=>({conversation_id:'chat-a',message_id,sequence:i+1,speaker,content,timestamp:'2026-01-01T00:00:'+String(i*5).padStart(2,'0')+'Z'}));
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'amnesic-m2-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'chat.jsonl');await writeFile(file,records.map(r=>JSON.stringify(r)).join('\n')+'\n');
 const {db}=openDatabase(join(dir,'archive.sqlite'));t.after(()=>db.close());await importJsonl(db,file);
 db.prepare('INSERT INTO scene_blocks(conversation_id,start_sequence,end_sequence,label,metadata_json,provenance_json,created_at) VALUES(?,?,?,?,?,?,?)').run('chat-a',2,7,'Rainy Rooftop',JSON.stringify({participants:['Mira','Jon'],location:'Rooftop',emotional_tone:'tense',tags:['argument'],topics:['promise']}),JSON.stringify({source:'test-fixture',confidence:0.9}),new Date().toISOString());
 return db;
}
test('Layer A lexical search returns ranked exact source messages and applies filters',async t=>{
 const db=await fixture(t);const hits=searchLexical(db,{query:'promise',filters:{conversationId:'chat-a',speakers:['Mira'],minSequence:1,maxSequence:8}});
 assert.deepEqual(hits.map(h=>h.source_message_id),['m3']);assert.equal(hits[0].content,'I remember every promise.');assert.equal(hits[0].source,'lexical');
 assert.deepEqual(searchLexical(db,{query:'promise',filters:{conversationId:'missing'}}),[]);
});
test('Layer A metadata retrieval filters scene tags and participants',async t=>{
 const db=await fixture(t);const hits=searchMetadata(db,{filters:{conversationId:'chat-a',tags:['argument'],participants:['Mira']}});
 assert.deepEqual(hits.map(h=>h.source_message_id),['m2','m3','m4','m5','m6','m7']);
 assert.equal(hits[0].sceneBlock.label,'Rainy Rooftop');assert.equal(hits[0].sceneBlock.provenance.confidence,0.9);
 assert.deepEqual(searchMetadata(db,{filters:{conversationId:'chat-a',tags:['spaceship']}}),[]);
});
test('cosine similarity handles normalized, zero, and invalid vectors',()=>{
 assert.equal(cosineSimilarity([1,0],[1,0]),1);assert.equal(cosineSimilarity([1,0],[0,1]),0);assert.equal(cosineSimilarity([0,0],[1,0]),0);
 assert.throws(()=>cosineSimilarity([1],[1,2]),/equal length/);
});
test('pluggable in-memory cosine index ranks vectors and prefilters conversation/participants',async()=>{
 const index=new InMemoryCosineIndex().add({conversationId:'chat-a',messageId:'m2',sequence:2,speaker:'Jon',participants:['Mira'],vector:[1,0]}).add({conversationId:'chat-a',messageId:'m3',sequence:3,speaker:'Mira',participants:['Jon'],vector:[0.8,0.2]}).add({conversationId:'chat-b',messageId:'x1',sequence:1,speaker:'Jon',participants:['Mira'],vector:[1,0]});
 const hits=await index.search({queryVector:[1,0],conversationId:'chat-a',participants:['Mira']});assert.deepEqual(hits.map(h=>h.messageId),['m2','m3']);
 assert.equal((await index.search({queryVector:[1,0]}))[0].conversationId,'chat-a');
});
test('RRF fuses independent rankings deterministically and deduplicates identities',()=>{
 const a=[{conversation_id:'c',source_message_id:'a',sequence:1,source:'lexical'},{conversation_id:'c',source_message_id:'b',sequence:2,source:'lexical'}];
 const b=[{conversation_id:'c',source_message_id:'b',sequence:2,source:'semantic'},{conversation_id:'c',source_message_id:'a',sequence:1,source:'semantic'}];
 const first=reciprocalRankFusion([a,b],{k:10});const second=reciprocalRankFusion([a,b],{k:10});
 assert.deepEqual(first,second);assert.equal(first.length,2);assert.equal(first[0].rrfScore,first[1].rrfScore);assert.deepEqual(first.map(x=>x.source_message_id),['a','b']);
});
test('context windows return five consecutive original messages around each hit',async t=>{
 const db=await fixture(t);const windows=buildContextWindows(db,[{conversation_id:'chat-a',source_message_id:'m4'}]);
 assert.equal(windows.length,1);assert.equal(windows[0].header,'Turns 2–6 | Rainy Rooftop');
 assert.deepEqual(windows[0].messages.map(m=>m.sourceMessageId),['m2','m3','m4','m5','m6']);
 assert.equal(windows[0].messages[1].content,'I remember every promise.');
});
test('overlapping and adjacent windows merge and deduplicate by source identity',async t=>{
 const db=await fixture(t);const windows=buildContextWindows(db,[{conversation_id:'chat-a',source_message_id:'m3'},{conversation_id:'chat-a',source_message_id:'m6'}]);
 assert.equal(windows.length,1);assert.deepEqual(windows[0].messages.map(m=>m.sourceMessageId),records.map(r=>r.message_id));
 assert.deepEqual(windows[0].anchorMessageIds,['m3','m6']);
});
test('window builder expands across an exchange boundary when requested',async t=>{
 const db=await fixture(t);const windows=buildContextWindows(db,[{conversation_id:'chat-a',source_message_id:'m2'}],{windowSize:3,expandIf:({side,boundary})=>side==='after'&&boundary.content.includes('did not say')});
 assert.deepEqual(windows[0].messages.map(m=>m.sourceMessageId),['m1','m2','m3','m4']);
});
test('hybrid retrieve combines lexical, metadata, and semantic candidates without changing archive',async t=>{
 const db=await fixture(t);const before=db.prepare('SELECT COUNT(*) AS n FROM messages').get().n;
 const index=new InMemoryCosineIndex().add({conversationId:'chat-a',messageId:'m7',sequence:7,speaker:'Mira',participants:['Jon'],vector:[1,0]});
 const result=await retrieve(db,{query:'promise',queryVector:[1,0],semanticIndex:index,filters:{conversationId:'chat-a',tags:['argument']},limit:10});
 assert.ok(result.rankedHits.some(h=>h.source_message_id==='m7'));assert.ok(result.rankedHits.some(h=>h.source_message_id==='m3'));
 assert.ok(result.windows.length>0);assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,before);
 assert.equal(result.diagnostics.semantic,1);
});

test('retrieve accepts a replaceable semantic provider implementing the search contract',async t=>{
 const db=await fixture(t);let received;
 const adapter={async search(args){received=args;return [{conversationId:'chat-a',messageId:'m8',sequence:8,score:0.99,rank:1}];}};
 const result=await retrieve(db,{query:'promise',queryVector:[0.1,0.9],semanticIndex:adapter,filters:{conversationId:'chat-a'},limit:5});
 assert.deepEqual(received.queryVector,[0.1,0.9]);assert.equal(received.conversationId,'chat-a');
 assert.ok(result.rankedHits.some(h=>h.source_message_id==='m8'));
});
