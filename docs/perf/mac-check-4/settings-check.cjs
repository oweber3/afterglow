// Measure Settings interaction while the real Aura view is visible. No song text is saved.
const {createRequire}=require('node:module'), fs=require('node:fs'), path=require('node:path');
const {chromium}=createRequire(path.resolve('tests/perf/package.json'))('playwright');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn){for(let n=0;n<150;n++){const v=await fn();if(v)return v;await delay(200);}throw Error('window missing');}
(async()=>{
 const b=await chromium.connectOverCDP('http://127.0.0.1:9300');
 for(let run=1;run<=2;run++){
  const pages=()=>b.contexts().flatMap(c=>c.pages());
  const aura=await waitFor(()=>pages().find(p=>p.url().includes('/views/aura/')));
  const openAt=Date.now();await aura.evaluate(()=>window.afterglow.openSettings());
  const settings=await waitFor(()=>pages().find(p=>p.url().includes('/electron/settings/renderer/index.html')));
  const openMs=Date.now()-openAt;
  await delay(20000);
  const size=await settings.evaluate(()=>({w:innerWidth,h:innerHeight,visibility:document.visibilityState}));
  await settings.mouse.move(size.w/2,size.h/2);
  const result=settings.evaluate(()=>new Promise(resolve=>{
   let intervals=[],inputs=[],tasks=[],last,first,obs; const wheel=e=>{const seen=performance.now(),stamp=e.timeStamp;requestAnimationFrame(()=>inputs.push({dispatch:seen-stamp,toFrame:performance.now()-stamp}));};
   document.addEventListener('wheel',wheel,{capture:true,passive:true});
   try{obs=new PerformanceObserver(list=>{for(const e of list.getEntries())tasks.push(e.duration)});obs.observe({type:'longtask'});}catch{}
   function tick(t){if(first===undefined)first=t;if(last!==undefined)intervals.push(t-last);last=t;if(t-first<60000)requestAnimationFrame(tick);else{document.removeEventListener('wheel',wheel,true);obs?.disconnect();resolve({intervals,inputs,tasks,visibility:document.visibilityState})}}requestAnimationFrame(tick);
   setTimeout(()=>{document.removeEventListener('wheel',wheel,true);obs?.disconnect();resolve({intervals,inputs,tasks,visibility:document.visibilityState,timeout:true})},75000);
  }));
  const t0=new Date().toISOString();for(let i=0;i<100;i++){await settings.mouse.wheel(0,i%20<10?180:-180);await delay(550);}
  const data=await result;fs.writeFileSync(`docs/perf/mac-check-4/settings-aura-${run}.json`,JSON.stringify({t0,openMs,size,...data},null,2));
  await settings.close(); await delay(1000);console.log('settings run',run,'done');
 }
 await b.close();
})().catch(e=>{console.error(e.stack);process.exitCode=1});
