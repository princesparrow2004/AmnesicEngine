import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase,importJsonl,searchLexical,buildContextWindows,assembleStickySlots,createSceneStateTracker,retrieve,InMemoryCosineIndex,searchEvents,searchCharacterMemory} from '../src/index.js';
import {formatStickySlots} from '../extension/client.js';
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'amnesic-stage6-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'chat.jsonl');
 const rows=Array.from({length:12},(_,i)=>({conversation_id:'chat-stage6',message_id:'m'+(i+1),sequence:i+1,speaker:i%2?'Jon':'Mira',content:i===8?'Hours later, Mira returned to the rooftop.':'A preserved line of dialogue number '+(i+1)+(i===0?'. The rain stopped.':''),timestamp:'2026-01-01T00:00:00Z'}));
 await writeFile(file,rows.map(r=>JSON.stringify(r)).join('\n'));
 const {db}=openDatabase(join(dir,'archive.sqlite'));t.after(()=>db.close());await importJsonl(db,file);return {db,rows};
}
test('multi-word lexical queries match non-adjacent tokens',async t=>{
 const {db}=await fixture(t);const hits=searchLexical(db,{query:'rain stopped',filters:{conversationId:'chat-stage6'}});
 assert.deepEqual(hits.map(h=>h.source_message_id),['m1']);
});
test('explicitly quoted lexical phrases retain phrase semantics',async t=>{
 const {db}=await fixture(t);
 assert.equal(searchLexical(db,{query:'"rain stopped"',filters:{conversationId:'chat-stage6'}}).length,1);
 assert.equal(searchLexical(db,{query:'"rain A preserved"',filters:{conversationId:'chat-stage6'}}).length,0);
});
test('context windows reuse the loaded conversation rows across merged ranges',async t=>{
 const {db}=await fixture(t);const windows=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m3'},{conversation_id:'chat-stage6',source_message_id:'m10'}],{windowSize:1});
 assert.equal(windows.length,2);assert.deepEqual(windows.map(w=>w.messages[0].sourceMessageId),['m3','m10']);
});
test('slot assembler retains identity and does not reset TTL on repeated retrieval',async t=>{
 const {db}=await fixture(t),[window]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}]);
 const first=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:10,sceneKey:'roof'});
 const again=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:11,sceneKey:'roof'});
 assert.equal(first.slots[0].windowKey,again.slots[0].windowKey);assert.equal(first.slots[0].expiresAtTurn,14);assert.equal(again.slots[0].expiresAtTurn,14);
 assert.deepEqual(again.actions.retained,[first.slots[0].windowKey]);
 assert.equal(again.slots[0].messages[0].content,window.messages[0].content);
});
test('slot expires at TTL boundary',async t=>{
 const {db}=await fixture(t),[window]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}]);
 assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:2,options:{ttl:3}});
 const result=assembleStickySlots(db,{conversationId:'chat-stage6',generationTurn:5,options:{ttl:3}});
 assert.equal(result.slots.length,0);assert.equal(result.actions.expired.length,1);
});
test('hard scene shift invalidates existing sticky slots',async t=>{
 const {db}=await fixture(t),[window]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}]);
 assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:1,sceneKey:'old'});
 const shifted=assembleStickySlots(db,{conversationId:'chat-stage6',generationTurn:2,sceneKey:'new'});
 assert.equal(shifted.slots.length,0);assert.equal(shifted.actions.invalidated.length,1);
});
test('higher-priority evidence deterministically replaces a full slot',async t=>{
 const {db}=await fixture(t),[a]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m2'}]),[b]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m10'}]);
 const first=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...a,priority:1}],generationTurn:1,options:{slotCount:1,maxTokens:1000}});
 const next=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...b,priority:10}],generationTurn:2,options:{slotCount:1,maxTokens:1000}});
 assert.notEqual(next.slots[0].windowKey,first.slots[0].windowKey);assert.equal(next.actions.replaced.length,1);
 assert.ok(next.slots[0].messages.length>0);
});
test('scene tracker schedules provider analysis off the observe hot path',async t=>{
 const {db,rows}=await fixture(t);let release,calls=0;
 const tracker=createSceneStateTracker({db,analyzeState:async()=>{calls++;await new Promise(resolve=>{release=resolve;});return {state:{active_participants:['Mira','Jon'],current_tension:true,unresolved_threads:['promise'],emotional_register:'tense'},confidence:0.9,provenance:{source:'test'}};}});
 const immediate=tracker.observe({conversationId:'chat-stage6',turn:8,messages:rows.slice(0,3)});
 assert.equal(immediate.refreshScheduled,true);assert.deepEqual(immediate.state,{});assert.equal(calls,0);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);release();
 const saved=await tracker.waitForIdle('chat-stage6');assert.equal(saved.state.current_tension,true);assert.equal(saved.version,1);
});
test('scene tracker uses cached state between refreshes and triggers on a major shift',async t=>{
 const {db,rows}=await fixture(t);let calls=0;
 const tracker=createSceneStateTracker({db,refreshEveryTurns:7,analyzeState:async({turn})=>{calls++;return {state:{turn},confidence:0.8};}});
 tracker.observe({conversationId:'chat-stage6',turn:1,messages:rows.slice(0,2)});await tracker.waitForIdle('chat-stage6');
 assert.equal(tracker.observe({conversationId:'chat-stage6',turn:3,messages:rows.slice(0,3)}).refreshScheduled,false);
 assert.equal(tracker.observe({conversationId:'chat-stage6',turn:4,messages:rows.slice(7,10)}).refreshScheduled,true);
 await tracker.waitForIdle('chat-stage6');assert.equal(calls,2);
});
test('failed refresh preserves the last valid scene state',async t=>{
 const {db,rows}=await fixture(t);let fail=false;
 const tracker=createSceneStateTracker({db,analyzeState:async({turn})=>{if(fail)throw Error('provider offline');return {state:{turn},confidence:0.7};}});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:1,messages:rows.slice(0,2)});fail=true;
 assert.equal(tracker.observe({conversationId:'chat-stage6',turn:8,messages:rows.slice(0,3)}).state.turn,1);
 await tracker.waitForIdle('chat-stage6');assert.equal(tracker.getState('chat-stage6').state.turn,1);
 assert.match(tracker.observe({conversationId:'chat-stage6',turn:9,messages:rows.slice(0,3)}).lastError,/provider offline/);
});
test('newer scene refresh wins over a delayed older completion',async t=>{
 const {db,rows}=await fixture(t);let release;
 const tracker=createSceneStateTracker({db,analyzeState:async({turn})=>{if(turn===5)await new Promise(resolve=>{release=resolve;});return {state:{turn},confidence:0.9};}});
 const older=tracker.refreshNow({conversationId:'chat-stage6',turn:5,messages:rows.slice(0,5)});
 await new Promise(resolve=>setImmediate(resolve));
 tracker.observe({conversationId:'chat-stage6',turn:6,messages:rows.slice(0,6)});
 release();const completed=await older;await tracker.waitForIdle('chat-stage6');
 assert.equal(completed.write.saved,true);assert.equal(completed.state.turn,5);assert.equal(tracker.getState('chat-stage6').state.turn,6);
});
test('local scene signals use only the last three messages',async t=>{
 const {db,rows}=await fixture(t),tracker=createSceneStateTracker({db});
 const result=tracker.observe({conversationId:'chat-stage6',turn:1,messages:[{speaker:'Ghost',content:'I love you.'},...rows.slice(0,3)]});
 assert.deepEqual(result.localSignals.active_participants,['Mira','Jon']);
 assert.equal(result.localSignals.emotional_register.includes('affection'),false);
});

