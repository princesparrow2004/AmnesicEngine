function messageView(r){return {id:r.id,conversationId:r.conversation_id,sourceMessageId:r.source_message_id,sequence:r.sequence,speaker:r.speaker,content:r.content,timestamp:r.timestamp,metadata:JSON.parse(r.metadata_json)};}
const COLUMNS='m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json';
export function buildContextWindows(db,anchors,{windowSize=5,expandIf=null,maxSequence=null}={}){
 if(!Number.isInteger(windowSize)||windowSize<1)throw new RangeError('windowSize must be a positive integer.');
 const grouped=new Map();for(const a of anchors){if(!grouped.has(a.conversation_id))grouped.set(a.conversation_id,[]);grouped.get(a.conversation_id).push(a);}
 const ranges=[],messagesByConversation=new Map();
 for(const [conversationId,items] of grouped){
  const all=db.prepare('SELECT '+COLUMNS+' FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE m.conversation_id=? AND (? IS NULL OR m.sequence<=?) ORDER BY m.sequence,m.id').all(conversationId,maxSequence,maxSequence);
  messagesByConversation.set(conversationId,all);const byId=new Map(all.map((m,i)=>[m.source_message_id,i]));
  for(const anchor of items){const index=byId.get(anchor.source_message_id);if(index==null)continue;
   let left=Math.floor((windowSize-1)/2),right=windowSize-1-left,start=Math.max(0,index-left),end=Math.min(all.length-1,index+right);
   if(typeof expandIf==='function')while(true){let changed=false;const current=all.slice(start,end+1).map(messageView);
    if(start>0&&expandIf({side:'before',boundary:messageView(all[start-1]),window:current,anchor})){start--;changed=true;}
    const updated=all.slice(start,end+1).map(messageView);
    if(end<all.length-1&&expandIf({side:'after',boundary:messageView(all[end+1]),window:updated,anchor})){end++;changed=true;}
    if(!changed)break;
   }
   ranges.push({conversationId,start,end,anchorIds:[anchor.source_message_id],evidence:[...(anchor.event?[{type:'event',description:anchor.event.description,participants:anchor.event.participants??[]}]:[]),...(Array.isArray(anchor.memoryEvidence)?anchor.memoryEvidence:[])],score:Number.isFinite(anchor.rrfScore)?anchor.rrfScore:(Number.isFinite(anchor.score)?anchor.score:0)});
  }
 }
 ranges.sort((a,b)=>a.conversationId.localeCompare(b.conversationId)||a.start-b.start||a.end-b.end);
 const merged=[];for(const r of ranges){const last=merged.at(-1);if(last&&last.conversationId===r.conversationId&&r.start<=last.end+1){last.end=Math.max(last.end,r.end);last.anchorIds.push(...r.anchorIds);last.evidence.push(...r.evidence);last.score=Math.max(last.score,r.score);}else merged.push({...r,anchorIds:[...r.anchorIds],evidence:[...r.evidence]});}
 return merged.map(r=>{const all=messagesByConversation.get(r.conversationId)??[],messages=all.slice(r.start,r.end+1).map(messageView),first=messages[0],last=messages.at(-1);
  const block=db.prepare('SELECT label FROM scene_blocks WHERE conversation_id=? AND start_sequence<=? AND end_sequence>=? ORDER BY (end_sequence-start_sequence) ASC,id LIMIT 1').get(r.conversationId,last.sequence,first.sequence);
  return {conversationId:r.conversationId,startSequence:first.sequence,endSequence:last.sequence,sceneLabel:block?.label??null,header:'Turns '+first.sequence+'–'+last.sequence+(block?.label?' | '+block.label:''),anchorMessageIds:[...new Set(r.anchorIds)].sort(),evidence:[...new Map(r.evidence.map(item=>[JSON.stringify(item),item])).values()],score:r.score,priority:r.score,messages};
 });
}