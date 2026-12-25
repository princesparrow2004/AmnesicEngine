import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { hashMessage } from './hash.js';
function normalize(r, n) {
 if (!r || typeof r !== 'object' || Array.isArray(r)) throw Error('Line '+n+': expected a JSON object.');
 const conversationId=r.conversation_id ?? r.conversationId ?? r.chat_id;
 const sourceMessageId=r.message_id ?? r.messageId ?? r.id;
 const sequence=r.sequence ?? r.turn_index ?? r.order;
 const speaker=r.speaker ?? r.role ?? r.name, content=r.content ?? r.text;
 if (typeof conversationId!=='string' || !conversationId.trim()) throw Error('Line '+n+': conversation_id is required.');
 if (typeof sourceMessageId!=='string' && typeof sourceMessageId!=='number') throw Error('Line '+n+': message_id (or id) is required for stable imports.');
 if (!Number.isSafeInteger(Number(sequence)) || Number(sequence)<0) throw Error('Line '+n+': sequence must be a non-negative safe integer.');
 if (typeof speaker!=='string' || !speaker.trim()) throw Error('Line '+n+': speaker is required.');
 if (typeof content!=='string') throw Error('Line '+n+': content must be a string.');
 const metadata=r.metadata && typeof r.metadata==='object' && !Array.isArray(r.metadata) ? r.metadata : {};
 const m={conversationId:conversationId.trim(),sourceMessageId:String(sourceMessageId),sequence:Number(sequence),speaker,content,timestamp:r.timestamp==null?null:String(r.timestamp),metadata};
 m.contentSha256=hashMessage(m);
 return {...m,title:typeof r.conversation_title==='string'?r.conversation_title:null,conversationCreatedAt:r.conversation_created_at==null?null:String(r.conversation_created_at),conversationMetadata:r.conversation_metadata&&typeof r.conversation_metadata==='object'?r.conversation_metadata:{}};
}
export async function importJsonl(db, filename) {
 const now=new Date().toISOString();
 const addConversation=db.prepare("INSERT INTO conversations(id,source_key,title,created_at,imported_at,metadata_json) VALUES(?,?,?,?,?,?) ON CONFLICT(source_key) DO NOTHING");
 const getConversation=db.prepare('SELECT id FROM conversations WHERE source_key=?');
 const getMessage=db.prepare('SELECT id,content_sha256 FROM messages WHERE conversation_id=? AND source_message_id=?');
 const addMessage=db.prepare('INSERT INTO messages(conversation_id,source_message_id,sequence,speaker,content,timestamp,metadata_json,content_sha256,imported_at) VALUES(?,?,?,?,?,?,?,?,?)');
 let imported=0, skipped=0, lineNumber=0, activeConversation=null;
 db.exec('BEGIN IMMEDIATE');
 try {
  const lines=createInterface({input:createReadStream(filename,{encoding:'utf8'}),crlfDelay:Infinity});
  for await (const line of lines) {
   lineNumber++; if (!line.trim()) continue;
   let raw; try { raw=JSON.parse(line); } catch(e) { throw Error('Line '+lineNumber+': invalid JSON: '+e.message,{cause:e}); }
   const m=normalize(raw,lineNumber);
   if (activeConversation!==m.conversationId) { addConversation.run(m.conversationId,m.conversationId,m.title,m.conversationCreatedAt,now,JSON.stringify(m.conversationMetadata)); activeConversation=m.conversationId; }
   const conversation=getConversation.get(m.conversationId);
   const existing=getMessage.get(conversation.id,m.sourceMessageId);
   if (existing) { if (existing.content_sha256!==m.contentSha256) throw Error('Line '+lineNumber+': conflicting re-import for message '+m.sourceMessageId+' in conversation '+m.conversationId+'; archive was not changed.'); skipped++; continue; }
   addMessage.run(conversation.id,m.sourceMessageId,m.sequence,m.speaker,m.content,m.timestamp,JSON.stringify(m.metadata),m.contentSha256,now); imported++;
  }
  db.exec('COMMIT'); return {imported,skipped,lines:lineNumber};
 } catch(error) { try { db.exec('ROLLBACK'); } catch {} throw error; }
}
