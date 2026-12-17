const {spawn,spawnSync}=require('node:child_process');
const net=require('node:net');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const port=3278;
const server=spawn(process.execPath,['tests/https-server.js'],{cwd:root,stdio:'inherit',env:{...process.env,NODE_ENV:'test',DEV_MODE:'true',DB_PATH:':memory:',PORT:String(port),TEST_OTP_CODE:'123456'}});
function waitPort(timeout=30000){return new Promise((resolve,reject)=>{const end=Date.now()+timeout;const tick=()=>{if(server.exitCode!==null)return reject(new Error('QA HTTPS server exited before listening'));const socket=net.connect(port,'127.0.0.1');socket.once('connect',()=>{socket.destroy();resolve();});socket.once('error',()=>{socket.destroy();if(Date.now()>end)reject(new Error('Timed out waiting for QA HTTPS server'));else setTimeout(tick,100);});};tick();});}
function stopServer(){if(server.exitCode!==null)return;if(process.platform==='win32')spawnSync('taskkill',['/PID',String(server.pid),'/T','/F'],{stdio:'ignore'});else server.kill('SIGTERM');}
(function handleInterrupt(){const stop=()=>{stopServer();process.exit(130);};process.on('SIGINT',stop);process.on('SIGTERM',stop);})();
(async()=>{
  let result=1;
  try{
    await waitPort();
    const cli=path.join(root,'node_modules','@playwright','test','cli.js');
    const test=spawn(process.execPath,[cli,'test',...process.argv.slice(2)],{cwd:root,stdio:['inherit','pipe','pipe'],env:process.env});
    result=await new Promise(resolve=>{
      let output='',settled=false,summaryTimer;
      const finish=code=>{if(settled)return;settled=true;clearTimeout(summaryTimer);resolve(code);};
      const relay=stream=>stream.on('data',chunk=>{
        const text=chunk.toString();process.stdout.write(text);output+=text;
        if(/\b\d+ passed(?:,| \()/.test(output)||/\b\d+ failed(?:,| \()/.test(output)){
          clearTimeout(summaryTimer);summaryTimer=setTimeout(()=>{const failures=Number((output.match(/(\d+) failed/)||[])[1]||0);if(test.exitCode===null&&process.platform==='win32')spawnSync('taskkill',['/PID',String(test.pid),'/T','/F'],{stdio:'ignore'});finish(failures?1:0);},3000);
        }
      });
      relay(test.stdout);relay(test.stderr);
      test.once('close',(code,signal)=>finish(code??(signal?1:0)));
    });
  }catch(e){console.error(e.message);}
  finally{stopServer();}
  process.exitCode=result;
})();
