const el=id=>document.getElementById(id);
let offerId=null,csv='';
async function api(url,body) {
  let r;
  try {r=await fetch('/api/admin/'+url,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});}
  catch {throw new Error('Connection failed. Please try again.');}
  const j=await r.json();if(!r.ok) throw new Error(j.error || 'Please try again.');return j;
}
function action(fn) {return async e=>{e?.preventDefault();el('admin-error').textContent='';try {await fn();} catch(err){el('admin-error').textContent=err.message;window.scrollTo(0,0);}};}
function edit(o) {
  offerId=o?.id || null;el('offer-heading').textContent=o?'Edit offer':'New offer';
  for(const k of ['name','description','label','colour','weight']) {
    const id=k==='name'?'offer-name':k;
    el(id).value=o?o[k]:({colour:'#cd1a2d',weight:1}[k] || '');
  }
  el('active').checked=o?!!o.active:true;
}
async function participants() {
  const q=encodeURIComponent(el('search').value);
  const rows=await api('participants?mobile='+q);
  el('export').href='/api/admin/participants?export=csv&mobile='+q;
  el('participants').replaceChildren();
  for(const r of rows) {
    const tr=document.createElement('tr');
    for(const k of ['name','mobile','email','source','offer','code','message_status']) {
      const td=document.createElement('td');td.textContent=r[k] || '—';tr.append(td);
    }
    el('participants').append(tr);
  }
}
async function load() {
  const d=await api('dashboard');el('login').hidden=true;el('dashboard').hidden=false;
  el('stats').textContent='OTPs sent: '+d.otps+' · Verified: '+d.verified+' · Spins: '+d.spins+' · Sources: '+d.sources.map(s=>s.source+' '+s.n).join(', ');
  el('offer-stats').replaceChildren();el('offer-edit-list').replaceChildren();
  for(const o of d.offers) {
    const p=document.createElement('p');p.textContent=o.name+' · '+o.issued+' issued · '+o.remaining+' remaining';el('offer-stats').append(p);
    const b=document.createElement('button');b.type='button';b.className='text-button offer-choice';b.textContent='Edit '+o.name;b.onclick=()=>edit(o);el('offer-edit-list').append(b);
  }
  if(d.settings) {
    el('start-date').value=d.settings.start_date;el('end-date').value=d.settings.end_date;
    el('redeem-date').value=d.settings.redeem_date;el('ended').checked=!!d.settings.ended;
  }
  await participants();
}
el('login').onsubmit=action(async()=>{await api('login',{password:el('password').value});el('password').value='';await load();});
el('logout').onclick=action(async()=>{await api('logout',{});location.reload();});
el('refresh').onclick=action(load);
el('settings').onsubmit=action(async()=>{
  await api('settings',{start_date:el('start-date').value,end_date:el('end-date').value,redeem_date:el('redeem-date').value,ended:el('ended').checked});await load();
});
el('offer-form').onsubmit=action(async()=>{
  await api('offers',{id:offerId,name:el('offer-name').value,description:el('description').value,label:el('label').value,colour:el('colour').value,weight:Number(el('weight').value),active:el('active').checked});edit(null);await load();
});
el('new-offer').onclick=()=>edit(null);
el('csv').onchange=()=>{csv='';el('commit').disabled=true;el('summary').textContent='';};
el('preview').onclick=action(async()=>{
  const f=el('csv').files[0];if(!f) throw new Error('Choose a CSV file.');
  csv=await f.text();const j=await api('import',{csv});el('summary').textContent=JSON.stringify(j.summary,null,2);
  el('commit').disabled=!!(j.summary.duplicates.length || j.summary.existing.length || j.summary.unknown.length || j.summary.invalid.length || !j.summary.total);
});
el('commit').onclick=action(async()=>{await api('import',{csv,commit:true});el('commit').disabled=true;el('summary').textContent='Import complete.';await load();});
el('search-button').onclick=action(participants);
api('dashboard').then(()=>load()).catch(()=>{});
