export function normalizeFilters(filters={}) {
 const list=v=>v==null?[]:(Array.isArray(v)?v:[v]).map(x=>String(x).trim()).filter(Boolean);
 return {conversationId:filters.conversationId??null,speakers:list(filters.speakers),participants:list(filters.participants),tags:list(filters.tags).map(x=>x.toLocaleLowerCase()),fromTimestamp:filters.fromTimestamp??null,toTimestamp:filters.toTimestamp??null,minSequence:filters.minSequence??null,maxSequence:filters.maxSequence??null,limit:Math.max(1,Math.min(500,Number(filters.limit)||50))};
}
export function messagePassesFilters(message,filters) {
 if(filters.conversationId && message.conversation_id!==filters.conversationId)return false;
 if(filters.speakers.length&&!filters.speakers.includes(message.speaker))return false;
 if(filters.fromTimestamp&&(!message.timestamp||message.timestamp<filters.fromTimestamp))return false;
 if(filters.toTimestamp&&(!message.timestamp||message.timestamp>filters.toTimestamp))return false;
 if(filters.minSequence!=null&&message.sequence<filters.minSequence)return false;
 if(filters.maxSequence!=null&&message.sequence>filters.maxSequence)return false;
 return true;
}
