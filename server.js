const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto'),{spawn}=require('child_process');
const PORT=process.env.PORT||3000,PASS=process.env.ADMIN_PASSWORD||'changeme';
const DATA=process.env.DATA_DIR||path.join(__dirname,'data'),FILES=path.join(DATA,'files'),META=path.join(DATA,'videos.json');
fs.mkdirSync(FILES,{recursive:true});
for(const f of fs.readdirSync(FILES))if(/\.(part|out\.mp4)$/.test(f))fs.unlink(path.join(FILES,f),()=>{});
const SECRET=crypto.createHash('sha256').update('sp:'+PASS).digest('hex');
let videos=fs.existsSync(META)?JSON.parse(fs.readFileSync(META,'utf8')):[];
const save=()=>fs.writeFileSync(META,JSON.stringify(videos));
const hmac=s=>crypto.createHmac('sha256',SECRET).update(s).digest('hex');
const adminOk=req=>{const m=(req.headers.cookie||'').match(/adm=([a-f0-9]+)/);return m&&m[1]===hmac('admin')};
const vtoken=id=>{const e=Date.now()+12*3600e3;return e+'.'+hmac(id+e)};
const vtokenOk=(id,t)=>{if(!t)return false;const[e,h]=t.split('.');return +e>Date.now()&&h===hmac(id+e)};
const json=(res,code,o)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(o))};
const page=(res,f)=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});fs.createReadStream(path.join(__dirname,'public',f)).pipe(res)};
const body=req=>new Promise(r=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{try{r(JSON.parse(b))}catch(e){r({})}})});

/* ---- ffmpeg processing: faststart + browser-friendly codecs ---- */
const queue=[];let busy=false;
const run=(cmd,args,onOut)=>new Promise((ok,no)=>{const p=spawn(cmd,args);let o='';p.stdout.on('data',d=>{o+=d;onOut&&onOut(d.toString())});p.on('error',no);p.on('close',c=>c===0?ok(o):no(new Error(cmd+' exit '+c)))});
function enqueue(v){v.status='processing';v.progress=0;delete v.note;save();queue.push(v);if(!busy)next()}
async function next(){busy=true;const v=queue.shift();if(!v){busy=false;return}
  try{await processVideo(v)}catch(e){v.status='ready';v.note='process-failed';fs.unlink(path.join(FILES,v.id+'.out.mp4'),()=>{})}
  delete v.progress;save();next()}
async function processVideo(v){
  const src=path.join(FILES,v.id),out=src+'.out.mp4';let info;
  try{info=JSON.parse(await run('ffprobe',['-v','error','-show_entries','stream=codec_type,codec_name:format=duration','-of','json',src]))}
  catch(e){v.status='ready';v.note='no-ffmpeg';return}
  const st=info.streams||[],vc=(st.find(s=>s.codec_type==='video')||{}).codec_name,ac=(st.find(s=>s.codec_type==='audio')||{}).codec_name;
  const dur=+(info.format||{}).duration||0;v.duration=dur;
  const cv=vc==='h264',ca=!ac||ac==='aac';
  const args=['-y','-i',src,'-map','0:v:0','-map','0:a:0?','-c:v',cv?'copy':'libx264',...(cv?[]:['-preset','veryfast','-crf','23','-pix_fmt','yuv420p']),'-c:a',ca?'copy':'aac',...(ca?[]:['-b:a','128k']),'-movflags','+faststart','-progress','pipe:1','-nostats',out];
  await run('ffmpeg',args,t=>{const m=t.match(/out_time_ms=(\d+)/g);if(m&&dur){v.progress=Math.min(99,Math.round(+m[m.length-1].split('=')[1]/1e6/dur*100))}});
  fs.renameSync(out,src);v.type='video/mp4';v.size=fs.statSync(src).size;v.status='ready';
}
videos.filter(v=>v.status==='processing').forEach(v=>{queue.push(v)});if(queue.length)next();

/* ---- uploads (chunked, resumable) ---- */
const uploads={},CH=8*1048576;
const hexid=s=>/^[a-f0-9]+$/.test(s||'');

