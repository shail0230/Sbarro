const $=id=>document.getElementById(id);
const fields=['name','mobile','email'];
const touched=new Set();
const source=new URLSearchParams(location.search).get('src')==='ebill'?'ebill':'qr';
function validate(id) {
  const value=$(id).value.trim();
  if(id==='name') return !value?'Please enter your name.':value.length<2 || !/^[\p{L} ]+$/u.test(value)?'Please enter a valid name using letters and spaces.':'';
  if(id==='mobile') return /^[6-9]\d{9}$/.test(value)?'':'Please enter a valid 10-digit mobile number.';
  return value.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)?'':'Please enter a valid email address.';
}
function showError(id) {
  const e=validate(id);
  $(id+'-error').textContent=e;
  $(id).setAttribute('aria-invalid',String(!!e));
  return !e;
}
for(const id of fields) {
  $(id).addEventListener('blur',()=>{touched.add(id);showError(id);});
  $(id).addEventListener('input',()=>{
    if(id==='mobile') $(id).value=$(id).value.replace(/\D/g,'').slice(0,10);
    if(touched.has(id)) showError(id);
  });
}
async function api(url,body) {
  let r;
  try {r=await fetch(url,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});}
  catch {throw new Error('Connection failed. Please check your internet and try again.');}
  const isJson=(r.headers.get('content-type')||'').includes('application/json');
  const data=isJson?await r.json().catch(()=>({})):{};
  if(!r.ok) throw new Error(data.error || 'Could not connect to the campaign service. Please try again later.');
  if(!isJson) throw new Error('Could not connect to the campaign service. Please try again later.');
  return data;
}
async function busy(button,fn) {
  const html=button.innerHTML;button.disabled=true;button.textContent='Please wait…';$('network-error').textContent='';
  try {await fn();} catch(e){$('network-error').textContent=e.message;}
  finally {button.disabled=false;button.innerHTML=html;}
}
let timer,until=0;
const preview=window.SBARRO_PREVIEW_MODE===true;
const previewOffers=[
  {id:1,name:'Flat 10% OFF on your Next order',description:'Flat 10% OFF on your next order. Can be redeemed immediately or on your next order.',label:'10% OFF',code:'PREVIEW-10OFF',redeem_date:'3 Jan 2027'},
  {id:2,name:'Flat 25% OFF on your Next order',description:'Flat 25% OFF on your next order.',label:'25% OFF',code:'PREVIEW-25OFF',redeem_date:'3 Jan 2027'},
  {id:3,name:'Free Garlic Bread',description:'Free garlic bread. Can be redeemed immediately or on your next order.',label:'Garlic Bread',code:'PREVIEW-BREAD',redeem_date:'3 Jan 2027'},
  {id:4,name:'Flat 50% OFF on your Next order',description:'Flat 50% OFF on your next order.',label:'50% OFF',code:'PREVIEW-50OFF',redeem_date:'3 Jan 2027'},
  {id:5,name:'Free 12" NY Style Any Pizza',description:'Free any 12-inch NY Style pizza. Not applicable on Signature Stuffed Pizza.',label:'Free NY Pizza',code:'PREVIEW-PIZZA',redeem_date:'3 Jan 2027'},
  {id:6,name:'Get A Free Any Panino, Primo Melt or NY Style Any Slice',description:'Panino Primo Melt valid at Mall and Highstreet locations. NY Style Any Slice valid at Mall locations only.',label:'Free Melt / Slice',code:'PREVIEW-MELT',redeem_date:'3 Jan 2027'}
];
function cooldown() {
  until=Date.now()+30000;
  clearInterval(timer);
  const tick=()=>{
    const seconds=Math.max(0,Math.ceil((until-Date.now())/1000));
    $('resend').disabled=seconds>0;
    $('resend').textContent=seconds?'Resend OTP ('+seconds+'s)':'Resend OTP';
    if(!seconds) clearInterval(timer);
  };
  tick();timer=setInterval(tick,250);
}
$('lead-form').addEventListener('submit',e=>{
  e.preventDefault();fields.forEach(id=>touched.add(id));
  const valid=fields.map(showError);
  if(valid.includes(false)) {$(fields[valid.indexOf(false)]).focus();return;}
  busy(e.submitter,async()=>{
    if(preview) {
      sessionStorage.setItem('sbarroPreviewLead',JSON.stringify({name:$('name').value.trim(),mobile:$('mobile').value,email:$('email').value.trim()}));
      $('entry-panel').hidden=true;$('otp-panel').hidden=false;
      $('otp-intro').textContent='Client preview: enter 123456 to continue. No message will be sent.';
      $('otp').value='123456';cooldown();$('otp').focus();return;
    }
    let response;
    response=await api('/api/otp/start',{name:$('name').value,mobile:$('mobile').value,email:$('email').value,source});
    if(response.used) {
      if(!response.result) {location.assign('/wheel');return;}
      const r=response.result;
      $('entry-panel').hidden=true;$('used-panel').hidden=false;
      $('used-text').textContent='This number has already been used to redeem the offer: '+r.name+'. Your coupon code is '+r.code+'. Kindly use your availed coupon by '+r.redeem_date+'.';
      $('used-code').textContent=r.code;return;
    }
    $('entry-panel').hidden=true;$('otp-panel').hidden=false;
    $('otp-intro').textContent='Enter the code sent to +91 '+$('mobile').value+'.';
    cooldown();$('otp').focus();
  });
});
$('otp').addEventListener('input',()=>{$('otp').value=$('otp').value.replace(/\D/g,'').slice(0,6);});
$('otp-form').addEventListener('submit',e=>{
  e.preventDefault();busy(e.submitter,async()=>{
    if(preview) {
      if($('otp').value!=='123456') throw new Error('For this client preview, enter 123456.');
      location.assign('/wheel');return;
    }
    await api('/api/otp/verify',{code:$('otp').value});location.assign('/wheel');
  });
});
$('resend').addEventListener('click',async()=>{
  $('resend').disabled=true;$('network-error').textContent='';
  if(preview) {cooldown();return;}
  try {await api('/api/otp/resend',{});cooldown();}
  catch(e){$('network-error').textContent=e.message;$('resend').disabled=false;}
});
$('edit').addEventListener('click',()=>{
  clearInterval(timer);$('otp-panel').hidden=true;$('entry-panel').hidden=false;
  $('network-error').textContent='';$('otp').value='';$('mobile').focus();
});
$('used-copy').addEventListener('click',async()=>{
  try {await navigator.clipboard.writeText($('used-code').textContent);$('used-copy').textContent='Copied';}
  catch {$('used-copy').textContent='Select the code to copy';}
});
if(!preview) api('/api/campaign').then(c=>{
  if(c.status!=='active') {
    $('entry-panel').hidden=true;$('status-panel').hidden=false;
    $('status-title').textContent=c.status==='ended'?'Offer ended':'Coming soon';
    $('status-text').textContent=c.status==='ended'?'This offer has ended. Thank you for your interest.':'This offer starts on '+(c.startDate || 'the campaign start date')+'.';
  }
}).catch(e=>{$('network-error').textContent=e.message;});
