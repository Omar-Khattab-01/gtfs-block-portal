import {utils,write} from './xlsx.mjs';
export function excelBytes(rows,fields,sheetName='Scheduled service'){
 const values=[fields,...rows.map(row=>fields.map(f=>{
  const value=row[f];
  if(value==null)return null;
  if(typeof value==='object')return JSON.stringify(value);
  // Identifier columns always use XLSX string cells, including numeric-looking IDs.
  if(f.endsWith('_id')||f==='route_label')return String(value);
  return value;
 }))];
 const sheet=utils.aoa_to_sheet(values);
 sheet['!autofilter']={ref:sheet['!ref']||'A1'};
 sheet['!cols']=fields.map(f=>({wch:f.endsWith('_id')?20:f.includes('name')||f==='routes'?30:22}));
 const book=utils.book_new();utils.book_append_sheet(book,sheet,sheetName);
 return write(book,{bookType:'xlsx',type:'array',compression:true});
}
