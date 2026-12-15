const el=id=>document.getElementById(id);
const ns='http://www.w3.org/2000/svg';
let offers=[],spinning=false;
function node(tag,attrs,text) {
  const n=document.createElementNS(ns,tag);
  for(const [k,v] of Object.entries(attrs)) n.setAttribute(k,v);
  if(text) n.textContent=text;
  return n;
}
function draw(items) {
  const svg=node('svg',{viewBox:'0 0 400 400','aria-hidden':'true'});
  const n=items.length, step=360/n;
  const point=a=>[200+196*Math.cos(a*Math.PI/180),200+196*Math.sin(a*Math.PI/180)];
  items.forEach((o,i)=>{
    const a=-90+i*step,b=a+step, p=point(a),q=point(b);
    if(n===1) svg.append(node('circle',{cx:200,cy:200,r:196,fill:o.colour}));
    else svg.append(node('path',{d:'M200 200 L'+p.join(' ')+' A196 196 0 '+(step>180?1:0)+' 1 '+q.join(' ')+' Z',fill:o.colour,stroke:'#f8d998','stroke-width':2}));
    const angle=a+step/2;
    const label=node('text',{x:200,y:80,fill:'#fffaf0',stroke:'#302018','stroke-width':'.5','paint-order':'stroke','text-anchor':'middle','font-family':'Arial,sans-serif','font-weight':'700','font-size':o.label.length>12?13:16,transform:'rotate('+(angle+90)+' 200 200)'},o.label);
    svg.append(label);
  });
  el('wheel-disc').replaceChildren(svg);
}
async function request(url,method='GET') {
  let r;
  try {r=await fetch(url,{method,headers:method==='POST'?{'Content-Type':'application/json'}:{},body:method==='POST'?'{}':undefined});}
  catch {throw new Error('Connection failed. Please check your internet and try again.');}
  const j=await r.json();
  if(!r.ok) {if(r.status===401) location.replace('/');throw new Error(j.error || 'Please try again.');}
  return j;
}
function celebrate() {
  if(matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors=['#cd1a2d','#f5c650','#39744a','#ef8051'];
  for(let i=0;i<65;i++) {
    const p=document.createElement('i');p.className='confetti-piece';
    p.style.left=Math.random()*100+'vw';p.style.background=colors[i%4];
    p.style.setProperty('--drift',(Math.random()*160-80)+'px');
    p.style.animationDelay=Math.random()*.8+'s';el('win-dialog').append(p);
    p.addEventListener('animationend',()=>p.remove());
  }
}
function showWin(r,confetti=true) {
  el('win-name').textContent=r.name;el('win-description').textContent=r.description;
  el('win-code').textContent=r.code;el('win-terms').textContent='Kindly redeem this offer by '+r.redeem_date+'.';
  el('win-dialog').showModal();if(confetti) celebrate();
}
el('spin').addEventListener('click',async()=>{
  if(spinning) return;spinning=true;el('spin').disabled=true;el('spin').textContent='Spinning…';el('wheel-error').textContent='';
  try {
    const j=await request('/api/spin','POST');
    const i=offers.findIndex(o=>o.id===j.result.offer_id);
    if(i>=0) {
      const angle=360-(i+.5)*360/offers.length;
      el('wheel-disc').style.transform='rotate('+(6*360+angle)+'deg)';
      await new Promise(resolve=>setTimeout(resolve,matchMedia('(prefers-reduced-motion: reduce)').matches?50:6100));
    }
    showWin(j.result);el('spin').textContent='Offer revealed';
  } catch(e) {el('wheel-error').textContent=e.message;el('spin').disabled=false;el('spin').textContent='Spin the wheel';spinning=false;}
});
el('copy').addEventListener('click',async()=>{
  try {await navigator.clipboard.writeText(el('win-code').textContent);el('copy').textContent='Copied';}
  catch {el('copy').textContent='Select the code to copy';}
});
el('close-win').addEventListener('click',()=>el('win-dialog').close());
request('/api/wheel').then(j=>{
  el('wheel-terms').textContent='Kindly redeem this offer by '+j.redeemDate+'.';
  if(j.result) {showWin(j.result,false);return;}
  offers=j.offers;draw(offers);el('spin').disabled=!offers.length;
}).catch(e=>{el('wheel-error').textContent=e.message;});
