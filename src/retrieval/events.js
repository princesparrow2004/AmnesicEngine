function tokens(value){return [...new Set((String(value??'').toLocaleLowerCase().match(/[\\p{L}\\p{N}]+/gu)??[]).filter(token=>token.length>1))];}
export function searchEvents(db,{query,filters={},limit=20}={}){
 const terms=tokens(query);if(!terms.length)return [];
 const clauses=[],args=[];
 if(filters.conversationId){clauses.push('conversation_id=?');args.push(filters.conversationId);}
 const rows=db.prepare('SELECT * FROM memory_events'+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY confidence DESC,updated_at DESC LIMIT ?').all(...args,Math.max(limit*8,limit));
 const matches=[];
 for(const event of rows){
  let participants=[],facts=[],sequences=[],messageIds=[];
  try{participants=JSON.parse(event.participants_json);facts=JSON.parse(event.facts_json);sequences=JSON.parse(event.source_sequences_json);messageIds=JSON.parse(event.source_message_ids_json);}catch{continue;}
  const haystack=[event.description,...participants,...facts.map(v=>typeof v==='string'?v:JSON.stringify(v))].join(' ').toLocaleLowerCase();
  const matched=terms.filter(term=>haystack.includes(term));if(!matched.length)continue;
  const sourceRows=[];
  const addById=db.prepare('SELECT m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE h.message_id=m.id AND m.conversation_id=? AND m.logical_message_id=?');
  const addBySequence=db.prepare('SELECT m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE h.message_id=m.id AND m.conversation_id=? AND m.sequence=?');
  for(const id of messageIds){const row=addById.get(event.conversation_id,id);if(row)sourceRows.push(row);}
  for(const sequence of sequences){if(Number.isSafeInteger(sequence)){const row=addBySequence.get(event.conversation_id,sequence);if(row)sourceRows.push(row);}}
  const seen=new Set();
  for(const row of sourceRows){const key=row.conversation_id+'\\0'+row.sequence;if(seen.has(key))continue;seen.add(key);matches.push({...row,metadata:JSON.parse(row.metadata_json),event:{id:event.id,description:event.description,participants,facts,confidence:event.confidence},rank:0,score:matched.length/(terms.length||1),source:'event'});}
 }
 matches.sort((a,b)=>b.score-a.score||a.conversation_id.localeCompare(b.conversation_id)||a.sequence-b.sequence);
 return matches.slice(0,limit).map((row,index)=>({...row,rank:index+1}));
}
