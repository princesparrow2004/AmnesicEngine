import { createHash } from 'node:crypto';
const DEFAULT_INTERVAL=7;
const EMOTION_PATTERNS=[['anger',/\b(angry|furious|damn|hate|shouted|yelled)\b/i],['affection',/\b(love|miss you|darling|dear|kiss|hug)\b/i],['fear',/\b(afraid|scared|terrified|danger|fear)\b/i],['sadness',/\b(sad|cry|tears|grief|sorry|lost)\b/i],['tension',/\b(why won't|don't lie|promise|betray|trust|leave)\b/i]];
const SHIFT_PATTERN=/\b(hours later|the next morning|meanwhile|elsewhere|back at|arrived at|entered the|left the room|new scene|time skip|days later)\b/i;
export function detectMajorSceneShift(messages=[]){return messages.slice(-3).some(m=>SHIFT_PATTERN.test(m.content??''));}
export function deriveLocalSceneSignals(messages=[]){
 const recent=messages.slice(-3),participants=[...new Set(recent.map(m=>m.speaker).filter(Boolean))],text=recent.map(m=>m.content??'').join(' ');
 const emotional=EMOTION_PATTERNS.filter(([,p])=>p.test(text)).map(([name])=>name),questions=(text.match(/\?/g)??[]).length;
 return {active_participants:participants,emotional_register:emotional,current_tension:emotional.includes('anger')||emotional.includes('tension')||questions>=2,unresolved_threads:(text.match(/\b(promise|owe|unfinished|still need to|haven't told|must find)\b/gi)??[]).slice(0,8)};
}
function readState(db,id){
 const r=db.prepare('SELECT * FROM scene_states WHERE conversation_id=?').get(id);
 if(!r)return {version:0,state:{},sourceStartSequence:null,sourceEndSequence:null,lastUpdatedSequence:null,confidence:null,provenance:{}};
 return {version:r.version,state:JSON.parse(r.state_json),sourceStartSequence:r.source_start_sequence,sourceEndSequence:r.source_end_sequence,lastUpdatedSequence:r.last_updated_sequence,confidence:r.confidence,provenance:JSON.parse(r.provenance_json)};
}
function normalizeMessages(messages,turn){
 const list=Array.isArray(messages)?messages:[];
 return list.map((message,index)=>{
  const fallback=Math.max(0,turn-(list.length-index-1));
  return {...message,sequence:Number.isSafeInteger(message?.sequence)&&message.sequence>=0?message.sequence:fallback};
 });
}
function stableKey(value){return createHash('sha256').update(String(value).trim().toLocaleLowerCase()).digest('hex').slice(0,32);}
function persistEpisodicIndexes(db,conversationId,state,now){
 const putEvent=db.prepare(`INSERT INTO memory_events(conversation_id,event_key,description,participants_json,facts_json,source_sequences_json,source_message_ids_json,confidence,updated_at)
 VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(conversation_id,event_key) DO UPDATE SET description=excluded.description,participants_json=excluded.participants_json,facts_json=excluded.facts_json,source_sequences_json=excluded.source_sequences_json,source_message_ids_json=excluded.source_message_ids_json,confidence=excluded.confidence,updated_at=excluded.updated_at`);
 for(const event of Array.isArray(state.events)?state.events:[]){
  if(!event||typeof event!=='object'||typeof event.description!=='string'||!event.description.trim())continue;
  const participants=Array.isArray(event.participants)?[...new Set(event.participants.filter(v=>typeof v==='string'&&v.trim()).map(v=>v.trim()))]:[];
  const sequences=[...(Array.isArray(event.source_sequences)?event.source_sequences:[]),...(Number.isSafeInteger(event.sequence)?[event.sequence]:[])].filter(Number.isSafeInteger);
  const messageIds=Array.isArray(event.source_message_ids)?event.source_message_ids.filter(v=>typeof v==='string'):[];
  putEvent.run(conversationId,stableKey(event.description+'|'+participants.slice().sort().join('|')),event.description.trim(),JSON.stringify(participants),JSON.stringify(Array.isArray(event.facts)?event.facts:[]),JSON.stringify([...new Set(sequences)]),JSON.stringify([...new Set(messageIds)]),Number.isFinite(event.confidence)?event.confidence:null,now);
 }
 const putRelationship=db.prepare(`INSERT INTO memory_relationships(conversation_id,character_a,character_b,relationship_json,source_sequences_json,updated_at)
 VALUES(?,?,?,?,?,?) ON CONFLICT(conversation_id,character_a,character_b) DO UPDATE SET relationship_json=excluded.relationship_json,source_sequences_json=excluded.source_sequences_json,updated_at=excluded.updated_at`);
 for(const relation of Array.isArray(state.relationships)?state.relationships:[]){
  if(!relation||typeof relation!=='object')continue;
  const pair=Array.isArray(relation.characters)?relation.characters:[relation.character_a,relation.character_b];
  if(pair.length<2||pair.slice(0,2).some(v=>typeof v!=='string'||!v.trim()))continue;
  const [a,b]=pair.slice(0,2).map(v=>v.trim()).sort();
  putRelationship.run(conversationId,a,b,JSON.stringify(relation),JSON.stringify(Array.isArray(relation.source_sequences)?relation.source_sequences.filter(Number.isSafeInteger):[]),now);
 }
 const putKnowledge=db.prepare(`INSERT INTO character_knowledge(conversation_id,character,fact_key,fact,known_status,source_sequences_json,updated_at)
 VALUES(?,?,?,?,?,?,?) ON CONFLICT(conversation_id,character,fact_key) DO UPDATE SET fact=excluded.fact,known_status=excluded.known_status,source_sequences_json=excluded.source_sequences_json,updated_at=excluded.updated_at`);
 for(const item of Array.isArray(state.character_knowledge)?state.character_knowledge:[]){
  if(!item||typeof item.character!=='string'||typeof item.fact!=='string'||!item.character.trim()||!item.fact.trim())continue;
  putKnowledge.run(conversationId,item.character.trim(),stableKey(item.fact),item.fact.trim(),typeof item.status==='string'?item.status:'known',JSON.stringify(Array.isArray(item.source_sequences)?item.source_sequences.filter(Number.isSafeInteger):[]),now);
 }
}
function mergeByKey(previous=[],incoming=[],keyOf){
 const merged=new Map();
 for(const item of Array.isArray(previous)?previous:[])if(item&&typeof item==='object')merged.set(keyOf(item),item);
 for(const item of Array.isArray(incoming)?incoming:[])if(item&&typeof item==='object'){
  const key=keyOf(item),prior=merged.get(key)??{},combined={...prior,...item};
  for(const [field,value] of Object.entries(item))if(Array.isArray(value)&&Array.isArray(prior[field])){
   const values=new Map([...prior[field],...value].map(entry=>[typeof entry==='string'?entry:JSON.stringify(entry),entry]));
   combined[field]=[...values.values()];
  }
  merged.set(key,combined);
 }
 return [...merged.values()];
}
function mergeSceneState(previous={},incoming={}){
 const merged={...(previous&&typeof previous==='object'?previous:{}),...(incoming&&typeof incoming==='object'?incoming:{})};
 const events=mergeByKey(previous.events,incoming.events,item=>stableKey(String(item.description??'')+'|'+(Array.isArray(item.participants)?item.participants.slice().sort().join('|'):'')));
 const relationships=mergeByKey(previous.relationships,incoming.relationships,item=>{
  const pair=Array.isArray(item.characters)?item.characters:[item.character_a,item.character_b];
  return pair.filter(v=>typeof v==='string').map(v=>v.trim().toLocaleLowerCase()).sort().join('|')||stableKey(JSON.stringify(item));
 });
 const knowledge=mergeByKey(previous.character_knowledge,incoming.character_knowledge,item=>String(item.character??'').trim().toLocaleLowerCase()+'|'+stableKey(String(item.fact??'')));
 if(events.length||Array.isArray(previous.events)||Array.isArray(incoming.events))merged.events=events;
 if(relationships.length||Array.isArray(previous.relationships)||Array.isArray(incoming.relationships))merged.relationships=relationships;
 if(knowledge.length||Array.isArray(previous.character_knowledge)||Array.isArray(incoming.character_knowledge))merged.character_knowledge=knowledge;
 return merged;
}
function saveState(db,{conversationId,turn,messages,state,confidence,provenance}){
 const start=messages.length?messages[0].sequence:null,end=messages.length?messages.at(-1).sequence:turn;
 db.exec('BEGIN IMMEDIATE');
 try{
  const previous=readState(db,conversationId);
  const mergedState=mergeSceneState(previous.state,state);
  db.prepare(`INSERT INTO scene_states(conversation_id,version,source_start_sequence,source_end_sequence,last_updated_sequence,state_json,confidence,provenance_json,updated_at)
   VALUES(?,1,?,?,?,?,?,?,?)
   ON CONFLICT(conversation_id) DO UPDATE SET version=scene_states.version+1,source_start_sequence=excluded.source_start_sequence,source_end_sequence=excluded.source_end_sequence,last_updated_sequence=excluded.last_updated_sequence,state_json=excluded.state_json,confidence=excluded.confidence,provenance_json=excluded.provenance_json,updated_at=excluded.updated_at`)
   .run(conversationId,start,end,turn,JSON.stringify(mergedState),confidence,JSON.stringify(provenance),new Date().toISOString());
  persistEpisodicIndexes(db,conversationId,mergedState,new Date().toISOString());
  const saved=readState(db,conversationId);db.exec('COMMIT');return {saved:saved.version>0&&saved.lastUpdatedSequence===turn,version:saved.version};
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
}
export function createSceneStateTracker({db,analyzeState=null,refreshEveryTurns=DEFAULT_INTERVAL,detectShift=detectMajorSceneShift}={}){
 if(!db)throw new TypeError('A database connection is required.');
 if(!Number.isInteger(refreshEveryTurns)||refreshEveryTurns<1)throw new RangeError('refreshEveryTurns must be a positive integer.');
 const inFlight=new Map(),scheduled=new Set(),latest=new Map(),lastErrors=new Map();let requestId=0;
 function schedule(id){
  if(inFlight.has(id)||scheduled.has(id))return;
  scheduled.add(id);queueMicrotask(()=>{scheduled.delete(id);void run(id).catch(error=>{lastErrors.set(id,error);});});
 }
 async function run(id){
  if(inFlight.has(id))return inFlight.get(id);
  const request=latest.get(id);if(!request)return null;
  const task=(async()=>{
   try{
    await Promise.resolve();
    const previous=readState(db,id),signals=deriveLocalSceneSignals(request.messages);
    const result=analyzeState?await analyzeState({conversationId:id,turn:request.turn,messages:request.messages,previousState:previous.state,localSignals:signals,historicalEvidence:request.historicalEvidence}):{state:signals,confidence:0.45,provenance:{source:'local-heuristics',inferred:true}};
    const normalized=result?.state&&typeof result.state==='object'?result:{state:result};
    if(!normalized.state||typeof normalized.state!=='object'||Array.isArray(normalized.state))throw new TypeError('Scene analyzer must return a state object.');
    // Complete this analysis before scheduling the newest pending request. A later observation
    // must not cause useful completed work to be discarded.
    const write=saveState(db,{conversationId:id,turn:request.turn,messages:request.messages,state:normalized.state,confidence:Number.isFinite(normalized.confidence)?normalized.confidence:0.5,provenance:normalized.provenance??{source:analyzeState?'external-analyzer':'local-heuristics'}});
    lastErrors.delete(id);return {...readState(db,id),write};
   }catch(error){
    lastErrors.set(id,error);
    try{return {...readState(db,id),error};}catch(readError){return {error,readError};}
   }finally{
    inFlight.delete(id);
    const newer=latest.get(id);if(newer&&newer.requestId>request.requestId)schedule(id);
   }
  })();
  inFlight.set(id,task);return task;
 }
 function prepare(input){
  if(!input||typeof input.conversationId!=='string'||!input.conversationId)throw new TypeError('conversationId is required.');
  if(!Number.isSafeInteger(input.turn)||input.turn<0)throw new RangeError('turn must be a non-negative safe integer.');
  const request={conversationId:input.conversationId,turn:input.turn,messages:normalizeMessages(input.messages,input.turn),historicalEvidence:Array.isArray(input.historicalEvidence)?input.historicalEvidence.slice(0,24):[],requestId:++requestId};
  latest.set(request.conversationId,request);
  return request;
 }
 function observe(input){
  const request=prepare(input),cached=readState(db,request.conversationId),signals=deriveLocalSceneSignals(request.messages);
  const shifted=Boolean(detectShift(request.messages,cached.state)),due=cached.lastUpdatedSequence===null||Math.abs(request.turn-cached.lastUpdatedSequence)>=refreshEveryTurns,refreshScheduled=shifted||due;
  if(refreshScheduled&&!input.externalAnalysis)schedule(request.conversationId);
  return {state:cached.state,version:cached.version,lastUpdatedSequence:cached.lastUpdatedSequence,localSignals:signals,historicalEvidence:refreshScheduled?request.historicalEvidence:[],refreshScheduled,refreshInProgress:inFlight.has(request.conversationId)||scheduled.has(request.conversationId),lastError:lastErrors.get(request.conversationId)?.message??null};
 }
 async function saveExternal(input){
  const request=prepare(input),pending=inFlight.get(request.conversationId);
  if(pending)await pending;
  if(!input.state||typeof input.state!=='object'||Array.isArray(input.state))throw new TypeError('External scene analysis must provide a state object.');
  const write=saveState(db,{conversationId:request.conversationId,turn:request.turn,messages:request.messages,state:input.state,confidence:Number.isFinite(input.confidence)?input.confidence:0.65,provenance:input.provenance??{source:'external-analyzer'}});
  lastErrors.delete(request.conversationId);
  return {...readState(db,request.conversationId),write};
 }
 async function refreshNow(input){const request=prepare(input);const pending=inFlight.get(request.conversationId);if(pending)await pending;return run(request.conversationId);}
 async function waitForIdle(id){while(inFlight.has(id)||scheduled.has(id)){if(inFlight.has(id))await inFlight.get(id);else await new Promise(resolve=>setImmediate(resolve));}return readState(db,id);}
 function getState(id){return readState(db,id);}
 return {observe,refreshNow,saveExternal,waitForIdle,getState};
}