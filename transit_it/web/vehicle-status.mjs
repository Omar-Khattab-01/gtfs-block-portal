export function visibility(state,snapshot,feed,now){
 const fresh=Boolean(feed&&!feed.error&&!feed.stale&&feed.timestamp>0&&feed.received_at>0&&now-feed.timestamp<=120&&feed.timestamp-now<=30&&now-feed.received_at<=120&&feed.received_at-now<=30);
 const current=fresh&&snapshot===feed.timestamp;
 const gps=state.last?.timestamp;
 return {status:!current?'unknown':state.present?'present':'absent',label:!current?'Status unknown':state.present?'In latest feed':'Not in latest feed',
  last_seen_age_s:Math.max(0,now-state.last_seen_at),absence_s:current&&!state.present&&state.absent_since!=null?Math.max(0,now-state.absent_since):null,
  position_fresh:Boolean(current&&state.present&&gps&&now-gps<=120&&gps-now<=30)};
}
export function elapsed(seconds){
 if(seconds==null)return '—';seconds=Math.max(0,Math.floor(seconds));
 if(seconds<60)return `${seconds}s`;
 if(seconds<3600)return `${Math.floor(seconds/60)}m ${String(seconds%60).padStart(2,'0')}s`;
 if(seconds<86400)return `${Math.floor(seconds/3600)}h ${String(Math.floor(seconds/60)%60).padStart(2,'0')}m`;
 return `${Math.floor(seconds/86400)}d ${Math.floor(seconds%86400/3600)}h`;
}
