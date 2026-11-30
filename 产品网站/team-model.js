/* Project actions are shared by the server and the private, offline example. */
(function (root) {
  const formats = ['文档', '代码', '网页', '图片', '链接'];
  const workingFormats = ['文档', '代码', '网页', '链接'];
  function workingContent(format, content) {
    if (typeof content !== 'string' || content.length > 100000) throw Error('内容最多可保存 100,000 个字符');
    if (format === '链接' && content) {
      let address;
      try { address = new URL(content); } catch { throw Error('请输入完整的共享文件链接'); }
      if (!['http:', 'https:'].includes(address.protocol)) throw Error('共享文件链接须使用 HTTP 或 HTTPS');
      return address.href;
    }
    return content;
  }
  function workConflict(message) {
    throw Object.assign(Error(message), {status:409});
  }
  function field(value, limit = 5000, optional = false) {
    if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > limit) throw Error('请检查内容是否为空或过长');
    return value.trim();
  }
  function project(title) {
    return { title: field(title, 100), revision: 0, members: [], versions: [], adopted: {}, comments: [], memory: [], steps: [], run: null };
  }
  function runIsActive(run, now=Date.now()) {
    return run?.state==='running' && now-run.at<125000;
  }
  function projectRuns(project) {
    return [project.run,...(project.threads||[]).map(thread=>thread.run)].filter(Boolean);
  }
  const normalizedPrompt=text=>text.normalize('NFC').trim().replace(/\r\n/g,'\n');
  const chatRows=chat=>[...chat.history,...chat.turns.flatMap(turn=>[
    {id:turn.id,role:'user',text:turn.text,author:turn.author,by:turn.by,at:turn.at},
    ...(turn.answer?[{id:turn.id+'-reply',role:'ai',text:turn.answer,at:turn.finishedAt}]:[])
  ])];
  function mergeChoices(p,chat){
    const versions=p.versions||[], byId=new Map(versions.map(v=>[v.id,v]));
    const origin=new Map();
    function sourceOf(v){
      if(origin.has(v.id))return origin.get(v.id);
      const path=[],seen=new Set();
      while(v&&!v.source&&!origin.has(v.id)&&!seen.has(v.id)){
        path.push(v.id);seen.add(v.id);v=byId.get(v.base);
      }
      const source=v?.source||origin.get(v?.id);
      for(const id of path)origin.set(id,source);
      return source;
    }
    const choices=[];
    const numbers=new Map();
    for(const v of versions){
      const number=(numbers.get(v.group)||0)+1;numbers.set(v.group,number);
      const source=sourceOf(v);
      if(source?.chat!==chat.id)continue;
      const adopted=p.adopted?.[v.group]?.id===v.id;
      choices.push({key:'version:'+v.id,version:v.id,message:source.message,format:v.format,
        label:(adopted?'已采用':'历史版本')+' · '+v.title+' · 第 '+number+' 版',text:v.content,adopted});
    }
    const replies=chatRows(chat).filter(row=>row.role==='ai');
    replies.forEach((row,i)=>choices.push({key:'answer:'+row.id,message:row.id,
      label:(i===replies.length-1?'最新回答':'历史回答')+' · 第 '+(i+1)+' 条',text:row.text}));
    const adopted=choices.filter(choice=>choice.adopted);
    const defaults=adopted.length?adopted:[choices.filter(choice=>choice.version).at(-1)||choices.at(-1)].filter(Boolean);
    return {choices,defaults:defaults.map(choice=>choice.key)};
  }
  function mergeExcerpt(text,limit){
    const clean=text.replace(/data:[\w.+/-]*(?:;[\w=.+/-]+)*;base64,[a-z0-9+/=]+/gi,'[已省略内嵌文件]');
    if(clean.length<=limit)return clean;
    return clean.slice(0,limit)+'\n[节选前 '+limit+' 字符，原材料共 '+clean.length+' 字符]';
  }
  function mergeItems(choices,keys){
    if(!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length)throw Error('请为每条来源对话选择材料');
    const selected=new Set(keys),items=choices.filter(choice=>selected.has(choice.key));
    if(items.length!==keys.length)throw Error('材料已变化，请重新核对来源');
    const limit=Math.floor(12000/items.length);
    return items.map(({key,text,...source})=>({...source,text:source.format==='图片'?'[图片成果，仅引用版本信息]':mergeExcerpt(text,limit)}));
  }
  function mergeRequirements(p){
    const active=(p.memory||[]).filter(note=>note.active);
    const limit=Math.floor(16000/Math.max(1,active.length));
    return active.map(({id,source,text,author,at})=>({id,source,text:mergeExcerpt(text,limit),author,at}));
  }
  function addChat(p,op,person,id,now){
    const chats=p.chats||[];
    if(chats.length>=80)throw Error('项目最多可共享 80 条对话');
    if(chats.some(chat=>chat.id===id))return;
    const parent=op.branch?chats.find(chat=>chat.id===op.branch):null;
    const picks=op.sources||[];
    if(op.branch&&!parent)throw Error('原对话已不可用');
    if(!Array.isArray(picks)||picks.length>8)throw Error('最多选择 8 条来源对话');
    const seen=new Set();
    const sources=picks.map(pick=>{
      const key=typeof pick==='string'?pick:pick?.chat;
      if(seen.has(key))throw Error('来源对话重复');
      seen.add(key);
      const source=chats.find(chat=>chat.id===key);
      if(!source)throw Error('来源对话已不可用');
      const {choices,defaults}=mergeChoices(p,source);
      if(pick?.defaults&&JSON.stringify(pick.defaults)!==JSON.stringify(defaults))
        workConflict('来源对话的推荐材料已更新，请重新打开汇总窗口核对');
      return {id:key,title:source.title,items:mergeItems(choices,typeof pick==='string'?defaults:pick.keys)};
    });
    let requirements=parent?.requirements;
    if(sources.length){
      const active=mergeRequirements(p);
      if(op.requirements!==undefined&&JSON.stringify(op.requirements)!==JSON.stringify(active.map(note=>note.id)))
        workConflict('团队要求已更新，请重新打开汇总窗口核对');
      requirements=active;
    }
    const input=parent?chatRows(parent):(op.history||[]);
    if(!Array.isArray(input)||input.length>2000)throw Error('单条对话最多可共享 2,000 条消息');
    const history=input.map((row,index)=>{
      if(!['ai','user'].includes(row.role))throw Error('遇到无法共享的消息类型');
      return {id:id+'-history-'+index,role:row.role,text:field(row.text,150000),
        ...(row.role==='user'?{author:parent?field(row.author||person.name,40):person.name,by:parent?row.by:person.id}:{}),
        ...(row.kind==='demo'?{kind:'demo'}:{})};
    });
    (p.chats ||= []).push({id,title:field(op.title,100),author:person.name,by:person.id,at:now,history,turns:[],
      sources:sources.length?sources:parent?.sources||[],...(requirements?{requirements}:{})});
  }
  function chatRunPhase(turn,now=Date.now()){
    if(turn.state!=='running')return turn.state;
    if(!turn.tracksPresence)return now-turn.startedAt<105000?'running':'interrupted';
    const elapsed=now-(turn.lastSeenAt??turn.startedAt);
    return elapsed<12000?'running':elapsed<25000?'reconnecting':'interrupted';
  }
  function chatRunBusy(turn,now=Date.now()){
    return ['running','reconnecting'].includes(chatRunPhase(turn,now));
  }
  function sharedChatsBusy(p,now=Date.now()){
    return (p.chats||[]).some(chat=>chat.turns.some(turn=>chatRunBusy(turn,now)));
  }
  function apply(p, op, person, id, now) {
    const author = person.name;
    const findVersion = key => p.versions.find(v => v.id === key);
    const findPart = key => p.workingParts?.find(part=>part.id===key);
    const findThread = key => p.threads?.find(thread=>thread.id===key);
    function version(format, title, content, base) {
      if (!formats.includes(format)) throw Error('不支持这种成果格式');
      field(content, format === '图片' ? 1400000 : 100000);
      if (format === '图片' && !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(content)) throw Error('请选择 PNG、JPEG 或 WebP 图片');
      if (format === '链接' && !/^https?:\/\//i.test(content)) throw Error('链接须使用 HTTP 或 HTTPS');
      const parent = findVersion(base);
      if (base && !parent) throw Error('找不到原版本');
      const v = { id, title: field(title, 100), format, content, group: parent?.group || id, base: base || '', author, at: now };
      p.versions.push(v);
      return v;
    }
    switch (op.type) {
      case 'addChat':addChat(p,op,person,id,now);break;
      case 'commentChat':{
        const chat=p.chats?.find(item=>item.id===op.chat);
        if(!chat||!chatRows(chat).some(row=>row.id===op.message))throw Error('找不到这条消息');
        const quote=op.quote?field(op.quote.text,240):'';
        if(quote&&(!Number.isInteger(op.quote.start)||op.quote.start<0||op.quote.start>150000))throw Error('请重新选择要评论的文字');
        (chat.comments ||= []).push({id,message:op.message,author,at:now,text:field(op.text),
          ...(quote?{quote:{text:quote,start:op.quote.start}}:{})});
        break;
      }
      case 'postChat':case 'claimChat':case 'finishChat':case 'cancelChat':case 'releaseChat':{
        const chat=p.chats?.find(item=>item.id===op.chat);
        if(!chat)throw Error('找不到这条共享对话');
        if(op.type==='postChat'){
          const text=field(op.text,50000), key=normalizedPrompt(text);
          const duplicate=chat.turns.findLast(turn=>{
            const pending=turn.state==='queued'||chatRunBusy(turn,now);
            const justAnswered=turn.state==='complete'&&turn.by!==person.id&&now-turn.finishedAt<8000;
            return (pending||justAnswered)&&normalizedPrompt(turn.text)===key;
          });
          if(duplicate){
            if(duplicate.by!==person.id&&!duplicate.also?.some(member=>member.id===person.id))(duplicate.also ||= []).push({id:person.id,name:author});
            break;
          }
          if(chat.turns.length>=2000)throw Error('这条对话已达到上限，可以另开一条接着做');
          if(chat.turns.filter(turn=>turn.state==='queued').length>=20)throw Error('排队消息过多，等当前几条处理后再发');
          chat.turns.push({id,text,author,by:person.id,at:now,state:'queued'});
          break;
        }
        const turn=chat.turns.find(item=>item.id===op.turn);
        if(!turn)throw Error('找不到这条消息');
        if(op.type==='claimChat'){
          const running=chat.turns.find(item=>item.state==='running');
          if(running&&chatRunBusy(running,now))workConflict('前一条消息还在生成');
          const first=chat.turns.find(item=>item.state==='queued');
          const resume=op.takeOver===true&&['interrupted','failed'].includes(chatRunPhase(turn,now));
          if(!resume&&(first!==turn||!(turn.by===person.id||op.takeOver===true)))workConflict('请按队列顺序继续对话');
          if(running)running.state='interrupted';
          Object.assign(turn,{state:'running',startedAt:now,lastSeenAt:now,tracksPresence:op.tracksPresence===true,runner:person.id,runnerName:person.name,lease:id});
          delete turn.errorCode;
        }else if(op.type==='releaseChat'){
          if(turn.state!=='running'||turn.runner!==person.id||turn.lease!==op.lease)workConflict('这轮已结束或由其他成员接续');
          turn.state='interrupted';turn.finishedAt=now;
        }else if(op.type==='cancelChat'){
          if(turn.state!=='queued'||turn.by!==person.id)workConflict('这条消息已开始或已被处理');
          const next=turn.also?.shift();
          if(next)Object.assign(turn,{by:next.id,author:next.name});
          else turn.state='cancelled';
        }else{
          if(turn.state!=='running'||turn.runner!==person.id||turn.lease!==op.lease)workConflict('这轮已经结束或由其他成员接续');
          if(op.answer)turn.answer=field(op.answer,150000);
          Object.assign(turn,{state:turn.answer?'complete':op.stopped?'cancelled':'failed',finishedAt:now});
          if(turn.state==='failed'&&[401,429].includes(op.errorCode))turn.errorCode=op.errorCode;
        }
        break;
      }
      case 'addWorkingPart': {
        const parts = p.workingParts || [];
        if (parts.length >= 80) throw Error('项目最多可编辑 80 项内容');
        const source = op.from ? findVersion(op.from) : null;
        if (op.from && (!source || !workingFormats.includes(source.format))) throw Error('这份作品无法作为编辑起点');
        if (source && parts.some(part => part.sourceGroup === source.group)) break;
        const format = source?.format || op.format;
        if (!workingFormats.includes(format)) throw Error('请选择一种可编辑的内容类型');
        const part = {
          id, title:field(source?.title || op.title,100), format,
          content:workingContent(format,source?.content ?? op.content ?? ''),
          sourceGroup:source?.group || '', revision:id, author, at:now
        };
        (p.workingParts ||= []).push(part);
        p.workingRevision=id;
        break;
      }
      case 'saveWorkingPart': {
        const part=findPart(op.part);
        if (!part) throw Error('找不到这项内容');
        if (part.revision!==op.expected) workConflict('队友更新了这项内容，请先对照两份稿');
        const content=workingContent(part.format,op.content);
        if (content===part.content) break;
        Object.assign(part,{content,revision:id,author,at:now});
        p.workingRevision=id;
        break;
      }
      case 'assignWorkingPart': {
        const part=findPart(op.part);
        if (!part) throw Error('找不到这项内容');
        if ((part.assigneeId||'')!==op.expected) workConflict('成员分工已变更，请确认后再选');
        if (op.assignee!==''&&!p.members.some(member=>member.id===op.assignee&&member.role!=='view')) throw Error('该成员没有编辑权限');
        part.assigneeId=op.assignee;
        break;
      }
      case 'openThread': {
        if(op.part&&!findPart(op.part))throw Error('这项内容已不可用');
        if((p.threads?.length||0)>=100)throw Error('项目最多可开启 100 条对话');
        (p.threads ||= []).push({id,title:field(op.title,80),partId:op.part||'',author,authorId:person.id,at:now});
        break;
      }
      case 'applyPartCandidate': {
        const candidate=findVersion(op.version),part=findPart(candidate?.partId);
        if(!part||candidate.applied)throw Error('这份候选稿已合入，或对应内容已不可用');
        if(part.revision!==op.expected)workConflict('工作稿又有更新，请重新对照');
        if(part.revision!==candidate.partRevision&&typeof op.content!=='string')workConflict('工作稿已经变化，请先编辑合并稿');
        const content=workingContent(part.format,op.content??candidate.content);
        field(content,100000);
        Object.assign(part,{content,revision:id,author,at:now});
        candidate.applied={revision:id,author,at:now};
        p.workingRevision=id;
        break;
      }
      case 'saveDelivery': {
        if (p.workingRevision!==op.expected) workConflict('项目内容有更新，请核对后再保存交付版');
        const parts=p.workingParts || [];
        if (!parts.length) throw Error('请先添加需要交付的内容');
        if (parts.some(part=>!part.content.trim())) throw Error('还有空白内容，请填写后再保存交付版');
        if (p.deliveries?.at(-1)?.workingRevision===p.workingRevision) throw Error('这批内容已经保存成交付版');
        const delivery={
          id, title:field(op.title,100), author, at:now, workingRevision:p.workingRevision,
          parts:parts.map(({id,title,format,content})=>({id,title,format,content}))
        };
        (p.deliveries ||= []).push(delivery);
        break;
      }
      case 'step': {
        (p.steps ||= []).push({id, title:field(op.title,100), confirmed:false});
        break;
      }
      case 'confirmStep': {
        const step=(p.steps || []).find(s=>s.id===op.step);
        if (!step || typeof op.confirmed!=='boolean') throw Error('请重新选择项目阶段');
        step.confirmed=op.confirmed; step.author=author; step.at=now;
        break;
      }
      case 'version': {
        const source=op.sourceChat?p.chats?.find(chat=>chat.id===op.sourceChat):null;
        if((op.sourceChat||op.sourceMessage)&&!source)throw Error('找不到来源对话');
        if(source&&!chatRows(source).some(row=>row.id===op.sourceMessage&&row.role==='ai'))throw Error('这条回答已无法作为来源');
        const saved=version(op.format,op.title,op.content,op.base);
        if(source)saved.source={chat:source.id,message:op.sourceMessage};
        break;
      }
      case 'comment': {
        if (op.version && !findVersion(op.version)) throw Error('评论对应的版本不存在');
        const anchor = field(op.anchor || '', 280, true);
        const parent=op.replyTo ? p.comments.find(c=>c.id===op.replyTo) : null;
        if(op.replyTo && (!parent || parent.version!==(op.version||'')))throw Error('请返回这条讨论对应的版本');
        const thread=parent?.thread||op.thread||'';
        if(thread&&!findThread(thread))throw Error('请重新选择项目对话');
        const location=parent?.location||op.location;
        const part=findPart(findThread(thread)?.partId);
        const range=part&&anchor&&Number.isInteger(location?.start)&&location.start>=0&&location.start<=100000&&
          typeof location.revision==='string'&&location.revision.length<=80?{start:location.start,revision:location.revision}:undefined;
        const channel=parent?.channel||(op.channel==='discussion'&&!anchor?'discussion':'review');
        p.comments.push({ id, author, authorId:person.id, at: now, text: field(op.text), version: op.version || '', anchor:parent?.anchor||anchor, replyTo:parent?.id||'', disagreement:!!parent && op.disagreement===true, channel:thread?'discussion':channel, thread, location:range });
        break;
      }
      case 'remember': {
        const source = p.comments.find(c => c.id === op.source);
        if (!source) throw Error('找不到讨论原文');
        if (p.memory.some(m => m.source === source.id && m.active)) throw Error('这条要求已经保存');
        if (op.replace) {
          const prior = p.memory.find(m => m.id === op.replace && m.active);
          if (!prior) throw Error('原要求已经改变，请刷新后重选');
          prior.active = false;
          prior.replacedBy = id;
        }
        p.memory.push({ id, source: source.id, text: field(op.text), active: true, author, at: now });
        break;
      }
      case 'adopt': {
        const v = findVersion(op.version);
        if (!v) throw Error('找不到这份成果');
        if(v.partId)throw Error('请将候选稿合入对应的工作稿');
        const current = p.adopted[v.group];
        if ((current?.id || '') !== op.expected) throw Error('团队已采用其他版本，请查看后再决定');
        p.adopted[v.group] = { id: v.id, author, at: now };
        (p.adoptions ||= []).push({version:v.id,author,at:now});
        break;
      }
      case 'start': {
        const thread=op.thread?findThread(op.thread):null;
        if(op.thread&&!thread)throw Error('这条项目对话已不可用');
        const holder=thread||p,part=findPart(thread?.partId);
        if (runIsActive(holder.run,now)) throw Error('这条对话中的 AI 正在生成，请稍后再试');
        if(part&&op.partRevision!==part.revision)workConflict('共享内容已更新，请重新确认 AI 要用的材料');
        if(part?.format==='链接'&&op.purpose!=='reply')throw Error('共享链接可以讨论，请在对应工具里编辑原文件');
        if (op.base && !findVersion(op.base)) throw Error('找不到本次使用的版本');
        if (!Array.isArray(op.refs) || !Array.isArray(op.notes)) throw Error('请选择本轮材料');
        if (op.refs.some(key=>!p.memory.some(m=>m.id===key&&m.active)) ||
            op.notes.some(key=>!p.comments.some(c=>c.id===key&&(c.thread||'')===(thread?.id||'')))) throw Error('材料已变更，请重新检查引用');
        if(holder.run?.state==='running')(p.expiredRuns ||= []).push(holder.run);
        const run=holder.run={id,state:'running',purpose:op.purpose==='reply'?'reply':'revise',by:person.id,author,at:now,base:op.base||'',refs:op.refs,notes:op.notes,prompt:field(op.prompt),thread:thread?.id||''};
        if(part&&run.purpose==='revise')Object.assign(run,{partId:part.id,partRevision:part.revision,partContent:part.content});
        p.comments.push({id,author,authorId:person.id,at:now,text:run.prompt,version:run.base,anchor:'',channel:'discussion',aiRequest:run.purpose,thread:run.thread});
        break;
      }
      case 'finish': case 'stop': case 'failure': {
        const run=projectRuns(p).find(item=>item.id===op.run)||p.expiredRuns?.find(item=>item.id===op.run);
        if (!run || run.by !== person.id || run.state !== 'running') throw Error('此请求已结束或已被替换');
        if (op.type === 'finish' && run.purpose==='reply') {
          p.comments.push({id,author:'AI 伙伴',at:now,text:field(op.content,100000),version:run.base,anchor:'',replyTo:run.id,channel:'discussion',thread:run.thread||''});
          run.reply=id;
        } else if (op.type === 'finish') {
          const base = findVersion(run.base);
          const part=findPart(run.partId);
          const format=part?.format||(base&&['文档','代码','网页'].includes(base.format)?base.format:'文档');
          const v=version(format,part?.title||base?.title||'AI 草稿',op.content,!part&&base&&format===base.format?base.id:'');
          if(part)Object.assign(v,{partId:part.id,partRevision:run.partRevision,partContent:run.partContent,thread:run.thread});
          v.evidence = { base:run.base, refs:run.refs, notes:run.notes, prompt:run.prompt };
          run.output=v.id;
        }
        run.state = op.type;
        break;
      }
      default: throw Error('未知项目操作');
    }
    p.revision++;
    return p;
  }
  const api = { project, apply, formats, workingFormats, runIsActive, projectRuns, chatRows, sharedChatsBusy, mergeChoices, mergeItems, mergeRequirements, mergeExcerpt };
  Object.assign(api,{chatRunPhase,chatRunBusy});
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TeamModel = api;
})(globalThis);
