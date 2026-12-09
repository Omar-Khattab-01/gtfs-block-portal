import {localDate} from './outing-math.mjs';
const valid=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T12:00:00Z'))&&new Date(value+'T12:00:00Z').toISOString().slice(0,10)===value;
export function reportPeriod(mode='today',start='',end='',now=Date.now()/1000){
 if(mode==='all')return {start:'',end:''};
 if(mode==='today'){const today=localDate(now);return {start:today,end:today};}
 if(!valid(start)||!valid(end)||start>end)throw Error('Choose a valid start and end date, with the end on or after the start.');
 return {start,end};
}
export function periodContains(date,period){return (!period.start||date>=period.start)&&(!period.end||date<=period.end);}
export const periodLabel=period=>!period.start?'All retained dates':period.start===period.end?period.start:period.start+' to '+period.end;
export const vehicleHours=seconds=>(seconds/3600).toLocaleString(undefined,{minimumFractionDigits:1,maximumFractionDigits:1});
