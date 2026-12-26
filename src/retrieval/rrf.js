export function reciprocalRankFusion(rankings,{k=60,limit=50}={}) {
 if(!Number.isFinite(k)||k<0)throw new RangeError('RRF k must be a non-negative number.');
 const fused=new Map();
 for(const ranking of rankings){
  const seen=new Set();
  for(let i=0;i<ranking.length;i++){const item=ranking[i];const key=item.conversation_id+'\0'+item.source_message_id;if(seen.has(key))continue;seen.add(key);
   const entry=fused.get(key)??{...item,rrfScore:0,rankings:[]};entry.rrfScore+=1/(k+i+1);entry.rankings.push({source:item.source??'unknown',rank:item.rank??i+1});if(item.event)entry.event=item.event;if(item.memoryEvidence){entry.memoryEvidence=[...(entry.memoryEvidence??[]),item.memoryEvidence];}
   if(item.sequence<entry.sequence)Object.assign(entry,{id:item.id,sequence:item.sequence,speaker:item.speaker,content:item.content,timestamp:item.timestamp,metadata:item.metadata});
   fused.set(key,entry);
  }
 }
 return [...fused.values()].sort((a,b)=>b.rrfScore-a.rrfScore||a.conversation_id.localeCompare(b.conversation_id)||a.sequence-b.sequence||a.source_message_id.localeCompare(b.source_message_id)).slice(0,limit).map((r,i)=>({...r,rank:i+1,source:'hybrid'}));
}
