const el=id=>document.getElementById(id);
const ns='http://www.w3.org/2000/svg';
const preview=window.SBARRO_PREVIEW_MODE===true;
let offers=[],spinning=false,pendingOffers=null;
const previewOffers=[
  {id:1,name:'Flat 10% OFF on your Next order',description:'Flat 10% OFF on your next order. Can be redeemed immediately or on your next order.',label:'10% OFF',code:'PREVIEW-10OFF',redeem_date:'3 Jan 2027'},
  {id:2,name:'Flat 25% OFF on your Next order',description:'Flat 25% OFF on your next order.',label:'25% OFF',code:'PREVIEW-25OFF',redeem_date:'3 Jan 2027'},
  {id:3,name:'Free Garlic Bread',description:'Free garlic bread. Can be redeemed immediately or on your next order.',label:'Garlic Bread',code:'PREVIEW-BREAD',redeem_date:'3 Jan 2027'},
  {id:4,name:'Flat 50% OFF on your Next order',description:'Flat 50% OFF on your next order.',label:'50% OFF',code:'PREVIEW-50OFF',redeem_date:'3 Jan 2027'},
  {id:5,name:'Free 12" NY Style Any Pizza',description:'Free any 12-inch NY Style pizza. Not applicable on Signature Stuffed Pizza.',label:'Free NY Pizza',code:'PREVIEW-PIZZA',redeem_date:'3 Jan 2027'},
  {id:6,name:'Get A Free Any Panino, Primo Melt or NY Style Any Slice',description:'Panino Primo Melt valid at Mall and Highstreet locations. NY Style Any Slice valid at Mall locations only.',label:'Free Melt / Slice',code:'PREVIEW-MELT',redeem_date:'3 Jan 2027'}
];
function node(tag,attrs,text) {
  const n=document.createElementNS(ns,tag);
  for(const [k,v] of Object.entries(attrs)) n.setAttribute(k,v);
  if(text) n.textContent=text;
  return n;
}
function wrapLabel(value,maxChars=11) {
  const words=value.trim().split(/\s+/),lines=[];
  let line='';
  for(const word of words) {
    if(line && (line+' '+word).length>maxChars) {lines.push(line);line=word;}
    else line=line?line+' '+word:word;
  }
  if(line) lines.push(line);
  return lines;
}
function draw(items) {
  const svg=node('svg',{viewBox:'0 0 400 400','aria-hidden':'true'});
  const n=items.length, step=360/n;
  const point=a=>[200+196*Math.cos(a*Math.PI/180),200+196*Math.sin(a*Math.PI/180)];
  items.forEach((o,i)=>{
    const a=-90+i*step,b=a+step, p=point(a),q=point(b);
    const palette=['#cd1a2d','#0b4b2e','#fffaf0'];
    const sliceColour=palette[i%palette.length];
    if(n===1) svg.append(node('circle',{cx:200,cy:200,r:196,fill:sliceColour}));
    else svg.append(node('path',{d:'M200 200 L'+p.join(' ')+' A196 196 0 '+(step>180?1:0)+' 1 '+q.join(' ')+' Z',fill:sliceColour,stroke:'#fffaf0','stroke-width':2}));
    const angle=a+step/2;
    const mobile=matchMedia('(max-width:760px)').matches;
    const lines=wrapLabel(o.name,mobile?9:11);
    const fontSize=mobile?(lines.length>2?13:15):(lines.length>2?10:12);
    const lineHeight=fontSize*1.15;
    const label=node('text',{x:200,y:80,fill:sliceColour==='#fffaf0'?'#0b4b2e':'#fffaf0',stroke:sliceColour==='#fffaf0'?'none':'#302018','stroke-width':'.5','paint-order':'stroke','text-anchor':'middle','font-family':'Arial,sans-serif','font-weight':'700','font-size':fontSize,transform:'rotate('+(angle+90)+' 200 200)'});
    lines.forEach((line,index)=>label.append(node('tspan',{x:200,dy:index===0?-((lines.length-1)*lineHeight)/2:lineHeight},line)));
    svg.append(label);
  });
  el('wheel-disc').replaceChildren(svg);
}
async function request(url,method='GET') {
  let r;
  try {r=await fetch(url,{method,headers:method==='POST'?{'Content-Type':'application/json'}:{},body:method==='POST'?'{}':undefined});}
  catch {throw new Error('Connection failed. Please check your internet and try again.');}
  const j=await r.json();
  if(!r.ok) {if(r.status===401) location.replace('/');const error=new Error(j.error || 'Please try again.');error.status=r.status;throw error;}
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
function showEnded(message) {
  document.body.classList.add('offer-ended');el('wheel-title').textContent='Offer Ended';
  el('wheel-intro').textContent=message;el('wheel-stage').hidden=true;el('wheel-terms').parentElement.hidden=true;
}
function applyPendingOffers() {
  if(pendingOffers===null)return;
  offers=pendingOffers;pendingOffers=null;
  if(!offers.length) {showEnded('All coupon codes have been claimed. Thank you for taking part.');return;}
  document.body.classList.remove('offer-ended');el('wheel-stage').hidden=false;el('wheel-terms').parentElement.hidden=false;
  draw(offers);el('spin').disabled=true;el('spin').textContent='Offer revealed';
}
el('spin').addEventListener('click',async()=>{
  if(spinning) return;spinning=true;el('spin').disabled=true;el('spin').textContent='Spinning…';el('wheel-error').textContent='';
  try {
    if(preview) {
      const i=Math.floor(Math.random()*offers.length),offer=offers[i];
      const result={offer_id:offer.id,name:offer.name,description:offer.description,code:offer.code,redeem_date:offer.redeem_date};
      const angle=360-(i+.5)*360/offers.length;
      el('wheel-disc').style.transform='rotate('+(6*360+angle)+'deg)';
      await new Promise(resolve=>setTimeout(resolve,matchMedia('(prefers-reduced-motion: reduce)').matches?50:6100));
      showWin(result);el('spin').textContent='Offer revealed';return;
    }
    const j=await request('/api/spin','POST');
    pendingOffers=Array.isArray(j.offers)?j.offers:null;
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
 el('close-voucher').addEventListener('click',()=>el('win-dialog').close());
el('win-dialog').addEventListener('close',applyPendingOffers);
if(preview) {
  const lead=JSON.parse(sessionStorage.getItem('sbarroPreviewLead')||'null');
  if(!lead) location.replace('/');
  else {offers=previewOffers;draw(offers);el('wheel-terms').textContent='Client preview only. Sample offer codes are not redeemable.';el('wa-note').textContent='This is a simulated preview. No message was sent.';el('spin').disabled=false;}
} else request('/api/wheel').then(j=>{
  el('wheel-terms').textContent='Kindly redeem this offer by '+j.redeemDate+'.';
  offers=Array.isArray(j.offers)?j.offers:[];
  if(offers.length) draw(offers);
  if(j.result) {pendingOffers=offers;showWin(j.result,false);return;}
  if(!offers.length){showEnded('All coupon codes have been claimed. Thank you for taking part.');return;}
  el('spin').disabled=false;
}).catch(e=>{if(e.status===409)showEnded(e.message);else el('wheel-error').textContent=e.message;el('spin').disabled=true;});
