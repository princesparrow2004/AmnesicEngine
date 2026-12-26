import {normalizeFilters,messagePassesFilters} from './filters.js';
const KEYS=['tags','characters','participants','location','emotional_tone','emotionalTone','key_objects','keyObjects','events','topics','relationships'];
function flatten(value,out=[]) {
 if(value==null)return out; if(Array.isArray(value)){for(const v of value)flatten(v,out);return out;}
 if(typeof value==='object'){for(const [k,v] of Object.entries(value)){if(KEYS.includes(k))flatten(v,out);else if(typeof v==='object')flatten(v,out);}return out;}
 out.push(String(value).toLocaleLowerCase()); return out;
}
export function searchMetadata(db,{filters={},limit}={}) {
 const f=normalizeFilters({...filters,limit:limit??filters.limit}); if(!f.tags.length&&!f.participants.length)return [];
 const blocks=db.prepare('SELECT id,conversation_id,start_sequence,end_sequence,label,metadata_json,provenance_json FROM scene_blocks WHERE (? IS NULL OR conversation_id=?) ORDER BY conversation_id,start_sequence,id').all(f.conversationId,f.conversationId);
 const matches=[];
 for(const b of blocks){
  let meta;try{meta=JSON.parse(b.metadata_json);}catch{continue;}
  const values=flatten(meta);
  const tagHits=f.tags.filter(t=>values.includes(t));
  const participantValues=flatten(meta.participants??meta.characters??[]);
  const participantHits=f.participants.filter(p=>participantValues.includes(p.toLocaleLowerCase()));
  if(f.tags.length&&!tagHits.length)continue; if(f.participants.length&&!participantHits.length)continue;
  const rows=db.prepare('SELECT m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE m.conversation_id=? AND m.sequence BETWEEN ? AND ? ORDER BY m.sequence').all(b.conversation_id,b.start_sequence,b.end_sequence);
  for(const r of rows){if(!messagePassesFilters(r,f))continue;matches.push({...r,metadata:JSON.parse(r.metadata_json),sceneBlock:{id:b.id,label:b.label,startSequence:b.start_sequence,endSequence:b.end_sequence,metadata:meta,provenance:JSON.parse(b.provenance_json)},metadataHits:tagHits.length+participantHits.length});}
 }
 matches.sort((a,b)=>b.metadataHits-a.metadataHits||a.conversation_id.localeCompare(b.conversation_id)||a.sequence-b.sequence);
 const seen=new Set(); return matches.filter(r=>{const k=r.conversation_id+'\0'+r.source_message_id;if(seen.has(k))return false;seen.add(k);return true;}).slice(0,f.limit).map((r,i)=>({...r,rank:i+1,source:'metadata',score:r.metadataHits}));
}
