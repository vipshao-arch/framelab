"use strict";
const $ = id => document.getElementById(id);
const browserMode = window.FrameLabBrowser;
const apiFetch = (...args) => browserMode ? browserMode.fetch(...args) : fetch(...args);
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
let opts = {};
const presets = {standard:[['h264',18],['h265',23],['vp9',32],['av1',28]],quality:[['vp9',15],['vp9',32],['vp9',48]],chroma:[['h264',18],['h264',18,'444'],['h265',23],['av1',28]],legacy:[['vp8',10],['mpeg4',4],['mpeg2',4],['theora',7]],editing:[['prores',0,'422'],['prores',2,'422'],['prores',3,'422'],['ffv1',0,'444']]};
const state = {enabled:[], rows:[], preset:'standard', file:null, busy:false, id:null, job:null, cards:new Map(), time:0, play:false, hover:null, pinned:false, end:0, master:null, frameTimer:0, limit:1073741824};
const unit = (n, digits=1) => new Intl.NumberFormat('en-US',{maximumFractionDigits:digits}).format(n);
const size = n => n >= 1048576 ? `${unit(n/1048576,2)} MB` : n >= 1024 ? `${unit(n/1024,1)} KB` : `${n} B`;
const bit = info => info?.duration > 0 ? (info.size*8/info.duration >= 1000000 ? `${unit(info.size*8/info.duration/1000000,2)} Mbps` : `${unit(info.size*8/info.duration/1000)} kbps`) : '—';
const timeLabel = t => { const c = Math.floor(Math.max(0,t)*100 + 1e-6); return `${Math.floor(c/6000)}:${String(Math.floor(c/100)%60).padStart(2,'0')}.${String(c%100).padStart(2,'0')}`; };
const sampling = pix => ({'420':'4:2:0','422':'4:2:2','444':'4:4:4'}[pix] || pix);
const depth = (codec,pix) => codec==='prores'?(pix==='444'?12:10):8;
function parameterTag(v){
  const spec=opts[v.codec], q=spec?.quality;
  const value=v.quality ?? v.crf;
  let control=v.mode==='bitrate'?`${v.bitrate} kbps`:q?.choices?`档位 ${value} ${q.choices.find(c=>c.value===value)?.label||''}`:q?.label==='无损'?'无损 v3':`${q?.label||v.qualityLabel||'CRF'} ${value}`;
  if(v.codec==='vp8'&&v.mode!=='bitrate') control+=` · 目标 ${v.bitrate} kbps`;
  if(v.speed!==undefined&&v.speed!==null) control+=` · ${spec?.speed?.label||'速度'} ${v.speed}`;
  return `${control} · ${sampling(v.pix)}`;
}
const tag = v => `${v.label} · ${parameterTag(v)}`;
const statusText = {queued:'等待转码',probing:'分析视频',running:'正在转码',done:'任务完成',failed:'处理失败'};
const endpoint = (kind,key) => browserMode && kind==='media' ? browserMode.media(state.id,key) : `/api/jobs/${state.id}/${kind}/${key}`;
const clamp = (n,a,b) => Math.min(b,Math.max(a,n));
let resultSignature = '';

