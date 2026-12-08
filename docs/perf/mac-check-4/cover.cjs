// Opaque, same-Space cover for the visibility check; started and stopped only by this audit.
const {app,BrowserWindow,screen}=require('electron');
app.whenReady().then(()=>{
 const bounds=screen.getPrimaryDisplay().bounds;
 const win=new BrowserWindow({...bounds,show:false,frame:false,fullscreenable:false,backgroundColor:'#111111',alwaysOnTop:true,webPreferences:{backgroundThrottling:true}});
 win.loadURL('data:text/html,<html style="background:%23111"><body style="background:%23111;color:%23fff">Afterglow occlusion measurement</body></html>');
 win.once('ready-to-show',()=>{win.setBounds(bounds);win.setSimpleFullScreen(true);win.setAlwaysOnTop(true,'screen-saver');win.show();win.focus();console.log(JSON.stringify({bounds,windowBounds:win.getBounds()}))});
});
app.on('window-all-closed',()=>app.quit());
