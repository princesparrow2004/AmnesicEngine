import {normalizeFilters} from './filters.js';
function quoteFts(value){return '"'+String(value).replaceAll('"','""')+'"';}
function toFtsPhrase(query){
 const input=String(query??'').trim();if(!input)return '';
 const terms=[];
 const unquoted=input.replace(/"((?:[^"]|"")*)"/g,(_,phrase)=>{const clean=phrase.replaceAll('""','"').trim();if(clean)terms.push(quoteFts(clean));return ' ';});
 for(const token of unquoted.match(/[\p{L}\p{N}]+/gu)??[])terms.push(quoteFts(token));
 return [...new Set(terms)].join(' OR ');
}
export function searchLexical(db,{query,filters={},limit}={}){
 const f=normalizeFilters({...filters,limit:limit??filters.limit}),phrase=toFtsPhrase(query);if(!phrase)return [];
 const clauses=['messages_fts MATCH ?'],args=[phrase];
 if(f.conversationId){clauses.push('m.conversation_id=?');args.push(f.conversationId);}
 if(f.speakers.length){clauses.push('m.speaker IN ('+f.speakers.map(()=>'?').join(',')+')');args.push(...f.speakers);}
 if(f.fromTimestamp){clauses.push('m.timestamp>=?');args.push(f.fromTimestamp);}
 if(f.toTimestamp){clauses.push('m.timestamp<=?');args.push(f.toTimestamp);}
 if(f.minSequence!=null){clauses.push('m.sequence>=?');args.push(f.minSequence);}
 if(f.maxSequence!=null){clauses.push('m.sequence<=?');args.push(f.maxSequence);}
 const sql='SELECT m.id,m.conversation_id,m.source_message_id,m.sequence,m.speaker,m.content,m.timestamp,m.metadata_json,bm25(messages_fts) AS lexical_score FROM messages_fts JOIN messages m ON m.id=messages_fts.rowid JOIN message_revision_heads h ON h.message_id=m.id LEFT JOIN conversations c ON c.id=m.conversation_id WHERE '+clauses.join(' AND ')+' ORDER BY lexical_score ASC,m.conversation_id ASC,m.sequence ASC LIMIT ?';
 return db.prepare(sql).all(...args,f.limit).map((r,i)=>({...r,metadata:JSON.parse(r.metadata_json),rank:i+1,source:'lexical',score:r.lexical_score}));
}