function notice(text='',error=false){ const el=$('notice'); el.textContent=text; el.hidden=!text; el.classList.toggle('error',error); }
function badge(text, cls=''){ $('state').className=`pill ${cls}`; $('state').replaceChildren(make('i'),document.createTextNode(text)); }
function defaultRow(codec, quality=opts[codec].quality.default, pix=opts[codec].pix[0]){
  const spec=opts[codec];
  return {codec,mode:'quality',quality,pix,speed:spec.speed?.default??null,bitrate:spec.bitrate?.default??null};
}
function choosePreset(key){
  if (state.busy) return;
  state.preset=key;
  state.rows=presets[key].filter(r=>state.enabled.includes(r[0])).map(([codec,quality,pix])=>defaultRow(codec,quality,pix));
  if (!state.rows.length && state.enabled.length) { state.rows=[defaultRow(state.enabled[0])]; state.preset=''; }
  notice(); settings();
}
function buttons(){
  $('count').textContent=state.rows.length?`${state.rows.length} 项`:'';
  $('start').disabled=state.busy||!state.file||!state.rows.length;
  $('file').disabled=state.busy||!state.enabled.length;
  $('demo').disabled=state.busy||!state.enabled.includes('h264')||!state.rows.length;
  $('add').disabled=state.busy||state.rows.length>=8||!state.enabled.length;
  $('audio').disabled=state.busy;
  document.querySelectorAll('.presets button').forEach(b=>{
    const active=b.dataset.preset===state.preset;
    b.classList.toggle('selected',active); b.setAttribute('aria-pressed',active);
    b.disabled=state.busy||!presets[b.dataset.preset].some(r=>state.enabled.includes(r[0]));
  });
}
function settings(){
  const el=$('variants'); el.replaceChildren();
  state.rows.forEach((row,i)=>{
    const spec=opts[row.codec], q=spec.quality;
    const div=make('div','scheme'), head=make('div','scheme-top');
    head.append(make('span','scheme-number',String(i+1).padStart(2,'0')));
    const codec=make('select'); codec.setAttribute('aria-label',`方案 ${i+1} 编码`);
    for(const k of Object.keys(opts)) {
      const option=new Option(`${opts[k].label} · ${opts[k].ext.toUpperCase()}${opts[k].available?'':browserMode?'（网页引擎不支持）':'（本机缺少）'}`,k);
      option.disabled=!opts[k].available; codec.add(option);
    }
    codec.value=row.codec;
    const remove=make('button','remove','×'); remove.type='button'; remove.setAttribute('aria-label',`删除方案 ${i+1}`);
    codec.disabled=remove.disabled=state.busy;
    remove.disabled ||= state.rows.length===1;
    codec.onchange=()=>{ state.rows[i]=defaultRow(codec.value); state.preset=''; settings(); };
    remove.onclick=()=>{ state.rows.splice(i,1); state.preset=''; settings(); };
    head.append(codec,remove); div.append(head,make('p','scheme-description',spec.description));
    const fields=make('div','scheme-fields');
    function field(label,control,hint){
      const wrap=make('label','parameter'); wrap.append(make('span','parameter-label',label),control);
      control.disabled=state.busy; control.setAttribute('aria-label',`方案 ${i+1} ${label}`);
      if(hint){control.title=hint;wrap.append(make('small','',hint));} fields.append(wrap); return control;
    }
    function numeric(label,property,range){
      const input=make('input'); input.type='number'; input.min=range.min; input.max=range.max; input.step=1; input.value=row[property];
      input.oninput=()=>{row[property]=input.valueAsNumber;state.preset='';buttons();};
      return field(`${label} · ${range.min}–${range.max}`,input,range.hint);
    }
    if(spec.bitrate){
      const mode=make('select'); mode.add(new Option(row.codec==='vp8'?'质量 + 目标码率':'恒定质量','quality'));mode.add(new Option('目标码率（单遍）','bitrate'));mode.value=row.mode;
      mode.onchange=()=>{row.mode=mode.value;state.preset='';settings();};field('控制方式',mode);
    }
    if(row.mode==='quality'&&q.label!=='无损'){
      if(q.choices){
        const quality=make('select');q.choices.forEach(c=>quality.add(new Option(`${c.value} · ${c.label}`,String(c.value))));quality.value=row.quality;
        quality.onchange=()=>{row.quality=Number(quality.value);row.pix=row.quality>=4?'444':'422';state.preset='';settings();};field('ProRes 档位 · 0–5',quality,q.hint);
      }else numeric(q.label,'quality',q);
    }
    if(row.mode==='bitrate'||row.codec==='vp8') numeric('视频码率 kbps','bitrate',spec.bitrate);
    const pix=make('select');
    const pixels=row.codec==='prores'?[row.quality>=4?'444':'422']:spec.pix;
    pixels.forEach(p=>pix.add(new Option(sampling(p),p)));pix.value=row.pix;
    pix.onchange=()=>{row.pix=pix.value;state.preset='';buttons();};
    field(`色度采样 · ${depth(row.codec,row.pix)}-bit`,pix,pixels.length===1?'此方式的采样固定。':'4:2:0 色度更少；4:2:2 / 4:4:4 保留更多色度，体积通常更大。');
    if(spec.speed){
      const s=spec.speed;
      if(s.choices){const speed=make('select');s.choices.forEach(c=>speed.add(new Option(c,c)));speed.value=row.speed;speed.onchange=()=>{row.speed=speed.value;state.preset='';buttons();};field(s.label,speed,s.hint);}
      else numeric(s.label,'speed',s);
    }
    div.append(fields);
    if(q.label==='无损') div.append(make('p','scheme-note',q.hint));
    div.append(make('p','scheme-note',`音轨：${audioLabel(spec.audioEncoder)}。${spec.preview}`));
    el.append(div);
  });
  buttons();
}
function audioLabel(encoder){return {aac:'AAC 128 kbps',libopus:'Opus 128 kbps',libvorbis:'Vorbis 128 kbps',mp2:'MP2 128 kbps',pcm_s16le:'PCM 16-bit（不设压缩码率）'}[encoder]||encoder;}
function formatGuide(){
  $('format-count').textContent=`${browserMode?'网页':'本机'}可用 ${state.enabled.length} / ${Object.keys(opts).length} 种`;
  const root=$('format-guide');root.replaceChildren();
  for(const [key,spec] of Object.entries(opts)){
    const tr=make('tr'), identity=make('td');identity.append(make('strong','',spec.label),make('small','',`${spec.ext.toUpperCase()} · ${spec.encoder}`));
    const available=make('td',spec.available?'saved':'larger',spec.available?'可用':browserMode?'网页引擎不支持':`缺少 ${spec.encoder}`);
    const use=make('td','',spec.description), params=make('td'), q=spec.quality;
    params.append(make('p','',`${q.label}${q.label==='无损'?'':` ${q.min}–${q.max}`}：${q.hint}`));
    if(spec.bitrate)params.append(make('p','',`目标视频码率 ${spec.bitrate.min}–${spec.bitrate.max} kbps：${spec.bitrate.hint}`));
    if(spec.speed){const s=spec.speed;params.append(make('p','',`${s.label}：${s.choices?s.choices.join(' / '):`${s.min}–${s.max}`}。${s.hint}`));}
    params.append(make('p','',`采样 ${spec.pix.map(sampling).join(' / ')}；${key==='prores'?'422 档位 10-bit，4444 档位解码为 12-bit（编码输入 10-bit）':'8-bit'}。音轨 ${audioLabel(spec.audioEncoder)}，48 kHz 双声道。`));
    const preview=make('td','',spec.preview);tr.append(identity,available,use,params,preview);root.append(tr);
  }
}
function selectFile(file){
  if(!file||state.busy) return;
  if(!file.size||file.size>state.limit) return notice(`请选择非空视频，单个文件最大 ${size(state.limit)}。`,true);
  state.file=file; $('file-title').textContent=file.name; $('file-detail').textContent=`${size(file.size)} · 已选择本机文件`;
  notice(); buttons();
}
function request(target,payload,file){
  if(browserMode)return browserMode.request(payload,file,target==='/api/demo');
  return new Promise((resolve,reject)=>{
    const xhr=new XMLHttpRequest(); xhr.open('POST',target);
    xhr.setRequestHeader('X-Video-Lab','1');
    if(file){
      xhr.setRequestHeader('Content-Type','application/octet-stream'); xhr.setRequestHeader('X-File-Name',encodeURIComponent(file.name));
      xhr.setRequestHeader('X-Lab-Config',encodeURIComponent(JSON.stringify(payload)));
      xhr.upload.onprogress=e=>{ if(e.lengthComputable) badge(`导入中 ${Math.floor(100*e.loaded/e.total)}%`,'live'); };
    }else xhr.setRequestHeader('Content-Type','application/json');
    xhr.responseType='json';
    xhr.onload=()=>xhr.status===202?resolve(xhr.response):reject(new Error(xhr.response?.error||'请求失败。'));
    xhr.onerror=()=>reject(new Error('无法连接本地服务。'));
    xhr.send(file||JSON.stringify(payload));
  });
}
function localSave(id){ if(browserMode)return; try{ if(id)sessionStorage.setItem('framelab-job',id); else sessionStorage.removeItem('framelab-job'); }catch{} }
function selectedConfig(){
  const variants=state.rows.map(v=>({...v}));
  if(!variants.length)throw new Error('请添加至少一个方案。');
  for(const [i,v] of variants.entries()){
    const spec=opts[v.codec],q=spec.quality,s=spec.speed,b=spec.bitrate;
    const valid=(n,r)=>Number.isInteger(n)&&n>=r.min&&n<=r.max;
    if(v.mode==='quality'&&!valid(v.quality,q))throw new Error(`方案 ${i+1}：${q.label} 请填写 ${q.min}–${q.max} 的整数。`);
    if((v.mode==='bitrate'||v.codec==='vp8')&&!valid(v.bitrate,b))throw new Error(`方案 ${i+1}：视频码率请填写 ${b.min}–${b.max} kbps 的整数。`);
    if(s&&(s.choices?!s.choices.includes(v.speed):!valid(v.speed,s)))throw new Error(`方案 ${i+1}：请检查 ${s.label} 的支持范围。`);
    if(!spec.pix.includes(v.pix))throw new Error(`方案 ${i+1}：不支持所选采样。`);
    if(v.codec==='prores'&&v.pix!==(v.quality>=4?'444':'422'))throw new Error(`方案 ${i+1}：ProRes 档位与采样不匹配。`);
    if(v.mode==='bitrate')v.quality=q.default;
    if(v.mode!=='bitrate'&&v.codec!=='vp8')v.bitrate=null;
  }
  if(new Set(variants.map(v=>JSON.stringify(v))).size!==variants.length) throw new Error('有完全相同的方案，请调整质量、码率、速度或采样。');
  return {variants,audio:$('audio').checked};
}
async function deleteJob(id){
  const response=await apiFetch(`/api/jobs/${id}`,{method:'DELETE',headers:{'X-Video-Lab':'1'}});
  if(!response.ok&&response.status!==404) throw new Error((await response.json()).error||'无法清理本次文件。');
}
async function run(demo){
  if(state.busy||(!demo&&!state.file)) return;
  let config;
  try{config=selectedConfig();}catch(e){return notice(e.message,true);}
  const previous=state.id;
  if(previous && !window.confirm('开始新任务会清理上一次的本地副本和结果。需要保留结果时，请先下载。继续吗？')) return;
  notice(); state.busy=true; settings();
  try{
    if(previous){ resetView(); await deleteJob(previous); state.id=null; localSave(null); }
    badge(demo?'生成示例':'正在导入','live');
    const result=await request(demo?'/api/demo':'/api/jobs',config,demo?null:state.file);
    state.id=result.id; localSave(state.id); await poll(state.id);
  }catch(e){
    if(previous===state.id && previous){try{await poll(previous);}catch{badge('处理失败','error');}}
    else badge('处理失败','error');
    notice(e.message,true);
  }finally{ state.busy=false; settings(); }
}
async function poll(id){
  while(state.id===id){
    const response=await apiFetch(`/api/jobs/${id}`);
    if(!response.ok){ if(response.status===404){resetView();state.id=null;localSave(null);} throw new Error('找不到本地任务，服务可能已重启。'); }
    const job=await response.json(); update(job);
    if(job.state==='done'||job.state==='failed') return;
    await new Promise(r=>setTimeout(r,550));
  }
}
function update(job){
  state.job=job;
  let done=job.variants.filter(v=>v.status==='done'||v.status==='failed').length;
  let text=statusText[job.state]||'正在导入';
  if(job.state==='running')text+=` ${done}/${job.variants.length}`;
  if(job.state==='done'){
    const success=job.variants.filter(v=>v.status==='done').length;
    text=success===0?'全部方案失败':success===job.variants.length?'转码完成':`完成 ${success}/${job.variants.length}`;
  }
  badge(text,job.state==='failed'||(job.state==='done'&&job.variants.every(v=>v.status==='failed'))?'error':'live');
  $('clear').hidden=!['done','failed'].includes(job.state);
  if(job.error) notice(job.error,true);
  if(!job.source) return;
  $('empty').hidden=true; $('session').hidden=false; $('result-empty').hidden=true; $('table-wrap').hidden=false;
  $('source-name').textContent=job.name;
  $('source-info').textContent=`${job.source.width} × ${job.source.height} · ${unit(job.source.fps,3)} fps · ${timeLabel(job.source.duration)} · ${size(job.source.size)}`;
  state.end=job.source.duration;
  $('timeline').max=lastTime(job.source)||0;
  if(!state.cards.has('source')) newCard('source','原视频','参考 · '+job.source.codec.toUpperCase(),job.source,true);
  job.variants.forEach(v=>{
    const c=state.cards.get(v.id)||newCard(v.id,v.label,`${v.ext.toUpperCase()} · ${parameterTag(v)}`,job.source,false);
    if(v.status==='done'&&!c.active){ c.info=v.info; activate(c); }
    else if(v.status==='running') c.placeholder.textContent=`转码中 · ${v.progress}%`;
    else if(v.status==='failed'){c.placeholder.textContent='该方案转码失败'; c.error.hidden=false; c.error.textContent=v.error;}
  });
  const sig=job.variants.map(v=>v.status==='running'?`${v.status}${v.progress}`:v.status).join('|');
  if(resultSignature!==sig){ resultSignature=sig; results(job); }
  controls();
}
function results(job){
  const root=$('results'); root.replaceChildren();
  function addRow(title,info,key,seconds,empty){
    const tr=make('tr'); tr.append(make('td','',title));
    if(!info){ const td=make('td','',empty); td.colSpan=5; tr.append(td); }
    else{
      tr.append(make('td','',size(info.size)),make('td','',bit(info)));
      const diff=(info.size/job.source.size-1)*100;
      tr.append(make('td',key==='source'?'':diff>0?'larger':'saved',key==='source'?'基准':`${diff===0?'':diff>0?'+':'−'}${unit(Math.abs(diff),2)}%`));
      tr.append(make('td','',seconds!==null?`${unit(seconds,2)} s`:'—'));
      const dl=make('a','','下载'); dl.href=endpoint('media',key)+(browserMode?'':'?download=1'); dl.setAttribute('aria-label',`下载 ${title}`);
      if(browserMode)dl.download=key==='source'?job.name:job.variants.find(v=>v.id===key).name;
      const cell=make('td'); cell.append(dl); tr.append(cell);
    }
    root.append(tr);
  }
  addRow('原视频',job.source,'source',null);
  job.variants.forEach(v=>addRow(tag(v),v.info,v.id,v.seconds,v.status==='failed'?'转换失败':v.status==='running'?`转码中 · ${v.progress}%`:'待处理'));
}

