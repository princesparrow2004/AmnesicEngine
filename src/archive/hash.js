import { createHash } from 'node:crypto';
export function hashMessage(m) {
 const canonical = JSON.stringify({ sourceMessageId:m.sourceMessageId, sequence:m.sequence, speaker:m.speaker, content:m.content, timestamp:m.timestamp ?? null, metadata:m.metadata });
 return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
