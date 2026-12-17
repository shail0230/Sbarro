require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { rateLimit } = require('express-rate-limit');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { zipSync, strToU8 } = require('fflate');
const { previewCodeArchive, REQUIRED_TOTAL } = require('./lib/code-import');
const testMode = process.env.NODE_ENV === 'test';
let clockOverride = null;
let mockFailures = 0;
const mockMessages = [];
const nowMs = () => clockOverride ?? Date.now();
function createOtpCode() {
  const configured = testMode ? process.env.TEST_OTP_CODE : dev ? process.env.DEV_PREVIEW_OTP_CODE : '';
  return /^\d{6}$/.test(configured || '') ? configured : String(crypto.randomInt(100000,1000000));
}

const dev = process.env.DEV_MODE === 'true';
const production = process.env.NODE_ENV === 'production';
if (production && dev) throw new Error('DEV_MODE must be disabled in production');
if (!dev && !process.env.OTP_PEPPER) throw new Error('Set OTP_PEPPER');
const pepper = process.env.OTP_PEPPER || 'local-development-only';
const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'campaign.sqlite');
fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
const db = new DatabaseSync(dbPath);
const tableExists = name => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
if (tableExists('otp') && !tableExists('otp_requests')) db.exec('ALTER TABLE otp RENAME TO otp_requests');
if (tableExists('messages') && !tableExists('message_log')) db.exec('ALTER TABLE messages RENAME TO message_log');
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), start_date TEXT, end_date TEXT, redeem_date TEXT, ended INTEGER DEFAULT 0, odds_mode TEXT NOT NULL DEFAULT 'proportional');
CREATE TABLE IF NOT EXISTS offers (id INTEGER PRIMARY KEY, name TEXT UNIQUE, description TEXT, label TEXT, colour TEXT, weight REAL DEFAULT 1, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS participants (id INTEGER PRIMARY KEY, mobile TEXT UNIQUE NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL, source TEXT, verified_at INTEGER, offer_id INTEGER, code_id INTEGER UNIQUE, spun_at INTEGER);
CREATE TABLE IF NOT EXISTS codes (id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, offer_id INTEGER REFERENCES offers(id), participant_id INTEGER UNIQUE, issued_at INTEGER, status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','issued')));
CREATE TABLE IF NOT EXISTS otp_requests (id TEXT PRIMARY KEY, mobile TEXT, name TEXT, email TEXT, source TEXT, hash TEXT, expires INTEGER, attempts INTEGER DEFAULT 0, resends INTEGER DEFAULT 0, sent_at INTEGER);
CREATE TABLE IF NOT EXISTS limits (mobile TEXT PRIMARY KEY, window_start INTEGER, sends INTEGER DEFAULT 0, failures INTEGER DEFAULT 0, blocked_until INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, participant_id INTEGER REFERENCES participants(id), expires INTEGER);
CREATE TABLE IF NOT EXISTS admin_sessions (token TEXT PRIMARY KEY, expires INTEGER);
CREATE TABLE IF NOT EXISTS admin_code_reveals (id INTEGER PRIMARY KEY,code_id INTEGER NOT NULL,admin_session TEXT NOT NULL,revealed_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS message_log (id INTEGER PRIMARY KEY, mobile TEXT, type TEXT, payload TEXT, provider_id TEXT, status TEXT, error TEXT, tries INTEGER DEFAULT 0, next_at INTEGER, created_at INTEGER);`);
const columns = table => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c=>c.name));
if(!columns('settings').has('odds_mode')) db.exec("ALTER TABLE settings ADD COLUMN odds_mode TEXT NOT NULL DEFAULT 'proportional'");
if(!columns('codes').has('status')) db.exec("ALTER TABLE codes ADD COLUMN status TEXT NOT NULL DEFAULT 'available'");
db.exec("UPDATE codes SET status=CASE WHEN participant_id IS NULL THEN 'available' ELSE 'issued' END WHERE status IS NULL OR status NOT IN ('available','issued') OR (participant_id IS NOT NULL AND status='available') OR (participant_id IS NULL AND status='issued'); CREATE INDEX IF NOT EXISTS codes_available_idx ON codes(offer_id,id) WHERE status='available'; CREATE INDEX IF NOT EXISTS codes_offer_status_idx ON codes(offer_id,status,id); CREATE INDEX IF NOT EXISTS codes_code_nocase_idx ON codes(code COLLATE NOCASE); CREATE INDEX IF NOT EXISTS codes_issued_at_idx ON codes(issued_at DESC) WHERE status='issued'; CREATE INDEX IF NOT EXISTS message_log_mobile_type_idx ON message_log(mobile,type,id DESC);");
const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
function istDay() { return new Date(nowMs() + 330 * 60000).toISOString().slice(0, 10); }
if (dev && !get('SELECT * FROM settings')) {
  const today = istDay();
  const tomorrow = new Date(nowMs() + 330 * 60000 + 86400000).toISOString().slice(0, 10);
  const redeem = '2027-01-03';
  run("INSERT INTO settings(id,start_date,end_date,redeem_date,ended,odds_mode) VALUES (1,?,?,?,0,'proportional')", today, tomorrow, redeem);
  const demo = [
    ['Flat 10% OFF on your Next order','Flat 10% OFF on your next order.','10% OFF','#cd1a2d',5000],
    ['Flat 25% OFF on your Next order','Flat 25% OFF on your next order.','25% OFF','#0b4b2e',3000],
    ['Free Garlic Bread','Free garlic bread. Can be redeemed immediately or on your next order.','Garlic Bread','#ffffff',1000],
    ['Flat 50% OFF on your Next order','Flat 50% OFF on your next order.','50% OFF','#cd1a2d',600],
    ['Free 12" NY Style Any Pizza','Free any 12-inch NY Style pizza. Not applicable on Signature Stuffed Pizza.','Free NY Pizza','#0b4b2e',100],
    ['Get A Free Any Panino, Primo Melt or NY Style Any Slice','Panino Primo Melt valid at Mall and Highstreet locations. NY Style Any Slice valid at Mall locations only.','Free Melt / Slice','#ffffff',300]
  ];
  for (const [name, description, label, colour, total] of demo) {
    const id = Number(run('INSERT INTO offers(name,description,label,colour) VALUES (?,?,?,?)', name, description, label, colour).lastInsertRowid);
    for (let i=1;i<=total;i++) run('INSERT INTO codes(code,offer_id) VALUES (?,?)', 'DEMO'+id+'-'+String(i).padStart(5,'0'), id);
  }
}
// Keep existing campaign history while bringing legacy offer names onto the current labels.
for(const [oldName,newName] of [
  ['Flat 50% OFF your Next order','Flat 50% OFF on your Next order'],
  ['Get A Free Any Panino Primo Melt or NY Style Any Slice','Get A Free Any Panino, Primo Melt or NY Style Any Slice']
]) if(get('SELECT id FROM offers WHERE name=?',oldName) && !get('SELECT id FROM offers WHERE name=?',newName)) run('UPDATE offers SET name=? WHERE name=?',newName,oldName);
const canonicalOfferNames=new Set([
  'Flat 10% OFF on your Next order',
  'Flat 25% OFF on your Next order',
  'Free Garlic Bread',
  'Flat 50% OFF on your Next order',
  'Free 12" NY Style Any Pizza',
  'Get A Free Any Panino, Primo Melt or NY Style Any Slice'
]);
const token = () => crypto.randomBytes(32).toString('hex');
const digest = s => crypto.createHash('sha256').update(s).digest('hex');
const otpHash = (id, code) => crypto.createHmac('sha256', pepper).update(id+':'+code).digest('hex');
const equal = (a,b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
const cookieOpts = { httpOnly:true, secure:production, sameSite:'lax', path:'/' };
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
app.use(helmet({ strictTransportSecurity:production?undefined:false, contentSecurityPolicy: { directives: { defaultSrc:["'self'"], scriptSrc:["'self'"], styleSrc:["'self'","'unsafe-inline'"], imgSrc:["'self'","data:"], connectSrc:["'self'"], upgradeInsecureRequests:production?[]:null } } }));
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
const adminLimiter=rateLimit({windowMs:15*60000,limit:120,standardHeaders:'draft-7',legacyHeaders:false,message:{error:'Too many admin requests. Please try again later.'}});
app.use('/api/admin',adminLimiter);
const fail = (res, status, error) => res.status(status).json({error});
function campaign(inventory=null) {
  const s = get('SELECT * FROM settings WHERE id=1');
  if (!s) return {status:'upcoming', settings:null};
  const remaining = inventory?inventory.reduce((sum,offer)=>sum+offer.remaining,0):get("SELECT count(*) n FROM codes c JOIN offers o ON o.id=c.offer_id WHERE c.status='available' AND o.active=1").n;
  const status = s.ended || istDay()>s.end_date || !remaining ? 'ended' : istDay()<s.start_date ? 'upcoming' : 'active';
  return {status, settings:s};
}
function active(req,res,next) {
  const c=campaign();
  if(c.status !== 'active') return fail(res,409,c.status==='upcoming' ? 'This offer starts on '+(c.settings?.start_date || 'the campaign start date')+'.' : 'This offer has ended. Thank you for your interest.');
  next();
}
function availableOffers() {
  return all("SELECT o.id,o.name,o.description,o.label,o.colour,o.weight,count(c.id) remaining FROM offers o JOIN codes c ON c.offer_id=o.id AND c.status='available' WHERE o.active=1 GROUP BY o.id ORDER BY o.id");
}
function session(req,res,next) {
  const s = req.cookies.sbarro && get('SELECT p.* FROM sessions s JOIN participants p ON p.id=s.participant_id WHERE s.token=? AND s.expires>?',digest(req.cookies.sbarro),nowMs());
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
  if(testMode) {
    mockMessages.push({mobile,type,values:[...values],at:nowMs()});
    if(mockFailures>0) { mockFailures--; throw new Error('Mock provider failure'); }
    return 'mock-'+token().slice(0,12);
  }
  if(dev) { return 'dev-'+token().slice(0,12); }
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
  run('INSERT INTO message_log(mobile,type,payload,status,error,provider_id,created_at) VALUES (?,?,?,?,?,?,?)',mobile,type,payload,status,error||null,providerId||null,nowMs());
}
app.post('/api/otp/start',active,async (req,res)=>{
  const lead=validLead(req.body || {}); if(lead.error) return fail(res,400,lead.error);
  const existing=get('SELECT * FROM participants WHERE mobile=?',lead.mobile);
  const sessionToken=req.cookies.sbarro;
  if(existing?.code_id && sessionToken && get('SELECT 1 FROM sessions WHERE token=? AND participant_id=? AND expires>?',digest(sessionToken),existing.id,nowMs()))
    return res.json({used:true});
  // The campaign brief requests immediate recovery for a previously issued number.
  if(existing?.code_id) return res.json({used:true,result:result(existing)});
  const now=nowMs();
  const id=token(), code=createOtpCode();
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
    const prev=get('SELECT sent_at FROM otp_requests WHERE mobile=? ORDER BY sent_at DESC LIMIT 1',lead.mobile);
    if(prev && now-prev.sent_at<30000) return 'Please wait 30 seconds before requesting another OTP.';
    run('DELETE FROM otp_requests WHERE mobile=?',lead.mobile);
    run('UPDATE limits SET sends=sends+1 WHERE mobile=?',lead.mobile);
    run('INSERT INTO otp_requests(id,mobile,name,email,source,hash,expires,resends,sent_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id,lead.mobile,lead.name,lead.email,lead.source,otpHash(id,code),now+300000,Math.max(0,l.sends),now);
    return null;
  });
  if(check) return fail(res,429,check);
  try {
    await sendMessage(lead.mobile,'otp',[code]).then(id=>logMessage(lead.mobile,'otp',null,'accepted',null,id));
    res.cookie('challenge',id,{...cookieOpts,maxAge:300000}).json({cooldown:30});
  } catch(e) {
    run('DELETE FROM otp_requests WHERE id=?',id);
    run('UPDATE limits SET sends=MAX(0,sends-1) WHERE mobile=?',lead.mobile);
    logMessage(lead.mobile,'otp',null,'failed',e.message);
    fail(res,502,'We could not send the OTP. Please try again.');
  }
});
app.post('/api/otp/resend',active,async(req,res)=>{
  const old=get('SELECT * FROM otp_requests WHERE id=?',req.cookies.challenge || '');
  if(!old) return fail(res,400,'Please enter your details again.');
  const now=nowMs();
  if(now-old.sent_at<30000) return fail(res,429,'Please wait before requesting another OTP.');
  if(old.resends>=3) return fail(res,429,'Resend limit reached. Please try again later.');
  const l=get('SELECT * FROM limits WHERE mobile=?',old.mobile);
  if(!l || l.blocked_until>now || l.sends>=4) return fail(res,429,'Too many attempts. Please try again after some time.');
  const code=createOtpCode();
  // Reserve the resend before awaiting the provider.
  transaction(()=>{
    run('UPDATE otp_requests SET hash=?,expires=?,sent_at=?,resends=resends+1 WHERE id=?',otpHash(old.id,code),now+300000,now,old.id);
    run('UPDATE limits SET sends=sends+1 WHERE mobile=?',old.mobile);
  });
  try { const mid=await sendMessage(old.mobile,'otp',[code]); logMessage(old.mobile,'otp',null,'accepted',null,mid); res.cookie('challenge',old.id,{...cookieOpts,maxAge:300000}).json({cooldown:30}); }
  catch(e) { logMessage(old.mobile,'otp',null,'failed',e.message); fail(res,502,'We could not send the OTP. Please try again.'); }
});
app.post('/api/otp/verify',active,(req,res)=>{
  const id=req.cookies.challenge || '', code=typeof req.body?.code==='string'?req.body.code:'';
  if(!/^\d{6}$/.test(code)) return fail(res,400,'Please enter the 6-digit OTP.');
  const outcome=transaction(()=>{
    const o=get('SELECT * FROM otp_requests WHERE id=?',id), now=nowMs();
    if(!o || o.expires<=now) return {error:'This OTP has expired. Please request a new one.'};
    const l=get('SELECT * FROM limits WHERE mobile=?',o.mobile);
    if(o.attempts>=5 || l?.blocked_until>now || (l?.failures || 0)>=5) return {error:'Too many attempts. Please try again after some time.'};
    if(!equal(o.hash,otpHash(id,code))) {
      run('UPDATE otp_requests SET attempts=attempts+1 WHERE id=?',id);
      run('UPDATE limits SET failures=failures+1, blocked_until=CASE WHEN failures+1>=5 THEN ? ELSE blocked_until END WHERE mobile=?',now+900000,o.mobile);
      return {error:'Incorrect OTP. Please try again.'};
    }
    let p=get('SELECT * FROM participants WHERE mobile=?',o.mobile);
    if(!p) { run('INSERT INTO participants(mobile,name,email,source,verified_at) VALUES (?,?,?,?,?)',o.mobile,o.name,o.email,o.source,now); p=get('SELECT * FROM participants WHERE mobile=?',o.mobile); }
    const t=token();
    run('INSERT INTO sessions VALUES (?,?,?)',digest(t),p.id,now+86400000);
    run('DELETE FROM otp_requests WHERE id=?',id);
    run('UPDATE limits SET failures=0,blocked_until=0 WHERE mobile=?',o.mobile);
    return {token:t,used:!!p.code_id};
  });
  if(outcome.error) return fail(res,400,outcome.error);
  res.clearCookie('challenge',cookieOpts).cookie('sbarro',outcome.token,{...cookieOpts,maxAge:86400000}).json({used:outcome.used});
});
app.get('/api/wheel',session,(req,res)=>{
  const r=result(req.participant);
  if(r) return res.json({result:r,offers:availableOffers().map(({weight,remaining,...offer})=>offer),redeemDate:r.redeem_date});
  const c=campaign(); if(c.status!=='active') return fail(res,409,'This offer has ended. Thank you for your interest.');
  res.json({offers:availableOffers().map(({weight,remaining,...offer})=>offer),redeemDate:c.settings.redeem_date});
});
function chooseOffer(offers,oddsMode) {
  const pool=offers.filter(o=>oddsMode==='proportional'?o.remaining>0:o.weight>0);
  if(!pool.length)return null;
  const odds=o=>oddsMode==='proportional'?o.remaining:o.weight;
  let n=crypto.randomInt(0,1000000)/1000000*pool.reduce((sum,o)=>sum+odds(o),0);
  return pool.find(o=>(n-=odds(o))<0)||pool.at(-1);
}
function issueCoupon(p,offer,code,redeem) {
  const now=nowMs();
  const changed=run("UPDATE codes SET status='issued',participant_id=?,issued_at=? WHERE id=? AND status='available' AND participant_id IS NULL",p.id,now,code.id);
  if(!changed.changes) return {error:'This offer just ran out. Please spin again for an available reward.'};
  run('UPDATE participants SET offer_id=?,code_id=?,spun_at=? WHERE id=?',offer.id,code.id,now,p.id);
  run('INSERT INTO message_log(mobile,type,payload,status,next_at,created_at) VALUES (?,?,?,\'pending\',?,?)',
    p.mobile,'coupon',JSON.stringify([p.name,offer.name,code.code,redeem]),now,now);
  return {result:{code:code.code,name:offer.name,description:offer.description,offer_id:offer.id,redeem_date:redeem},offerId:offer.id};
}
function spinInsideTransaction(participantId) {
  const p=get('SELECT * FROM participants WHERE id=?',participantId);
  if(!p) return {error:'Participant not found.'};
  if(p.code_id) return {result:result(p)};
  const offers=availableOffers();
  const state=campaign(offers);
  if(state.status!=='active') return {error:'This offer has ended. Thank you for your interest.'};
  const oddsMode=state.settings.odds_mode || 'proportional';
  const offer=chooseOffer(offers,oddsMode);
  if(!offer) return {error:'This offer has ended. Thank you for your interest.'};
  const code=get("SELECT * FROM codes WHERE offer_id=? AND status='available' ORDER BY id LIMIT 1",offer.id);
  if(!code) return {error:'This offer has ended. Please spin again for an available reward.'};
  return issueCoupon(p,offer,code,state.settings.redeem_date);
}
function allocateSpin(participantId) {
  return transaction(()=>spinInsideTransaction(participantId));
}
function simulateSpinsForTest(participantIds) {
  return transaction(()=>{
    const offers=availableOffers(),state=campaign(offers);
    if(state.status!=='active')throw new Error('Test spin pool is not active.');
    const oddsMode=state.settings.odds_mode||'proportional';
    const byOffer=new Map(offers.map(o=>[o.id,[]]));
    for(const code of all("SELECT id,code,offer_id FROM codes WHERE status='available' ORDER BY offer_id,id"))byOffer.get(code.offer_id)?.push(code);
    const people=new Map(all('SELECT id,mobile,name,code_id FROM participants').map(p=>[p.id,p]));
    const setCode=db.prepare("UPDATE codes SET status='issued',participant_id=?,issued_at=? WHERE id=? AND status='available' AND participant_id IS NULL");
    const setParticipant=db.prepare('UPDATE participants SET offer_id=?,code_id=?,spun_at=? WHERE id=?');
    const addMessage=db.prepare("INSERT INTO message_log(mobile,type,payload,status,next_at,created_at) VALUES (?,?,?,'pending',?,?)");
    const results=[];
    for(const participantId of participantIds) {
      const p=people.get(participantId);
      if(!p)throw new Error('Test participant is missing.');
      const offer=chooseOffer(offers,oddsMode);
      if(!offer)throw new Error('Test code pool exhausted early.');
      const code=byOffer.get(offer.id).shift();
      if(!code)throw new Error('Test offer pool exhausted early.');
      const now=nowMs(),updated=setCode.run(p.id,now,code.id);
      if(!updated.changes)throw new Error('Test code was no longer available.');
      setParticipant.run(offer.id,code.id,now,p.id);addMessage.run(p.mobile,'coupon',JSON.stringify([p.name,offer.name,code.code,state.settings.redeem_date]),now,now);
      p.code_id=code.id;offer.remaining--;
      results.push({result:{code:code.code,name:offer.name,description:offer.description,offer_id:offer.id,redeem_date:state.settings.redeem_date},offerId:offer.id});
    }
    return results;
  });
}
app.post('/api/spin',session,(req,res)=>{
  const out=allocateSpin(req.participant.id);
  if(out.error) return fail(res,409,out.error);
  res.json({...out,offers:availableOffers().map(({weight,remaining,...offer})=>offer)});
});
let sending=false;
async function processMessages() {
  if(sending) return;
  sending=true;
  try {
    for(const m of all("SELECT * FROM message_log WHERE status='pending' AND next_at<=? ORDER BY id LIMIT 10",nowMs())) {
      try {
        const mid=await sendMessage(m.mobile,'coupon',JSON.parse(m.payload));
        run("UPDATE message_log SET status='accepted',provider_id=?,payload=NULL,tries=tries+1,error=NULL WHERE id=?",mid,m.id);
      } catch(e) {
        const tries=m.tries+1;
        run('UPDATE message_log SET tries=?,status=?,error=?,next_at=? WHERE id=?',tries,tries>=3?'failed':'pending',e.message,nowMs()+30000*tries,m.id);
      }
    }
  } finally { sending=false; }
}
if(!testMode) setInterval(()=>processMessages().catch(console.error),5000).unref();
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
  run('INSERT INTO admin_sessions VALUES (?,?)',digest(t),nowMs()+3600000);
  res.cookie('admin',t,{...cookieOpts,maxAge:3600000}).json({ok:true});
});
function admin(req,res,next) {
  if(!req.cookies.admin || !get('SELECT 1 FROM admin_sessions WHERE token=? AND expires>?',digest(req.cookies.admin),nowMs()))
    return fail(res,401,'Please sign in.');
  next();
}
app.post('/api/admin/logout',admin,(req,res)=>{
  run('DELETE FROM admin_sessions WHERE token=?',digest(req.cookies.admin));
  res.clearCookie('admin',cookieOpts).json({ok:true});
});
function maskCode(code){const value=String(code||'');return value.length<6?'••••':value.slice(0,2)+'****'+value.slice(-2);}
function currentWindowsIdentity(){return execFileSync('whoami',[],{encoding:'utf8'}).trim();}
const couponSort={code:'c.code',offer:'o.name',status:'c.status',name:'p.name',mobile:'p.mobile',email:'p.email',issued_at:'c.issued_at',source:'p.source',message_status:'message_status'};
function couponFilters(q) {
  const where=[],args=[];
  if(q.q){const mobile=q.q.replace(/\D/g,'').slice(0,10);where.push(mobile?'(c.code LIKE ? OR p.mobile LIKE ?)':'c.code LIKE ?');args.push(q.q.slice(0,80)+'%');if(mobile)args.push(mobile+'%');}
  if(q.offer){where.push('c.offer_id=?');args.push(Number(q.offer));}
  if(q.status==='issued'||q.status==='available'){where.push('c.status=?');args.push(q.status);}
  if(q.source==='qr'||q.source==='ebill'){where.push('p.source=?');args.push(q.source);}
  if(/^\d{4}-\d{2}-\d{2}$/.test(q.from||'')){where.push("date(c.issued_at/1000,'unixepoch','+5 hours','+30 minutes')>=date(?)");args.push(q.from);}
  if(/^\d{4}-\d{2}-\d{2}$/.test(q.to||'')){where.push("date(c.issued_at/1000,'unixepoch','+5 hours','+30 minutes')<=date(?)");args.push(q.to);}
  return {sql:where.length?'WHERE '+where.join(' AND '):'',args};
}
function couponRows(q={}) {
  const f=couponFilters(q),order=couponSort[q.sort]||'c.id',direction=q.dir==='asc'?'ASC':'DESC';
  const rowsSql=`SELECT c.id,c.code,c.status,o.name offer,p.name,p.mobile,p.email,p.source,p.verified_at,c.issued_at,p.spun_at,
    (SELECT m.status FROM message_log m WHERE m.mobile=p.mobile AND m.type='coupon' ORDER BY m.id DESC LIMIT 1) message_status
    FROM codes c JOIN offers o ON o.id=c.offer_id LEFT JOIN participants p ON p.id=c.participant_id ${f.sql}`;
  const page=Math.max(1,Number.parseInt(q.page,10)||1),limit=Math.min(200,Math.max(1,Number.parseInt(q.limit,10)||50));
  return {rows:all(`${rowsSql} ORDER BY ${order} ${direction},c.id DESC${q.allRows?'':` LIMIT ${limit} OFFSET ${(page-1)*limit}`}`,...f.args),filter:f,page,limit};
}
app.get('/api/admin/coupons',admin,(req,res)=>{
  const {rows,filter,page,limit}=couponRows(req.query),total=Number(get(`SELECT count(*) n FROM codes c JOIN offers o ON o.id=c.offer_id LEFT JOIN participants p ON p.id=c.participant_id ${filter.sql}`,...filter.args).n);
  res.json({total,page,limit,pages:Math.ceil(total/limit),rows:rows.map(r=>({...r,code:maskCode(r.code),status:r.status==='issued'?'Issued':'Available',source:r.source==='ebill'?'E-bill':r.source==='qr'?'QR':r.source}))});
});
app.get('/api/admin/coupons/:id',admin,(req,res)=>{
  const row=get(`SELECT c.id,c.code,c.status,o.name offer,o.description,p.id participant_id,p.name,p.mobile,p.email,p.source,p.verified_at,c.issued_at,p.spun_at,
    (SELECT m.status FROM message_log m WHERE m.mobile=p.mobile AND m.type='coupon' ORDER BY m.id DESC LIMIT 1) message_status
    FROM codes c JOIN offers o ON o.id=c.offer_id LEFT JOIN participants p ON p.id=c.participant_id WHERE c.id=?`,Number(req.params.id));
  if(!row)return fail(res,404,'Coupon not found.');
  const messages=row.mobile?all("SELECT type,provider_id,status,error,tries,created_at FROM message_log WHERE mobile=? ORDER BY id DESC LIMIT 50",row.mobile):[];
  res.json({...row,code:maskCode(row.code),status:row.status==='issued'?'Issued':'Available',messages});
});
app.get('/api/admin/coupon-timeline',admin,(req,res)=>{
  res.json({hours:all("SELECT strftime('%Y-%m-%d %H:00',issued_at/1000,'unixepoch','+5 hours','+30 minutes') bucket,count(*) count FROM codes WHERE status='issued' AND issued_at>=? GROUP BY bucket ORDER BY bucket",nowMs()-48*60*60*1000),days:all("SELECT strftime('%Y-%m-%d',issued_at/1000,'unixepoch','+5 hours','+30 minutes') bucket,count(*) count FROM codes WHERE status='issued' GROUP BY bucket ORDER BY bucket DESC LIMIT 30").reverse()});
});
app.post('/api/admin/coupons/:id/reveal',admin,(req,res)=>{
  const row=get('SELECT id,code FROM codes WHERE id=?',Number(req.params.id));if(!row)return fail(res,404,'Coupon not found.');
  run('INSERT INTO admin_code_reveals(code_id,admin_session,revealed_at) VALUES (?,?,?)',row.id,digest(req.cookies.admin),nowMs());
  res.json({code:row.code});
});
app.get('/api/admin/export',admin,(req,res)=>{
  const mode=['all','used','remaining','summary'].includes(req.query.mode)?req.query.mode:'all';
  const q={...req.query,status:mode==='used'?'issued':mode==='remaining'?'available':req.query.status};
  if(mode==='summary'){
    const {filter}=couponRows(q),rows=all(`SELECT o.name,count(c.id) total,sum(c.status='issued') issued,sum(c.status='available') remaining FROM codes c JOIN offers o ON o.id=c.offer_id LEFT JOIN participants p ON p.id=c.participant_id ${filter.sql} GROUP BY o.id ORDER BY o.id`,...filter.args);
    const safeSummary=value=>typeof value==='string'?value.replace(/^[=+@\-]/,"'$&"):value;
    const data=[['Offer','Total codes','Issued','Available','Used %','Remaining %'],...rows.map(r=>[safeSummary(r.name),r.total||0,r.issued||0,r.remaining||0,r.total?Number((r.issued*100/r.total).toFixed(2)):0,r.total?Number((r.remaining*100/r.total).toFixed(2)):0])];
    return res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment('sbarro-offer-summary.xlsx').send(buildXlsx(data));
  }
  const {rows}=couponRows({...q,allRows:true}),columns=[['code','Code'],['offer','Offer'],['status','Status'],['name','Issued to name'],['mobile','Mobile'],['email','Email'],['issued_at','Issued date/time'],['source','Source'],['message_status','Coupon WhatsApp status']];
  const safe=value=>String(value??'').replace(/^[=+@\-]/,"'$&");
  const bytes=buildXlsx([columns.map(([,label])=>label),...rows.map(r=>columns.map(([key])=>safe(key==='status'?(r[key]==='issued'?'Issued':'Available'):key==='source'?(r[key]==='ebill'?'E-bill':r[key]==='qr'?'QR':r[key]):r[key])))]);
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment(`sbarro-coupons-${mode}.xlsx`).send(bytes);
});
app.post('/api/admin/coupons/:id/resend',admin,async(req,res)=>{
  const p=get('SELECT p.*,o.name offer,c.code,s.redeem_date FROM codes c JOIN participants p ON p.id=c.participant_id JOIN offers o ON o.id=c.offer_id CROSS JOIN settings s WHERE c.id=? AND c.status=\'issued\'',Number(req.params.id));
  if(!p)return fail(res,404,'Issued coupon not found.');
  try{const providerId=await sendMessage(p.mobile,'coupon',[p.name,p.offer,p.code,p.redeem_date]);logMessage(p.mobile,'coupon',JSON.stringify([p.name,p.offer,p.code,p.redeem_date]),'accepted',null,providerId);res.json({ok:true});}
  catch{logMessage(p.mobile,'coupon',JSON.stringify([p.name,p.offer,p.code,p.redeem_date]),'failed','Provider delivery failed');fail(res,502,'Coupon resend failed. Check the message log and try again.');}
});
app.get('/api/admin/dashboard',admin,(req,res)=>{
  const mode=get('SELECT odds_mode FROM settings WHERE id=1')?.odds_mode||'proportional';
  const offers=all("SELECT o.id,o.name,o.weight,o.active,count(c.id) total,sum(c.status='issued') issued,sum(c.status='available') remaining FROM offers o LEFT JOIN codes c ON c.offer_id=o.id GROUP BY o.id ORDER BY o.id");
  const remainingTotal=offers.reduce((n,o)=>n+Number(o.remaining||0),0),totalCodes=offers.reduce((n,o)=>n+Number(o.total||0),0),issuedTotal=offers.reduce((n,o)=>n+Number(o.issued||0),0);
  const manualTotal=offers.reduce((n,o)=>n+(o.active&&Number(o.remaining)>0?Number(o.weight||0):0),0);
  for(const o of offers){o.total=Number(o.total||0);o.issued=Number(o.issued||0);o.remaining=Number(o.remaining||0);o.usedPercent=o.total?o.issued/o.total*100:0;o.remainingPercent=o.total?o.remaining/o.total*100:0;o.winProbability=mode==='proportional'?(remainingTotal?o.remaining/remainingTotal*100:0):(o.active&&o.remaining>0&&manualTotal?Number(o.weight||0)/manualTotal*100:0);}
  const reconciliation=get(`SELECT count(*) total,sum(status='issued') issued,sum(status='available') available,
    (SELECT count(*) FROM (SELECT participant_id FROM codes WHERE participant_id IS NOT NULL GROUP BY participant_id HAVING count(*)>1)) duplicateParticipants,
    (SELECT count(*) FROM (SELECT code_id FROM participants WHERE code_id IS NOT NULL GROUP BY code_id HAVING count(*)>1)) duplicateAssignments
    FROM codes`);
  reconciliation.offers=all("SELECT o.name,count(c.id) total,sum(c.status='issued') issued,sum(c.status='available') available FROM offers o LEFT JOIN codes c ON c.offer_id=o.id GROUP BY o.id ORDER BY o.id").map(o=>({...o,matched:Number(o.total||0)===Number(o.issued||0)+Number(o.available||0)}));
  const stats={
    verified:get('SELECT count(*) n FROM participants').n,
    spins:get('SELECT count(*) n FROM participants WHERE code_id IS NOT NULL').n,
    otps:get("SELECT count(*) n FROM message_log WHERE type='otp' AND status='accepted'").n,
    sources:all('SELECT source,count(*) n FROM participants GROUP BY source'),
    spinsToday:get("SELECT count(*) n FROM participants WHERE code_id IS NOT NULL AND date(spun_at/1000,'unixepoch','+5 hours','+30 minutes')=date('now','+5 hours','+30 minutes')").n,
    dropoff:get('SELECT count(*) n FROM participants WHERE verified_at IS NOT NULL AND code_id IS NULL').n,
    offers,totalCodes,issued:issuedTotal,remaining:remainingTotal,wheelOffers:offers.filter(o=>o.remaining>0&&o.active!==0).length,oddsMode:mode,
    reconciliation:{...reconciliation,countsMatch:Number(reconciliation.total)===Number(reconciliation.issued)+Number(reconciliation.available),uniqueAssignment:Number(reconciliation.duplicateParticipants)===0&&Number(reconciliation.duplicateAssignments)===0},
    couponMessageFailures:get("SELECT count(*) n FROM codes c JOIN participants p ON p.id=c.participant_id WHERE c.status='issued' AND EXISTS(SELECT 1 FROM message_log m WHERE m.mobile=p.mobile AND m.type='coupon' AND m.status='failed') AND NOT EXISTS(SELECT 1 FROM message_log m WHERE m.mobile=p.mobile AND m.type='coupon' AND m.status='accepted')").n,
    failedCoupons:all("SELECT c.id,p.name,p.mobile,o.name offer FROM codes c JOIN participants p ON p.id=c.participant_id JOIN offers o ON o.id=c.offer_id WHERE c.status='issued' AND (SELECT m.status FROM message_log m WHERE m.mobile=p.mobile AND m.type='coupon' ORDER BY m.id DESC LIMIT 1)='failed' ORDER BY c.issued_at DESC LIMIT 50").map(r=>({...r,mobile:r.mobile.slice(0,2)+'******'+r.mobile.slice(-2)})),
    recent:all("SELECT p.name,p.mobile,p.source,p.spun_at,o.name offer,c.id code_id,c.code FROM participants p JOIN codes c ON c.id=p.code_id JOIN offers o ON o.id=c.offer_id ORDER BY p.spun_at DESC LIMIT 20").map(r=>({...r,mobile:r.mobile.slice(0,2)+'******'+r.mobile.slice(-2),code:maskCode(r.code)})),
    settings:get('SELECT * FROM settings WHERE id=1')
  };
  res.json(stats);
});
app.post('/api/admin/settings',admin,(req,res)=>{
  const {start_date,end_date,redeem_date,ended,odds_mode}=req.body || {};
  const validDate=s=>typeof s==='string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
  if(![start_date,end_date,redeem_date].every(validDate) || Date.parse(end_date)-Date.parse(start_date)!==86400000 || redeem_date<end_date)
    return fail(res,400,'Enter two consecutive campaign dates and a redeem date on or after the end date.');
  if(!['proportional','manual'].includes(odds_mode)) return fail(res,400,'Choose proportional remaining codes or manual weights.');
  run("INSERT INTO settings(id,start_date,end_date,redeem_date,ended,odds_mode) VALUES(1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET start_date=excluded.start_date,end_date=excluded.end_date,redeem_date=excluded.redeem_date,ended=excluded.ended,odds_mode=excluded.odds_mode",start_date,end_date,redeem_date,ended?1:0,odds_mode);
  res.json({ok:true});
});
app.post('/api/admin/offers',admin,(req,res)=>{
  const {id,name,description,label,weight,active}=req.body || {};
  if(![name,description,label].every(v=>typeof v==='string' && v.trim().length>0 && v.length<=200)
    || !Number.isFinite(weight) || weight<=0 || weight>1000)
    return fail(res,400,'Enter valid offer details and a positive weight.');
  if(!canonicalOfferNames.has(name.trim())) return fail(res,400,'Use one of the six approved campaign offer names.');
  try {
    if(id) {
      if(!get('SELECT id FROM offers WHERE id=?',id)) return fail(res,404,'Offer not found.');
      run('UPDATE offers SET name=?,description=?,label=?,weight=?,active=? WHERE id=?',name.trim(),description.trim(),label.trim(),weight,active?1:0,id);
    } else {
      if(get('SELECT count(*) n FROM offers').n>=6) return fail(res,400,'The campaign supports six offers.');
      const palette=['#cd1a2d','#0b4b2e','#fffaf0'];
      const colour=palette[get('SELECT count(*) n FROM offers').n%palette.length];
      run('INSERT INTO offers(name,description,label,colour,weight,active) VALUES (?,?,?,?,?,?)',name.trim(),description.trim(),label.trim(),colour,weight,active?1:0);
    }
    res.json({ok:true});
  } catch(e) { fail(res,400,'Offer name must be unique.'); }
});
function xmlEncode(s) { return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;'); }
function buildXlsx(rows) {
  const colName=n=>{let s='';for(n++;n;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s;};
  const sheetRows=rows.map((row,r)=>`<row r="${r+1}">${row.map((v,c)=>`<c r="${colName(c)}${r+1}" t="inlineStr"><is><t xml:space="preserve">${xmlEncode(v)}</t></is></c>`).join('')}</row>`).join('');
  const files={
    '[Content_Types].xml':strToU8('<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
    '_rels/.rels':strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
    'xl/workbook.xml':strToU8('<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Participants" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels':strToU8('<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml':strToU8(`<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`)
  };
  return Buffer.from(zipSync(files,{level:6}));
}
const pendingCodeImports=new Map();
const codeArchiveDirectory=path.resolve(process.env.CODE_ARCHIVE_DIR || path.join(__dirname,'private','pos-code-archives'));
function restrictPrivateDirectory(directory) {
  if(process.platform!=='win32') {fs.chmodSync(directory,0o700);return;}
  const identity=currentWindowsIdentity();
  if(!identity) throw new Error('Cannot determine the Windows account for private storage.');
  execFileSync('icacls',[directory,'/inheritance:r','/grant:r',`${identity}:(OI)(CI)F`,'NT AUTHORITY\\SYSTEM:(OI)(CI)F','BUILTIN\\Administrators:(OI)(CI)F'],{stdio:'ignore'});
}
function readUpload(req,limit) {
  return new Promise((resolve,reject)=>{
    const chunks=[];let size=0,tooLarge=false;
    req.on('data',chunk=>{size+=chunk.length;if(size>limit){tooLarge=true;chunks.length=0;}else if(!tooLarge)chunks.push(chunk);});
    req.on('end',()=>tooLarge?reject(Object.assign(new Error('Upload is too large.'),{status:413})):resolve(Buffer.concat(chunks)));
    req.on('error',reject);
  });
}
function previewCurrentArchive(bytes,filename,{ignoreAvailableCodes=false}={}) {
  const offers=all('SELECT id,name FROM offers ORDER BY id');
  const existing=new Set(all(`SELECT code FROM codes ${ignoreAvailableCodes?"WHERE status='issued'":''}`).map(row=>String(row.code).toLocaleUpperCase('en-US')));
  const available=get("SELECT count(*) n FROM codes WHERE status='available'").n;
  return previewCodeArchive(bytes,filename,offers,existing,available);
}
function privateArchivePath(bytes) {
  fs.mkdirSync(codeArchiveDirectory,{recursive:true,mode:0o700});
  restrictPrivateDirectory(codeArchiveDirectory);
  const name='pos-codes-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+crypto.randomUUID()+'.zip';
  const target=path.join(codeArchiveDirectory,name);
  fs.writeFileSync(target,bytes,{flag:'wx',mode:0o600});
  if(process.platform!=='win32') fs.chmodSync(target,0o600);
  else execFileSync('icacls',[target,'/inheritance:r','/grant:r',`${currentWindowsIdentity()}:F`,'NT AUTHORITY\\SYSTEM:F','BUILTIN\\Administrators:F'],{stdio:'ignore'});
  return target;
}
function commitCodeImport(preview,archiveBytes) {
  if(!preview?.valid || preview.rows.length!==REQUIRED_TOTAL) throw new Error('Import preview is not valid.');
  const archivePath=privateArchivePath(archiveBytes);
  try {
    transaction(()=>{
      const issuedCodes=new Set(all("SELECT code FROM codes WHERE status='issued'").map(row=>String(row.code).toLocaleUpperCase('en-US')));
      run("DELETE FROM codes WHERE status='available'");
      const duplicateCheck=db.prepare('SELECT 1 FROM codes WHERE code=? COLLATE NOCASE');
      const insert=db.prepare("INSERT INTO codes(code,offer_id,status) VALUES (?,?, 'available')");
      const seen=new Set();
      for(const row of preview.rows) {
        const key=row.code.toLocaleUpperCase('en-US');
        if(seen.has(key) || issuedCodes.has(key) || duplicateCheck.get(row.code)) throw new Error('A code was duplicated after preview.');
        seen.add(key);insert.run(row.code,row.offerId);
      }
      if(preview.rows.length!==get("SELECT count(*) n FROM codes WHERE status='available'").n) throw new Error('Imported pool count did not match the preview.');
    });
    return path.basename(archivePath);
  } catch(error) { fs.rmSync(archivePath,{force:true}); throw error; }
}
function cleanPendingImports() {
  const cutoff=Date.now()-30*60*1000;
  for(const [id,item] of pendingCodeImports) if(item.created<cutoff) pendingCodeImports.delete(id);
}
app.post('/api/admin/import/preview',admin,async(req,res)=>{
  let bytes;
  try { bytes=await readUpload(req,10*1024*1024); }
  catch(e) { return fail(res,e.status||400,e.message); }
  if(!bytes.length || !/\.zip$/i.test(req.get('x-file-name')||'')) return fail(res,400,'Choose a ZIP file containing CSV or Excel code files.');
  let preview;
  try { preview=previewCurrentArchive(bytes,req.get('x-file-name')); }
  catch { return fail(res,400,'Could not read the ZIP. Check that it contains valid CSV or Excel files.'); }
  cleanPendingImports();
  const previewId=crypto.randomUUID();pendingCodeImports.set(previewId,{preview,bytes,created:Date.now()});
  res.json({previewId,valid:preview.valid,summary:preview.summary,files:preview.files});
});
app.post('/api/admin/import/commit',admin,(req,res)=>{
  const item=pendingCodeImports.get(req.body?.previewId);
  if(!item || Date.now()-item.created>30*60*1000) {pendingCodeImports.delete(req.body?.previewId);return fail(res,410,'This import preview expired. Upload the ZIP again.');}
  const latest=previewCurrentArchive(item.bytes,'confirmed-upload.zip',{ignoreAvailableCodes:true});
  if(!latest.valid) return res.status(409).json({error:'The import no longer passes validation. Review the new preview.',summary:latest.summary});
  try {
    const savedArchive=commitCodeImport(latest,item.bytes);
    pendingCodeImports.delete(req.body.previewId);
    res.json({ok:true,total:latest.summary.totalRows,archiveStored:true,summary:latest.summary});
  } catch(e) { fail(res,409,e.message==='Available code pool changed after preview.'?e.message:'Import failed validation. Upload a fresh ZIP and preview again.'); }
});
app.get('/api/admin/participants',admin,(req,res)=>{
  const q=String(req.query.mobile || '').replace(/\D/g,'').slice(0,10);
  const rows=all(`SELECT p.name,p.mobile,p.email,p.source,p.verified_at,o.name offer,c.code,p.spun_at,
    (SELECT status FROM message_log m WHERE m.mobile=p.mobile AND m.type='coupon' ORDER BY id DESC LIMIT 1) message_status
    FROM participants p LEFT JOIN offers o ON o.id=p.offer_id LEFT JOIN codes c ON c.id=p.code_id
    WHERE p.mobile LIKE ? ORDER BY p.id DESC`,'%'+q+'%');
  const columns=[['name','Name'],['mobile','Mobile'],['email','Email'],['source','Source'],['verified_at','Verified time'],['offer','Offer'],['code','Code'],['spun_at','Issued time'],['message_status','Coupon message status']];
  if(req.query.export==='xlsx') {
    const bytes=buildXlsx([columns.map(([,label])=>label),...rows.map(r=>columns.map(([key])=>String(r[key] ?? '')))]);
    res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').attachment('sbarro-participants.xlsx').send(bytes);
  } else if(req.query.export==='csv') {
    const escape=v=>'"'+String(v ?? '').replace(/^[=+@\-\t\r]/,"'$&").replace(/"/g,'""')+'"';
    res.type('text/csv').attachment('sbarro-participants.csv').send([columns.map(([,label])=>label).join(','),...rows.map(r=>columns.map(([key])=>escape(r[key])).join(','))].join('\r\n'));
  } else res.json(rows);
});
app.get('/wheel',(req,res,next)=>{
  const s=req.cookies.sbarro && get('SELECT 1 FROM sessions WHERE token=? AND expires>?',digest(req.cookies.sbarro),nowMs());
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
function backupDatabaseSnapshot() {
  const folder=path.resolve(process.env.BACKUP_DIR||path.join(__dirname,'data','backups'));
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  restrictPrivateDirectory(folder);
  const name='campaign-'+new Date().toISOString().replace(/[:.]/g,'-')+'.sqlite';
  const target=path.join(folder,name);
  fs.writeFileSync(target,db.serialize(),{flag:'wx',mode:0o600});
  if(process.platform!=='win32') fs.chmodSync(target,0o600);
  else execFileSync('icacls',[target,'/inheritance:r','/grant:r',`${currentWindowsIdentity()}:F`,'NT AUTHORITY\\SYSTEM:F','BUILTIN\\Administrators:F'],{stdio:'ignore'});
}
function ensureRecentDatabaseBackup() {
  const folder=path.resolve(process.env.BACKUP_DIR||path.join(__dirname,'data','backups'));
  let latest=0;
  try { for(const name of fs.readdirSync(folder)) if(/^campaign-.*\.sqlite$/.test(name)) latest=Math.max(latest,fs.statSync(path.join(folder,name)).mtimeMs); }
  catch { latest=0; }
  if(Date.now()-latest>26*60*60*1000) backupDatabaseSnapshot();
}
function scheduleDailyBackup() {
  const istNow=Date.now()+330*60000, date=new Date(istNow);
  const nextIstMidnight=Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()+1)-330*60000;
  const timer=setTimeout(()=>{
    try { backupDatabaseSnapshot(); }
    catch { console.error('Daily database backup failed.'); }
    scheduleDailyBackup();
  },Math.max(1000,nextIstMidnight-Date.now()));
  timer.unref();
}
if(require.main===module) {
  app.listen(port,()=>console.log('Sbarro campaign listening on http://localhost:'+port));
  if(process.env.NODE_ENV!=='test') {
    try { ensureRecentDatabaseBackup(); } catch { console.error('Initial database backup failed.'); }
    scheduleDailyBackup();
  }
}
const testHooks=testMode?{
  setNow(value){clockOverride=value;},
  failNextMessages(count=1){mockFailures=count;},
  messages:mockMessages,
  spinForParticipant:allocateSpin,
  simulateSpinsForTest,
  previewCodeArchive(bytes,filename){return previewCurrentArchive(bytes,filename);},
  async processMessages(){await processMessages();}
}:undefined;
module.exports={app,db,previewCodeArchive:previewCurrentArchive,commitCodeImport,...(testHooks?{testHooks}:{})};
