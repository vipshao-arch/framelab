"use strict";
// Browser implementation of the local service contract. All video bytes stay here.
window.FrameLabBrowser = (() => {
  const max = 128 * 1024 * 1024;
  const jobs = new Map();
  const ffmpeg = new FFmpegWASM.FFmpeg();
  let formats, activeRow, logs = [], queue = Promise.resolve();
  const numeric = (value, fallback=0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const mime = ext => ({mp4:'video/mp4',webm:'video/webm',avi:'video/x-msvideo',mpg:'video/mpeg',ogv:'video/ogg',mov:'video/quicktime',mkv:'video/x-matroska'}[ext] || 'application/octet-stream');
  function serial(operation){
    const result = queue.then(operation);
    queue = result.catch(()=>{});
    return result;
  }
  ffmpeg.on('log', ({message}) => { logs.push(message); if(logs.length>1000)logs.shift(); });
  ffmpeg.on('progress', ({progress}) => {
    if(activeRow)activeRow.progress=Math.max(activeRow.progress,Math.min(99,Math.max(0,Math.floor(progress*100))));
  });
  const ready = (async () => {
    const response = await fetch('./formats.json');
    if(!response.ok)throw new Error('无法加载转码格式说明，请刷新网页。');
    formats = await response.json();
    await ffmpeg.load({coreURL:new URL('./vendor/ffmpeg-core.js',location.href).href,
      wasmURL:new URL('./vendor/ffmpeg-core.wasm',location.href).href});
    logs=[];
    if(await ffmpeg.exec(['-hide_banner','-encoders']))throw new Error('转码引擎初始化失败。');
    const encoders = new Set(logs.join('\n').split('\n').map(line=>line.match(/^\s*\S{6}\s+(\S+)/)?.[1]).filter(Boolean));
    for(const spec of Object.values(formats))spec.available=encoders.has(spec.encoder);
    return {formats,encoders:Object.keys(formats).filter(k=>formats[k].available),ready:true,max};
  })();
  async function execute(args){
    logs=[];
    const code = await ffmpeg.exec(args,600000);
    if(code)throw new Error(logs.slice(-8).join('\n')||'转码失败或超过十分钟，请使用更短的视频或更快的预设。');
  }
  async function probe(file,size){
    const output = `${file}.json`;
    logs=[];
    const code = await ffmpeg.ffprobe(['-v','error','-select_streams','v:0','-show_streams','-show_format','-of','json',file,'-o',output]);
    // This core also returns -1 when ffprobe finishes without exit(); validate its JSON.
    if(code!==0&&code!==-1)throw new Error(`无法读取该视频。${logs.slice(-6).join(' ')}`);
    let data;
    try{data=JSON.parse(new TextDecoder().decode(await ffmpeg.readFile(output)));}
    finally{await ffmpeg.deleteFile(output).catch(()=>{});}
    const video=data.streams?.find(s=>s.codec_type==='video');
    if(!video?.width||!video?.height)throw new Error('该文件没有可转码的视频轨。');
    const [a,b]=String(video.avg_frame_rate||'0/1').split('/').map(Number);
    const [sarA,sarB]=String(video.sample_aspect_ratio||'1:1').split(':').map(Number);
    let width=video.width,height=video.height,aspect=width/height*(sarA>0&&sarB>0?sarA/sarB:1);
    const rotation=video.side_data_list?.find(s=>'rotation' in s)?.rotation||0;
    if(Math.round(Math.abs(rotation))%180===90){[width,height]=[height,width];aspect=1/aspect;}
    return {width,height,aspect,fps:Math.round((a/(b||1))*1000)/1000,
      duration:numeric(video.duration)||numeric(data.format?.duration),size,
      codec:video.codec_name||'video',pixFmt:video.pix_fmt||'',color:video.color_transfer||''};
  }
  function videoOptions(row){
    const codec=row.codec, spec=formats[codec];
    const args=['-c:v',spec.encoder,'-threads','1','-pix_fmt',`yuv${row.pix}p${codec==='prores'?'10le':''}`];
    if(row.mode==='bitrate')args.push('-b:v',`${row.bitrate}k`);
    else if(['h264','h265','vp8','vp9','av1'].includes(codec)){
      args.push('-crf',String(row.quality));
      if(['vp9','av1'].includes(codec))args.push('-b:v','0');
      if(codec==='vp8')args.push('-b:v',`${row.bitrate}k`);
    }else if(['mpeg4','mpeg2','theora'].includes(codec))args.push('-q:v',String(row.quality));
    else if(codec==='prores')args.push('-profile:v',String(row.quality),'-alpha_bits','0');
    else if(codec==='ffv1')args.push('-level','3','-coder','1','-context','1','-slicecrc','1');
    if(['h264','h265'].includes(codec))args.push('-preset',row.speed);
    if(['vp8','vp9','av1'].includes(codec)){
      args.push('-cpu-used',String(row.speed),codec==='av1'?'-usage':'-deadline','good');
      if(['vp9','av1'].includes(codec))args.push('-row-mt','1');
    }
    if(codec==='h265')args.push('-tag:v','hvc1','-x265-params','log-level=error:pools=none:frame-threads=1');
    return args;
  }
  async function encode(job,row){
    row.status='running';activeRow=row;
    const started=performance.now(),spec=formats[row.codec];
    let audio=['-an'];
    if(job.audio){
      audio=['-map','0:a:0?','-c:a',spec.audioEncoder,'-ac','2','-ar','48000'];
      if(spec.audioEncoder!=='pcm_s16le')audio.push('-b:a','128k');
    }
    const filters=[];
    if(row.pix==='420')filters.push('pad=ceil(iw/2)*2:ceil(ih/2)*2');
    if(row.pix==='422')filters.push('pad=ceil(iw/2)*2:ih');
    if(row.codec==='mpeg2'){
      const rates=[24000/1001,24,25,30000/1001,30,50,60000/1001,60],fps=job.source.fps||30;
      filters.push(`fps=${rates.reduce((best,r)=>Math.abs(r-fps)<Math.abs(best-fps)?r:best)}`);
    }
    const args=['-hide_banner','-y','-filter_threads','1','-i',job.input,'-map','0:V:0',...audio,'-map_metadata','-1','-map_chapters','-1'];
    if(filters.length)args.push('-vf',filters.join(','));
    args.push(...videoOptions(row));
    if(['mp4','mov'].includes(row.ext))args.push('-movflags','+faststart');
    args.push(row.file);
    try{
      await execute(args);
      const data=await ffmpeg.readFile(row.file);
      if(!data.length)throw new Error('转码未生成视频文件。');
      row.info=await probe(row.file,data.length);
      row.blob=new Blob([data],{type:mime(row.ext)});
      row.url=URL.createObjectURL(row.blob);
      row.status='done';row.progress=100;row.seconds=Math.round((performance.now()-started)/10)/100;
    }catch(error){row.status='failed';row.error=error?.message||String(error);}
    finally{activeRow=null;await ffmpeg.deleteFile(row.file).catch(()=>{});}
  }
  async function work(job,file,demo){
    try{
      job.state='probing';
      if(demo){
        await execute(['-hide_banner','-y','-f','lavfi','-i','testsrc2=s=320x180:r=24:d=2',
          '-c:v','libx264','-threads','1','-preset','ultrafast','-crf','12','-pix_fmt','yuv420p',job.input]);
        const data=await ffmpeg.readFile(job.input);
        job.blob=new Blob([data],{type:'video/mp4'});
      }else{
        job.blob=file;
        await ffmpeg.writeFile(job.input,new Uint8Array(await file.arrayBuffer()));
      }
      job.url=URL.createObjectURL(job.blob);
      job.source=await probe(job.input,job.blob.size);
      job.state='running';
      for(const row of job.variants)await encode(job,row);
      job.state='done';
    }catch(error){job.state='failed';job.error=error?.message||String(error);}
    finally{await ffmpeg.deleteFile(job.input).catch(()=>{});}
  }
  async function request(config,file,demo){
    await ready;
    if(file&&(!file.size||file.size>max))throw new Error('浏览器版支持最大 128 MB，请选择更小的视频。');
    if(!config.variants?.length||config.variants.length>8)throw new Error('请选择 1–8 个方案。');
    if([...jobs.values()].some(j=>!['done','failed'].includes(j.state)))throw new Error('请等待当前任务完成。');
    const id=crypto.randomUUID().replaceAll('-','');
    const variants=config.variants.map((v,i)=>{
      const spec=formats[v.codec];
      if(!spec?.available)throw new Error('浏览器转码引擎不支持所选方式。');
      const control=v.mode==='bitrate'?`${v.bitrate}kbps`:`q${v.quality}`;
      const name=`v${i+1}-${v.codec}-${control}-${v.pix}.${spec.ext}`;
      return {...v,id:`v${i+1}`,label:spec.label,ext:spec.ext,qualityLabel:spec.quality.label,
        encoder:spec.encoder,status:'queued',progress:0,file:`${id}-${name}`,name};
    });
    const job={id,name:demo?'示例-动态色块.mp4':file.name,state:'queued',source:null,
      audio:config.audio,variants,error:null,input:`${id}-source.mp4`,frames:new Map()};
    jobs.set(id,job);
    serial(()=>work(job,file,demo));
    return {id};
  }
  function snapshot(job){
    const clean=({blob,url,frames,input,...rest})=>rest;
    return {...clean(job),variants:job.variants.map(clean)};
  }
  async function apiFetch(target,options={}){
    const match=target.match(/^\/api\/jobs\/([a-f0-9]{32})$/);
    if(target==='/api/status')return new Response(JSON.stringify(await ready));
    const job=match&&jobs.get(match[1]);
    if(!job)return new Response(JSON.stringify({error:'网页任务不存在，刷新页面会清空浏览器结果。'}),{status:404});
    if(options.method==='DELETE'){
      if(!['done','failed'].includes(job.state))return new Response(JSON.stringify({error:'请等待转码完成再清理。'}),{status:409});
      for(const item of [job,...job.variants])if(item.url)URL.revokeObjectURL(item.url);
      for(const url of job.frames.values())URL.revokeObjectURL(url);
      jobs.delete(job.id);
      return new Response(JSON.stringify({cleared:true}));
    }
    return new Response(JSON.stringify(snapshot(job)));
  }
  function media(id,key){
    const job=jobs.get(id),item=key==='source'?job:job?.variants.find(v=>v.id===key);
    return item?.url||'';
  }
  async function frame(id,key,t){
    const job=jobs.get(id),item=key==='source'?job:job?.variants.find(v=>v.id===key);
    if(!item?.blob)throw new Error('视频还未生成。');
    if(job.state!=='done')throw new Error('转码完成后可查看静帧。');
    const cacheKey=`${key}:${t}`,cached=job.frames.get(cacheKey);
    if(cached)return cached;
    return serial(async()=>{
      const input=`${id}-frame-input`,output=`${id}-frame.png`;
      try{
        await ffmpeg.writeFile(input,new Uint8Array(await item.blob.arrayBuffer()));
        await execute(['-hide_banner','-y','-ss',String(t),'-i',input,'-map','0:V:0','-frames:v','1','-threads','1','-c:v','png',output]);
        const data=await ffmpeg.readFile(output),url=URL.createObjectURL(new Blob([data],{type:'image/png'}));
        if(!jobs.has(id)){URL.revokeObjectURL(url);throw new Error('任务已清理。');}
        job.frames.set(cacheKey,url);
        if(job.frames.size>12){const [oldKey,oldUrl]=job.frames.entries().next().value;URL.revokeObjectURL(oldUrl);job.frames.delete(oldKey);}
        return url;
      }finally{await ffmpeg.deleteFile(input).catch(()=>{});await ffmpeg.deleteFile(output).catch(()=>{});}
    });
  }
  return {ready,fetch:apiFetch,request,media,frame};
})();
