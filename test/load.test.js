const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
process.env.DEV_MODE='true';process.env.NODE_ENV='test';process.env.DB_PATH=':memory:';
const {app,db,testHooks}=require('../server');
const server=app.listen(0);const listening=new Promise(resolve=>server.once('listening',resolve));let base;
server.on('listening',()=>{base='http://127.0.0.1:'+server.address().port;});
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
after(()=>{server.close();db.close();});

test('1,000 concurrent spins preserve one code per mobile and weighted allocation',async()=>{
  await listening;
  assert.equal(server.listening,true,base);
  const today=db.prepare('SELECT start_date FROM settings').get().start_date;
  testHooks.setNow(Date.parse(today+'T12:00:00+05:30'));
  db.prepare("UPDATE settings SET odds_mode='manual' WHERE id=1").run();
  const offers=db.prepare('SELECT id FROM offers ORDER BY id').all();
  offers.forEach((o,i)=>db.prepare('UPDATE offers SET weight=? WHERE id=?').run(i+1,o.id));
  const addCode=db.prepare('INSERT INTO codes(code,offer_id) VALUES(?,?)');
  offers.forEach((o,i)=>{for(let n=0;n<1200;n++)addCode.run(`WEIGHT-${i}-${n}`,o.id);});
  const tokens=[];
  const addParticipant=db.prepare('INSERT INTO participants(mobile,name,email,source,verified_at) VALUES(?,?,?,?,?)');
  const addSession=db.prepare('INSERT INTO sessions(token,participant_id,expires) VALUES(?,?,?)');
  for(let i=0;i<1000;i++){
    const mobile=String(6000000000+i).slice(-10),raw=crypto.randomBytes(32).toString('hex');
    const p=addParticipant.run(mobile,'Load User','load@example.test',i%2?'qr':'ebill',testHooks.messages.length+1);
    addSession.run(sha(raw),Number(p.lastInsertRowid),Date.now()+86400000);tokens.push(raw);
  }
  const started=Date.now();
  const responses=[];
  for(let i=0;i<tokens.length;i+=100) responses.push(...await Promise.all(tokens.slice(i,i+100).map(token=>fetch(base+'/api/spin',{method:'POST',headers:{Cookie:'sbarro='+token,'Content-Type':'application/json'},body:'{}'}))));
  const elapsed=Date.now()-started;
  assert.ok(responses.every(r=>r.status===200));
  const wins=await Promise.all(responses.map(r=>r.json()));
  assert.equal(new Set(wins.map(w=>w.result.code)).size,1000);
  const dup=db.prepare('SELECT count(*) n FROM (SELECT participant_id,count(*) c FROM codes WHERE participant_id IS NOT NULL GROUP BY participant_id HAVING c>1)').get().n;
  assert.equal(dup,0);
  const stock=db.prepare('SELECT count(*) total,sum(participant_id IS NOT NULL) issued,sum(participant_id IS NULL) available FROM codes').get();
  assert.equal(stock.issued,1000);assert.equal(stock.issued+stock.available,stock.total);
  const counts=offers.map(o=>db.prepare('SELECT count(*) n FROM participants WHERE offer_id=?').get(o.id).n);
  const totalWeight=offers.reduce((s,_,i)=>s+i+1,0);
  const chiSquare=counts.reduce((sum,count,i)=>{const expected=1000*(i+1)/totalWeight;return sum+(count-expected)**2/expected;},0);
  assert.ok(chiSquare<24.1,`weighted distribution chi-square ${chiSquare.toFixed(2)} is outside expected random variation`);
  const mobile=String(7000000000),raw=crypto.randomBytes(32).toString('hex'),p=addParticipant.run(mobile,'Repeat User','repeat@example.test','qr',Date.now());
  addSession.run(sha(raw),Number(p.lastInsertRowid),Date.now()+86400000);
  const repeats=await Promise.all(Array.from({length:100},()=>fetch(base+'/api/spin',{method:'POST',headers:{Cookie:'sbarro='+raw,'Content-Type':'application/json'},body:'{}'})));
  const repeatWins=await Promise.all(repeats.map(r=>r.json()));
  assert.ok(repeatWins.every(w=>w.result.code===repeatWins[0].result.code));
  assert.equal(db.prepare('SELECT count(*) n FROM codes WHERE participant_id=?').get(p.lastInsertRowid).n,1);
  const final=db.prepare('SELECT count(*) total,sum(participant_id IS NOT NULL) issued,sum(participant_id IS NULL) available FROM codes').get();
  assert.equal(final.issued,1001);assert.equal(final.issued+final.available,final.total);
  console.log(JSON.stringify({spins:1000,sameNumberRequests:100,elapsedMs:elapsed,distribution:counts,weights:offers.map((_,i)=>i+1),issued:final.issued,available:final.available,total:final.total}));
});

