const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, randomBytes, createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const model = require('./team-model.js');
const secret = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
function fail(code, message) { throw Object.assign(Error(message), {status:code}); }
function start({ database, html, invitationOrigin = () => undefined }) {
  const db = new DatabaseSync(database);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,state TEXT,edit TEXT,view TEXT); CREATE TABLE IF NOT EXISTS members(token TEXT PRIMARY KEY,room TEXT,person TEXT); CREATE TABLE IF NOT EXISTS receipts(room TEXT,op TEXT,PRIMARY KEY(room,op))');
  const limits = new Map();
  db.exec('CREATE TABLE IF NOT EXISTS chat_presence(lease TEXT PRIMARY KEY,room TEXT NOT NULL,seen INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS chat_presence_room ON chat_presence(room)');
  const readPresence=db.prepare('SELECT lease,seen FROM chat_presence WHERE room=? AND seen>?');
  const markPresent=db.prepare('INSERT INTO chat_presence(lease,room,seen) VALUES(?,?,?) ON CONFLICT(lease) DO UPDATE SET seen=excluded.seen');
  const purgePresence=db.prepare('DELETE FROM chat_presence WHERE seen<?');
  let lastPurge=0;
  const server = http.createServer(async (req,res) => {
    const reply = (status, obj) => {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end(JSON.stringify(obj));};
    try {
      const url = new URL(req.url,'http://localhost');
      if(req.method==='GET' && url.pathname==='/workspace.html'){res.writeHead(302,{Location:'./index.html#workspace'});res.end();return;}
      if(req.method==='GET' && url.pathname==='/rooms.html'){res.writeHead(302,{Location:'./index.html#rooms'});res.end();return;}
      if(req.method==='GET' && url.pathname==='/room-example.html'){res.writeHead(302,{Location:'./index.html#room-example'});res.end();return;}
      if (req.method==='GET' && ['/','/index.html'].includes(url.pathname)) {
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});fs.createReadStream(html).on('error',()=>res.destroy()).pipe(res);return;
      }
      if (req.method==='GET' && url.pathname==='/team-api/status') return reply(200,{service:'cognify-team',version:6,invitationOrigin:invitationOrigin()});
      const route=/^\/team-api\/projects(?:\/([a-f0-9-]{36})(?:\/(join|preview|actions|invite|sharing|members))?)?$/.exec(url.pathname);
      if (!route) fail(404,'不存在的地址');
      let body={};
      if (req.method==='POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) fail(415,'需要 JSON');
        if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) fail(403,'请求来源不一致');
        let length=0; const chunks=[];
        for await(const chunk of req){length+=chunk.length;if(length>1500000)fail(413,'内容过大');chunks.push(chunk);}
        try {body=JSON.parse(Buffer.concat(chunks).toString());}catch{fail(400,'请求格式无效');}
        if (!body || typeof body!=='object') fail(400,'请求格式无效');
      }
      let [,room,action]=route;
      if(req.method==='POST' && action==='preview'){
        const row=db.prepare('SELECT * FROM rooms WHERE id=?').get(room);
        if(!row || ![row.edit,row.view].includes(body.invite))fail(403,'邀请链接已失效，请向项目创建者索取新链接');
        const p=JSON.parse(row.state);if(p.sharingPaused)fail(403,'项目已暂停协作');
        return reply(200,{title:p.title,owner:p.members.find(m=>m.role==='owner')?.name,role:body.invite===row.edit?'edit':'view'});
      }
      if (req.method==='POST' && (!room || action==='join')) {
        const now=Date.now(),ip=req.socket.remoteAddress;
        if(limits.size>1000) for(const [key,v] of limits) if(v.until<now)limits.delete(key);
        let bucket=limits.get(ip); if(!bucket || bucket.until<now)limits.set(ip,bucket={n:0,until:now+60000});
        if(++bucket.n>40)fail(429,'创建或加入过于频繁，请稍后再试');
        if(typeof body.name!=='string' || !body.name.trim() || body.name.length>40)fail(400,'请填写你的称呼');
        const person={id:randomUUID(),name:body.name.trim(),role:'owner'};
        const token=!room && /^[a-f\d]{64}$/.test(body.creationKey||'')?body.creationKey:secret();
        if(!room && body.creationKey){
          const prior=db.prepare('SELECT m.room,m.person,r.state FROM members m JOIN rooms r ON r.id=m.room WHERE m.token=?').get(hash(token));
          if(prior)return reply(200,{room:prior.room,person:JSON.parse(prior.person),token,state:JSON.parse(prior.state)});
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          let p;
          if(!room){
            room=randomUUID();p=model.project(body.title);
            if(body.seed){
              const {title,format,content}=body.seed,version=randomUUID();
              model.apply(p,{type:'version',title,format,content},person,version,Date.now());
              model.apply(p,{type:'adopt',version,expected:''},person,randomUUID(),Date.now());
            }
            if(body.chats){
              if(!Array.isArray(body.chats)||body.chats.length>80)fail(400,'请选择不超过 80 条项目对话');
              for(const chat of body.chats){
                if(!/^[a-f0-9-]{36}$/.test(chat.id))fail(400,'共享对话编号无效');
                model.apply(p,{type:'addChat',title:chat.title,history:chat.history},person,chat.id,now);
              }
            }
            db.prepare('INSERT INTO rooms VALUES(?,?,?,?)').run(room,'',secret(),secret());
          }
          else {
            const row=db.prepare('SELECT * FROM rooms WHERE id=?').get(room);
            if(!row || !(body.invite===row.edit || body.invite===row.view))fail(403,'邀请无效');
            person.role=body.invite===row.edit?'edit':'view';p=JSON.parse(row.state);
            if(p.sharingPaused)fail(403,'项目已暂停协作');
          }
          p.members.push(person);p.revision++;
          db.prepare('UPDATE rooms SET state=? WHERE id=?').run(JSON.stringify(p),room);
          db.prepare('INSERT INTO members VALUES(?,?,?)').run(hash(token),room,JSON.stringify(person));db.exec('COMMIT');
          return reply(201,{room,person,token,state:p});
        }catch(e){db.exec('ROLLBACK');throw e;}
      }
      const credential=(req.headers.authorization||'').replace(/^Bearer /,'');
      const member=db.prepare('SELECT person FROM members WHERE token=? AND room=?').get(hash(credential),room||'');
      if(!member)return reply(403,{code:'membership_required',error:'你已没有此项目的访问权限，请联系项目创建者。'});
      const person=JSON.parse(member.person),row=db.prepare('SELECT * FROM rooms WHERE id=?').get(room),p=JSON.parse(row.state);
      const serverTime=Date.now(),presence=Object.fromEntries(readPresence.all(room,serverTime-60000).map(r=>[r.lease,r.seen]));
      for(const chat of p.chats||[])for(const turn of chat.turns){
        if(turn.state==='running'&&presence[turn.lease])turn.lastSeenAt=presence[turn.lease];
      }
      if(req.method==='POST' && action==='sharing'){
        if(person.role!=='owner')fail(403,'仅创建者可更改共享设置');
        if(typeof body.paused!=='boolean')fail(400,'无效的共享设置');
        if(body.paused && (model.projectRuns(p).some(run=>model.runIsActive(run))||model.sharedChatsBusy(p)))fail(409,'请等当前 AI 任务完成，再暂停协作');
        if(Boolean(p.sharingPaused)!==body.paused){
          p.sharingPaused=body.paused;p.revision++;
          db.prepare('UPDATE rooms SET state=?,edit=?,view=? WHERE id=?').run(JSON.stringify(p),secret(),secret(),room);
        }
        return reply(200,{paused:p.sharingPaused||false});
      }
      if(p.sharingPaused){
        if(req.method==='GET'&&!action)return reply(200,{paused:true,title:p.title});
        fail(403,'项目已暂停协作，请联系创建者');
      }
      if(req.method==='GET' && !action)return reply(200,Number(url.searchParams.get('since')??-1)===p.revision?{revision:p.revision,presence,serverTime}:{state:p,serverTime});
      if(req.method==='GET' && action==='members'){
        if(person.role!=='owner')fail(403,'仅创建者可管理项目成员');
        return reply(200,{members:p.members,revision:p.revision});
      }
      if(req.method==='POST' && action==='members'){
        if(person.role!=='owner')fail(403,'仅创建者可管理项目成员');
        const target=p.members.find(m=>m.id===body.member);
        if(!target)fail(404,'此成员已不在项目中');
        if(target.role==='owner')fail(403,'创建者的权限不能更改');
        if(!['edit','view','remove'].includes(body.role))fail(400,'无效的成员权限');
        if(target.role===body.role)return reply(200,{state:p});
        const removing=body.role==='remove',restricting=removing||body.role==='view';
        if(restricting){
          for(const run of [...model.projectRuns(p),...(p.expiredRuns||[])]){
            if(run.by===target.id && run.state==='running')run.state='stop';
          }
          for(const chat of p.chats||[])for(const turn of chat.turns){
            if((turn.state==='running' && turn.runner===target.id)||(turn.state==='queued' && turn.by===target.id)){
              Object.assign(turn,{state:'interrupted',finishedAt:Date.now()});
            }
          }
        }
        if(removing)p.members=p.members.filter(m=>m.id!==target.id);
        else target.role=body.role;
        p.revision++;
        db.exec('BEGIN IMMEDIATE');
        try{
          if(removing)db.prepare("DELETE FROM members WHERE room=? AND json_extract(person,'$.id')=?").run(room,target.id);
          else db.prepare("UPDATE members SET person=? WHERE room=? AND json_extract(person,'$.id')=?").run(JSON.stringify(target),room,target.id);
          db.prepare('UPDATE rooms SET state=?,edit=?,view=? WHERE id=?').run(JSON.stringify(p),restricting?secret():row.edit,removing?secret():row.view,room);
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        return reply(200,{state:p});
      }
      if(req.method==='POST' && action==='invite'){
        if(person.role!=='owner')fail(403,'仅创建者可邀请成员');
        return reply(200,{invite:body.role==='view'?row.view:row.edit,invitationOrigin:invitationOrigin()});
      }
      if(req.method!=='POST'||action!=='actions')fail(405,'不支持的操作');
      if(person.role==='view')fail(403,'当前是只读成员');
      if(body.type==='chatPresence'){
        const turn=p.chats?.find(chat=>chat.id===body.chat)?.turns.find(t=>t.id===body.turn);
        if(!turn||turn.runner!==person.id||turn.lease!==body.lease||!model.chatRunBusy(turn,serverTime))fail(409,'这轮已中断或由其他成员接续');
        markPresent.run(turn.lease,room,serverTime);
        if(serverTime-lastPurge>60000){purgePresence.run(serverTime-60000);lastPurge=serverTime;}
        return reply(200,{serverTime});
      }
      if(!/^[a-f0-9-]{36}$/.test(body.id))fail(400,'缺少操作编号');
      if(db.prepare('SELECT 1 FROM receipts WHERE room=? AND op=?').get(room,body.id))return reply(200,{state:p});
      model.apply(p,body,person,body.id,Date.now());
      const state=JSON.stringify(p);if(Buffer.byteLength(state)>20000000)fail(413,'项目已达到容量上限');
      db.exec('BEGIN IMMEDIATE');
      try{db.prepare('UPDATE rooms SET state=? WHERE id=?').run(state,room);db.prepare('INSERT INTO receipts VALUES(?,?)').run(room,body.id);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
      reply(200,{state:p});
    } catch(e){reply(e.status||400,{error:e.message});}
  });
  server.on('close',()=>db.close());return server;
}
module.exports={start};
if(require.main===module){
  const html=process.env.COGNIFY_ENTRY || (fs.existsSync(path.join(__dirname,'index.html'))?path.join(__dirname,'index.html'):path.join(__dirname,'../outputs/CognifyAI-AC视觉预览版.html'));
  fs.accessSync(html);
  const dir=process.env.COGNIFY_TEAM_DATA || path.join(require('node:os').homedir(),'.cognify-team');fs.mkdirSync(dir,{recursive:true});
  const port=Number(process.env.PORT||8787),host=process.env.HOST||'127.0.0.1';
  const database=path.join(dir,'projects.sqlite');
  const adapters=new Map();
  function refreshAdapters(){
    const addresses=Object.values(require('node:os').networkInterfaces()).flat()
      .filter(a=>a.family==='IPv4'&&!a.internal&&/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address)).map(a=>a.address);
    for(const [address,server] of adapters){
      if(!addresses.includes(address)){adapters.delete(address);server.close();}
    }
    for(const address of addresses){
      if(adapters.has(address))continue;
      const server=start({database,html});
      adapters.set(address,server);
      server.once('error',()=>{adapters.delete(address);server.close();});
      server.listen(port,address);
    }
  }
  const invitationOrigin=()=>{
    for(const [ip,server] of adapters)if(server.listening)return 'http://'+ip+':'+port;
  };
  start({database,html,invitationOrigin}).listen(port,host,()=>{
    console.log('CognifyAI: http://'+host+':'+port);
    if(process.env.COGNIFY_DESKTOP==='1'){refreshAdapters();setInterval(refreshAdapters,10000).unref();}
  });
}
