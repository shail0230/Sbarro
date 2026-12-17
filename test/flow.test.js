const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
process.env.DEV_MODE='true';
process.env.NODE_ENV='test';
process.env.DB_PATH=':memory:';
const salt='qa-test-salt';
process.env.ADMIN_PASSWORD_HASH=salt+':'+crypto.scryptSync('QA test password 123',salt,64).toString('hex');
const {app,db,testHooks}=require('../server');
const server=app.listen(0);
const base='http://127.0.0.1:'+server.address().port;
const day=db.prepare('SELECT start_date FROM settings').get().start_date;
testHooks.setNow(Date.parse(day+'T12:00:00+05:30'));
after(()=>{server.close();db.close();});
function client() {
  const cookies=new Map();
  const request=async(url,body,method)=>{
    const r=await fetch(base+url,{method:method||(body?'POST':'GET'),headers:{'Content-Type':'application/json',Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; ')},body:body?JSON.stringify(body):undefined,redirect:'manual'});
    for(const c of r.headers.getSetCookie()){const [k,v]=c.split(';')[0].split('=');cookies.set(k,v);}
    const bytes=Buffer.from(await r.arrayBuffer());let data=null;
    if((r.headers.get('content-type')||'').includes('application/json')){try{data=JSON.parse(bytes.toString('utf8'));}catch{}}
    return {status:r.status,data,headers:r.headers,bytes};
  };
  request.cookie=(k)=>cookies.get(k);
  request.setCookie=(k,v)=>cookies.set(k,v);
  return request;
}
async function start(c,mobile,extra={}){return c('/api/otp/start',{name:'QA Person',mobile,email:'qa@example.test',source:'ebill',...extra});}
test('entry validation, mocked OTP, protected spin and repeat recovery',async()=>{
  const a=client(),other=client();
  assert.equal((await a('/wheel')).status,302);
  assert.equal((await a('/api/spin',{})).status,401);
  assert.equal((await a('/api/admin/dashboard')).status,401);
  for(const route of ['/api/admin/settings','/api/admin/offers','/api/admin/import/preview','/api/admin/import/commit','/api/admin/logout'])assert.equal((await a(route,{})).status,401);
  assert.equal((await a('/api/admin/participants',null,'GET')).status,401);
  other.setCookie('sbarro','tampered-session');assert.equal((await other('/api/wheel')).status,401);
  assert.equal((await fetch(base+'/api/spin',{method:'POST',headers:{Origin:'https://evil.example','Content-Type':'application/json'},body:'{}'})).status,403);
  assert.equal((await a('/api/otp/start',{name:'',mobile:'',email:''})).data.error,'Please enter your name.');
  assert.equal((await a('/api/otp/start',{name:'QA Person',mobile:'123',email:'qa@example.com'})).data.error,'Please enter a valid 10-digit mobile number.');
  assert.equal((await a('/api/otp/start',{name:'QA Person',mobile:'9876543210',email:'bad'})).data.error,'Please enter a valid email address.');
  const sent=await start(a,'9876543210');assert.equal(sent.status,200);assert.equal(sent.data.cooldown,30);
  const otp=testHooks.messages.at(-1).values[0];assert.match(otp,/^\d{6}$/);
  assert.equal(JSON.stringify(sent.data).includes(otp),false);
  assert.notEqual(db.prepare('SELECT hash FROM otp_requests WHERE mobile=?').get('9876543210').hash,otp);
  assert.equal(db.prepare('SELECT payload FROM message_log WHERE type=? ORDER BY id DESC').get('otp').payload,null);
  assert.equal((await a('/api/otp/resend',{})).status,429);
  assert.equal((await a('/api/otp/verify',{code:'111111'})).data.error,'Incorrect OTP. Please try again.');
  assert.equal((await a('/api/otp/verify',{code:otp})).status,200);
  assert.equal((await a('/wheel')).status,200);
  const wins=await Promise.all([a('/api/spin',{}),a('/api/spin',{})]);
  assert.equal(wins[0].data.result.code,wins[1].data.result.code);
  assert.equal(db.prepare('SELECT count(*) n FROM participants').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM codes WHERE participant_id IS NOT NULL').get().n,1);
  assert.equal(db.prepare('SELECT source FROM participants WHERE mobile=?').get('9876543210').source,'ebill');
  testHooks.failNextMessages(2);await testHooks.processMessages();
  let msg=db.prepare("SELECT status,tries FROM message_log WHERE type='coupon' ORDER BY id DESC").get();assert.deepEqual({...msg},{status:'pending',tries:1});
  testHooks.setNow(testHooks.messages.at(-1).at+30000);await testHooks.processMessages();
  msg=db.prepare("SELECT status,tries FROM message_log WHERE type='coupon' ORDER BY id DESC").get();assert.deepEqual({...msg},{status:'pending',tries:2});
  testHooks.setNow(testHooks.messages.at(-1).at+60000);await testHooks.processMessages();
  msg=db.prepare("SELECT status,tries,provider_id FROM message_log WHERE type='coupon' ORDER BY id DESC").get();assert.equal(msg.status,'accepted');assert.equal(msg.tries,3);assert.match(msg.provider_id,/^mock-/);
  assert.equal((await a('/api/spin',{})).data.result.code,wins[0].data.result.code);
  db.prepare('UPDATE settings SET ended=1 WHERE id=1').run();const recoveredWheel=(await a('/api/wheel')).data;assert.equal(recoveredWheel.result.code,wins[0].data.result.code);assert.ok(recoveredWheel.offers.length>0);db.prepare('UPDATE settings SET ended=0 WHERE id=1').run();
  assert.equal((await other('/api/wheel')).status,401);
  const recovered=await start(other,'9876543210');assert.equal(recovered.data.result.code,wins[0].data.result.code);
  assert.equal((await a('/api/otp/start',{name:'QA Person',mobile:'9876543210',email:'qa@example.test'})).data.used,true);
});
test('five wrong OTP attempts then 15-minute mobile lockout',async()=>{
  const c=client();assert.equal((await start(c,'9876543211')).status,200);
  for(let i=0;i<5;i++) assert.equal((await c('/api/otp/verify',{code:'000000'})).data.error,'Incorrect OTP. Please try again.');
  assert.equal((await c('/api/otp/verify',{code:'000000'})).data.error,'Too many attempts. Please try again after some time.');
  const l=db.prepare('SELECT blocked_until FROM limits WHERE mobile=?').get('9876543211');
  assert.equal(l.blocked_until-testHooks.messages.at(-1).at,900000);
});
test('resend replaces OTP, OTP expires, and failed provider is logged without plaintext',async()=>{
  const c=client();assert.equal((await start(c,'9876543212')).status,200);
  const first=testHooks.messages.at(-1).values[0], before=Date.parse(day+'T12:00:00+05:30')+90000;
  testHooks.setNow(before+30000);assert.equal((await c('/api/otp/resend',{})).status,200);
  const second=testHooks.messages.at(-1).values[0];assert.notEqual(first,second);
  assert.equal((await c('/api/otp/verify',{code:first})).data.error,'Incorrect OTP. Please try again.');
  testHooks.setNow(before+330000);assert.equal((await c('/api/otp/verify',{code:second})).data.error,'This OTP has expired. Please request a new one.');
  testHooks.failNextMessages();
  const failed=await start(client(),'9876543213');assert.equal(failed.status,502);assert.equal(failed.data.error,'We could not send the OTP. Please try again.');
  assert.equal(db.prepare("SELECT status FROM message_log WHERE type='otp' AND status='failed' ORDER BY id DESC").get().status,'failed');
  assert.equal(db.prepare('SELECT count(*) n FROM otp_requests WHERE mobile=?').get('9876543213').n,0);
});
test('admin XLSX preview normalizes offer names without returning coupon values; export remains safe',async()=>{
  const c=client();assert.equal((await c('/api/admin/login',{password:'QA test password 123'})).status,200);
  const settings=db.prepare('SELECT start_date,end_date,redeem_date,ended FROM settings WHERE id=1').get();
  assert.equal((await c('/api/admin/settings',{...settings,odds_mode:'manual'})).status,200);
  assert.equal(db.prepare('SELECT odds_mode FROM settings WHERE id=1').get().odds_mode,'manual');
  assert.equal((await c('/api/admin/settings',{...settings,odds_mode:'invalid'})).status,400);
  assert.equal((await c('/api/admin/settings',{...settings,odds_mode:'proportional'})).status,200);
  const {zipSync,strToU8}=require('fflate');
  const sheet='<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t> Code </t></is></c><c r="B1" t="inlineStr"><is><t> OFFER NAME </t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t> QA-CODE-1 </t></is></c><c r="B2" t="inlineStr"><is><t> flat 10% off on your next order </t></is></c></row></sheetData></worksheet>';
  const xlsx=Buffer.from(zipSync({'xl/worksheets/sheet1.xml':strToU8(sheet)}));
  const workbook=Buffer.from(zipSync({'codes.xlsx':xlsx}));
  const preview=testHooks.previewCodeArchive(workbook,'test.zip');
  assert.equal(preview.summary.totalRows,1);assert.equal(preview.summary.counts['Flat 10% OFF on your Next order'],1);
  assert.equal(preview.summary.unknownOfferNames.length,0);assert.equal(JSON.stringify(preview.summary).includes('QA-CODE-1'),false);
  db.prepare('INSERT INTO participants(mobile,name,email,source,verified_at) VALUES(?,?,?,?,?)').run('6000000000','=1+1','formula@example.test','qr',1);
  const x=await c('/api/admin/participants?export=xlsx',null,'GET');assert.equal(x.status,200);assert.match(x.headers.get('content-type'),/spreadsheetml/);
  assert.ok(x.bytes.length>100);const exported=require('fflate').unzipSync(new Uint8Array(x.bytes))['xl/worksheets/sheet1.xml'];assert.ok(exported);
  const xml=new TextDecoder().decode(exported);assert.match(xml,/\$?=1\+1/);assert.doesNotMatch(xml,/<f[ >]/i);
});
