const {test,after}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {zipSync,strToU8,strFromU8,unzipSync}=require('fflate');
const {execFileSync}=require('node:child_process');
process.env.DEV_MODE='false';process.env.NODE_ENV='test';process.env.DB_PATH=':memory:';process.env.OTP_PEPPER='isolated-import-test-pepper';
const archiveDir=path.join(os.tmpdir(),'sbarro-code-archives-test-'+process.pid);
process.env.CODE_ARCHIVE_DIR=archiveDir;
const salt='import-test-salt';
process.env.ADMIN_PASSWORD_HASH=salt+':'+crypto.scryptSync('QA test password 123',salt,64).toString('hex');
const {app,db,testHooks}=require('../server');
const server=app.listen(0);
const listening=new Promise(resolve=>server.once('listening',resolve));
let base;server.on('listening',()=>{base='http://127.0.0.1:'+server.address().port;});
const offers=[
  ['Flat 10% OFF on your Next order',5000],
  ['Flat 25% OFF on your Next order',3000],
  ['Free Garlic Bread',1000],
  ['Flat 50% OFF on your Next order',600],
  ['Free 12" NY Style Any Pizza',100],
  ['Get A Free Any Panino, Primo Melt or NY Style Any Slice',300]
];
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
function makeZip(definitions=offers) {
  let sequence=0;const files={};
  definitions.forEach(([name,count],index)=>{
    const esc=s=>'"'+s.replace(/"/g,'""')+'"';
    const lines=['code,offer name'];
    for(let i=0;i<count;i++) lines.push(`QA-DUMMY-${String(sequence++).padStart(5,'0')},${esc(name)}`);
    files[`codes-${index+1}.csv`]=strToU8(lines.join('\r\n'));
  });
  return Buffer.from(zipSync(files,{level:6}));
}
async function adminClient() {
  const login=await fetch(base+'/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:'QA test password 123'})});
  assert.equal(login.status,200);
  const cookie=login.headers.getSetCookie().find(v=>v.startsWith('admin='))?.split(';')[0];
  assert.ok(cookie);return cookie;
}
function addParticipant(index,name='Bulk Spin') {
  const mobile=String(7000000000+index),now=Date.now();
  const p=db.prepare('INSERT INTO participants(mobile,name,email,source,verified_at) VALUES(?,?,?,?,?)').run(mobile,name,'import-test@example.test','qr',now);
  return Number(p.lastInsertRowid);
}
function makeSession(participantId,token=crypto.randomBytes(32).toString('hex')) {
  db.prepare('INSERT INTO sessions(token,participant_id,expires) VALUES(?,?,?)').run(sha(token),participantId,Date.now()+86400000);
  return token;
}
after(()=>{server.close();db.close();if(fs.existsSync(archiveDir))execFileSync('icacls',[archiveDir,'/reset','/T','/C'],{stdio:'ignore'});fs.rmSync(archiveDir,{recursive:true,force:true});});

test('10,000-code ZIP import, proportional distribution, unique issuance, concurrency and no public code pool',{timeout:180000},async()=>{
  await listening;
  // Seed only the six offer definitions in this in-memory database.
  const campaignDate=new Date(Date.now()+330*60000).toISOString().slice(0,10);
  const endDate=new Date(Date.parse(campaignDate+'T12:00:00+05:30')+86400000).toISOString().slice(0,10);
  db.prepare("INSERT INTO settings(id,start_date,end_date,redeem_date,ended,odds_mode) VALUES(1,?,?,?,0,'proportional')").run(campaignDate,endDate,'2027-01-03');
  const palette=['#cd1a2d','#0b4b2e','#fffaf0'];
  offers.forEach(([name],i)=>db.prepare('INSERT INTO offers(name,description,label,colour,weight,active) VALUES(?,?,?,?,1,1)').run(name,'Test reward description','Reward '+(i+1),palette[i%palette.length]));
  testHooks.setNow(Date.parse(campaignDate+'T12:00:00+05:30'));
  const firstOfferId=db.prepare('SELECT id FROM offers ORDER BY id LIMIT 1').get().id;
  const legacyId=addParticipant(50000,'Legacy Winner');
  const oldAvailable=db.prepare("INSERT INTO codes(code,offer_id,status) VALUES('OLD-AVAILABLE-CODE',?,'available')").run(firstOfferId);
  const oldIssued=db.prepare("INSERT INTO codes(code,offer_id,participant_id,issued_at,status) VALUES('OLD-ISSUED-CODE',?,?,?,'issued')").run(firstOfferId,legacyId,Date.now());
  db.prepare('UPDATE participants SET offer_id=?,code_id=?,spun_at=? WHERE id=?').run(firstOfferId,Number(oldIssued.lastInsertRowid),Date.now(),legacyId);
  const legacyToken=makeSession(legacyId);
  const {previewCodeArchive}=require('../server');
  const mini=Buffer.from(zipSync({'mini.csv':strToU8('code,offer name\nQA-DUPLICATE,Flat 10% OFF on your Next order\nQA-DUPLICATE,unknown reward')}));
  const mismatch=previewCodeArchive(mini,'mini.zip');
  assert.equal(mismatch.valid,false);assert.equal(mismatch.summary.totalRows,2);
  assert.equal(mismatch.summary.duplicateCount,1);assert.equal(mismatch.summary.unknownOfferNames.length,1);
  assert.ok(mismatch.summary.mismatches.some(value=>value.includes('Expected 10000')));
  assert.equal(JSON.stringify(mismatch.summary).includes('QA-DUPLICATE'),false);
  const vendorZip=Buffer.from(zipSync({'Xmas_10%_codes.csv':strToU8('#,Code,Current Usage\n1,SAFE-CODE-1,0\n2,SAFE-CODE-1,0')}));
  const vendor=previewCodeArchive(vendorZip,'vendor-export.zip');
  assert.equal(vendor.summary.totalRows,2);assert.equal(vendor.summary.counts['Flat 10% OFF on your Next order'],2);
  assert.equal(vendor.summary.duplicateCount,1);assert.equal(JSON.stringify(vendor.summary).includes('SAFE-CODE-1'),false);
  assert.equal(db.prepare("SELECT odds_mode FROM settings WHERE id=1").get().odds_mode,'proportional');
  assert.equal((await fetch(base+'/api/admin/coupons')).status,401);
  const cookie=await adminClient();
  const zip=makeZip();
  const previewResponse=await fetch(base+'/api/admin/import/preview',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/zip','X-File-Name':'dummy-pos-codes.zip'},body:zip});
  assert.equal(previewResponse.status,200);
  const preview=await previewResponse.json();
  assert.equal(preview.valid,true);
  assert.equal(preview.summary.totalRows,10000);
  assert.deepEqual(offers.map(([name])=>preview.summary.counts[name]),offers.map(([,count])=>count));
  assert.equal(preview.summary.duplicateCount,0);assert.equal(preview.summary.existingCount,0);
  assert.equal(preview.summary.availableCodesToReplace,1);
  assert.equal(JSON.stringify(preview.summary).includes('QA-DUMMY-00000'),false);
  const importResponse=await fetch(base+'/api/admin/import/commit',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({previewId:preview.previewId})});
  assert.equal(importResponse.status,200);
  assert.equal(db.prepare("SELECT count(*) n FROM codes WHERE status='available'").get().n,10000);
  assert.equal(db.prepare("SELECT count(*) n FROM codes WHERE status='issued'").get().n,1);
  assert.equal(db.prepare("SELECT count(*) n FROM codes WHERE code='OLD-AVAILABLE-CODE'").get().n,0);
  assert.equal(db.prepare("SELECT count(*) n FROM codes WHERE code='OLD-ISSUED-CODE' AND status='issued'").get().n,1);
  const dashboard=await fetch(base+'/api/admin/dashboard',{headers:{Cookie:cookie}}).then(r=>r.json());
  assert.equal(dashboard.totalCodes,10001);assert.equal(dashboard.issued,1);assert.equal(dashboard.remaining,10000);assert.equal(dashboard.reconciliation.countsMatch,true);
  assert.deepEqual(dashboard.offers.map(o=>o.remaining),offers.map(([,count])=>count));assert.deepEqual(dashboard.offers.map(o=>o.total),offers.map(([,count],i)=>count+(i===0?1:0)));
  const couponPage=await fetch(base+'/api/admin/coupons?q=QA-DUMMY&limit=10&page=1',{headers:{Cookie:cookie}}).then(r=>r.json());
  assert.equal(couponPage.total,10000);assert.equal(couponPage.rows.length,10);assert.equal(couponPage.pages,1000);assert.match(couponPage.rows[0].code,/\*\*\*\*/);
  const revealId=db.prepare("SELECT id FROM codes WHERE status='available' LIMIT 1").get().id;
  const reveal=await fetch(base+`/api/admin/coupons/${revealId}/reveal`,{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:'{}'}).then(r=>r.json());
  assert.match(reveal.code,/^QA-DUMMY-/);assert.equal(db.prepare('SELECT count(*) n FROM admin_code_reveals WHERE code_id=?').get(revealId).n,1);
  const couponDetail=await fetch(base+`/api/admin/coupons/${revealId}`,{headers:{Cookie:cookie}}).then(r=>r.json());assert.equal(couponDetail.status,'Available');
  const filteredUsed=await fetch(base+'/api/admin/coupons?status=issued',{headers:{Cookie:cookie}}).then(r=>r.json());assert.equal(filteredUsed.total,1);
  const dateFilter=new Date(Date.now()+330*60000).toISOString().slice(0,10),filteredAll=await fetch(base+`/api/admin/coupons?status=issued&offer=${firstOfferId}&source=qr&from=${dateFilter}&to=${dateFilter}&q=7000050000`,{headers:{Cookie:cookie}}).then(r=>r.json());assert.equal(filteredAll.total,1);
  for(const [mode,expectedRows] of [['all',10002],['used',2],['remaining',10001],['summary',7]]){const xlsx=await fetch(base+'/api/admin/export?mode='+mode,{headers:{Cookie:cookie}});assert.equal(xlsx.status,200);assert.match(xlsx.headers.get('content-type'),/spreadsheetml/);const zip=unzipSync(new Uint8Array(await xlsx.arrayBuffer()));const sheet=strFromU8(zip['xl/worksheets/sheet1.xml']);assert.equal(Array.from(sheet.matchAll(/<row\b/g)).length,expectedRows);}
  const filteredExport=await fetch(base+'/api/admin/export?mode=remaining&q=QA-DUMMY-00000',{headers:{Cookie:cookie}});const filteredZip=unzipSync(new Uint8Array(await filteredExport.arrayBuffer()));assert.equal(Array.from(strFromU8(filteredZip['xl/worksheets/sheet1.xml']).matchAll(/<row\b/g)).length,2);
  const recovered=await fetch(base+'/api/spin',{method:'POST',headers:{Cookie:'sbarro='+legacyToken,'Content-Type':'application/json'},body:'{}'});
  assert.equal(recovered.status,200);assert.equal((await recovered.json()).result.code,'OLD-ISSUED-CODE');
  const savedZip=fs.readdirSync(archiveDir).find(name=>name.endsWith('.zip'));
  assert.ok(savedZip);assert.equal((await fetch(base+'/private/pos-code-archives/'+savedZip)).status,404);
  console.log('Phase passed: validated ZIP import and private archive exposure check');

  const ids=[];db.exec('BEGIN');
  try {for(let i=0;i<10000;i++) ids.push(addParticipant(i,'10k Simulation'));db.exec('COMMIT');}
  catch(e){db.exec('ROLLBACK');throw e;}
  const firstToken=makeSession(ids[0]);
  const beforeSpin=await fetch(base+'/api/wheel',{headers:{Cookie:'sbarro='+firstToken,'Connection':'close'}});
  assert.equal(beforeSpin.status,200);
  const publicWheel=await beforeSpin.json();
  assert.equal(publicWheel.offers.length,6);
  assert.ok(publicWheel.offers.every(o=>!Object.hasOwn(o,'code')));
  assert.equal(JSON.stringify(publicWheel).includes('QA-DUMMY-00000'),false);
  console.log('Phase passed: wheel API exposes offer metadata only');

  const offerIds=db.prepare('SELECT id FROM offers ORDER BY id').all().map(row=>row.id);
  const firstCounts=Array(6).fill(0),issuedCodes=new Set();
  const started=Date.now();
  const outcomes=[];
  for(let batch=0;batch<ids.length;batch+=1000){outcomes.push(...testHooks.simulateSpinsForTest(ids.slice(batch,batch+1000)));const adminCounts=await fetch(base+'/api/admin/dashboard',{headers:{Cookie:cookie}}).then(r=>r.json());const databaseCounts=db.prepare("SELECT count(*) total,sum(status='issued') issued,sum(status='available') available FROM codes WHERE code LIKE 'QA-DUMMY-%'").get();assert.equal(adminCounts.issued,databaseCounts.issued+1);assert.equal(adminCounts.remaining,databaseCounts.available);assert.equal(adminCounts.totalCodes,10001);}
  for(let i=0;i<outcomes.length;i++) {
    const outcome=outcomes[i];
    assert.ok(outcome.result,`spin ${i+1} should issue an offer`);
    assert.ok(!issuedCodes.has(outcome.result.code),'no coupon may be issued twice');issuedCodes.add(outcome.result.code);
    if(i===0)assert.equal(outcome.result.code,db.prepare('SELECT code FROM codes WHERE participant_id=?').get(ids[0]).code);
    if(i<1000) firstCounts[offerIds.indexOf(outcome.offerId)]++;
  }
  const tolerances=[61,57,38,32,16,24],expected=[500,300,100,60,10,30];
  firstCounts.forEach((count,i)=>assert.ok(Math.abs(count-expected[i])<=tolerances[i],`offer ${i+1} first-1k count ${count} was outside proportional range`));
  assert.equal(issuedCodes.size,10000);
  const inventory=db.prepare("SELECT o.name,count(c.id) issued,sum(c.status='available') available FROM offers o LEFT JOIN codes c ON c.offer_id=o.id AND c.code LIKE 'QA-DUMMY-%' GROUP BY o.id ORDER BY o.id").all();
  assert.deepEqual(inventory.map(row=>row.issued),offers.map(([,count])=>count));
  assert.ok(inventory.every(row=>row.available===0));
  assert.equal(db.prepare("SELECT count(*) n FROM codes WHERE status='issued' AND code LIKE 'QA-DUMMY-%'").get().n,10000);
  assert.equal(db.prepare("SELECT count(*) n FROM codes WHERE status='available'").get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM (SELECT participant_id FROM codes WHERE status=\'issued\' GROUP BY participant_id HAVING count(*)>1)').get().n,0);
  const repeated=await fetch(base+'/api/spin',{method:'POST',headers:{Cookie:'sbarro='+firstToken,'Content-Type':'application/json','Connection':'close'},body:'{}'});
  assert.equal(repeated.status,200);assert.equal((await repeated.json()).result.code,db.prepare('SELECT code FROM codes WHERE participant_id=?').get(ids[0]).code);
  console.log('Phase passed: 10,000 unique proportional allocations and sold-out state');

  // Add a four-code race pool to exercise depletion and single-mobile idempotency.
  db.prepare("UPDATE settings SET ended=0 WHERE id=1").run();
  const insert=db.prepare("INSERT INTO codes(code,offer_id,status) VALUES(?,?,'available')");
  insert.run('RACE-SAME-1',offerIds[0]);insert.run('RACE-OTHER-1',offerIds[1]);
  const sameId=addParticipant(10001,'Same Number');const sameToken=makeSession(sameId);
  const sameRequests=await Promise.all(Array.from({length:30},()=>fetch(base+'/api/spin',{method:'POST',headers:{Cookie:'sbarro='+sameToken,'Content-Type':'application/json','Connection':'close'},body:'{}'})));
  assert.ok(sameRequests.every(r=>r.status===200));
  const sameResults=await Promise.all(sameRequests.map(r=>r.json()));
  assert.equal(new Set(sameResults.map(j=>j.result.code)).size,1);
  assert.equal(db.prepare("SELECT count(*) n FROM codes WHERE participant_id=? AND status='issued'").get(sameId).n,1);
  console.log('Phase passed: same-number requests remain idempotent');
  const viewer=await fetch(base+'/api/wheel',{headers:{Cookie:'sbarro='+firstToken,'Connection':'close'}}).then(r=>r.json());
  assert.equal(viewer.offers.length,1,'a sold-out offer disappears from the wheel');
  const raceIds=[];for(let i=0;i<300;i++)raceIds.push(addParticipant(11000+i,'Concurrent Number'));
  const raceTokens=raceIds.map(id=>makeSession(id));
  const raceResponses=[];
  for(let i=0;i<raceTokens.length;i+=100) raceResponses.push(...await Promise.all(raceTokens.slice(i,i+100).map(token=>fetch(base+'/api/spin',{method:'POST',headers:{Cookie:'sbarro='+token,'Content-Type':'application/json'},body:'{}'}))));
  assert.equal(raceResponses.filter(r=>r.status===200).length,1);
  assert.equal(raceResponses.filter(r=>r.status===409).length,299);
  const raceIssued=db.prepare("SELECT count(*) n FROM codes WHERE code LIKE 'RACE-%' AND status='issued'").get().n;
  assert.equal(raceIssued,2);
  assert.equal((await fetch(base+'/api/campaign',{headers:{Connection:'close'}}).then(r=>r.json())).status,'ended');
  const endedDashboard=await fetch(base+'/api/admin/dashboard',{headers:{Cookie:cookie}}).then(r=>r.json());assert.equal(endedDashboard.wheelOffers,0);assert.ok(endedDashboard.offers.every(o=>o.remaining===0));assert.equal(endedDashboard.reconciliation.countsMatch,true);
  const ended=await fetch(base+'/api/wheel',{headers:{Cookie:'sbarro='+makeSession(addParticipant(12000,'No Reward'))}});
  assert.equal(ended.status,409);assert.match((await ended.json()).error,/offer has ended/i);
  console.log(JSON.stringify({imported:10000,firstThousandByOffer:firstCounts,finalIssued:10000,availableAfterSimulation:0,sameNumberRequests:30,differentNumberRace:300,raceCodesIssued:raceIssued,simulationMs:Date.now()-started}));
});
