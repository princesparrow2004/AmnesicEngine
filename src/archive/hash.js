import { createHash } from 'node:crypto';
export function canonicalize(value) {
 if (Array.isArray(value)) return value.map(canonicalize);
 if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalize(value[key])]));
 return value;
}
export function hashMessage(m) {
 const canonical = JSON.stringify({sourceMessageId:m.sourceMessageId,sequence:m.sequence,speaker:m.speaker,content:m.content,timestamp:m.timestamp ?? null,metadata:canonicalize(m.metadata)});
 return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