test('sticky identity survives a changed context window around the same anchor',async t=>{
 const {db}=await fixture(t);
 const [wide]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}],{windowSize:5});
 const [narrow]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}],{windowSize:3});
 const first=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[wide],generationTurn:20});
 const next=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[narrow],generationTurn:21});
 assert.equal(next.slots[0].windowKey,first.slots[0].windowKey);
 assert.deepEqual(next.actions.retained,[first.slots[0].windowKey]);
 assert.deepEqual(next.slots[0].messages.map(m=>m.sourceMessageId),wide.messages.map(m=>m.sourceMessageId));
});
test('lowering the configured slot or token budget evicts weakest slots deterministically',async t=>{
 const {db}=await fixture(t);
 const [a]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m2'}]);
 const [b]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m10'}]);
 assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...a,priority:1},{...b,priority:2}],generationTurn:1,options:{slotCount:2,maxTokens:1000}});
 const result=assembleStickySlots(db,{conversationId:'chat-stage6',generationTurn:2,options:{slotCount:1,maxTokens:1}});
 assert.equal(result.slots.length,0);
 assert.equal(result.actions.evicted.length,2);
});

test('retrieve scores flow into the assembler and allow real retrieval to replace a full slot',async t=>{
 const {db}=await fixture(t);
 const first=await retrieve(db,{query:'rain',filters:{conversationId:'chat-stage6'},limit:10});
 assert.ok(first.windows[0].score>0);
 const initial=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:first.windows,generationTurn:1,options:{slotCount:1,maxTokens:1000}});
 const semantic=new InMemoryCosineIndex().add({conversationId:'chat-stage6',messageId:'m9',sequence:9,speaker:'Mira',participants:['Jon'],vector:[1,0]});
 const next=await retrieve(db,{query:'rooftop',queryVector:[1,0],semanticIndex:semantic,filters:{conversationId:'chat-stage6'},limit:10});
 const replaced=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:next.windows,generationTurn:2,options:{slotCount:1,maxTokens:1000}});
 assert.notEqual(replaced.slots[0].windowKey,initial.slots[0].windowKey);
 assert.equal(replaced.actions.replaced.length,1);
});
test('expired windows enter cooldown instead of reappearing in the same assembly call',async t=>{
 const {db}=await fixture(t),[window]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}]);
 assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:1,options:{ttl:2,cooldownTurns:1}});
 const expired=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:3,options:{ttl:2,cooldownTurns:1}});
 assert.equal(expired.slots.length,0);assert.deepEqual(expired.actions.expired.length,1);assert.equal(expired.actions.cooldownSkipped.length,1);
 const stillCooling=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:4,options:{ttl:2,cooldownTurns:1}});
 assert.equal(stillCooling.slots.length,0);
 const eligible=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[window],generationTurn:5,options:{ttl:2,cooldownTurns:1}});
 assert.equal(eligible.slots.length,1);
});
test('oversized candidate is skipped without evicting existing slots',async t=>{
 const {db}=await fixture(t),[a]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m2'}]),[b]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m10'}]);
 const seeded=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...a,score:2},{...b,score:1}],generationTurn:1,options:{slotCount:2,maxTokens:1000}});
 const oversized={...buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}])[0],messages:Array.from({length:200},(_,i)=>({sourceMessageId:'x'+i,speaker:'Mira',content:'x'.repeat(100)})),score:100};
 const after=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[oversized],generationTurn:2,options:{slotCount:2,maxTokens:1000}});
 assert.deepEqual(after.slots.map(s=>s.windowKey),seeded.slots.map(s=>s.windowKey));
 assert.equal(after.actions.skippedOversized.length,1);
});
test('overlapping candidates collapse to one sticky slot',async t=>{
 const {db}=await fixture(t),[a]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m5'}],{windowSize:5}),[b]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m6'}],{windowSize:5});
 const result=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[a,b],generationTurn:1,options:{slotCount:4}});
 assert.equal(result.slots.length,1);
 assert.equal(result.slots[0].messages.length,new Set([...a.messages,...b.messages].map(m=>m.sourceMessageId)).size);
});
test('retained slot priority is refreshed without resetting its TTL',async t=>{
 const {db}=await fixture(t),[a]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m2'}]),[b]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m10'}]);
 const first=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...a,score:1}],generationTurn:1,options:{slotCount:1,maxTokens:1000}});
 const retained=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...a,score:10}],generationTurn:2,options:{slotCount:1,maxTokens:1000}});
 assert.equal(retained.slots[0].priority,10);assert.equal(retained.slots[0].expiresAtTurn,first.slots[0].expiresAtTurn);
 const next=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...b,score:5}],generationTurn:3,options:{slotCount:1,maxTokens:1000}});
 assert.equal(next.slots[0].windowKey,retained.slots[0].windowKey);
});
test('tracker saves a completed analysis then coalesces many newer observations',async t=>{
 const {db,rows}=await fixture(t);let release,calls=0;
 const tracker=createSceneStateTracker({db,analyzeState:async({turn})=>{calls++;if(turn===1)await new Promise(resolve=>{release=resolve;});return {state:{turn},confidence:0.8};}});
 tracker.observe({conversationId:'chat-stage6',turn:1,messages:rows.slice(0,1)});
 await new Promise(resolve=>setImmediate(resolve));
 for(let turn=2;turn<=20;turn++)tracker.observe({conversationId:'chat-stage6',turn,messages:rows.slice(0,Math.min(turn,rows.length))});
 release();await tracker.waitForIdle('chat-stage6');
 assert.equal(tracker.getState('chat-stage6').state.turn,20);
 assert.equal(calls,2);
});
test('failed database read at refresh start is caught and later refreshes recover',async t=>{
 const {db,rows}=await fixture(t);let armed=false,fail=true;
 const proxy=new Proxy(db,{get(target,property){if(property==='prepare')return (...args)=>{if(armed&&fail&&String(args[0]).includes('FROM scene_states')){fail=false;throw Error('temporary database read failure');}return target.prepare(...args);};const value=target[property];return typeof value==='function'?value.bind(target):value;}});
 const tracker=createSceneStateTracker({db:proxy});
 tracker.observe({conversationId:'chat-stage6',turn:1,messages:rows.slice(0,2)});armed=true;
 await tracker.waitForIdle('chat-stage6');
 tracker.observe({conversationId:'chat-stage6',turn:2,messages:rows.slice(0,3)});
 await tracker.waitForIdle('chat-stage6');
 assert.ok(tracker.getState('chat-stage6').version>=1);
});
test('scene tracker supplies fallback sequences for messages without sequence',async t=>{
 const {db}=await fixture(t),tracker=createSceneStateTracker({db});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:30,messages:[{speaker:'Mira',content:'A line.'},{speaker:'Jon',content:'A reply.'}]});
 const state=tracker.getState('chat-stage6');
 assert.equal(state.sourceStartSequence,29);assert.equal(state.sourceEndSequence,30);assert.equal(state.lastUpdatedSequence,30);
});
test('scene tracker accepts a rewind or branch to an earlier turn',async t=>{
 const {db,rows}=await fixture(t),tracker=createSceneStateTracker({db,analyzeState:async({turn})=>({state:{turn},confidence:0.8})});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:40,messages:rows.slice(0,4)});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:10,messages:rows.slice(4,6)});
 assert.equal(tracker.getState('chat-stage6').lastUpdatedSequence,10);
 assert.equal(tracker.getState('chat-stage6').state.turn,10);
});
test('stale in-flight analysis is committed before the coalesced newest turn',async t=>{
 const {db,rows}=await fixture(t);let release;
 const tracker=createSceneStateTracker({db,analyzeState:async({turn})=>{if(turn===5)await new Promise(resolve=>{release=resolve;});return {state:{turn},confidence:0.9};}});
 const first=tracker.refreshNow({conversationId:'chat-stage6',turn:5,messages:rows.slice(0,5)});
 await new Promise(resolve=>setImmediate(resolve));
 tracker.observe({conversationId:'chat-stage6',turn:6,messages:rows.slice(0,6)});
 release();const completed=await first;await tracker.waitForIdle('chat-stage6');
 assert.equal(completed.write.saved,true);assert.equal(completed.state.turn,5);
 assert.equal(tracker.getState('chat-stage6').state.turn,6);
});
test('ordinary questions retrieve relevant messages with OR token matching',async t=>{
 const {db}=await fixture(t);
 const hits=searchLexical(db,{query:'did the rain stop?',filters:{conversationId:'chat-stage6'}});
 assert.ok(hits.some(h=>h.source_message_id==='m1'));
});


