export async function vehicleHistory({date='',start='',end='',vehicle='',signal}={},fetcher=fetch){
 let first=null,cursor='',pages=0;const archives=new Map(),seenCursors=new Set();
 do{
  const query=new URLSearchParams({date});if(start||end){query.set('start',start);query.set('end',end);}if(vehicle)query.set('vehicle',vehicle);if(cursor)query.set('cursor',cursor);
  const response=await fetcher('/api/vehicles?'+query,{cache:'no-store',signal}),data=await response.json();
  if(!response.ok||data.configured!==true)throw Error(data.error||'Vehicle history is unavailable');
  if(!first)first=data;
  for(const record of data.archived||[])archives.set(record.outing.outing_id,record);
  cursor=data.next_cursor||'';pages++;
  if(cursor&&seenCursors.has(cursor))throw Error('History pagination did not advance');if(cursor)seenCursors.add(cursor);
 }while(cursor);
 return {...first,archived:[...archives.values()],history_pages:pages,history_limited:false};
}
