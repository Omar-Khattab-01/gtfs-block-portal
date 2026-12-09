// Keep immutable history in D1 while a processor updates the live part. No data
// is dropped: the complete, original public JSON layout is restored atomically.
const joinArrays=(a,b)=>`json('['||substr(${a},2,length(${a})-2)||CASE WHEN length(${a})>2 AND length(${b})>2 THEN ',' ELSE '' END||substr(${b},2,length(${b})-2)||']')`;
export function hotVehicleSQL(state,canStripTrail){
 return `(WITH input(s) AS (SELECT ${state}), outing(o) AS (SELECT json_extract(s,'$.activity.outings[0]') FROM input),
 modern(h) AS (SELECT CASE WHEN json_array_length(s,'$.activity.outings')=1 AND json_type(o,'$.visits')='array' THEN
 json_set(json_remove(o,'$.prior_trace','$.prior_trip_history'),'$.visits',json(CASE WHEN json_array_length(o,'$.visits')>0 THEN json_array(json_extract(o,'$.visits[#-1]')) ELSE '[]' END),'$.__history_delta',1,'$.__history_prefix_count',max(0,json_array_length(o,'$.visits')-1)) ELSE o END FROM input,outing),
 trimmed(h) AS (SELECT CASE WHEN json_extract(h,'$.__history_delta')=1 AND (${canStripTrail}) THEN json_set(h,'$.trail',json('[]'),'$.__trail_delta',1) ELSE h END FROM modern)
 SELECT CASE WHEN json_extract(h,'$.__history_delta')=1 THEN json_set(s,'$.activity.outings[0]',json(h)) ELSE s END FROM input,trimmed)`;
}
export function restoreOutingSQL(next,previous){
 return `(WITH input(n,o) AS (SELECT ${next},${previous}), arrays AS (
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
export function restoredBucketSQL(ordinary=true){
 const old=oldVehicleSQL('old.payload','n.key',ordinary),restored=restoreOutingSQL("json_extract(n.value,'$.activity.outings[0]')","json_extract("+old+",'$.activity.outings[0]')");
 return `(WITH old(payload) AS (SELECT coalesce((SELECT payload FROM rt_vehicles WHERE bucket=?1),'{}')),
 states AS (SELECT n.key AS id,CASE WHEN json_extract(n.value,'$.activity.outings[0].__history_delta')=1 THEN json_set(n.value,'$.activity.outings[0]',json(${restored})) ELSE n.value END AS s FROM old,json_each(?2,'$.vehicles') n),
 document(payload) AS (SELECT json_set(?2,'$.vehicles',json((SELECT json_group_object(id,json(s)) FROM states))))
 SELECT CASE WHEN length(CAST(payload AS BLOB))>1800000 THEN json('Vehicle history shard is full') ELSE payload END FROM document)`;
}
export function archiveInsertSQL(ordinary=true){
 const old=oldVehicleSQL('payload','?2',ordinary);
 const oldOuting=`(SELECT json_extract(${old},'$.activity.outings[0]') FROM rt_vehicles WHERE bucket=?6)`;
 return `INSERT OR IGNORE INTO rt_outings(outing_id,vehicle_id,start_date,end_date,payload) VALUES (?1,?2,?3,?4,json_set(?5,'$.outing',json(${restoreOutingSQL("json_extract(?5,'$.outing')",oldOuting)})))`;
}