test('newer equal-score evidence replaces an older full slot',async t=>{
 const {db}=await fixture(t);
 const [older]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m2'}]);
 const [newer]=buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m10'}]);
 const first=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...older,score:0.0164,priority:0.0164}],generationTurn:1,options:{slotCount:1,maxTokens:1000}});
 const next=assembleStickySlots(db,{conversationId:'chat-stage6',candidates:[{...newer,score:0.0164,priority:0.0164}],generationTurn:2,options:{slotCount:1,maxTokens:1000}});
 assert.notEqual(next.slots[0].windowKey,first.slots[0].windowKey);
 assert.equal(next.slots[0].endSequence>first.slots[0].endSequence,true);
 assert.equal(next.actions.replaced.length,1);
});


test('superseded revisions are excluded from lexical, semantic, metadata, and window retrieval',async t=>{
 const {db}=await fixture(t);
 const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const dir=await mkdtemp(join(tmpdir(),'amnesic-revision-retrieval-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'edit.jsonl');
 await writeFile(file,JSON.stringify({conversation_id:'chat-stage6',message_id:'m1',sequence:1,speaker:'Mira',content:'The new revision speaks softly.'}));
 await importJsonl(db,file);
 assert.equal(searchLexical(db,{query:'rain stopped',filters:{conversationId:'chat-stage6'}}).length,0);
 assert.ok(searchLexical(db,{query:'softly',filters:{conversationId:'chat-stage6'}}).length>0);
 db.prepare('INSERT INTO scene_blocks(conversation_id,start_sequence,end_sequence,label,metadata_json,provenance_json,created_at) VALUES(?,?,?,?,?,?,?)').run('chat-stage6',1,1,'Rooftop',JSON.stringify({tags:['rooftop'],participants:['Mira']}),'{}',new Date().toISOString());
 const metadata=await import('../src/index.js');
 const metaHits=metadata.searchMetadata(db,{filters:{conversationId:'chat-stage6',tags:['rooftop'],participants:['Mira']}});
 assert.equal(metaHits.length,1);assert.equal(metaHits[0].content,'The new revision speaks softly.');
 const semantic=new InMemoryCosineIndex().add({conversationId:'chat-stage6',messageId:'m1',sequence:1,speaker:'Mira',vector:[1,0]});
 const result=await retrieve(db,{query:'old line',queryVector:[1,0],semanticIndex:semantic,filters:{conversationId:'chat-stage6'},limit:10});
 assert.equal(result.rankedHits.some(hit=>hit.source_message_id==='m1'),false);
 assert.equal(buildContextWindows(db,[{conversation_id:'chat-stage6',source_message_id:'m1'}]).length,0);
});


test('scene refresh forwards retrieved historical evidence to the analyzer',async t=>{
 const {db,rows}=await fixture(t);let received;
 const tracker=createSceneStateTracker({db,analyzeState:async input=>{received=input.historicalEvidence;return {state:{events:[{description:'The first meeting'}],relationships:[{characters:['Mira','Jon'],change:'trust'}],character_knowledge:[{character:'Mira',fact:'Jon helped her'}]},confidence:0.9};}});
 const evidence=[{sourceMessageId:'m1',sequence:1,speaker:'Mira',content:'Jon helped me when we first met.'}];
 await tracker.refreshNow({conversationId:'chat-stage6',turn:12,messages:rows.slice(-3),historicalEvidence:evidence});
 assert.deepEqual(received,evidence);
 assert.equal(tracker.getState('chat-stage6').state.events[0].description,'The first meeting');
});


test('scene state persists structured events, relationships, and character knowledge for episodic retrieval',async t=>{
 const {db,rows}=await fixture(t);
 const tracker=createSceneStateTracker({db,analyzeState:async()=>({state:{
  events:[{description:'Hana first met the user at the academy entrance',participants:['Hana','user'],source_message_ids:['m1'],source_sequences:[1],facts:['Hana helped with the suitcase'],confidence:0.95}],
  relationships:[{characters:['Hana','user'],status:'growing trust',source_sequences:[1]}],
  character_knowledge:[{character:'Hana',fact:'The user arrived carrying a suitcase',status:'known',source_sequences:[1]}]
 },confidence:0.9})});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:12,messages:rows.slice(-3)});
 const result=await retrieve(db,{query:'first meeting academy',filters:{conversationId:'chat-stage6'},limit:10});
 assert.ok(result.rankedHits.some(hit=>hit.source_message_id==='m1'&&hit.event?.description.includes('first met')));
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_events WHERE conversation_id=?').get('chat-stage6').n,1);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memory_relationships WHERE conversation_id=?').get('chat-stage6').n,1);
 assert.equal(db.prepare('SELECT COUNT(*) AS n FROM character_knowledge WHERE conversation_id=?').get('chat-stage6').n,1);
});


