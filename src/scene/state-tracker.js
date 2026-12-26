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
function saveState(db,{conversationId,turn,messages,state,confidence,provenance}){
 const start=messages.length?messages[0].sequence:null,end=messages.length?messages.at(-1).sequence:turn;
 db.exec('BEGIN IMMEDIATE');
 try{
  db.prepare(`INSERT INTO scene_states(conversation_id,version,source_start_sequence,source_end_sequence,last_updated_sequence,state_json,confidence,provenance_json,updated_at)
   VALUES(?,1,?,?,?,?,?,?,?)
   ON CONFLICT(conversation_id) DO UPDATE SET version=scene_states.version+1,source_start_sequence=excluded.source_start_sequence,source_end_sequence=excluded.source_end_sequence,last_updated_sequence=excluded.last_updated_sequence,state_json=excluded.state_json,confidence=excluded.confidence,provenance_json=excluded.provenance_json,updated_at=excluded.updated_at`)
   .run(conversationId,start,end,turn,JSON.stringify(state),confidence,JSON.stringify(provenance),new Date().toISOString());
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
  return {state:cached.state,version:cached.version,lastUpdatedSequence:cached.lastUpdatedSequence,localSignals:signals,refreshScheduled,refreshInProgress:inFlight.has(request.conversationId)||scheduled.has(request.conversationId),lastError:lastErrors.get(request.conversationId)?.message??null};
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