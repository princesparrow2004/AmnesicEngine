import {createHash} from 'node:crypto';
function identityFor(window){const ids=Array.isArray(window.anchorMessageIds)&&window.anchorMessageIds.length?[...window.anchorMessageIds].sort():window.messages.map(m=>m.sourceMessageId);return createHash('sha256').update(window.conversationId+'\0'+ids.join('\0')).digest('hex');}
function estimateTokens(window){const chars=window.messages.reduce((n,m)=>n+(m.content??'').length+(m.speaker??'').length,0);return Math.max(1,Math.ceil(chars/3.6));}
function mergeOverlappingCandidates(candidates){
 const sorted=candidates.filter(w=>w&&Array.isArray(w.messages)&&w.messages.length).map(w=>({...w,score:Number.isFinite(w.rrfScore)?w.rrfScore:(Number.isFinite(w.score)?w.score:(Number.isFinite(w.priority)?w.priority:0))})).sort((a,b)=>a.conversationId.localeCompare(b.conversationId)||(a.startSequence??0)-(b.startSequence??0)||(a.endSequence??0)-(b.endSequence??0));
 const merged=[];
 for(const item of sorted){
  const last=merged.at(-1);
  if(last&&last.conversationId===item.conversationId&&(item.startSequence??Infinity)<=(last.endSequence??-Infinity)+1){
   const byId=new Map(last.messages.map(m=>[m.sourceMessageId,m]));
   for(const m of item.messages)byId.set(m.sourceMessageId,m);
   last.messages=[...byId.values()].sort((a,b)=>a.sequence-b.sequence);
   last.startSequence=Math.min(last.startSequence??item.startSequence,last.messages[0].sequence);
   last.endSequence=Math.max(last.endSequence??item.endSequence,last.messages.at(-1).sequence);
   last.anchorMessageIds=[...new Set([...(last.anchorMessageIds??[]),...(item.anchorMessageIds??[])])].sort();
   last.evidence=[...new Map([...(last.evidence??[]),...(item.evidence??[])].map(evidence=>[JSON.stringify(evidence),evidence])).values()];
   last.score=Math.max(last.score,item.score);
   last.priority=last.score;
  }else merged.push({...item,anchorMessageIds:[...(item.anchorMessageIds??[])]});
 }
 return merged;
}
function loadMessages(db,slot){
 const ids=JSON.parse(slot.message_ids_json);if(!ids.length)return [];
 const rows=db.prepare('SELECT m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE m.conversation_id=? AND h.message_id=m.id AND m.source_message_id IN ('+ids.map(()=>'?').join(',')+')').all(slot.conversation_id,...ids);
 const byId=new Map(rows.map(r=>[r.source_message_id,r]));
 return ids.map(id=>byId.get(id)).filter(Boolean).map(r=>({sourceMessageId:r.source_message_id,sequence:r.sequence,speaker:r.speaker,content:r.content,timestamp:r.timestamp,metadata:JSON.parse(r.metadata_json)}));
}
function toOutput(db,slot,turn){const meta=JSON.parse(slot.window_meta_json);return {slot:slot.slot_index,windowKey:slot.window_key,sceneKey:slot.scene_key,firstTurn:slot.first_turn,lastRelevantTurn:slot.last_relevant_turn,expiresAtTurn:slot.expires_at_turn,remainingTtl:Math.max(0,slot.expires_at_turn-turn),priority:slot.priority,tokenCost:slot.token_cost,...meta.window,messages:loadMessages(db,slot)};}
export function assembleStickySlots(db,{conversationId,candidates=[],generationTurn,sceneKey=null,hardShift=false,options={}}={}){
 if(typeof conversationId!=='string'||!conversationId)throw new TypeError('conversationId is required.');
 if(!Number.isSafeInteger(generationTurn)||generationTurn<0)throw new RangeError('generationTurn must be a non-negative safe integer.');
 const slotCount=options.slotCount??4,ttl=options.ttl??4,maxTokens=options.maxTokens??1800,cooldownTurns=options.cooldownTurns??1;
 if(!Number.isInteger(slotCount)||slotCount<1)throw new RangeError('slotCount must be a positive integer.');
 if(!Number.isInteger(ttl)||ttl<1)throw new RangeError('ttl must be a positive integer.');
 if(!Number.isFinite(maxTokens)||maxTokens<1)throw new RangeError('maxTokens must be positive.');
 if(!Number.isInteger(cooldownTurns)||cooldownTurns<0)throw new RangeError('cooldownTurns must be a non-negative integer.');
 const actions={retained:[],added:[],replaced:[],expired:[],invalidated:[],evicted:[],skippedOversized:[],cooldownSkipped:[]};
 db.exec('BEGIN IMMEDIATE');
 try{
  let slots=db.prepare('SELECT * FROM assembly_slots WHERE conversation_id=? ORDER BY slot_index').all(conversationId);
  for(const slot of slots){
   if(hardShift||(sceneKey!==null&&slot.scene_key!==sceneKey)){db.prepare('DELETE FROM assembly_slots WHERE conversation_id=? AND slot_index=?').run(conversationId,slot.slot_index);actions.invalidated.push(slot.window_key);}
   else if(slot.expires_at_turn<=generationTurn){
    db.prepare('INSERT INTO assembly_cooldowns(conversation_id,window_key,cooldown_until_turn) VALUES(?,?,?) ON CONFLICT(conversation_id,window_key) DO UPDATE SET cooldown_until_turn=MAX(cooldown_until_turn,excluded.cooldown_until_turn)').run(conversationId,slot.window_key,generationTurn+cooldownTurns);
    db.prepare('DELETE FROM assembly_slots WHERE conversation_id=? AND slot_index=?').run(conversationId,slot.slot_index);actions.expired.push(slot.window_key);
   }
  }
  db.prepare('DELETE FROM assembly_cooldowns WHERE conversation_id=? AND cooldown_until_turn<?').run(conversationId,generationTurn);
  slots=db.prepare('SELECT * FROM assembly_slots WHERE conversation_id=? ORDER BY slot_index').all(conversationId);
  const byKey=new Map(),blocked=new Set();
  for(const window of mergeOverlappingCandidates(candidates)){
   if(window.conversationId!==conversationId||!window.messages.length)continue;
   const key=identityFor(window),cooldown=db.prepare('SELECT cooldown_until_turn FROM assembly_cooldowns WHERE conversation_id=? AND window_key=?').get(conversationId,key);
   if(cooldown&&cooldown.cooldown_until_turn>=generationTurn){actions.cooldownSkipped.push(key);continue;}
   const score=Math.max(Number.isFinite(window.priority)?window.priority:-Infinity,Number.isFinite(window.score)?window.score:-Infinity,0),cost=estimateTokens(window);
   if(cost>maxTokens){actions.skippedOversized.push(key);continue;}
   byKey.set(key,{window,key,score,cost,ids:window.messages.map(m=>m.sourceMessageId)});
  }
  for(const slot of slots)if(byKey.has(slot.window_key)){
   const item=byKey.get(slot.window_key);actions.retained.push(slot.window_key);
   db.prepare('UPDATE assembly_slots SET last_relevant_turn=?,priority=?,updated_at=? WHERE conversation_id=? AND slot_index=?').run(generationTurn,item.score,new Date().toISOString(),conversationId,slot.slot_index);
   byKey.delete(slot.window_key);
  }
  const used=()=>db.prepare('SELECT COALESCE(SUM(token_cost),0) AS n FROM assembly_slots WHERE conversation_id=?').get(conversationId).n;
  const count=()=>db.prepare('SELECT COUNT(*) AS n FROM assembly_slots WHERE conversation_id=?').get(conversationId).n;
  while(count()>slotCount||used()>maxTokens){const weakest=db.prepare('SELECT * FROM assembly_slots WHERE conversation_id=? ORDER BY priority ASC,first_turn ASC,slot_index ASC LIMIT 1').get(conversationId);if(!weakest)break;db.prepare('DELETE FROM assembly_slots WHERE conversation_id=? AND slot_index=?').run(conversationId,weakest.slot_index);actions.evicted.push(weakest.window_key);}
  const free=()=>{const occupied=new Set(db.prepare('SELECT slot_index FROM assembly_slots WHERE conversation_id=?').all(conversationId).map(r=>r.slot_index));for(let i=0;i<slotCount;i++)if(!occupied.has(i))return i;return -1;};
  const ordered=[...byKey.values()].sort((a,b)=>b.score-a.score||a.key.localeCompare(b.key));
  for(const item of ordered){
   if(item.cost>maxTokens)continue;
   let index=free();
   while(index<0||used()+item.cost>maxTokens){
    const weakest=db.prepare('SELECT * FROM assembly_slots WHERE conversation_id=? ORDER BY priority ASC,first_turn ASC,slot_index ASC LIMIT 1').get(conversationId);
    const weakestMeta=weakest?JSON.parse(weakest.window_meta_json):{};
    const weakestEnd=weakestMeta.window?.endSequence??-Infinity;
    const candidateEnd=item.window.endSequence??-Infinity;
    const winsTie=weakest&&item.score===weakest.priority&&candidateEnd>weakestEnd;
    if(!weakest||item.score<weakest.priority||(item.score===weakest.priority&&!winsTie)){index=-1;break;}
    db.prepare('DELETE FROM assembly_slots WHERE conversation_id=? AND slot_index=?').run(conversationId,weakest.slot_index);
    actions.replaced.push({removed:weakest.window_key,added:item.key});index=weakest.slot_index;
   }
   if(index<0)continue;
   const meta={window:{conversationId,startSequence:item.window.startSequence,endSequence:item.window.endSequence,sceneLabel:item.window.sceneLabel??null,header:item.window.header??'',anchorMessageIds:item.window.anchorMessageIds??[],evidence:item.window.evidence??[]}};
   const now=new Date().toISOString();
   db.prepare('INSERT INTO assembly_slots(conversation_id,slot_index,window_key,scene_key,message_ids_json,window_meta_json,first_turn,last_relevant_turn,expires_at_turn,priority,token_cost,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(conversationId,index,item.key,sceneKey,JSON.stringify(item.ids),JSON.stringify(meta),generationTurn,generationTurn,generationTurn+ttl,item.score,item.cost,now,now);
   actions.added.push(item.key);
  }
  const finalSlots=db.prepare('SELECT * FROM assembly_slots WHERE conversation_id=? ORDER BY slot_index').all(conversationId);
  db.exec('COMMIT');
  return {conversationId,generationTurn,slots:finalSlots.map(s=>toOutput(db,s,generationTurn)),actions,tokenCost:finalSlots.reduce((n,s)=>n+s.token_cost,0)};
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
}