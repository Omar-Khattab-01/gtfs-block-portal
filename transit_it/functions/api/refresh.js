// Retired visitor endpoint. The private daily scheduler remains independent.
export function onRequest(){
 return new Response(JSON.stringify({error:'Not available'}),{status:410,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
