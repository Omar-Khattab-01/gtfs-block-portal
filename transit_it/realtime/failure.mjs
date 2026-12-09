// Log a useful cause without serializing feed records, request bodies or secrets.
export function failureReason(error){
 const message=String(error?.message||'');
 if(message.startsWith('D1_'))return message.replace(/"[^"\n]*"|'[^'\n]*'/g,'[value]').slice(0,240);
 for(const known of ['Vehicle history shard is full','Slice snapshot is not newer','A closing activity period requires its full sample trail','Vehicle slice failed','Invalid slice response'])if(message===known)return known;
 if(error?.name==='TypeError'){const frames=String(error.stack||'').split('\n').slice(1,5).map(line=>line.match(/^\s*at ([A-Za-z0-9_$.<>]+)/)?.[1]).filter(Boolean);return 'TypeError'+(frames.length?' at '+frames.join(', '):'');}
 return typeof error?.name==='string'?error.name.slice(0,60):'Unknown collection error';
}
