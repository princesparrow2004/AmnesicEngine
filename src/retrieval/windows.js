function messageView(r){return {id:r.id,conversationId:r.conversation_id,sourceMessageId:r.source_message_id,sequence:r.sequence,speaker:r.speaker,content:r.content,timestamp:r.timestamp,metadata:JSON.parse(r.metadata_json)};}
export function buildContextWindows(db,anchors,{windowSize=5,expandIf=null}={}) {
 if(!Number.isInteger(windowSize)||windowSize<1)throw new RangeError('windowSize must be a positive integer.');
 const grouped=new Map();for(const a of anchors){if(!grouped.has(a.conversation_id))grouped.set(a.conversation_id,[]);grouped.get(a.conversation_id).push(a);}
 const ranges=[];
 for(const [conversationId,items] of grouped){
  const all=db.prepare('SELECT id,conversation_id,source_message_id,sequence,speaker,content,timestamp,metadata_json FROM messages WHERE conversation_id=? ORDER BY sequence,id').all(conversationId);
  const byId=new Map(all.map((m,i)=>[m.source_message_id,i]));
  for(const anchor of items){const index=byId.get(anchor.source_message_id);if(index==null)continue;
   let left=Math.floor((windowSize-1)/2),right=windowSize-1-left;
   let start=Math.max(0,index-left),end=Math.min(all.length-1,index+right);
   while(typeof expandIf==='function'&&((start>0&&expandIf({side:'before',boundary:messageView(all[start-1]),window:all.slice(start,end+1).map(messageView),anchor}) )||(end<all.length-1&&expandIf({side:'after',boundary:messageView(all[end+1]),window:all.slice(start,end+1).map(messageView),anchor})))){
    if(start>0&&expandIf({side:'before',boundary:messageView(all[start-1]),window:all.slice(start,end+1).map(messageView),anchor}))start--;
    if(end<all.length-1&&expandIf({side:'after',boundary:messageView(all[end+1]),window:all.slice(start,end+1).map(messageView),anchor}))end++;
   }
   ranges.push({conversationId,start,end,anchorIds:[anchor.source_message_id]});
  }
 }
 ranges.sort((a,b)=>a.conversationId.localeCompare(b.conversationId)||a.start-b.start||a.end-b.end);
 const merged=[];for(const r of ranges){const last=merged.at(-1);if(last&&last.conversationId===r.conversationId&&r.start<=last.end+1){last.end=Math.max(last.end,r.end);last.anchorIds.push(...r.anchorIds);}else merged.push({...r,anchorIds:[...r.anchorIds]});}
 return merged.map(r=>{const all=db.prepare('SELECT id,conversation_id,source_message_id,sequence,speaker,content,timestamp,metadata_json FROM messages WHERE conversation_id=? ORDER BY sequence,id').all(r.conversationId);const messages=all.slice(r.start,r.end+1).map(messageView);
  const first=messages[0],last=messages.at(-1);const block=db.prepare('SELECT label FROM scene_blocks WHERE conversation_id=? AND start_sequence<=? AND end_sequence>=? ORDER BY (end_sequence-start_sequence) ASC,id LIMIT 1').get(r.conversationId,last.sequence,first.sequence);
  return {conversationId:r.conversationId,startSequence:first.sequence,endSequence:last.sequence,sceneLabel:block?.label??null,header:'Turns '+first.sequence+'–'+last.sequence+(block?.label?' | '+block.label:''),anchorMessageIds:[...new Set(r.anchorIds)].sort(),messages};
 });
}
