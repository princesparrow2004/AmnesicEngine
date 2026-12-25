import {searchLexical} from './lexical.js';
import {searchMetadata} from './metadata.js';
import {normalizeFilters} from './filters.js';
import {reciprocalRankFusion} from './rrf.js';
import {buildContextWindows} from './windows.js';
export async function retrieve(db,{query,queryVector=null,filters={},semanticIndex=null,limit=20,windowSize=5,rrfK=60,expandIf=null}={}) {
 const f=normalizeFilters({...filters,limit:Math.max(limit*4,filters.limit??0)});
 const lexical=searchLexical(db,{query,filters:f,limit:f.limit});
 const metadata=searchMetadata(db,{filters:f,limit:f.limit});
 const layerA=reciprocalRankFusion([lexical,metadata],{k:rrfK,limit:f.limit}).map((r,i)=>({...r,source:'layer-a',rank:i+1}));
 let semantic=[];
 if(semanticIndex&&queryVector){
  const raw=await semanticIndex.search({queryVector,conversationId:f.conversationId,participants:f.participants,limit:f.limit});
  const ids=raw.map(r=>({conversation_id:r.conversationId,source_message_id:r.messageId,sequence:r.sequence,score:r.score,rank:r.rank,source:'semantic'}));
  for(const hit of ids){if(f.minSequence!=null&&hit.sequence<f.minSequence)continue;if(f.maxSequence!=null&&hit.sequence>f.maxSequence)continue;}
  if(ids.length){const byId=new Map(db.prepare('SELECT conversation_id,source_message_id,id,sequence,speaker,content,timestamp,metadata_json FROM messages WHERE conversation_id=?').all(f.conversationId??'').map(r=>[r.source_message_id,r]));
   semantic=ids.map(h=>{const m=byId.get(h.source_message_id);return m?{...m,metadata:JSON.parse(m.metadata_json),rank:h.rank,score:h.score,source:'semantic'}:null;}).filter(Boolean).filter(m=>(!f.speakers.length||f.speakers.includes(m.speaker))&&(!f.fromTimestamp||m.timestamp>=f.fromTimestamp)&&(!f.toTimestamp||m.timestamp<=f.toTimestamp)&& (f.minSequence==null||m.sequence>=f.minSequence)&&(f.maxSequence==null||m.sequence<=f.maxSequence));
  }
 }
 const hits=reciprocalRankFusion([layerA,semantic],{k:rrfK,limit});
 const windows=buildContextWindows(db,hits,{windowSize,expandIf});
 return {query,filters:f,rankedHits:hits,windows,diagnostics:{layerA:layerA.length,lexical:lexical.length,metadata:metadata.length,semantic:semantic.length,windowCount:windows.length}};
}
export {searchLexical} from './lexical.js';
export {searchMetadata} from './metadata.js';
export {InMemoryCosineIndex,cosineSimilarity} from './cosine.js';
export {reciprocalRankFusion} from './rrf.js';
export {buildContextWindows} from './windows.js';
