function tokens(value){return [...new Set((String(value??'').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu)??[]).filter(token=>token.length>1))];}
function parseJson(value,fallback=[]){try{return JSON.parse(value);}catch{return fallback;}}
function matchScore(terms,text){
 const haystack=String(text??'').toLocaleLowerCase();
 const matched=terms.filter(term=>haystack.includes(term));
 return {matched:matched.length,score:matched.length/Math.max(terms.length,1)};
}
function resolveSources(db,conversationId,messageIds,sequences){
 const found=new Map();
 const byId=db.prepare('SELECT m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE m.conversation_id=? AND h.message_id=m.id AND (m.source_message_id=? OR m.logical_message_id=?)');
 const bySequence=db.prepare('SELECT m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE m.conversation_id=? AND m.sequence=? AND h.message_id=m.id');
 for(const id of messageIds){if(typeof id!=='string')continue;const row=byId.get(conversationId,id,id);if(row)found.set(row.sequence,row);}
 for(const sequence of sequences){if(!Number.isSafeInteger(sequence))continue;const row=bySequence.get(conversationId,sequence);if(row)found.set(row.sequence,row);}
 return [...found.values()];
}
function hydrate(rows,evidence,score,source){
 return rows.map(row=>({...row,metadata:parseJson(row.metadata_json,{}),...evidence,rank:0,score,source}));
}
export function searchEvents(db,{query,filters={},limit=20}={}){
 const terms=tokens(query);if(!terms.length)return [];
 const clauses=[],args=[];if(filters.conversationId){clauses.push('conversation_id=?');args.push(filters.conversationId);}
 const rows=db.prepare('SELECT * FROM memory_events'+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY confidence DESC,updated_at DESC').all(...args);
 const matches=[];
 for(const event of rows){
  const participants=parseJson(event.participants_json),facts=parseJson(event.facts_json),sequences=parseJson(event.source_sequences_json),messageIds=parseJson(event.source_message_ids_json);
  const {matched,score}=matchScore(terms,[event.description,...participants,...facts.map(v=>typeof v==='string'?v:JSON.stringify(v))].join(' '));
  if(!matched)continue;
  matches.push(...hydrate(resolveSources(db,event.conversation_id,messageIds,sequences),{event:{id:event.id,description:event.description,participants,facts,confidence:event.confidence}},score,'event'));
 }
 return matches.sort((a,b)=>b.score-a.score||a.conversation_id.localeCompare(b.conversation_id)||a.sequence-b.sequence).slice(0,limit).map((row,index)=>({...row,rank:index+1}));
}
export function searchCharacterMemory(db,{query,filters={},limit=20}={}){
 const terms=tokens(query);if(!terms.length)return [];
 const clauses=[],args=[];if(filters.conversationId){clauses.push('conversation_id=?');args.push(filters.conversationId);}
 const where=clauses.length?' WHERE '+clauses.join(' AND '):'';
 const matches=[];
 const knowledge=db.prepare('SELECT * FROM character_knowledge'+where+' ORDER BY updated_at DESC').all(...args);
 for(const item of knowledge){
  const {matched,score}=matchScore(terms,item.character+' '+item.fact+' '+item.known_status);if(!matched)continue;
  matches.push(...hydrate(resolveSources(db,item.conversation_id,[],parseJson(item.source_sequences_json)),{memoryEvidence:{type:'character-knowledge',character:item.character,fact:item.fact,status:item.known_status}},score,'character-knowledge'));
 }
 const relationships=db.prepare('SELECT * FROM memory_relationships'+where+' ORDER BY updated_at DESC').all(...args);
 for(const item of relationships){
  const relationship=parseJson(item.relationship_json,{}),{matched,score}=matchScore(terms,item.character_a+' '+item.character_b+' '+JSON.stringify(relationship));if(!matched)continue;
  matches.push(...hydrate(resolveSources(db,item.conversation_id,[],parseJson(item.source_sequences_json)),{memoryEvidence:{type:'relationship',characters:[item.character_a,item.character_b],relationship}},score,'relationship'));
 }
 return matches.sort((a,b)=>b.score-a.score||a.conversation_id.localeCompare(b.conversation_id)||a.sequence-b.sequence).slice(0,limit).map((row,index)=>({...row,rank:index+1}));
}
