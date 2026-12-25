import { readFileSync } from 'node:fs';
import { TextDecoder } from 'node:util';
import { hashMessage, canonicalize } from './hash.js';
function assertUnicode(value,label) {
 if (typeof value==='string') {
  for(let i=0;i<value.length;i++){const c=value.charCodeAt(i);if(c===0)throw Error(label+' contains a NUL character, which SQLite TEXT/FTS cannot round-trip safely.');if(c>=0xD800&&c<=0xDBFF){const n=value.charCodeAt(i+1);if(!(n>=0xDC00&&n<=0xDFFF))throw Error(label+' contains an unpaired UTF-16 surrogate.');i++;}else if(c>=0xDC00&&c<=0xDFFF)throw Error(label+' contains an unpaired UTF-16 surrogate.');}
 } else if(Array.isArray(value)) value.forEach((v,i)=>assertUnicode(v,label+'['+i+']'));
 else if(value&&typeof value==='object') for(const [k,v] of Object.entries(value)){assertUnicode(k,label+' key');assertUnicode(v,label+'.'+k);}
}
function normalize(r,n) {
 if(!r||typeof r!=='object'||Array.isArray(r))throw Error('Line '+n+': expected a JSON object.');
 const conversationId=r.conversation_id??r.conversationId??r.chat_id, sourceMessageId=r.message_id??r.messageId??r.id;
 const rawSequence=r.sequence??r.turn_index??r.order, speaker=r.speaker??r.role??r.name, content=r.content??r.text;
 if(typeof conversationId!=='string'||!conversationId.trim())throw Error('Line '+n+': conversation_id is required.');
 if(typeof sourceMessageId==='number'&&!Number.isSafeInteger(sourceMessageId))throw Error('Line '+n+': numeric message IDs must be safe integers; provide large IDs as strings.');
 if(typeof sourceMessageId!=='string'&&!(typeof sourceMessageId==='number'&&Number.isSafeInteger(sourceMessageId)))throw Error('Line '+n+': message_id (or id) is required and must be a string or safe integer.');
 if(typeof rawSequence!=='number'&&!(typeof rawSequence==='string'&&/^(0|[1-9][0-9]*)$/.test(rawSequence)))throw Error('Line '+n+': sequence must be a non-negative safe integer number or digit string.');
 const sequence=Number(rawSequence);if(!Number.isSafeInteger(sequence)||sequence<0)throw Error('Line '+n+': sequence must be a non-negative safe integer.');
 if(typeof speaker!=='string'||!speaker.trim())throw Error('Line '+n+': speaker is required.');
 if(typeof content!=='string')throw Error('Line '+n+': content must be a string.');
 const metadata=r.metadata===undefined?{}:r.metadata, conversationMetadata=r.conversation_metadata===undefined?{}:r.conversation_metadata;
 if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw Error('Line '+n+': metadata must be a JSON object when provided.');
 if(!conversationMetadata||typeof conversationMetadata!=='object'||Array.isArray(conversationMetadata))throw Error('Line '+n+': conversation_metadata must be a JSON object when provided.');
 const m={conversationId:conversationId.trim(),sourceMessageId:String(sourceMessageId),sequence,speaker,content,timestamp:r.timestamp==null?null:String(r.timestamp),metadata};
 assertUnicode(m.content,'Line '+n+' content');assertUnicode(m.speaker,'Line '+n+' speaker');assertUnicode(m.timestamp??'','Line '+n+' timestamp');assertUnicode(metadata,'Line '+n+' metadata');assertUnicode(conversationMetadata,'Line '+n+' conversation_metadata');
 m.contentSha256=hashMessage(m);
 return {...m,title:typeof r.conversation_title==='string'?r.conversation_title:null,conversationCreatedAt:r.conversation_created_at==null?null:String(r.conversation_created_at),conversationMetadata};
}
export async function importJsonl(db,filename) {
 // Complete all asynchronous/file work before touching the caller-owned connection transaction.
 const bytes=readFileSync(filename);let source;
 try{source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch(error){throw new Error('Import file is not valid UTF-8; refusing to alter source text.',{cause:error});}
 if(source.charCodeAt(0)===0xFEFF)source=source.slice(1);
 const lines=source.split(/\r?\n/), records=[];
 for(let i=0;i<lines.length;i++){const line=lines[i];if(!line.trim())continue;let raw;try{raw=JSON.parse(line);}catch(e){throw Error('Line '+(i+1)+': invalid JSON: '+e.message,{cause:e});}records.push({record:normalize(raw,i+1),line:i+1});}
 const now=new Date().toISOString();
 const addConversation=db.prepare("INSERT INTO conversations(id,source_key,title,created_at,imported_at,metadata_json) VALUES(?,?,?,?,?,?) ON CONFLICT(source_key) DO NOTHING");
 const getConversation=db.prepare('SELECT id,title,metadata_json FROM conversations WHERE source_key=?');
 const getMessage=db.prepare('SELECT content_sha256 FROM messages WHERE conversation_id=? AND source_message_id=?');
 const getSequence=db.prepare('SELECT source_message_id FROM messages WHERE conversation_id=? AND sequence=?');
 const addMessage=db.prepare('INSERT INTO messages(conversation_id,source_message_id,sequence,speaker,content,timestamp,metadata_json,content_sha256,imported_at) VALUES(?,?,?,?,?,?,?,?,?)');
 let imported=0,skipped=0;
 db.exec('BEGIN IMMEDIATE');
 try{
  for(const {record:m,line} of records){
   addConversation.run(m.conversationId,m.conversationId,m.title,m.conversationCreatedAt,now,JSON.stringify(m.conversationMetadata));
   const conversation=getConversation.get(m.conversationId);
   if(m.title!==null&&conversation.title!==m.title)throw Error('Line '+line+': conflicting conversation title for '+m.conversationId+'; archive metadata was not changed.');
   if(JSON.stringify(canonicalize(JSON.parse(conversation.metadata_json)))!==JSON.stringify(canonicalize(m.conversationMetadata)))throw Error('Line '+line+': conflicting conversation metadata for '+m.conversationId+'; archive metadata was not changed.');
   const existing=getMessage.get(conversation.id,m.sourceMessageId);
   if(existing){if(existing.content_sha256!==m.contentSha256)throw Error('Line '+line+': conflicting re-import for message '+m.sourceMessageId+' in conversation '+m.conversationId+'; archive was not changed.');skipped++;continue;}
   const sequenceConflict=getSequence.get(conversation.id,m.sequence);
   if(sequenceConflict)throw Error('Line '+line+': sequence '+m.sequence+' in conversation '+m.conversationId+' is already assigned to message '+sequenceConflict.source_message_id+'.');
   addMessage.run(conversation.id,m.sourceMessageId,m.sequence,m.speaker,m.content,m.timestamp,JSON.stringify(m.metadata),m.contentSha256,now);imported++;
  }
  db.exec('COMMIT');return {imported,skipped,lines:records.length};
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
}
