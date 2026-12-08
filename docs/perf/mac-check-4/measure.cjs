// Runtime-only audit harness. Uses the app's local feed and DevTools; writes no app source.
const { createRequire } = require('node:module');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = createRequire(path.resolve('tests/perf/package.json'))('playwright');
const out = path.resolve('docs/perf/mac-check-4');
const rootPid = Number(process.env.AUDIT_APP_PID);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const views = ['notifications','aura','glass','kinetic','bubbles','constellation','ribbon','neon','cascade','lens','liquid','album_art','eclipse','map'];
async function configure(view, quality, glow) {
  const ws = new WebSocket('ws://127.0.0.1:8904/ws');
  const ids = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('no monitors')), 10000);
    ws.onmessage = ev => { let m = JSON.parse(ev.data); if (m.type === 'monitors') { clearTimeout(timer); resolve(m.monitors.map(x => x.id)); } };
    ws.onerror = reject;
  });
  ws.send(JSON.stringify({v:1,type:'set_settings',settings:{render_quality:quality,glow_enabled:glow,monitors:Object.fromEntries(ids.map(id=>[id,{view}]))}}));
  await sleep(500); ws.close();
}
function sample() {
  const lines = execFileSync('ps',['-axo','pid,ppid,%cpu,rss,command'],{encoding:'utf8'}).trim().split('\n').slice(1);
  const ps = lines.map(line => { let m = line.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.*)$/); return m && {pid:+m[1],ppid:+m[2],cpu:+m[3],rssKB:+m[4],command:m[5]}; }).filter(Boolean);
  const ids = new Set([rootPid]);
  // The audio helper is launched by macOS Launch Services, hence does not have the app as parent.
  for (const p of ps) if (p.command.includes('/electron/audio/helper.js') && p.command.includes('--parent-pid='+rootPid)) ids.add(p.pid);
  let changed=true; while(changed){changed=false;for(const p of ps) if(ids.has(p.ppid)&&!ids.has(p.pid)){ids.add(p.pid);changed=true;}}
  return ps.filter(p=>ids.has(p.pid)||p.command.includes('/WindowServer')||p.command.includes('/Music.app/Contents/MacOS/Music')).map(p=>({pid:p.pid,ppid:p.ppid,cpu:p.cpu,rssKB:p.rssKB,type:p.command.includes('/WindowServer')?'system-windowserver':p.command.includes('/Music.app/Contents/MacOS/Music')?'system-music':p.pid===rootPid?'main':p.command.includes('--type=gpu-process')?'gpu':p.command.includes('--type=renderer')?'renderer':p.command.includes('python')?'python':p.command.includes('/electron/audio/helper.js')?'audio-helper':'other'}));
}
async function pageFor(browser, view) {
  for(let i=0;i<150;i++){const pages=browser.contexts().flatMap(c=>c.pages());const p=pages.find(p=>p.url().includes('/views/'+(view==='album_art'?'album':view)+'/'));if(p)return p; await sleep(200);}
  throw Error('view page missing: '+view);
}
function musicState(){return execFileSync('osascript',['-e','tell application "Music" to get player state'],{encoding:'utf8'}).trim();}
async function run(browser, view, quality, glow, n) {
  const musicStart=musicState(); if(musicStart!=='playing')throw Error('Music is not playing');
  const switchStart=Date.now(); await configure(view, quality, glow); const page=await pageFor(browser,view); const switchReady=Date.now()-switchStart; await sleep(20000);
  const state=await page.evaluate(async (quality)=>({visibility:document.visibilityState,dpr:devicePixelRatio,width:innerWidth,height:innerHeight,power:window.afterglow?.power?.get?.(),resolved:(await import('/shared/quality.js')).renderQuality({render_quality:quality})}),quality).catch(()=>null);
  const dev=await page.context().newCDPSession(page); await dev.send('Performance.enable');
  const before=Object.fromEntries((await dev.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
  const t0=new Date().toISOString();
  const ids=sample().map(p=>p.pid); const top=spawn('top',['-l','30','-s','1','-stats','pid,command,cpu,mem,idlew,power',...ids.flatMap(pid=>['-pid',String(pid)])]); let topText='';top.stdout.on('data',d=>topText+=d);const topDone=new Promise((resolve,reject)=>{top.on('error',reject);top.on('close',code=>code===0?resolve():reject(Error('top exited '+code)))});
  const framesPromise=page.evaluate(() => new Promise(resolve=>{
    let times=[], tasks=[], first, last, observer;
    try { observer=new PerformanceObserver(list=>{for(const e of list.getEntries())tasks.push({start:e.startTime,duration:e.duration});}); observer.observe({type:'longtask',buffered:false}); } catch {}
    function tick(t){if(first===undefined)first=t;if(last!==undefined)times.push(t-last);last=t;if(t-first<60000)requestAnimationFrame(tick);else{observer?.disconnect();resolve({times,tasks,elapsed:t-first,visibility:document.visibilityState});}}
    requestAnimationFrame(tick); setTimeout(()=>{observer?.disconnect();resolve({times,tasks,elapsed:performance.now(),timeout:true,visibility:document.visibilityState});},75000);
  }));
  const samples=[];for(let i=0;i<30;i++){samples.push({at:new Date().toISOString(),processes:sample()});await sleep(1000);}
  const frames=await framesPromise; await topDone; const after=Object.fromEntries((await dev.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value])); await dev.detach(); const musicEnd=musicState(); if(musicEnd!=='playing') throw Error('Music stopped during '+view);
  let name=`${view}-${quality}-${glow?'glow':'noglow'}-${n}`;
  fs.writeFileSync(path.join(out,name+'.top.txt'),topText);
  fs.writeFileSync(path.join(out,name+'.json'),JSON.stringify({name,t0,state,samples,frames,musicStart,musicEnd,switchReady,metrics:{before,after}},null,2));
  console.log(new Date().toISOString(),name,'frames',frames.times.length,'longtasks',frames.tasks.length);
}
(async()=>{
  const browser=await chromium.connectOverCDP('http://127.0.0.1:9300');
  for(const view of views)for(const quality of ['full','balanced'])for(let n=1;n<=2;n++){if(!fs.existsSync(path.join(out,`${view}-${quality}-glow-${n}.json`))){console.log('starting',view,quality,n);await run(browser,view,quality,true,n);}}
  await browser.close();
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
