// Keep immutable history in D1 while a processor updates the live part. No data
// is dropped: the complete, original public JSON layout is restored atomically.
const joinArrays=(a,b)=>`json('['||substr(${a},2,length(${a})-2)||CASE WHEN length(${a})>2 AND length(${b})>2 THEN ',' ELSE '' END||substr(${b},2,length(${b})-2)||']')`;
export function hotVehicleSQL(state,canStripTrail){
 const outing=`json_extract(${state},'$.activity.outings[0]')`;
 const visits=`json(CASE WHEN json_array_length(${outing},'$.visits')>0 THEN json_array(json_extract(${outing},'$.visits[#-1]')) ELSE '[]' END)`;
 const hot=`json_set(json_remove(${outing},'$.prior_trace','$.prior_trip_history'),'$.visits',${visits},'$.__history_delta',1,'$.__history_prefix_count',max(0,json_array_length(${outing},'$.visits')-1))`;
 const trimmed=`CASE WHEN (${canStripTrail}) THEN json_set(${hot},'$.trail',json('[]'),'$.__trail_delta',1) ELSE ${hot} END`;
 // Scalar JSON expressions avoid temporary CTE row scans in the daily D1 quota.
 return `CASE WHEN json_array_length(${state},'$.activity.outings')=1 AND json_type(${outing},'$.visits')='array' THEN json_set(${state},'$.activity.outings[0]',json(${trimmed})) ELSE ${state} END`;
}

export function restoreOutingSQL(next,previous){
 return `(WITH input(n,o) AS MATERIALIZED (SELECT jsonb(${next}),jsonb(${previous})), arrays AS (
 SELECT n,o,coalesce(json_extract(o,'$.visits'),'[]') AS ov,coalesce(json_extract(n,'$.visits'),'[]') AS nv,
 coalesce(json_extract(o,'$.trail'),'[]') AS ot,coalesce(json_extract(n,'$.trail'),'[]') AS nt FROM input),
 prefixes AS (SELECT *,json_remove(ov,'$[#-1]') AS pv,CASE WHEN json_array_length(ot)+json_array_length(nt)>96 THEN json_remove(ot,'$[0]') ELSE ot END AS pt FROM arrays),
 visits AS (SELECT *,CASE WHEN json_extract(n,'$.__history_delta')=1 THEN json_set(n,'$.visits',${joinArrays('pv','nv')}) ELSE n END AS a FROM prefixes),
 trails AS (SELECT *,CASE WHEN json_extract(n,'$.__trail_delta')=1 THEN json_set(a,'$.trail',${joinArrays('pt','nt')}) ELSE a END AS b FROM visits),
 flags AS (SELECT *,CASE WHEN json_extract(n,'$.__trail_delta')=1 AND json_array_length(ot)+json_array_length(nt)>96 THEN json_set(b,'$.trail_truncated',json('true')) ELSE b END AS c FROM trails),
 prior AS (SELECT *,CASE WHEN json_extract(n,'$.__history_delta')=1 AND json_type(o,'$.prior_trace') IS NOT NULL THEN json_set(c,'$.prior_trace',json_extract(o,'$.prior_trace')) ELSE c END AS d FROM flags),
 legacy AS (SELECT CASE WHEN json_extract(n,'$.__history_delta')=1 AND json_type(o,'$.prior_trip_history') IS NOT NULL THEN json_set(d,'$.prior_trip_history',json_extract(o,'$.prior_trip_history')) ELSE d END AS e FROM prior)
 SELECT json_remove(e,'$.__history_delta','$.__trail_delta','$.__history_prefix_count') FROM legacy)`;
}
export const oldVehicleSQL=(payload,id,ordinary=true)=>ordinary?`json_extract(${payload},'$.vehicles.'||json_quote(${id}))`:`(SELECT value FROM json_each(${payload},'$.vehicles') WHERE key=${id})`;
export function restoredBucketSQL(ordinary=true,changedIds=null){
 const old=oldVehicleSQL('old.payload','n.key',ordinary),restored=restoreOutingSQL("json_extract(n.value,'$.activity.outings[0]')","json_extract("+old+",'$.activity.outings[0]')");
 let remaining="coalesce(json_extract(old.payload,'$.vehicles'),'{}')";
 if(changedIds){
  if(changedIds.some(id=>!/^[A-Za-z0-9_-]+$/.test(id)))throw Error('Partial update requires ordinary vehicle identifiers');
  for(let i=0;i<changedIds.length;i+=40)remaining=`json_remove(${remaining},${changedIds.slice(i,i+40).map(id=>`'$."${id}"'`).join(',')})`;
 }
 const vehicleObject=changedIds?`(SELECT json('{'||substr(r,2,length(r)-2)||CASE WHEN length(r)>2 AND length(n)>2 THEN ',' ELSE '' END||substr(n,2,length(n)-2)||'}') FROM assembled)`:'(SELECT json_group_object(id,json(s)) FROM states)';
 return `(WITH old(payload) AS MATERIALIZED (SELECT coalesce((SELECT jsonb(payload) FROM rt_vehicles WHERE bucket=?1),jsonb('{}'))),
 states AS (SELECT n.key AS id,CASE WHEN json_extract(n.value,'$.activity.outings[0].__history_delta')=1 THEN json_set(n.value,'$.activity.outings[0]',json(${restored})) ELSE n.value END AS s FROM old,json_each(?2,'$.vehicles') n),
 ${changedIds?`assembled(r,n) AS MATERIALIZED (SELECT ${remaining},(SELECT json_group_object(id,json(s)) FROM states) FROM old),`:''}
 document(payload) AS (SELECT json_set(?2,'$.vehicles',json(${vehicleObject})))
 SELECT CASE WHEN length(CAST(payload AS BLOB))>1800000 THEN json('Vehicle history shard is full') ELSE payload END FROM document)`;
}
export function archiveInsertSQL(ordinary=true){
 const old=oldVehicleSQL('payload','?2',ordinary);
 const oldOuting=`(SELECT json_extract(${old},'$.activity.outings[0]') FROM rt_vehicles WHERE bucket=?6)`;
 return `INSERT OR IGNORE INTO rt_outings(outing_id,vehicle_id,start_date,end_date,payload) VALUES (?1,?2,?3,?4,json_set(?5,'$.outing',json(${restoreOutingSQL("json_extract(?5,'$.outing')",oldOuting)})))`;
}
