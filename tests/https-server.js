const https=require('node:https');
const selfsigned=require('selfsigned');
process.env.NODE_ENV='test';process.env.DEV_MODE='true';process.env.DB_PATH=':memory:';
process.env.TEST_OTP_CODE='123456';
const {app,db}=require('../server');
let server;
(async()=>{
  const cert=await selfsigned.generate([{name:'commonName',value:'localhost'}],{days:1,keySize:2048,extensions:[{name:'subjectAltName',altNames:[{type:2,value:'localhost'},{type:7,ip:'127.0.0.1'}]}]});
  server=https.createServer({key:cert.private,cert:cert.cert},app);
  server.listen(Number(process.env.PORT||3278),'127.0.0.1',()=>console.log('QA HTTPS server ready'));
})();
function shutdown(){if(server)server.closeAllConnections();db.close();process.exit(0);}
process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
