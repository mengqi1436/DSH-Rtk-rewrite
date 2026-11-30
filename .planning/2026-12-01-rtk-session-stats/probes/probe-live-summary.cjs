const fs=require('fs'),zlib=require('zlib'),path=require('path'),crypto=require('crypto'),http=require('http');
const root='C:/Users/Sjc/.dsh/sessions/--D-Code-DSH-Rtk-rewrite--';
const dirs=fs.readdirSync(root).map(d=>({d,m:fs.statSync(path.join(root,d)).mtimeMs})).sort((a,b)=>b.m-a.m).slice(0,8);
const hdrs=[];
for(const {d,m} of dirs){
 const dir=path.join(root,d);
 const f=fs.readdirSync(dir).find(n=>n.startsWith('session.v4'));
 if(!f){hdrs.push({d,noHeader:true,m});continue;}
 let txt;
 try{ txt=f.endsWith('.zstd')?zlib.zstdDecompressSync(fs.readFileSync(path.join(dir,f))).toString('utf8'):fs.readFileSync(path.join(dir,f),'utf8'); }catch(e){hdrs.push({d,err:String(e).slice(0,50),m});continue;}
 const line=txt.split('\n').find(l=>l.includes('"type":"session"'))||txt.split('\n')[0];
 try{ const j=JSON.parse(line); hdrs.push({d,id:j.id,parent:j.parentSession,origin:j.origin,cwd:j.cwd,m:new Date(m).toISOString()}); }catch(e){ hdrs.push({d,raw:line.slice(0,80),m}); }
}
const yaml=fs.readFileSync('C:/Users/Sjc/.dsh/.credentials.yaml','utf8');
const secret=yaml.match(/client-connection\/browser-session:[\s\S]*?secret:\s*(\S+)/)[1];
const b64u=b=>Buffer.from(b).toString('base64').replaceAll('+','-').replaceAll('/','_').replace(/=+$/u,'');
const sec=Buffer.from(secret.replaceAll('-','+').replaceAll('_','/'),'base64');
function cookie(a){const now=Date.now();const body=b64u(JSON.stringify({version:1,authority:a,issuedAt:now,expiresAt:now+3600e3}));
 return 'dsh-auth-'+b64u(crypto.createHash('sha256').update(a).digest())+'=v1.'+body+'.'+b64u(crypto.createHmac('sha256',sec).update(body).digest());}
const get=(p)=>new Promise(res=>{const r=http.request({host:'127.0.0.1',port:57375,path:p,headers:{host:'127.0.0.1:57375',cookie:cookie('127.0.0.1:57375')}},x=>{let d='';x.on('data',c=>d+=c);x.on('end',()=>res({s:x.statusCode,d}));});r.on('error',e=>res({s:0,d:String(e)}));r.end();});
(async()=>{
 const rows=[];
 for(const h of hdrs){
  const id=h.id||h.d;
  const r=await get('/rtk-stats/api/summary?sessionId='+encodeURIComponent(id));
  let proj='?';
  try{ const j=JSON.parse(r.d); proj = j.project? ('cmds='+j.project.commands) : 'null'; }catch(e){ proj='parse-fail'; }
  rows.push({id, origin:h.origin||'root', parent:h.parent||'', cwd:h.cwd||'', project:proj});
 }
 console.log(JSON.stringify(rows,null,1));
})();