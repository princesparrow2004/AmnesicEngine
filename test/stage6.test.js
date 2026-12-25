import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase,importJsonl,searchLexical,buildContextWindows,assembleStickySlots,createSceneStateTracker} from '../src/index.js';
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
 release();const stale=await older;await tracker.waitForIdle('chat-stage6');
 assert.equal(stale.write.superseded,true);assert.equal(tracker.getState('chat-stage6').state.turn,6);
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