test('indirect first-meeting query retrieves original dialogue through event evidence',async t=>{
 const {db,rows}=await fixture(t);
 const tracker=createSceneStateTracker({db,analyzeState:async()=>({state:{
  events:[{description:'Hana first met the user at the academy entrance',participants:['Hana','user'],source_message_ids:['m1'],source_sequences:[1],facts:['Hana helped with the suitcase'],confidence:0.95}]
 },confidence:0.9})});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:12,messages:rows.slice(-3)});
 const result=await retrieve(db,{query:'Do you remember our first meeting?',filters:{conversationId:'chat-stage6'},limit:10,windowSize:3});
 assert.ok(result.rankedHits.some(hit=>hit.source_message_id==='m1'&&hit.event?.description.includes('first met')));
 assert.ok(result.windows.some(window=>window.messages.some(message=>message.sourceMessageId==='m1')));
});

test('event and character-memory source references resolve only active immutable revisions',async t=>{
 const {db}=await fixture(t);
 const dir=await mkdtemp(join(tmpdir(),'amnesic-memory-revision-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'revision.jsonl');
 await writeFile(file,JSON.stringify({conversation_id:'chat-stage6',message_id:'m1',sequence:1,speaker:'Mira',content:'The new revision is the active version.'}));
 await importJsonl(db,file);
 db.prepare('INSERT INTO memory_events(conversation_id,event_key,description,participants_json,facts_json,source_sequences_json,source_message_ids_json,confidence,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('chat-stage6','first-meeting','Hana first met the user at the academy entrance','["Hana","user"]','["suitcase"]','[1]','["m1"]',0.9,new Date().toISOString());
 db.prepare('INSERT INTO character_knowledge(conversation_id,character,fact_key,fact,known_status,source_sequences_json,updated_at) VALUES(?,?,?,?,?,?,?)')
  .run('chat-stage6','Hana','secret','Hana knows about the hidden letter','known','[1]',new Date().toISOString());
 const eventHits=searchEvents(db,{query:'first meeting academy',filters:{conversationId:'chat-stage6'}});
 const knowledgeHits=searchCharacterMemory(db,{query:'Hana hidden letter',filters:{conversationId:'chat-stage6'}});
 assert.equal(eventHits[0].content,'The new revision is the active version.');
 assert.equal(knowledgeHits[0].content,'The new revision is the active version.');
});

test('scene refreshes merge new facts without erasing older events and knowledge',async t=>{
 const {db,rows}=await fixture(t);let phase=0;
 const tracker=createSceneStateTracker({db,analyzeState:async()=>({state:phase++===0?{
  events:[{description:'Hana first met the user at the academy',participants:['Hana'],source_sequences:[1]}],
  character_knowledge:[{character:'Hana',fact:'She remembers the suitcase',status:'known',source_sequences:[1]}]
 }:{
  events:[{description:'Hana first met the user at the academy',participants:['Hana'],source_sequences:[8]},{description:'Hana promised to protect the user',participants:['Hana','user'],source_sequences:[8]}],
  relationships:[{characters:['Hana','user'],status:'protective trust',source_sequences:[8]}]
 },confidence:0.9})});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:4,messages:rows.slice(0,4)});
 await tracker.refreshNow({conversationId:'chat-stage6',turn:12,messages:rows.slice(-3)});
 const state=tracker.getState('chat-stage6').state;
 assert.equal(state.events.length,2);
 assert.deepEqual(state.events.find(event=>event.description.includes('first met')).source_sequences,[1,8]);
 assert.equal(state.character_knowledge.length,1);
 assert.equal(state.relationships.length,1);
});

test('context assembly carries evidence labels and formats unique original messages by priority',()=>{
 const content=formatStickySlots([
  {priority:1,startSequence:1,endSequence:3,header:'older',evidence:[{type:'event',description:'First meeting',participants:['Hana']}],messages:[{sourceMessageId:'m1',sequence:1,speaker:'Hana',content:'I helped with your suitcase.'}]},
  {priority:5,startSequence:1,endSequence:3,header:'higher priority',evidence:[{type:'character-knowledge',character:'Hana',fact:'She remembers the suitcase',status:'known'}],messages:[{sourceMessageId:'m1',sequence:1,speaker:'Hana',content:'I helped with your suitcase.'},{sourceMessageId:'m2',sequence:2,speaker:'user',content:'Thank you.'}]}
 ]);
 assert.match(content,/Character knowledge: Hana/);
 assert.match(content,/I helped with your suitcase/);
 assert.equal(content.split('I helped with your suitcase').length-1,1);
 assert.ok(content.includes('higher priority'));
 assert.equal(content.includes('older'),false);
});


test('episodic retrieval obeys recent-window chronology and character filters',async t=>{
 const {db}=await fixture(t);
 db.prepare('INSERT INTO memory_events(conversation_id,event_key,description,participants_json,facts_json,source_sequences_json,source_message_ids_json,confidence,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
  .run('chat-stage6','chronology','Hana first met the user and later returned to the academy',JSON.stringify(['Hana','user']),'[]',JSON.stringify([1,8]),'[]',0.9,new Date().toISOString());
 const early=searchEvents(db,{query:'Hana academy',filters:{conversationId:'chat-stage6',maxSequence:5,participants:['Hana']}});
 assert.ok(early.length>0);
 assert.ok(early.every(hit=>hit.sequence<=5));
 const wrongCharacter=searchEvents(db,{query:'Hana academy',filters:{conversationId:'chat-stage6',participants:['Jon']}});
 assert.equal(wrongCharacter.length,0);
});
