const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000,PASS=process.env.ADMIN_PASSWORD||'changeme';
const DATA=process.env.DATA_DIR||path.join(__dirname,'data'),FILES=path.join(DATA,'files'),META=path.join(DATA,'videos.json');
fs.mkdirSync(FILES,{recursive:true});
const SECRET=crypto.createHash('sha256').update('sp:'+PASS).digest('hex');
let videos=fs.existsSync(META)?JSON.parse(fs.readFileSync(META,'utf8')):[];
const save=()=>fs.writeFileSync(META,JSON.stringify(videos));
const hmac=s=>crypto.createHmac('sha256',SECRET).update(s).digest('hex');
const adminOk=req=>{const m=(req.headers.cookie||'').match(/adm=([a-f0-9]+)/);return m&&m[1]===hmac('admin')};
const vtoken=id=>{const e=Date.now()+6*3600e3;return e+'.'+hmac(id+e)};
const vtokenOk=(id,t)=>{if(!t)return false;const[e,h]=t.split('.');return +e>Date.now()&&h===hmac(id+e)};
const json=(res,code,o)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(o))};
const page=(res,f)=>{res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});fs.createReadStream(path.join(__dirname,'public',f)).pipe(res)};
const body=req=>new Promise(r=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{try{r(JSON.parse(b))}catch(e){r({})}})});

http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://x'),p=u.pathname;
  try{
    if(p==='/')return(res.writeHead(302,{Location:'/admin'}),res.end());
    if(p==='/admin')return page(res,'admin.html');
    if(p.startsWith('/v/'))return page(res,'viewer.html');
    if(p==='/style.css'){res.writeHead(200,{'Content-Type':'text/css'});return fs.createReadStream(path.join(__dirname,'public/style.css')).pipe(res)}

    if(p==='/api/login'&&req.method==='POST'){
      const b=await body(req);
      if(b.password!==PASS)return json(res,401,{error:'Galat password'});
      res.setHeader('Set-Cookie','adm='+hmac('admin')+'; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000');
      return json(res,200,{ok:true});
    }
    if(p==='/api/me')return json(res,200,{admin:!!adminOk(req)});
    if(p==='/api/videos'&&req.method==='GET'){if(!adminOk(req))return json(res,401,{});return json(res,200,videos)}

    if(p==='/api/upload'&&req.method==='PUT'){
      if(!adminOk(req))return json(res,401,{});
      const id=crypto.randomBytes(5).toString('hex');
      const title=(u.searchParams.get('title')||'Video').slice(0,120),type=u.searchParams.get('type')||'video/mp4';
      const out=fs.createWriteStream(path.join(FILES,id));let size=0;
      req.on('data',c=>size+=c.length);req.pipe(out);
      out.on('finish',()=>{videos.unshift({id,title,type,size,created:Date.now()});save();json(res,200,{id})});
      out.on('error',()=>json(res,500,{error:'disk error'}));
      req.on('aborted',()=>{out.destroy();fs.unlink(path.join(FILES,id),()=>{})});
      return;
    }
    let m;
    if((m=p.match(/^\/api\/videos\/([a-f0-9]+)$/))&&req.method==='DELETE'){
      if(!adminOk(req))return json(res,401,{});
      videos=videos.filter(v=>v.id!==m[1]);save();fs.unlink(path.join(FILES,m[1]),()=>{});return json(res,200,{ok:true});
    }
    if((m=p.match(/^\/api\/info\/([a-f0-9]+)$/))){
      const v=videos.find(v=>v.id===m[1]);if(!v)return json(res,404,{});
      return json(res,200,{title:v.title,token:vtoken(v.id)});
    }
    if((m=p.match(/^\/stream\/([a-f0-9]+)$/))){
      const v=videos.find(v=>v.id===m[1]);
      if(!v||!(vtokenOk(v.id,u.searchParams.get('t'))||adminOk(req))){res.writeHead(403);return res.end()}
      const f=path.join(FILES,v.id),size=fs.statSync(f).size,h={'Content-Type':v.type,'Accept-Ranges':'bytes','Cache-Control':'private, no-store','Content-Disposition':'inline','X-Content-Type-Options':'nosniff'};
      const r=req.headers.range;
      if(r){
        const mm=r.match(/bytes=(\d*)-(\d*)/);let s=mm[1]?+mm[1]:0,e=mm[2]?+mm[2]:size-1;
        if(!mm[1]&&mm[2]){s=size-+mm[2];e=size-1}
        if(s>=size||e>=size)e=size-1;
        res.writeHead(206,{...h,'Content-Range':`bytes ${s}-${e}/${size}`,'Content-Length':e-s+1});
        return fs.createReadStream(f,{start:s,end:e}).pipe(res);
      }
      res.writeHead(200,{...h,'Content-Length':size});return fs.createReadStream(f).pipe(res);
    }
    res.writeHead(404);res.end('Not found');
  }catch(e){res.writeHead(500);res.end('error')}
}).listen(PORT,()=>console.log('StudyPanda running on port '+PORT+(PASS==='changeme'?'  (ADMIN_PASSWORD set karna na bhulein!)':'')));
