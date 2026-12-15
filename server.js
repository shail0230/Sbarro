require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const dev = process.env.DEV_MODE === 'true';
const production = process.env.NODE_ENV === 'production';
if (production && dev) throw new Error('DEV_MODE must be disabled in production');
if (!dev && !process.env.OTP_PEPPER) throw new Error('Set OTP_PEPPER');
const pepper = process.env.OTP_PEPPER || 'local-development-only';
const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'campaign.sqlite');
fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), start_date TEXT, end_date TEXT, redeem_date TEXT, ended INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS offers (id INTEGER PRIMARY KEY, name TEXT UNIQUE, description TEXT, label TEXT, colour TEXT, weight REAL DEFAULT 1, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS participants (id INTEGER PRIMARY KEY, mobile TEXT UNIQUE NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, source TEXT, verified_at INTEGER, offer_id INTEGER, code_id INTEGER UNIQUE, spun_at INTEGER);
CREATE TABLE IF NOT EXISTS codes (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, offer_id INTEGER REFERENCES offers(id), participant_id INTEGER UNIQUE, issued_at INTEGER);
CREATE TABLE IF NOT EXISTS otp (id TEXT PRIMARY KEY, mobile TEXT, name TEXT, email TEXT, source TEXT, hash TEXT, expires INTEGER, attempts INTEGER DEFAULT 0, resends INTEGER DEFAULT 0, sent_at INTEGER);
CREATE TABLE IF NOT EXISTS limits (mobile TEXT PRIMARY KEY, window_start INTEGER, sends INTEGER DEFAULT 0, failures INTEGER DEFAULT 0, blocked_until INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, participant_id INTEGER REFERENCES participants(id), expires INTEGER);
CREATE TABLE IF NOT EXISTS admin_sessions (token TEXT PRIMARY KEY, expires INTEGER);
CREATE TABLE IF NOT EXISTS captchas (id TEXT PRIMARY KEY, answer TEXT, expires INTEGER);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, mobile TEXT, type TEXT, payload TEXT, provider_id TEXT, status TEXT, error TEXT, tries INTEGER DEFAULT 0, next_at INTEGER, created_at INTEGER);`);
const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
function istDay() { return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10); }
if (dev && !get('SELECT * FROM settings')) {
  const today = istDay();
  const tomorrow = new Date(Date.now() + 330 * 60000 + 86400000).toISOString().slice(0, 10);
  const redeem = new Date(Date.now() + 330 * 60000 + 14 * 86400000).toISOString().slice(0, 10);
  run('INSERT INTO settings VALUES (1,?,?,?,0)', today, tomorrow, redeem);
  const demo = [
    ['Free Garlic Bread','Enjoy a serving of garlic bread.','Garlic Bread','#c71930'],
    ['Free Soft Drink','Enjoy a regular soft drink.','Soft Drink','#f3bf39'],
    ['10% Off','Save 10% on your order.','10% Off','#39744a'],
    ['Free Slice','Enjoy one pizza slice.','Free Slice','#ef8051'],
    ['20% Off','Save 20% on your order.','20% Off','#742332']
  ];
  for (const [name, description, label, colour] of demo) {
    const id = Number(run('INSERT INTO offers(name,description,label,colour) VALUES (?,?,?,?)', name, description, label, colour).lastInsertRowid);
    for (let i=1;i<=100;i++) run('INSERT INTO codes(code,offer_id) VALUES (?,?)', 'DEMO'+id+'-'+String(i).padStart(3,'0'), id);
  }
}
const token = () => crypto.randomBytes(32).toString('hex');
const digest = s => crypto.createHash('sha256').update(s).digest('hex');
const otpHash = (id, code) => crypto.createHmac('sha256', pepper).update(id+':'+code).digest('hex');
const equal = (a,b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
const cookieOpts = { httpOnly:true, secure:production, sameSite:'lax', path:'/' };
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc:["'self'"], scriptSrc:["'self'"], styleSrc:["'self'","'unsafe-inline'"], imgSrc:["'self'","data:"], connectSrc:["'self'"] } } }));
const origins = (process.env.ALLOWED_ORIGINS || '').split(',').map(s=>s.trim()).filter(Boolean);
app.use(cors({ origin(origin, cb) { cb(null, !origin || origins.includes(origin)); }, credentials:true }));
// Browser mutations must originate from this deployment or an explicitly allowed origin.
app.use('/api', (req,res,next) => {
  if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    if (origin && origin !== req.protocol+'://'+req.get('host') && !origins.includes(origin)) return res.status(403).json({error:'Origin not allowed.'});
    if (req.get('sec-fetch-site') === 'cross-site' && !origins.includes(origin)) return res.status(403).json({error:'Origin not allowed.'});
  }
  res.set('Cache-Control','no-store'); next();
});
const smallJson=express.json({limit:'256kb'});
const importJson=express.json({limit:'5mb'});
app.use((req,res,next)=>(req.path==='/api/admin/import'?importJson:smallJson)(req,res,next));
app.use(cookieParser());
const limiter = rateLimit({windowMs:15*60000, limit:60, standardHeaders:'draft-7', legacyHeaders:false, message:{error:'Too many requests. Please try again later.'}});
app.use('/api/otp', limiter);
const fail = (res, status, error) => res.status(status).json({error});
function campaign() {
  const s = get('SELECT * FROM settings WHERE id=1');
  if (!s) return {status:'upcoming', settings:null};
  const remaining = get('SELECT count(*) n FROM codes WHERE participant_id IS NULL').n;
  const status = s.ended || istDay()>s.end_date || !remaining ? 'ended' : istDay()<s.start_date ? 'upcoming' : 'active';
  return {status, settings:s};
}
function active(req,res,next) {
  const c=campaign();
  if(c.status !== 'active') return fail(res,409,c.status==='upcoming' ? 'This offer starts on '+(c.settings?.start_date || 'the campaign start date')+'.' : 'This offer has ended. Thank you for your interest.');
  next();
}
function availableOffers() {
  return all('SELECT id,name,description,label,colour,weight FROM offers WHERE active=1 AND EXISTS(SELECT 1 FROM codes WHERE offer_id=offers.id AND participant_id IS NULL) ORDER BY id');
}
function session(req,res,next) {
  const s = req.cookies.sbarro && get('SELECT p.* FROM sessions s JOIN participants p ON p.id=s.participant_id WHERE s.token=? AND s.expires>?',digest(req.cookies.sbarro),Date.now());
  if(!s) return fail(res,401,'Please verify your mobile number first.');
  req.participant=s; next();
}
function result(p) {
  if(!p.code_id) return null;
  return get('SELECT c.code,o.name,o.description,o.id offer_id,s.redeem_date FROM codes c JOIN offers o ON o.id=c.offer_id CROSS JOIN settings s WHERE c.id=?',p.code_id);
}
app.get('/api/campaign',(req,res)=>{
  const c=campaign();
  res.json({status:c.status,startDate:c.settings?.start_date,redeemDate:c.settings?.redeem_date,dev});
});
app.get('/api/otp/captcha',limiter,(req,res)=>{
  const a=crypto.randomInt(2,10), b=crypto.randomInt(1,10), id=token();
  run('DELETE FROM captchas WHERE expires<?',Date.now());
  run('INSERT INTO captchas VALUES (?,?,?)',id,otpHash(id,String(a+b)),Date.now()+300000);
  res.cookie('captcha',id,{...cookieOpts,maxAge:300000}).json({question:'What is '+a+' + '+b+'?'});
});
function validLead(b) {
  const name=typeof b.name==='string'?b.name.trim().replace(/\s+/g,' '):'';
  const mobile=typeof b.mobile==='string'?b.mobile:'';
  const email=typeof b.email==='string'?b.email.trim().toLowerCase():'';
  if(!name) return {error:'Please enter your name.'};
  if(name.length<2 || name.length>100 || !/^[\p{L} ]+$/u.test(name)) return {error:'Please enter a valid name using letters and spaces.'};
  if(!/^[6-9]\d{9}$/.test(mobile)) return {error:'Please enter a valid 10-digit mobile number.'};
  if(email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return {error:'Please enter a valid email address.'};
  return {name,mobile,email,source:b.source==='ebill'?'ebill':'qr'};
}
async function sendMessage(mobile,type,values) {
  if(dev) { console.log('[DEV '+type+'] +91'+mobile, values); return 'dev-'+token().slice(0,12); }
  const provider=process.env.OTP_PROVIDER || 'interakt';
  if(provider==='twilio' && type==='otp') {
    const {TWILIO_ACCOUNT_SID:sid,TWILIO_AUTH_TOKEN:key,TWILIO_FROM:from}=process.env;
    if(!sid||!key||!from) throw new Error('Twilio configuration missing');
    const r=await fetch('https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(sid)+'/Messages.json',{
      method:'POST',headers:{Authorization:'Basic '+Buffer.from(sid+':'+key).toString('base64')},
      body:new URLSearchParams({To:'+91'+mobile,From:from,Body:'Your Sbarro verification code is '+values[0]})
    });
    const j=await r.json(); if(!r.ok) throw new Error('Twilio '+r.status); return j.sid;
  }
  const key=process.env.INTERAKT_API_KEY;
  const template=type==='otp'?process.env.INTERAKT_OTP_TEMPLATE:process.env.INTERAKT_COUPON_TEMPLATE;
  if(!key||!template) throw new Error('Interakt configuration missing');
  const r=await fetch('https://api.interakt.ai/v1/public/message/',{
    method:'POST',headers:{Authorization:'Basic '+key,'Content-Type':'application/json'},
    body:JSON.stringify({countryCode:'+91',phoneNumber:mobile,type:'Template',template:{
      name:template,languageCode:process.env.INTERAKT_LANGUAGE || 'en',bodyValues:values,
      ...(type==='otp'?{buttonValues:{'0':[values[0]]}}:{})
    }})
  });
  const j=await r.json(); if(!r.ok) throw new Error('Interakt '+r.status); return j.id || j.messageId || 'accepted';
}
function logMessage(mobile,type,payload,status,error,providerId) {
  run('INSERT INTO messages(mobile,type,payload,status,error,provider_id,created_at) VALUES (?,?,?,?,?,?,?)',mobile,type,payload,status,error||null,providerId||null,Date.now());
}
app.post('/api/otp/start',active,async (req,res)=>{
  const lead=validLead(req.body || {}); if(lead.error) return fail(res,400,lead.error);
  const existing=get('SELECT * FROM participants WHERE mobile=?',lead.mobile);
  const sessionToken=req.cookies.sbarro;
  if(existing?.code_id && sessionToken && get('SELECT 1 FROM sessions WHERE token=? AND participant_id=? AND expires>?',digest(sessionToken),existing.id,Date.now()))
    return res.json({used:true});
  const captchaId=req.cookies.captcha || '';
  const captcha=get('SELECT * FROM captchas WHERE id=? AND expires>?',captchaId,Date.now());
  if(captchaId) run('DELETE FROM captchas WHERE id=?',captchaId);
  if(!captcha || !equal(captcha.answer,otpHash(captchaId,String(req.body.captcha || ''))))
    return fail(res,400,'Please solve the new security question and try again.');
  // The campaign brief requests immediate recovery for a previously issued number.
  if(existing?.code_id) return res.json({used:true,result:result(existing)});
  const now=Date.now();
  const id=token(), code=String(crypto.randomInt(100000,1000000));
  const check=transaction(()=>{
    let l=get('SELECT * FROM limits WHERE mobile=?',lead.mobile);
    if(!l || now-l.window_start>=3600000) {
      run('INSERT OR REPLACE INTO limits VALUES (?,?,0,0,0)',lead.mobile,now);
      l=get('SELECT * FROM limits WHERE mobile=?',lead.mobile);
    }
    if(l.blocked_until && l.blocked_until<=now) {
      run('UPDATE limits SET failures=0,blocked_until=0 WHERE mobile=?',lead.mobile);
      l=get('SELECT * FROM limits WHERE mobile=?',lead.mobile);
    }
    if(l.blocked_until>now || l.sends>=4) return 'Too many attempts. Please try again after some time.';
    // Starting again cannot bypass the resend cooldown.
    const prev=get('SELECT sent_at FROM otp WHERE mobile=? ORDER BY sent_at DESC LIMIT 1',lead.mobile);
    if(prev && now-prev.sent_at<30000) return 'Please wait 30 seconds before requesting another OTP.';
    run('DELETE FROM otp WHERE mobile=?',lead.mobile);
    run('UPDATE limits SET sends=sends+1 WHERE mobile=?',lead.mobile);
    run('INSERT INTO otp(id,mobile,name,email,source,hash,expires,resends,sent_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id,lead.mobile,lead.name,lead.email,lead.source,otpHash(id,code),now+300000,Math.max(0,l.sends),now);
    return null;
  });
  if(check) return fail(res,429,check);
  try {
    await sendMessage(lead.mobile,'otp',[code]).then(id=>logMessage(lead.mobile,'otp',null,'accepted',null,id));
    res.cookie('challenge',id,{...cookieOpts,maxAge:300000}).json({cooldown:30});
  } catch(e) {
    run('DELETE FROM otp WHERE id=?',id);
    run('UPDATE limits SET sends=MAX(0,sends-1) WHERE mobile=?',lead.mobile);
    logMessage(lead.mobile,'otp',null,'failed',e.message);
    fail(res,502,'We could not send the OTP. Please try again.');
  }
});
app.post('/api/otp/resend',active,async(req,res)=>{
  const old=get('SELECT * FROM otp WHERE id=?',req.cookies.challenge || '');
  if(!old) return fail(res,400,'Please enter your details again.');
  const now=Date.now();
  if(now-old.sent_at<30000) return fail(res,429,'Please wait before requesting another OTP.');
  if(old.resends>=3) return fail(res,429,'Resend limit reached. Please try again later.');
  const l=get('SELECT * FROM limits WHERE mobile=?',old.mobile);
  if(!l || l.blocked_until>now || l.sends>=4) return fail(res,429,'Too many attempts. Please try again after some time.');
  const code=String(crypto.randomInt(100000,1000000));
  // Reserve the resend before awaiting the provider.
  transaction(()=>{
    run('UPDATE otp SET hash=?,expires=?,sent_at=?,resends=resends+1 WHERE id=?',otpHash(old.id,code),now+300000,now,old.id);
    run('UPDATE limits SET sends=sends+1 WHERE mobile=?',old.mobile);
  });
  try { const mid=await sendMessage(old.mobile,'otp',[code]); logMessage(old.mobile,'otp',null,'accepted',null,mid); res.cookie('challenge',old.id,{...cookieOpts,maxAge:300000}).json({cooldown:30}); }
  catch(e) { logMessage(old.mobile,'otp',null,'failed',e.message); fail(res,502,'We could not send the OTP. Please try again after the cooldown.'); }
});
app.post('/api/otp/verify',active,(req,res)=>{
  const id=req.cookies.challenge || '', code=typeof req.body?.code==='string'?req.body.code:'';
  if(!/^\d{6}$/.test(code)) return fail(res,400,'Please enter the 6-digit OTP.');
  const outcome=transaction(()=>{
    const o=get('SELECT * FROM otp WHERE id=?',id), now=Date.now();
    if(!o || o.expires<=now) return {error:'This OTP has expired. Please request a new one.'};
    const l=get('SELECT * FROM limits WHERE mobile=?',o.mobile);
    if(o.attempts>=3 || l?.blocked_until>now || (l?.failures || 0)>=3) return {error:'Too many attempts. Please try again after some time.'};
    if(!equal(o.hash,otpHash(id,code))) {
      run('UPDATE otp SET attempts=attempts+1 WHERE id=?',id);
      run('UPDATE limits SET failures=failures+1, blocked_until=CASE WHEN failures+1>=3 THEN ? ELSE blocked_until END WHERE mobile=?',now+900000,o.mobile);
      return {error:'Incorrect OTP. Please try again.'};
    }
    let p=get('SELECT * FROM participants WHERE mobile=?',o.mobile);
    if(!p) { run('INSERT INTO participants(mobile,name,email,source,verified_at) VALUES (?,?,?,?,?)',o.mobile,o.name,o.email,o.source,now); p=get('SELECT * FROM participants WHERE mobile=?',o.mobile); }
    const t=token();
    run('INSERT INTO sessions VALUES (?,?,?)',digest(t),p.id,now+86400000);
    run('DELETE FROM otp WHERE id=?',id);
    run('UPDATE limits SET failures=0,blocked_until=0 WHERE mobile=?',o.mobile);
    return {token:t,used:!!p.code_id};
  });
  if(outcome.error) return fail(res,400,outcome.error);
  res.clearCookie('challenge',cookieOpts).cookie('sbarro',outcome.token,{...cookieOpts,maxAge:86400000}).json({used:outcome.used});
});
app.get('/api/wheel',session,(req,res)=>{
  const r=result(req.participant);
  if(r) return res.json({result:r,offers:[],redeemDate:r.redeem_date});
  const c=campaign(); if(c.status!=='active') return fail(res,409,'This offer has ended. Thank you for your interest.');
  res.json({offers:availableOffers(),redeemDate:c.settings.redeem_date});
});
app.post('/api/spin',session,(req,res)=>{
  const out=transaction(()=>{
    const p=get('SELECT * FROM participants WHERE id=?',req.participant.id);
    if(p.code_id) return {result:result(p)};
    if(campaign().status!=='active') return {error:'This offer has ended. Thank you for your interest.'};
    const offers=availableOffers().filter(o=>o.weight>0);
    if(!offers.length) return {error:'This offer has ended. Thank you for your interest.'};
    let n=crypto.randomInt(0,1000000)/1000000*offers.reduce((a,o)=>a+o.weight,0);
    const offer=offers.find(o=>(n-=o.weight)<0) || offers.at(-1);
    const code=get('SELECT * FROM codes WHERE offer_id=? AND participant_id IS NULL ORDER BY id LIMIT 1',offer.id);
    const now=Date.now();
    run('UPDATE codes SET participant_id=?,issued_at=? WHERE id=?',p.id,now,code.id);
    run('UPDATE participants SET offer_id=?,code_id=?,spun_at=? WHERE id=?',offer.id,code.id,now,p.id);
    const redeem=get('SELECT redeem_date FROM settings WHERE id=1').redeem_date;
    run('INSERT INTO messages(mobile,type,payload,status,next_at,created_at) VALUES (?,?,?,\'pending\',?,?)',
      p.mobile,'coupon',JSON.stringify([p.name,offer.name,code.code,redeem]),now,now);
    return {result:result({...p,code_id:code.id}),offerId:offer.id};
  });
  if(out.error) return fail(res,409,out.error);
  res.json(out);
});
let sending=false;
async function processMessages() {
  if(sending) return;
  sending=true;
  try {
    for(const m of all("SELECT * FROM messages WHERE status='pending' AND next_at<=? ORDER BY id LIMIT 10",Date.now())) {
      try {
        const mid=await sendMessage(m.mobile,'coupon',JSON.parse(m.payload));
        run("UPDATE messages SET status='accepted',provider_id=?,payload=NULL,tries=tries+1,error=NULL WHERE id=?",mid,m.id);
      } catch(e) {
        const tries=m.tries+1;
        run('UPDATE messages SET tries=?,status=?,error=?,next_at=? WHERE id=?',tries,tries>=3?'failed':'pending',e.message,Date.now()+30000*tries,m.id);
      }
    }
  } finally { sending=false; }
}
setInterval(()=>processMessages().catch(console.error),5000).unref();
const adminLimit=rateLimit({windowMs:900000,limit:15,standardHeaders:'draft-7',legacyHeaders:false});
function passwordMatches(password,stored) {
  if(typeof password!=='string' || !stored) return false;
  const [salt,hash]=stored.split(':');
  if(!salt || !hash || !/^[a-f0-9]{128}$/.test(hash)) return false;
  return equal(crypto.scryptSync(password,salt,64).toString('hex'),hash);
}
app.post('/api/admin/login',adminLimit,(req,res)=>{
  if(!passwordMatches(req.body?.password,process.env.ADMIN_PASSWORD_HASH)) return fail(res,401,'Invalid credentials.');
  const t=token();
  run('INSERT INTO admin_sessions VALUES (?,?)',digest(t),Date.now()+3600000);
  res.cookie('admin',t,{...cookieOpts,maxAge:3600000}).json({ok:true});
});
function admin(req,res,next) {
  if(!req.cookies.admin || !get('SELECT 1 FROM admin_sessions WHERE token=? AND expires>?',digest(req.cookies.admin),Date.now()))
    return fail(res,401,'Please sign in.');
  next();
}
app.post('/api/admin/logout',admin,(req,res)=>{
  run('DELETE FROM admin_sessions WHERE token=?',digest(req.cookies.admin));
  res.clearCookie('admin',cookieOpts).json({ok:true});
});
app.get('/api/admin/dashboard',admin,(req,res)=>{
  const stats={
    verified:get('SELECT count(*) n FROM participants').n,
    spins:get('SELECT count(*) n FROM participants WHERE code_id IS NOT NULL').n,
    otps:get("SELECT count(*) n FROM messages WHERE type='otp' AND status='accepted'").n,
    sources:all('SELECT source,count(*) n FROM participants GROUP BY source'),
    offers:all('SELECT o.*,count(c.id) total,count(c.participant_id) issued,count(c.id)-count(c.participant_id) remaining FROM offers o LEFT JOIN codes c ON c.offer_id=o.id GROUP BY o.id ORDER BY o.id'),
    settings:get('SELECT * FROM settings WHERE id=1')
  };
  res.json(stats);
});
app.post('/api/admin/settings',admin,(req,res)=>{
  const {start_date,end_date,redeem_date,ended}=req.body || {};
  const validDate=s=>typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
  if(![start_date,end_date,redeem_date].every(validDate) || Date.parse(end_date)-Date.parse(start_date)!==86400000 || redeem_date<end_date)
    return fail(res,400,'Enter two consecutive campaign dates and a redeem date on or after the end date.');
  run('INSERT OR REPLACE INTO settings VALUES (1,?,?,?,?)',start_date,end_date,redeem_date,ended?1:0);
  res.json({ok:true});
});
app.post('/api/admin/offers',admin,(req,res)=>{
  const {id,name,description,label,colour,weight,active}=req.body || {};
  if(![name,description,label].every(v=>typeof v==='string' && v.trim().length>0 && v.length<=200)
    || !/^#[a-f0-9]{6}$/i.test(colour || '') || !Number.isFinite(weight) || weight<=0 || weight>1000)
    return fail(res,400,'Enter valid offer details and a positive weight.');
  try {
    if(id) {
      if(!get('SELECT id FROM offers WHERE id=?',id)) return fail(res,404,'Offer not found.');
      run('UPDATE offers SET name=?,description=?,label=?,colour=?,weight=?,active=? WHERE id=?',name.trim(),description.trim(),label.trim(),colour,weight,active?1:0,id);
    } else {
      if(get('SELECT count(*) n FROM offers').n>=5) return fail(res,400,'The campaign supports five offers.');
      run('INSERT INTO offers(name,description,label,colour,weight,active) VALUES (?,?,?,?,?,?)',name.trim(),description.trim(),label.trim(),colour,weight,active?1:0);
    }
    res.json({ok:true});
  } catch(e) { fail(res,400,'Offer name must be unique.'); }
});
function parseCSV(s) {
  const rows=[]; let row=[],field='',quoted=false;
  for(let i=0;i<s.length;i++) {
    const ch=s[i];
    if(ch==='"') {
      if(quoted && s[i+1]==='"') {field+='"';i++;} else quoted=!quoted;
    } else if(ch===',' && !quoted) {row.push(field.trim());field='';}
    else if((ch==='\n'||ch==='\r') && !quoted) {
      if(ch==='\r' && s[i+1]==='\n') i++;
      row.push(field.trim()); if(row.some(Boolean)) rows.push(row); row=[];field='';
    } else field+=ch;
  }
  if(quoted) throw new Error('Unclosed CSV quote.');
  row.push(field.trim()); if(row.some(Boolean)) rows.push(row);
  return rows;
}
app.post('/api/admin/import',admin,(req,res)=>{
  if(typeof req.body?.csv!=='string') return fail(res,400,'Provide a CSV file.');
  let rows;
  try { rows=parseCSV(req.body.csv.replace(/^\uFEFF/,'')); } catch(e) { return fail(res,400,e.message); }
  if(rows[0]?.[0]?.toLowerCase()!=='code' || rows[0]?.[1]?.toLowerCase()!=='offer name')
    return fail(res,400,'CSV headers must be code,offer name.');
  rows=rows.slice(1);
  const offers=all('SELECT id,name FROM offers'), seen=new Set(), duplicates=[],existing=[],unknown=[], invalid=[], counts={};
  for(const [code,name,...extra] of rows) {
    if(!code || !name || extra.length || code.length>100) { invalid.push(code || '(empty)'); continue; }
    if(seen.has(code)) duplicates.push(code); seen.add(code);
    if(get('SELECT id FROM codes WHERE code=?',code)) existing.push(code);
    if(!offers.some(o=>o.name===name)) unknown.push(name);
    counts[name]=(counts[name] || 0)+1;
  }
  const summary={total:rows.length,counts,duplicates,existing,unknown,invalid};
  if(!req.body.commit) return res.json({summary});
  if(!rows.length || [duplicates,existing,unknown,invalid].some(a=>a.length)) return fail(res,400,'Resolve import errors before importing.');
  try {
    transaction(()=>{for(const [code,name] of rows) run('INSERT INTO codes(code,offer_id) VALUES (?,?)',code,offers.find(o=>o.name===name).id);});
    res.json({summary,ok:true});
  } catch(e) { fail(res,409,'Import failed. Check for duplicate codes.'); }
});
app.get('/api/admin/participants',admin,(req,res)=>{
  const q=String(req.query.mobile || '').replace(/\D/g,'').slice(0,10);
  const rows=all(`SELECT p.name,p.mobile,p.email,p.source,p.verified_at,o.name offer,c.code,p.spun_at,
    (SELECT status FROM messages m WHERE m.mobile=p.mobile AND m.type='coupon' ORDER BY id DESC LIMIT 1) message_status
    FROM participants p LEFT JOIN offers o ON o.id=p.offer_id LEFT JOIN codes c ON c.id=p.code_id
    WHERE p.mobile LIKE ? ORDER BY p.id DESC`,'%'+q+'%');
  if(req.query.export==='csv') {
    const keys=['name','mobile','email','source','verified_at','offer','code','spun_at','message_status'];
    const escape=v=>'"'+String(v ?? '').replace(/^[=+@\-\t\r]/,"'$&").replace(/"/g,'""')+'"';
    res.type('text/csv').attachment('sbarro-participants.csv').send([keys.join(','),...rows.map(r=>keys.map(k=>escape(r[k])).join(','))].join('\r\n'));
  } else res.json(rows);
});
app.get('/wheel',(req,res,next)=>{
  const s=req.cookies.sbarro && get('SELECT 1 FROM sessions WHERE token=? AND expires>?',digest(req.cookies.sbarro),Date.now());
  if(!s) return res.redirect('/');
  next();
},(req,res)=>res.sendFile(path.join(__dirname,'pages','wheel.html')));
app.get('/admin',(req,res)=>res.sendFile(path.join(__dirname,'public','admin.html')));
app.use(express.static(path.join(__dirname,'public'),{index:'index.html'}));
app.use((err,req,res,next)=>{
  console.error(err.message);
  res.status(err.status || 500).json({error:'Something went wrong. Please try again.'});
});
const port=Number(process.env.PORT || 3000);
if(require.main===module) app.listen(port,()=>console.log('Sbarro campaign listening on http://localhost:'+port));
module.exports={app,db};