http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x'),p=u.pathname;
  try{
    if(p==='/')return(res.writeHead(302,{Location:'/admin'}),res.end());
    if(p==='/admin')return page(res,'admin.html');
    if(p.startsWith('/v/'))return page(res,'viewer.html');
    if(p==='/style.css'){res.writeHead(200,{'Content-Type':'text/css'});return fs.createReadStream(path.join(__dirname,'public/style.css')).pipe(res)}
    if(p==='/api/login'&&req.method==='POST'){
      const b=await body(req);if(b.password!==PASS)return json(res,401,{error:'Incorrect password'});
      res.setHeader('Set-Cookie','adm='+hmac('admin')+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000');return json(res,200,{ok:true});
    }
    if(p==='/api/me')return json(res,200,{admin:!!adminOk(req)});
    if(p==='/api/videos'&&req.method==='GET'){if(!adminOk(req))return json(res,401,{});return json(res,200,videos)}

    if(p.startsWith('/api/upload/')){
      if(!adminOk(req))return json(res,401,{});
      if(p==='/api/upload/init'){
        const b=await body(req),id=crypto.randomBytes(5).toString('hex'),f=path.join(FILES,id+'.part');
        if(!(b.size>0))return json(res,400,{});
        fs.closeSync(fs.openSync(f,'w'));fs.truncateSync(f,b.size);
        uploads[id]={title:String(b.title||'Video').slice(0,120),type:b.type||'video/mp4',size:b.size,n:Math.ceil(b.size/CH),got:new Set()};
        return json(res,200,{id,CH});
      }
      const id=u.searchParams.get('id'),up=hexid(id)&&uploads[id];if(!up)return json(res,404,{});
      const f=path.join(FILES,id+'.part');
      if(p==='/api/upload/status')return json(res,200,{got:[...up.got],CH});
      if(p==='/api/upload/chunk'&&req.method==='PUT'){
        const i=+u.searchParams.get('i'),start=i*CH,len=Math.min(CH,up.size-start);
        if(!(i>=0&&i<up.n))return json(res,400,{});
        const out=fs.createWriteStream(f,{flags:'r+',start});let n=0;
        req.on('data',c=>n+=c.length);req.pipe(out);
        out.on('finish',()=>{if(n!==len)return json(res,400,{});up.got.add(i);json(res,200,{ok:true})});
        out.on('error',()=>json(res,500,{}));return;
      }
      if(p==='/api/upload/finish'){
        if(up.got.size!==up.n)return json(res,400,{missing:up.n-up.got.size});
        fs.renameSync(f,path.join(FILES,id));
        const v={id,title:up.title,type:up.type,size:up.size,created:Date.now(),status:'processing'};
        videos.unshift(v);delete uploads[id];enqueue(v);return json(res,200,{id});
      }
    }
    let m;
    if((m=p.match(/^\/api\/videos\/([a-f0-9]+)(\/reprocess)?$/))){
      if(!adminOk(req))return json(res,401,{});
      const v=videos.find(v=>v.id===m[1]);if(!v)return json(res,404,{});
      if(m[2]&&req.method==='POST'){if(v.status!=='processing')enqueue(v);return json(res,200,{ok:true})}
      if(req.method==='DELETE'){videos=videos.filter(x=>x!==v);save();fs.unlink(path.join(FILES,v.id),()=>{});return json(res,200,{ok:true})}
    }
    if((m=p.match(/^\/api\/info\/([a-f0-9]+)$/))){
      const v=videos.find(v=>v.id===m[1]);if(!v)return json(res,404,{});
      return json(res,200,{title:v.title,token:vtoken(v.id),processing:v.status==='processing',progress:v.progress||0});
    }
    if((m=p.match(/^\/stream\/([a-f0-9]+)$/))){
      const v=videos.find(v=>v.id===m[1]);
      if(!v||!(vtokenOk(v.id,u.searchParams.get('t'))||adminOk(req))){res.writeHead(403);return res.end()}
      const f=path.join(FILES,v.id);if(!fs.existsSync(f)){res.writeHead(404);return res.end()}
      const size=fs.statSync(f).size,h={'Content-Type':v.type||'video/mp4','Accept-Ranges':'bytes','Cache-Control':'private, max-age=3600','Content-Disposition':'inline','X-Content-Type-Options':'nosniff'};
      let s=0,e=size-1,code=200;const r=req.headers.range,mm=r&&r.match(/bytes=(\d*)-(\d*)/);
      if(mm){code=206;if(mm[1])s=+mm[1];if(mm[2])e=Math.min(+mm[2],size-1);if(!mm[1]&&mm[2]){s=Math.max(0,size-+mm[2]);e=size-1}
        if(s>e||s>=size){res.writeHead(416,{'Content-Range':'bytes */'+size});return res.end()}
        h['Content-Range']=`bytes ${s}-${e}/${size}`}
      h['Content-Length']=e-s+1;res.writeHead(code,h);
      const rs=fs.createReadStream(f,{start:s,end:e,highWaterMark:1<<20});rs.pipe(res);res.on('close',()=>rs.destroy());return;
    }
    res.writeHead(404);res.end('Not found');
  }catch(e){try{res.writeHead(500);res.end('error')}catch(_){}}
}).listen(PORT,()=>console.log('StudyPanda running on port '+PORT+(PASS==='changeme'?'  (remember to set ADMIN_PASSWORD)':'')));
