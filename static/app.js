const $=s=>document.querySelector(s), main=$('#main');
let M, depts=[], S={};
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const title=s=>esc(s.replace(/__name$/,' name').replace(/_/g,' '));
const fmt=v=>esc(typeof v=='string'&&/^\d{4}-\d\d-\d\dT/.test(v)?v.slice(0,16).replace('T',' '):v);
function toast(msg,err){const t=$('#toast');t.textContent=msg;t.className='show'+(err?' err':'');setTimeout(()=>t.className='',3500)}
async function api(url,method='GET',body){
  const r=await fetch('/api/'+url,{method,headers:body&&{'Content-Type':'application/json'},body:body&&JSON.stringify(body)});
  const j=await r.json().catch(()=>({}));
  if(!r.ok){if(r.status==401&&url!='login')show(false);const m=typeof j.detail=='string'?j.detail:'Something went wrong. Check the server and database.';toast(m,true);throw Error(m)}
  return j;
}
function show(on){$('#shell').hidden=!on;$('#login').hidden=on}
async function start(){
  M=await api('meta');show(true);$('#who').textContent=M.user+' ('+M.role+')';
  depts=M.view.includes('departments')||M.edit.length?await api('lookup/departments').catch(()=>[]):[];
  $('#nav').innerHTML=['dashboard','analytics',...M.view].map(t=>`<a href="#${t}">${title(t)}</a>`).join('');
  route();
}
const deptSelect=v=>`<select name="dept"><option value="">All departments</option>${depts.map(d=>`<option value="${esc(d.id)}" ${d.id==v?'selected':''}>${esc(d.label)}</option>`).join('')}</select>`;
const filters=s=>`<input type="date" name="from" value="${esc(s.from)}" aria-label="From date"><input type="date" name="to" value="${esc(s.to)}" aria-label="To date">${deptSelect(s.dept)}`;
function table(rows,edit,pk){
  if(!rows.length)return '<div class="panel">No records found. Change the filters or add a record.</div>';
  const keys=Object.keys(rows[0]);
  return `<div class="scroll"><table><tr>${keys.map(k=>`<th data-sort="${k}">${title(k)}</th>`).join('')}${edit?'<th></th>':''}</tr>${rows.map((r,i)=>`<tr>${keys.map(k=>`<td>${/(^|_)patient_id$/.test(k)&&r[k]?`<a href="#patient/${esc(r[k])}">${esc(r[k])}</a>`:fmt(r[k])}</td>`).join('')}${edit?`<td><button class="plain" data-edit="${i}">Edit</button></td>`:''}</tr>`).join('')}</table></div>`;
}
async function route(){
  const [page,id]=(location.hash.slice(1)||'dashboard').split('/');
  $('#nav').classList.remove('open');
  document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('on',a.hash=='#'+page));
  main.innerHTML='<p>Loading…</p>';
  try{
    if(page=='patient')await patient(id);
    else if(page=='search')await search(decodeURIComponent(id));
    else if(M.tables[page])await list(page);
    else await stats(page=='analytics');
  }catch(e){main.innerHTML=`<div class="panel">${esc(e.message)}</div>`}
}
async function stats(analytics,f={}){
  const d=await api('stats?'+new URLSearchParams(f));
  let h=`<h1>${analytics?'Analytics':'Dashboard'}</h1><form class="bar" id="stf">${filters(f)}<button>Apply</button></form>`;
  const book=!analytics&&M.edit.includes('appointments'), up=d.lists['Upcoming appointments'];
  if(!analytics&&up){h+=`<section class="panel" style="margin-bottom:18px"><h2>Appointments</h2>${book?`<div class="bar">${M.edit.includes('patients')?'<button id="newp">New patient: register, then book</button>':''}<button class="plain" id="olde">Registered patient: book</button></div>`:''}<h2>Upcoming</h2>${table(up)}</section>`;delete d.lists['Upcoming appointments']}
  if(!analytics)h+=`<div class="figures">${Object.entries(d.cards).map(([k,v])=>`<div>${esc(k)}<b>${Number(v).toLocaleString()}</b></div>`).join('')}</div>`;
  const keys=Object.keys(d.charts).filter(k=>analytics||/Monthly|blood|status/.test(k));
  h+='<div class="cols">';
  if(!analytics)h+=Object.entries(d.lists).map(([k,r])=>`<section><h2>${k}</h2>${table(r)}</section>`).join('');
  h+=keys.map(k=>{const r=d.charts[k],max=Math.max(...r.map(x=>+x.v),1);return `<section class="panel"><h2>${esc(k)}</h2>${r.map(x=>`<div class="row"><span>${esc(x.k)}</span><span><i style="width:${x.v/max*100}%"></i></span><span>${Number(x.v).toLocaleString()}</span></div>`).join('')||'No data for these filters.'}</section>`}).join('');
  main.innerHTML=h+'</div>';
  const booking=id=>form('appointments',null,{patient_id:id,status:'SCHEDULED'});
  if($('#newp'))$('#newp').onclick=()=>form('patients',null,{is_blood_donor:0},booking);
  if($('#olde'))$('#olde').onclick=()=>booking();
  $('#stf').onsubmit=e=>{e.preventDefault();stats(analytics,Object.fromEntries(new FormData(e.target))).catch(()=>{})};
}
async function list(t){
  const s=S[t]??={page:1,by:'',q:'',pick:'',from:'',to:''}, info=M.tables[t], edit=M.edit.includes(t);
  const attrs=[info.pk,...Object.entries(info.fields).filter(([,v])=>v!='datetime').map(([k])=>k)];
  const d=await api(`data/${t}?`+new URLSearchParams(s)), pages=Math.max(1,Math.ceil(d.total/20));
  const vals=s.by?await api(`values/${t}/${s.by}`):[];
  main.innerHTML=`<h1 style="text-transform:capitalize">${title(t)}</h1><form class="panel find" id="ff">
  <label>Search by<select name="by"><option value="">All attributes</option>${attrs.map(a=>`<option value="${a}" ${a==s.by?'selected':''}>${title(a)}</option>`).join('')}</select></label>
  <label>Search<input name="q" value="${esc(s.q)}" placeholder="Type to search"></label>
  <label class="wide">Choose from list<select name="pick" ${s.by?'':'disabled'}><option value="">${s.by?`Entire list (${vals.length})`:'Pick an attribute first'}</option>${vals.map(v=>`<option value="${esc(v.v)}" ${v.v==s.pick?'selected':''}>${esc(v.label?v.v+' · '+v.label:v.v)}</option>`).join('')}</select></label>
  ${info.date?`<label>From<input type="date" name="from" value="${esc(s.from)}"></label><label>To<input type="date" name="to" value="${esc(s.to)}"></label>`:''}
  <div class="bar wide"><button>Search</button><button type="button" class="plain" id="clear">Clear</button>${edit?'<button type="button" id="new">Add record</button>':''}
  <a href="/api/data/${t}?${new URLSearchParams({...s,export:1})}">Export CSV</a><button type="button" class="plain" onclick="print()">Print or PDF</button></div></form>
  ${table(d.rows,edit)}<div class="bar"><button class="plain" id="prev" ${s.page<=1?'disabled':''}>Previous</button><span>Page ${s.page} of ${pages}, ${d.total} records</span><button class="plain" id="next" ${s.page>=pages?'disabled':''}>Next</button></div>`;
  const go=()=>list(t).catch(()=>{}), f=$('#ff');
  f.onsubmit=e=>{e.preventDefault();Object.assign(s,Object.fromEntries(new FormData(f)),{page:1});go()};
  f.elements.by.onchange=e=>{Object.assign(s,{by:e.target.value,pick:'',q:'',page:1});go()};
  f.elements.pick.onchange=e=>{Object.assign(s,{pick:e.target.value,q:'',page:1});go()};
  $('#clear').onclick=()=>{S[t]=undefined;go()};
  $('#prev').onclick=()=>{s.page--;go()};$('#next').onclick=()=>{s.page++;go()};
  if(edit)$('#new').onclick=()=>form(t);
  main.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>form(t,d.rows[b.dataset.edit]));
  main.querySelectorAll('[data-sort]').forEach(h=>h.onclick=()=>{if(h.dataset.sort.includes('__'))return;s.dir=s.sort==h.dataset.sort&&s.dir=='asc'?'desc':'asc';s.sort=h.dataset.sort;go()});
}
async function form(t,row,preset={},done){
  const info=M.tables[t], dlg=$('#dlg');
  const opts=(list,v)=>'<option value="">Choose</option>'+list.map(o=>`<option value="${esc(o.id)}" ${o.id==v?'selected':''}>${esc(o.label)}</option>`).join('');
  let h='';
  for(const [k,type] of Object.entries(info.fields)){
    const v=row?.[k]??preset[k]??'';let c;
    if(Array.isArray(type))c=`<select name="${k}">${opts(type.map(x=>({id:x,label:x})),v)}</select>`;
    else if(type=='bool')c=`<select name="${k}">${opts([{id:1,label:'Yes'},{id:0,label:'No'}],v)}</select>`;
    else if(type.startsWith('ref:')){const l=await api('lookup/'+type.slice(4)+(k=='mother_patient_id'?'?gender=Female':t=='staff'&&type=='ref:departments'?'?all=1':''));c=`<select name="${k}">${opts(l.map(o=>({id:o.id,label:o.label+' · '+o.id})),v)}</select>`}
    else c=`<input name="${k}" type="${type=='datetime'?'datetime-local':type=='int'?'number':type}" ${type=='number'?'step="0.01"':''} value="${esc(type=='datetime'?String(v).slice(0,16):v)}">`;
    h+=`<label>${title(k)}${c.replace(/(<\w+ )/,'$1required ')}</label>`;
  }
  dlg.innerHTML=`<form><h2>${row?'Edit':'Add'} record: ${title(t)}</h2>${h}<div class="bar"><button>Save</button><button type="button" class="plain" id="cancel">Cancel</button></div></form>`;
  dlg.showModal();$('#cancel').onclick=()=>dlg.close();
  const f=dlg.querySelector('form'), dep=f.elements.dept_id, doc=f.elements.doctor_id;
  if(dep&&doc){const fill=async v=>doc.innerHTML=opts(dep.value?await api('lookup/doctors?dept='+encodeURIComponent(dep.value)):[],v);dep.onchange=()=>fill();fill(row?.doctor_id)}
  f.onsubmit=async e=>{e.preventDefault();
    if(!confirm('Save this record?'))return;
    try{const r=await api(`data/${t}`+(row?'/'+encodeURIComponent(row[info.pk]):''),row?'PUT':'POST',Object.fromEntries(new FormData(f)));dlg.close();toast('Saved '+r.id);route();if(t=='appointments'&&!row&&M.edit.includes('billing'))form('billing',null,{source_type:'APPOINTMENT',source_id:r.id,payment_status:'PENDING'});else if(done)done(r.id)}catch{}
  };
}
async function patient(id){
  const d=await api('patient/'+encodeURIComponent(id));
  main.innerHTML=`<h1>${esc(d.patient.name)}</h1><button class="plain" onclick="print()">Print or PDF</button>${table([d.patient])}`+Object.entries(d.history).map(([t,r])=>`<h2>${title(t)}</h2>${table(r)}`).join('');
}
async function search(q){
  const tables=['patients','doctors','departments','appointments','admissions','discharges','blood_bank','billing'].filter(t=>M.view.includes(t));
  const res=await Promise.all(tables.map(t=>api(`data/${t}?q=${encodeURIComponent(q)}`)));
  main.innerHTML=`<h1>Results for “${esc(q)}”</h1>`+(res.map((d,i)=>d.total?`<h2>${title(tables[i])} (${d.total})</h2>${table(d.rows.slice(0,5))}`:'').join('')||'<div class="panel">Nothing matched. Try a shorter name or an ID.</div>');
}
$('#lf').onsubmit=async e=>{e.preventDefault();try{await api('login','POST',Object.fromEntries(new FormData(e.target)));e.target.reset();start()}catch{}};
$('#out').onclick=async()=>{await api('logout','POST');location.hash='';location.reload()};
$('#menu').onclick=()=>$('#nav').classList.toggle('open');
$('#sf').onsubmit=e=>{e.preventDefault();const q=e.target.q.value.trim();if(q)location.hash='search/'+encodeURIComponent(q)};
window.onhashchange=route;
start().catch(()=>show(false));