test('campaign dates include the full second IST day and end immediately after',async()=>{
  await listening;
  const settings=db.prepare('SELECT * FROM settings WHERE id=1').get();
  const a=Date.parse(settings.start_date+'T00:00:00+05:30');
  const end=Date.parse(settings.end_date+'T23:59:59+05:30');
  testHooks.setNow(a);assert.equal((await fetch(base+'/api/campaign').then(r=>r.json())).status,'active');
  testHooks.setNow(end);assert.equal((await fetch(base+'/api/campaign').then(r=>r.json())).status,'active');
  testHooks.setNow(end+1000);assert.equal((await fetch(base+'/api/campaign').then(r=>r.json())).status,'ended');
  testHooks.setNow(a-1);assert.equal((await fetch(base+'/api/campaign').then(r=>r.json())).status,'upcoming');
  testHooks.setNow(a+12*3600000);
});

test('OTP IP rate limit rejects a flood while remaining responsive',async()=>{
  await listening;
  const started=Date.now();
  const responses=await Promise.all(Array.from({length:80},()=>fetch(base+'/api/otp/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})})));
  const rejected=responses.filter(r=>r.status===429).length;
  assert.equal(rejected,20,`OTP API limiter should throttle after 60 requests; saw ${rejected} throttled responses`);
  assert.equal(responses.filter(r=>r.status===400).length,60);
  assert.ok(Date.now()-started<10000,'endpoint stayed responsive under flood');
  console.log(JSON.stringify({requests:80,throttled:rejected,elapsedMs:Date.now()-started}));
});

test('small coupon pool stays unique, removes sold-out offers, and ends when empty',async()=>{
  await listening;
  db.prepare('DELETE FROM codes WHERE participant_id IS NULL').run();
  db.prepare('UPDATE offers SET active=0').run();db.prepare('UPDATE offers SET active=1 WHERE id IN (1,2)').run();
  for(const [id,count] of [[1,2],[2,2]])for(let i=0;i<count;i++)db.prepare('INSERT INTO codes(code,offer_id) VALUES(?,?)').run(`SMALL-${id}-${i}`,id);
  const before=db.prepare('SELECT count(*) n FROM participants').get().n;
  const addParticipant=db.prepare('INSERT INTO participants(mobile,name,email,source,verified_at) VALUES(?,?,?,?,?)');
  const addSession=db.prepare('INSERT INTO sessions(token,participant_id,expires) VALUES(?,?,?)');
  const sessions=[];
  for(let i=0;i<100;i++){const raw=crypto.randomBytes(32).toString('hex'),p=addParticipant.run(String(6500000000+i),'Pool User','pool@example.test','qr',Date.now());addSession.run(sha(raw),Number(p.lastInsertRowid),Date.now()+86400000);sessions.push(raw);}
  const results=await Promise.all(sessions.map(raw=>fetch(base+'/api/spin',{method:'POST',headers:{Cookie:'sbarro='+raw,'Content-Type':'application/json'},body:'{}'})));
  const statuses=results.map(r=>r.status);assert.equal(statuses.filter(s=>s===200).length,4);assert.equal(statuses.filter(s=>s===409).length,96);
  const issued=db.prepare('SELECT count(*) n FROM codes WHERE code LIKE ? AND participant_id IS NOT NULL').get('SMALL-%').n;assert.equal(issued,4);
  assert.equal(db.prepare('SELECT count(DISTINCT code) n FROM codes WHERE code LIKE ? AND participant_id IS NOT NULL').get('SMALL-%').n,4);
  assert.equal(db.prepare('SELECT count(*) n FROM participants WHERE id>? AND code_id IS NOT NULL').get(before).n,4);
  assert.equal(db.prepare('SELECT count(*) n FROM participants WHERE id>? AND code_id IS NULL').get(before).n,96);
  assert.equal((await fetch(base+'/api/campaign').then(r=>r.json())).status,'ended');
  const counts=db.prepare('SELECT count(*) total,sum(participant_id IS NOT NULL) issued,sum(participant_id IS NULL) available FROM codes').get();
  assert.equal(counts.total,counts.issued+counts.available);
});