const frameStep = info => 1/(info?.fps||30);
const lastTime = info => Math.max(0,(info?.duration||0)-frameStep(info));
function newCard(key,title,description,info,reference){
  const outer=make('article',reference?'card reference':'card');
  const header=make('div','card-head'); header.append(make('strong','',title),make('span','',description));
  const screen=make('div','screen'); screen.style.aspectRatio=info.aspect||'16/9';
  const placeholder=make('div','placeholder','等待转码');
  const mark=make('div','mark'); mark.hidden=true; mark.setAttribute('aria-hidden','true');
  const sample=make('div','sampling'); sample.hidden=true;
  const canvas=make('canvas'); canvas.width=144; canvas.height=86;
  const label=make('span'); sample.append(canvas,label);
  const error=make('div','error-text'); error.hidden=true;
  screen.append(placeholder,mark); outer.append(header,screen,sample,error); $('grid').append(outer);
  const c={key,outer,screen,placeholder,mark,sample,canvas,label,error,info,active:false,fallback:false,valid:false,frameKey:''};
  state.cards.set(key,c);
  screen.addEventListener('pointermove',e=>{if(!state.pinned) point(c,e);});
  screen.addEventListener('click',e=>{
    if(!$('zoom').value||Number($('zoom').value)===0||!c.active) return;
    if(state.pinned){state.pinned=false; point(c,e);}
    else if(point(c,e)) state.pinned=true;
    drawSamples();
  });
  if(reference)activate(c);
  return c;
}
function activate(c){
  c.active=true;
  c.screen.style.aspectRatio=c.info.aspect||'16/9';
  c.placeholder.textContent='载入画面…';
  const v=c.video=make('video');
  v.preload='auto'; v.playsInline=true; v.muted=true; v.disablePictureInPicture=true;
  c.screen.prepend(v);
  v.addEventListener('loadeddata',()=>{
    if(!state.cards.has(c.key)||c.fallback) return;
    if(!c.valid){c.valid=true; c.placeholder.hidden=true; c.screen.classList.add('ready'); syncTo(c,state.time); if(state.play&&!v.playing) tryPlay(c);}
    drawSamples(); controls();
  });
  v.addEventListener('seeked', drawSamples);
  v.addEventListener('error',()=>fallback(c));
  v.src=endpoint('media',c.key);
}
function fallback(c){
  if(c.fallback||state.cards.get(c.key)!==c) return;
  c.fallback=true; c.valid=false;
  c.video.pause(); c.video.hidden=true;
  c.placeholder.hidden=false; c.placeholder.textContent='正在读取静帧…';
  c.image=make('img'); c.image.alt=''; c.screen.prepend(c.image);
  c.error.hidden=false; c.error.textContent='浏览器不支持直接播放此文件，拖动时间轴可查看静帧。';
  if(state.master===c){pause();}
  loadFrame(c); controls();
}
async function loadFrame(c){
  if(!c.fallback||state.play) return;
  const t=state.time.toFixed(4);
  if(c.frameKey===t) return;
  c.frameKey=t;
  const img=new Image();
  img.onload=()=>{
    if(state.cards.get(c.key)!==c||c.frameKey!==t) return;
    img.alt=''; c.image.replaceWith(img); c.image=img; c.valid=true; c.placeholder.hidden=true; c.screen.classList.add('ready'); drawSamples(); controls();
  };
  img.onerror=()=>{
    if(c.frameKey!==t)return;
    c.valid=false; c.placeholder.hidden=false; c.placeholder.textContent='当前时间点无法取帧'; drawSamples();
  };
  try{
    const url=browserMode?await browserMode.frame(state.id,c.key,t):endpoint('frame',c.key)+`?t=${t}`;
    if(state.cards.get(c.key)===c&&c.frameKey===t)img.src=url;
  }catch{if(c.frameKey===t){c.frameKey='';c.placeholder.textContent=state.busy?'转码完成后查看静帧':'当前时间点无法取帧';}}
}
function queueFrames(){
  clearTimeout(state.frameTimer);
  state.frameTimer=setTimeout(()=>state.cards.forEach(loadFrame),100);
}
function hasVideo(c){return c.active&&!c.fallback&&c.valid&&c.video.readyState>=2;}
function syncTo(c,t){
  if(!c.video||c.fallback||c.video.readyState<1) return;
  const v=c.video;
  const dest=clamp(t,0,Number.isFinite(v.duration)?Math.max(0,v.duration-0.001):t);
  if(Math.abs(v.currentTime-dest)>0.002)v.currentTime=dest;
}
function controls(){
  const any=Array.from(state.cards.values()).some(hasVideo);
  const active=state.cards.size&&state.end>0;
  $('play').disabled=!any; $('play').textContent=state.play?'Ⅱ':'▶'; $('play').setAttribute('aria-label',state.play?'暂停':'播放');
  $('timeline').disabled=$('back').disabled=$('forward').disabled=!active;
  $('stamp').textContent=`${timeLabel(state.time)} / ${timeLabel(state.end)}`;
  $('timeline').value=state.time;
  $('compare-note').textContent='把指针移到任意画面查看同一位置；点击锁定或解锁取样点。同步播放默认静音。';
}
function tryPlay(c){
  c.video.play().catch(()=>{
    if(!state.play||state.cards.get(c.key)!==c)return;
    if(c.video.error) fallback(c);
    else if(state.master===c) {pause(); seeking(state.time);}
  });
}
function togglePlay(){
  if(state.play) {pause(); return;}
  const cards=Array.from(state.cards.values()).filter(hasVideo);
  if(!cards.length)return;
  if(state.time>=Math.max(0,state.end-0.035))seeking(0);
  state.master=cards[0]; state.play=true;
  cards.forEach(c=>{syncTo(c,state.time);tryPlay(c);});
  controls(); requestAnimationFrame(tick);
}
function pause(){
  state.play=false; state.master=null;
  state.cards.forEach(c=>{if(c.video)c.video.pause(); syncTo(c,state.time);});
  queueFrames(); controls(); drawSamples();
}
function tick(){
  if(!state.play||!state.master)return;
  const main=state.master.video;
  state.time=main.currentTime;
  if(main.ended||state.time>=state.end){state.time=lastTime(state.job.source); pause(); return;}
  state.cards.forEach(c=>{
    if(c!==state.master&&hasVideo(c)&&!c.video.seeking&&Math.abs(c.video.currentTime-state.time)>0.075)syncTo(c,state.time);
  });
  controls(); drawSamples(); requestAnimationFrame(tick);
}
function seeking(t){
  state.time=clamp(t,0,lastTime(state.job?.source));
  state.cards.forEach(c=>syncTo(c,state.time)); queueFrames(); controls(); drawSamples();
}
function frameBy(delta){
  const step=frameStep(state.job?.source);
  const n=clamp(Math.round(state.time/step)+delta,0,Math.floor(lastTime(state.job?.source)/step+1e-6));
  if(state.play)pause(); seeking(n*step);
}
function displayBox(c){
  const w=c.screen.clientWidth,h=c.screen.clientHeight,aspect=c.info.aspect||16/9;
  const dw=Math.min(w,h*aspect),dh=Math.min(h,w/aspect);
  return [(w-dw)/2,(h-dh)/2,dw,dh];
}
function point(c,e){
  if(!c.active||!c.valid)return false;
  const r=c.screen.getBoundingClientRect();
  const [left,top,w,h]=displayBox(c);
  if(!w||!h)return false;
  const x=(e.clientX-r.left-left)/w, y=(e.clientY-r.top-top)/h;
  if(x<0||x>1||y<0||y>1)return false;
  state.hover={x,y}; drawSamples(); return true;
}
function drawSamples(){
  const zoom=Number($('zoom').value);
  state.cards.forEach(c=>{
    const ok=!!(zoom&&state.hover&&c.valid&&(!c.fallback||!state.play));
    c.mark.hidden=c.sample.hidden=!ok;
    if(!ok)return;
    const {x,y}=state.hover;
    const ref=state.job?.source||c.info;
    const xref=clamp(Math.floor(x*ref.width),0,ref.width-1),yref=clamp(Math.floor(y*ref.height),0,ref.height-1);
    const [a,b,w,h]=displayBox(c);
    c.mark.style.left=`${a+x*w}px`; c.mark.style.top=`${b+y*h}px`;
    const media=c.fallback?c.image:c.video;
    const W=media.videoWidth||media.naturalWidth,H=media.videoHeight||media.naturalHeight;
    if(!W||!H)return;
    const ctx=c.canvas.getContext('2d'); ctx.imageSmoothingEnabled=false;
    const cw=Math.min(W,Math.max(1,Math.round(c.canvas.width/zoom))), ch=Math.min(H,Math.max(1,Math.round(c.canvas.height/zoom)));
    const ox=clamp(Math.round(x*W-cw/2),0,W-cw),oy=clamp(Math.round(y*H-ch/2),0,H-ch);
    ctx.drawImage(media,ox,oy,cw,ch,0,0,c.canvas.width,c.canvas.height);
    c.label.textContent=`${zoom}× · ${xref}, ${yref}${state.pinned?' · 已锁定':''}`;
  });
}
function resetView(){
  pause(); clearTimeout(state.frameTimer);
  for(const c of state.cards.values()){ if(c.video){c.video.removeAttribute('src');c.video.load();} }
  state.cards.clear(); state.job=null; state.time=0; state.end=0; state.hover=null; state.pinned=false; resultSignature='';
  $('grid').replaceChildren(); $('results').replaceChildren(); $('session').hidden=true; $('empty').hidden=false;
  $('table-wrap').hidden=true; $('result-empty').hidden=false; $('clear').hidden=true;
}

