import { createRequire } from 'node:module';
const require = createRequire(new URL('../server/package.json', import.meta.url));
const bookLib = require('xlsx');
const PAGE = 'https://misis.ru/students/session/';
const INSTITUTES = ['Институт базового образования','Институт биомедицинской инженерии','Горный институт','Институт компьютерных наук','Институт новых материалов','ПИШ МАСТ','Институт технологий','Институт физики и квантовой инженерии','Институт экономики и управления'];
const clean = value => String(value??'').replace(/[\u00ad\u200b]/g,'').replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/\s+/g,' ').trim().toLowerCase().replace(/ё/g,'е');
const groupRe = /(?<![А-ЯЁA-Z0-9])[А-ЯЁA-Z]{1,8}\d{0,2}\s*[-–—]\s*\d{1,2}\s*[-–—]\s*\d{1,2}[А-ЯЁA-Z]?(?:\s*[-–—]\s*(?:\d{1,2}|[А-ЯЁA-Z]{1,4}))?(?![А-ЯЁA-Z0-9])/giu;
const html = await (await fetch(PAGE,{headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(30000)})).text();
console.log('SESSION PAGE:',PAGE,'UPDATED:',html.match(/Обновление\s*:\s*([0-9]{2}\.[0-9]{2}\.[0-9]{4})/i)?.[1]??'unknown');
const anchors=[...html.matchAll(/<a\b([^>]*href=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)];
for(const institute of INSTITUTES){
 const match=anchors.find(a=>clean(a[3]).includes(clean(institute)) && /\.xls[x]?([?#]|$)/i.test(a[2]));
 if(!match){console.log('NO LINK:',institute);continue;}
 const url=new URL(match[2],PAGE).toString();
 try{
  const response=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0'},signal:AbortSignal.timeout(45000)});
  if(!response.ok)throw new Error('HTTP '+response.status);
  const bytes=Buffer.from(await response.arrayBuffer());
  const book=bookLib.read(bytes,{type:'buffer',cellDates:false});
  console.log('\n=== INSTITUTE:',institute,'URL:',url,'BYTES:',bytes.length,'SHEETS:',book.SheetNames.join(' | '),'===');
  for(const name of book.SheetNames){
   const rows=bookLib.utils.sheet_to_json(book.Sheets[name],{header:1,raw:false,defval:''});
   const groupRows=rows.map((row,ri)=>({ri,count:[...row.join(' ').matchAll(new RegExp(groupRe.source,'giu'))].length,row})).filter(x=>x.count).sort((a,b)=>b.count-a.count);
   const header=groupRows[0];
   console.log('SHEET:',name,'ROWS:',rows.length,'COLS:',Math.max(0,...rows.map(r=>r.length)),'GROUP_HEADER_ROW:',header?.ri??'none','GROUP_COUNT:',header?.count??0);
   if(!header)continue;
   const start=Math.max(0,header.ri-1);
   for(let ri=start;ri<Math.min(rows.length,header.ri+10);ri++){
    const row=rows[ri]??[];
    const values=row.map((v,ci)=>({ci,v:String(v??'').replace(/\s+/g,' ').trim()})).filter(x=>x.v);
    if(values.length)console.log('ROW',ri,JSON.stringify(values).slice(0,3500));
   }
  }
 }catch(error){console.log('FAILED:',institute,error.message);}
}
