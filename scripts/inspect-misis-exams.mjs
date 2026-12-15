import { createRequire } from 'node:module';
const require = createRequire(new URL('../server/package.json', import.meta.url));
const XLSX = require('xlsx');
const PAGE = 'https://misis.ru/students/session/';
const INSTITUTES = ['Институт базового образования','Институт биомедицинской инженерии','Горный институт','Институт компьютерных наук','Институт новых материалов','ПИШ МАСТ','Институт технологий','Институт физики и квантовой инженерии','Институт экономики и управления'];
const html = await (await fetch(PAGE,{headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(30000)})).text();
console.log('SESSION PAGE:',PAGE,'UPDATED:',html.match(/Обновление\s*:\s*([0-9]{2}\.[0-9]{2}\.[0-9]{4})/i)?.[1]??'unknown');
const anchors=[...html.matchAll(/<a\b([^>]*href=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)];
for(const institute of INSTITUTES){
 const match=anchors.find(a=>a[3].replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim().toLowerCase().includes(institute.toLowerCase()) && /\.xls[x]?([?#]|$)/i.test(a[2]));
 if(!match){console.log('NO LINK:',institute);continue;}
 const url=new URL(match[2],PAGE).toString();
 try{
  const response=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw new Error('HTTP '+response.status);
  const bytes=Buffer.from(await response.arrayBuffer());
  const book=XLSX.read(bytes,{type:'buffer',cellDates:false});
  console.log('\\n=== INSTITUTE:',institute,'URL:',url,'BYTES:',bytes.length,'SHEETS:',book.SheetNames.join(' | '),'===');
  for(const name of book.SheetNames.slice(0,8)){
   const rows=XLSX.utils.sheet_to_json(book.Sheets[name],{header:1,raw:false,defval:''});
   console.log('SHEET:',name,'ROWS:',rows.length,'COLS:',Math.max(0,...rows.map(r=>r.length)));
   for(const row of rows.slice(0,18)){
    const values=row.slice(0,14).map(v=>String(v??'').replace(/\s+/g,' ').trim()).filter(Boolean);
    if(values.length)console.log('ROW:',values.join(' || ').slice(0,600));
   }
  }
 }catch(error){console.log('FAILED:',institute,error.message);}
}
