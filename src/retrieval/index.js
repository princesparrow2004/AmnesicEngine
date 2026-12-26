import {searchLexical} from './lexical.js';
import {searchMetadata} from './metadata.js';
import {normalizeFilters} from './filters.js';
import {reciprocalRankFusion} from './rrf.js';
import {buildContextWindows} from './windows.js';
import {searchEvents,searchCharacterMemory} from './events.js';
export async function retrieve(db,{query,queryVector=null,filters={},semanticIndex=null,limit=20,windowSize=5,rrfK=60,expandIf=null}={}) {
 const f=normalizeFilters({...filters,limit:Math.max(limit*4,filters.limit??0)});
 const lexicalRaw=searchLexical(db,{query,filters:f,limit:f.limit});
 const metadata=searchMetadata(db,{filters:f,limit:f.limit});
 const events=searchEvents(db,{query,filters:f,limit:f.limit});
 const characterMemory=searchCharacterMemory(db,{query,filters:f,limit:f.limit});
 const metadataAllowed=new Set(metadata.map(m=>m.conversation_id+'\0'+m.source_message_id));
 const lexical=(f.tags.length||f.participants.length)?lexicalRaw.filter(m=>metadataAllowed.has(m.conversation_id+'\0'+m.source_message_id)):lexicalRaw;
 const layerA=reciprocalRankFusion([lexical,metadata,events,characterMemory],{k:rrfK,limit:f.limit}).map((r,i)=>({...r,source:'layer-a',rank:i+1}));
 let semantic=[];
 if(semanticIndex&&queryVector){
  const raw=await semanticIndex.search({queryVector,conversationId:f.conversationId,participants:f.participants,limit:f.limit});
  const ids=raw.map(r=>({conversation_id:r.conversationId,source_message_id:r.messageId,sequence:r.sequence,score:r.score,rank:r.rank,source:'semantic'}));
  if(ids.length){
   semantic=[];
   for(const h of ids){
    const m=db.prepare('SELECT m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json FROM messages m JOIN message_revision_heads h ON h.message_id=m.id WHERE m.conversation_id=? AND m.source_message_id=? AND h.message_id=m.id').get(h.conversation_id,h.source_message_id);
    if(!m)continue;
    if(f.speakers.length&&!f.speakers.includes(m.speaker))continue;
    if(f.fromTimestamp&&(!m.timestamp||m.timestamp<f.fromTimestamp))continue;
    if(f.toTimestamp&&(!m.timestamp||m.timestamp>f.toTimestamp))continue;
    if(f.minSequence!=null&&m.sequence<f.minSequence)continue;
    if(f.maxSequence!=null&&m.sequence>f.maxSequence)continue;
    if((f.tags.length||f.participants.length)&&!metadataAllowed.has(m.conversation_id+'\0'+m.source_message_id))continue;
    semantic.push({...m,metadata:JSON.parse(m.metadata_json),rank:h.rank,score:h.score,source:'semantic'});
   }
  }
 }
 const hits=reciprocalRankFusion([layerA,semantic],{k:rrfK,limit});
 const windows=buildContextWindows(db,hits,{windowSize,expandIf,maxSequence:f.maxSequence});
 return {query,filters:f,rankedHits:hits,windows,diagnostics:{layerA:layerA.length,lexical:lexical.length,metadata:metadata.length,events:events.length,characterMemory:characterMemory.length,semantic:semantic.length,windowCount:windows.length}};
}
export {searchLexical} from './lexical.js';
export {searchMetadata} from './metadata.js';
export {searchEvents,searchCharacterMemory} from './events.js';
export {InMemoryCosineIndex,cosineSimilarity} from './cosine.js';
export {reciprocalRankFusion} from './rrf.js';
export {buildContextWindows} from './windows.js';
