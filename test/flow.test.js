const {test,after}=require('node:test');
const assert=require('node:assert/strict');
process.env.DEV_MODE='true';
process.env.NODE_ENV='test';
process.env.DB_PATH=':memory:';
const {app,db}=require('../server');
const server=app.listen(0);
const base='http://127.0.0.1:'+server.address().port;
after(()=>{server.close();db.close();});
function client() {
  const cookies=new Map();
  return async (url,body)=>{
    const r=await fetch(base+url,{method:body?'POST':'GET',headers:{
      'Content-Type':'application/json',Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; ')
    },body:body?JSON.stringify(body):undefined,redirect:'manual'});
    for(const c of r.headers.getSetCookie()) {
      const [k,v]=c.split(';')[0].split('=');cookies.set(k,v);
    }
    let data;try {data=await r.json();}catch {data=null;}
    return {status:r.status,data,headers:r.headers};
  };
}
test('validation, OTP and atomic single spin',async()=>{
  const a=client(), other=client();
  assert.equal((await a('/wheel')).status,302);
  assert.equal((await a('/api/spin',{})).status,401);
  assert.equal((await a('/api/otp/start',{name:'',mobile:'',email:''})).data.error,'Please enter your name.');
  assert.equal((await a('/api/otp/start',{name:'Test User',mobile:'123',email:'a@b.com'})).data.error,'Please enter a valid 10-digit mobile number.');
  assert.equal((await a('/api/otp/start',{name:'Test User',mobile:'9876543210',email:'bad'})).data.error,'Please enter a valid email address.');
  const c=await a('/api/otp/captcha');
  const nums=c.data.question.match(/\d+/g).map(Number);
  let otp;
  const log=console.log;
  console.log=(label,values)=>{if(String(label).includes('[DEV otp]')) otp=values[0];else log(label,values);};
  try {
    assert.equal((await a('/api/otp/start',{name:'Test User',mobile:'9876543210',email:'test@example.com',source:'ebill',captcha:String(nums[0]+nums[1])})).status,200);
  } finally {console.log=log;}
  assert.match(otp,/^\d{6}$/);
  assert.equal((await a('/api/otp/resend',{})).status,429);
  assert.equal((await a('/api/otp/verify',{code:otp==='111111'?'222222':'111111'})).data.error,'Incorrect OTP. Please try again.');
  assert.equal((await a('/api/otp/verify',{code:otp})).status,200);
  assert.equal((await a('/wheel')).status,200);
  const wins=await Promise.all([a('/api/spin',{}),a('/api/spin',{})]);
  assert.equal(wins[0].data.result.code,wins[1].data.result.code);
  assert.equal(db.prepare('SELECT count(*) n FROM participants').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM codes WHERE participant_id IS NOT NULL').get().n,1);
  assert.equal((await other('/api/wheel')).status,401);
  const question=await other('/api/otp/captcha');
  const terms=question.data.question.match(/\d+/g).map(Number);
  const recovered=await other('/api/otp/start',{name:'Test User',mobile:'9876543210',email:'test@example.com',captcha:String(terms[0]+terms[1])});
  assert.equal(recovered.data.result.code,wins[0].data.result.code);
  assert.equal((await other('/api/wheel')).status,401);
  assert.equal((await a('/api/wheel')).data.result.code,wins[0].data.result.code);
  assert.equal((await a('/api/otp/start',{name:'Test User',mobile:'9876543210',email:'test@example.com'})).data.used,true);
});
