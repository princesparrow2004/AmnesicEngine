export function cosineSimilarity(a,b) {
 if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length||a.length===0)throw new TypeError('Cosine vectors must be non-empty arrays of equal length.');
 let dot=0,aa=0,bb=0;for(let i=0;i<a.length;i++){const x=Number(a[i]),y=Number(b[i]);if(!Number.isFinite(x)||!Number.isFinite(y))throw new TypeError('Cosine vectors must contain finite numbers.');dot+=x*y;aa+=x*x;bb+=y*y;}
 if(aa===0||bb===0)return 0;return dot/(Math.sqrt(aa)*Math.sqrt(bb));
}
export class InMemoryCosineIndex {
 #records=new Map();
 add({conversationId,messageId,sequence,speaker,vector,participants=[]}) {
  if(!conversationId||!messageId)throw new TypeError('conversationId and messageId are required.');
  if(!Array.isArray(vector)||!vector.length)throw new TypeError('A non-empty vector is required.');
  this.#records.set(conversationId+'\0'+messageId,{conversationId,messageId,sequence,speaker,vector:[...vector],participants:[...participants]});
  return this;
 }
 remove(conversationId,messageId){return this.#records.delete(conversationId+'\0'+messageId);}
 clear(){this.#records.clear();}
 async search({queryVector,conversationId,participants=[],limit=50}={}) {
  if(!Array.isArray(queryVector)||!queryVector.length)return [];
  const hits=[];for(const r of this.#records.values()){
   if(conversationId&&r.conversationId!==conversationId)continue;
   if(participants.length&&!participants.some(p=>r.participants.includes(p)||r.speaker===p))continue;
   if(r.vector.length!==queryVector.length)continue;
   hits.push({...r,score:cosineSimilarity(queryVector,r.vector)});
  }
  hits.sort((a,b)=>b.score-a.score||a.conversationId.localeCompare(b.conversationId)||a.sequence-b.sequence||a.messageId.localeCompare(b.messageId));
  return hits.slice(0,Math.max(1,limit)).map((r,i)=>({...r,rank:i+1,source:'semantic'}));
 }
}