document.querySelectorAll('.presets button').forEach(b=>b.onclick=()=>choosePreset(b.dataset.preset));
$('file').onchange=e=>{selectFile(e.target.files[0]);e.target.value='';};
for(const event of ['dragenter','dragover','dragleave','drop']) $('drop').addEventListener(event,e=>{
  e.preventDefault(); $('drop').classList.toggle('drag',!state.busy&&(event==='dragenter'||event==='dragover'));
  if(event==='drop'&&state.enabled.length)selectFile(e.dataTransfer.files[0]);
});
$('add').onclick=()=>{
  const codec=state.enabled.find(k=>!state.rows.some(v=>v.codec===k))||state.rows.at(-1).codec;
  const row=defaultRow(codec),spec=opts[codec];
  if(state.rows.some(v=>v.codec===codec)){
    let found=false;
    for(let quality=spec.quality.min;quality<=spec.quality.max&&!found;quality++)for(const pix of spec.pix){
      if(codec==='prores'&&pix!==(quality>=4?'444':'422'))continue;
      if(!state.rows.some(v=>v.codec===codec&&v.quality===quality&&v.pix===pix&&v.mode==='quality'&&v.speed===row.speed)){
        row.quality=quality;row.pix=pix;found=true;break;
      }
    }
    if(!found)return notice('此编码的默认参数组合已全部添加，请选择其他方式或调整速度、码率。');
  }
  state.rows.push(row); state.preset=''; settings();
};
$('start').onclick=()=>run(false); $('demo').onclick=()=>run(true);
$('play').onclick=togglePlay; $('back').onclick=()=>frameBy(-1); $('forward').onclick=()=>frameBy(1);
$('timeline').oninput=()=>{if(state.play)pause(); seeking(Number($('timeline').value));};
$('zoom').onchange=drawSamples;
window.addEventListener('resize',drawSamples,{passive:true});
$('clear').onclick=async()=>{
  if(!state.id||state.busy)return;
  const id=state.id; state.busy=true; settings(); resetView();
  try{await deleteJob(id); state.id=null; localSave(null); badge('等待素材'); notice('本次本地副本和转换结果已清理。');}
  catch(e){try{await poll(id);}catch{} notice(e.message,true);}
  finally{state.busy=false;settings();}
};
(async()=>{
  buttons();
  try{
    if(browserMode){notice('首次加载约 31 MB 转码引擎，视频不会上传。');badge('加载转码引擎','live');}
    const response=await apiFetch('/api/status'); if(!response.ok) throw new Error();
    const status=await response.json();
    opts=status.formats||{};state.enabled=status.encoders; state.limit=status.max; formatGuide();
    if(!status.ready||!status.encoders.length||!Object.keys(opts).length) throw new Error();
    choosePreset('standard');
    if(state.enabled.length<Object.keys(opts).length)notice(browserMode?'网页引擎支持的格式已启用；其余方式在下方说明表中标明。':'本机缺少部分编码器；下方格式说明列出缺项，选择器中不可用方式已禁用。');
    if(browserMode)badge('等待素材');
    const saved=browserMode?null:sessionStorage.getItem('framelab-job');
    if(saved&&/^[a-f0-9]{32}$/.test(saved)){
      state.id=saved; state.busy=true; settings();
      try{await poll(saved);}catch(e){badge('等待素材');notice(e.message,true);}
      finally{state.busy=false;settings();}
    }
  }catch(e){notice(browserMode?`网页引擎加载失败：${e.message||String(e)}。请使用新版 Chrome / Edge，刷新后重试。`:'本地服务不可用，请检查 FFmpeg 与 FFprobe。',true);badge('服务不可用','error');}
})();
