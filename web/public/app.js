/* ===== Control de cajones C/D — página del agente y de Coordinación =====
 * La sirve el mismo servicio que la API: todas las llamadas van a /api/<acción> en este dominio. */
'use strict';
const DIST_LEJOS_M = 80;
const COORD = 'COORDINACION';

const POCO_MOV = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ===== Estado ===== */
const S = {
  base: lsGet('base'), pin: lsGet('pin'), cuit: lsGet('cuit'), zona: lsGet('zona'),
  cajones: [], hoy: {}, services: {}, pos: null, filtro: 'pend', circuito: '', sel: null, estado: null, srv: false
};
const $ = id => document.getElementById(id);

function lsGet(k){ try{ return localStorage.getItem('cyd_'+k) || ''; }catch(e){ return ''; } }
function lsSet(k,v){ try{ localStorage.setItem('cyd_'+k, v); }catch(e){} }
function cola(){ try{ return JSON.parse(localStorage.getItem('cyd_cola')||'[]'); }catch(e){ return []; } }
function guardarCola(c){ try{ localStorage.setItem('cyd_cola', JSON.stringify(c)); }catch(e){} }

/* ===== Comunicación con el servidor =====
 * Errores de negocio (PIN, CUIT, etc.) vuelven como { ok:false, error } y se muestran.
 * Si el servidor está saturado (429) o caído (5xx) se lanza un error: la cola lo reintenta más tarde. */
async function api(action, params){
  const r = await fetch('/api/'+action, action==='bases' ? {} :
    {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(params||{})});
  if (r.status===429 || r.status>=500){
    const j = await r.json().catch(()=>({}));
    const e = new Error(j.error || 'El servidor no responde. Probá en un rato.'); e.servidor = true; throw e;
  }
  return r.json();
}

/* ===== Ingreso ===== */
async function cargarBases(){
  try{
    const r = await api('bases');
    $('iBase').innerHTML = '<option value="">Elegí tu base</option><optgroup label="Bases">' + r.bases.map(b=>`<option>${esc(b)}</option>`).join('')
      + `</optgroup><optgroup label="──────────"><option value="${COORD}">Coordinación</option></optgroup>`;
    if (S.base) $('iBase').value = S.base;
  }catch(e){ $('eIngreso').textContent = 'No se pudo conectar. Revisá la señal y recargá.'; }
  $('iPin').value = S.pin; $('iCuit').value = fmtCuit(S.cuit);
}
async function entrar(){
  const base=$('iBase').value, pin=$('iPin').value.trim(), cuit=$('iCuit').value.replace(/\D/g,'');
  $('eIngreso').textContent='';
  if(!base||!pin||!cuit){ $('eIngreso').textContent='Completá base, PIN y CUIT.'; return; }
  if(!cuitValido(cuit)){ $('eIngreso').textContent='El CUIT no es válido: revisá los 11 números.'; vibrar([30,40,30]); $('iCuit').focus(); return; }
  $('bEntrar').disabled=true; $('bEntrar').textContent='Entrando…';
  try{
    if(base===COORD){
      const r = await api('resumen',{base,pin});
      if(!r.ok){ $('eIngreso').textContent=r.error||'Error'; vibrar([30,40,30]); return; }
      Object.assign(S,{base,pin,cuit}); lsSet('base',base); lsSet('pin',pin); lsSet('cuit',cuit);
      mostrarResumen(r.resumen); return;
    }
    const r = await api('cajones',{base,pin});
    if(!r.ok){ $('eIngreso').textContent=r.error||'Error'; vibrar([30,40,30]); return; }
    Object.assign(S,{base,pin,cuit,cajones:r.cajones,hoy:r.hoy||{},services:Object.assign({},r.services||{},servicesEnCola())});
    lsSet('base',base); lsSet('pin',pin); lsSet('cuit',cuit);
    mostrarLista();
  }catch(e){ $('eIngreso').textContent= e.servidor ? e.message : 'No se pudo conectar. Revisá la señal.'; }
  finally{ $('bEntrar').disabled=false; $('bEntrar').textContent='Entrar'; }
}
function salir(){
  S.cajones=[]; S.resumen=null; $('vPrincipal').classList.remove('oculto'); $('vResumen').classList.add('oculto'); $('vLista').classList.add('oculto'); $('pie').classList.add('oculto'); $('vIngreso').classList.remove('oculto');
  $('hBase').textContent='Elegí tu base para empezar'; $('hAvance').classList.add('oculto');
}

/* ===== Coordinación ===== */
function mostrarResumen(res){
  $('vIngreso').classList.add('oculto'); $('vLista').classList.add('oculto'); $('vPrincipal').classList.add('oculto'); $('vResumen').classList.remove('oculto');
  $('pie').classList.remove('oculto'); $('pieTxt').className='cola'; $('pieTxt').innerHTML='<i></i>Vista de Coordinación';
  $('hBase').textContent='Coordinación · cómo viene el día'; $('hAvance').classList.remove('oculto');
  pintarZonas(); pintarResumen(res);
}
/* Zonas comunales: Base de Despliegue N = Comuna N. */
const ZONAS = { CENTRO:[1,3,4,5,6], NORTE:[2,12,13,14,15], SUR:[7,8,9,10,11] };
const NOM_ZONA = { CENTRO:'Zona Centro', NORTE:'Zona Norte', SUR:'Zona Sur' };
function numBase(b){ const m=/(\d+)\s*$/.exec(b); return m?+m[1]:0; }
function pintarZonas(){
  if(!ZONAS[S.zona]) S.zona='';
  document.querySelectorAll('#zonas button').forEach(x=>x.classList.toggle('on',x.dataset.z===S.zona));
  moverPildora('zonas');
}
async function cargarResumen(forzar){
  const b=$('bRecalc'); b.classList.add('gira'); b.disabled=true;
  try{
    const r=await api(forzar?'recalcular':'resumen',{base:S.base,pin:S.pin});
    if(r.ok){ pintarResumen(r.resumen); if(forzar) aviso('Actualizado ✓'); }
    else aviso(r.error||'No se pudo actualizar');
  }catch(e){ aviso('Sin señal: se muestra lo último'); }
  finally{ b.classList.remove('gira'); b.disabled=false; }
}
function pintarResumen(res){
  S.resumen=res||{bases:[]};
  const z=ZONAS[S.zona];
  const bs=(S.resumen.bases||[]).filter(x=>!z || z.includes(numBase(x.base))), reales=bs;
  $('resTitulo').textContent = z ? `${NOM_ZONA[S.zona]} · comunas ${z.join(', ')}` : 'Por Base de Despliegue';
  const t={}; ['cajones','controlados_hoy','visitas_hoy','libre','ocupado_bien','infraccion','actas','visitas_lejos','services_pendientes'].concat(Object.keys(TIPO_CORTO).map(k=>'sp_'+k)).forEach(k=>t[k]=reales.reduce((a,x)=>a+(+x[k]||0),0));
  const desglose=Object.keys(TIPO_CORTO).filter(k=>t['sp_'+k]).map(k=>`<span class="pill srvp">${esc(TIPO_CORTO[k])} ${num(t['sp_'+k])}</span>`).join('');
  const pct=t.cajones? Math.round(1000*t.controlados_hoy/t.cajones)/10 : 0;
  $('resHora').textContent = S.resumen.actualizado ? `Actualizado a las ${S.resumen.actualizado} · se refresca solo cada 2 min` : 'Sin datos todavía';
  $('hNum').textContent = `${num(t.controlados_hoy)}/${num(t.cajones)}`;
  $('hBarra').style.transform='scaleX('+(t.cajones? t.controlados_hoy/t.cajones:0)+')';
  $('resKpis').innerHTML = `
    <div class="kpi"><b>${String(pct).replace('.',',')} %</b><span>cobertura ${z?'de la '+NOM_ZONA[S.zona]:'de la Ciudad'}</span></div>
    <div class="kpi"><b>${num(t.visitas_hoy)}</b><span>visitas registradas</span></div>
    <div class="kpi"><b>${num(t.infraccion)}</b><span>infracciones · ${num(t.actas)} actas</span></div>
    <div class="kpi"><b>${num(t.visitas_lejos)}</b><span>registradas de lejos (+80 m)</span></div>
    <div class="kpi ancho"><div class="pills" style="margin:0"><span class="pill l"><i></i>Libre ${num(t.libre)}</span><span class="pill o"><i></i>Cargando bien ${num(t.ocupado_bien)}</span><span class="pill x"><i></i>Infracción ${num(t.infraccion)}</span></div></div>
    <div class="kpi ancho"><b>${num(t.services_pendientes)}</b><span>services pendientes${z?' en la '+NOM_ZONA[S.zona]:''} (cualquier fecha)</span>${desglose?`<div class="desglose">${desglose}</div>`:''}</div>`;
  $('resBases').innerHTML = bs.length ? bs.map(x=>{
    const p=+x.cobertura_pct||0;
    return `<div class="fila-base ${x.controlados_hoy?'':'cero'}">
      <div class="fb-cab"><span class="nom">${esc(x.base)}</span><span class="pct">${String(p).replace('.',',')} %</span></div>
      <div class="fb-sub"><span>${num(x.controlados_hoy)} de ${num(x.cajones)} cajones</span><span>${x.ultima_visita?'Última visita '+esc(x.ultima_visita):'Sin visitas hoy'}</span></div>
      <div class="barra"><i style="transform:scaleX(${Math.min(1,p/100)})"></i></div>
      ${(x.visitas_hoy||+x.services_pendientes)?`<div class="pills">${x.visitas_hoy?`<span class="pill l"><i></i>${num(x.libre)}</span><span class="pill o"><i></i>${num(x.ocupado_bien)}</span><span class="pill x"><i></i>${num(x.infraccion)} · ${num(x.actas)} actas</span>${x.visitas_lejos?`<span class="pill lej">${num(x.visitas_lejos)} de lejos</span>`:''}`:''}${+x.services_pendientes?`<span class="pill srvp">${LLAVE}${num(x.services_pendientes)} ${+x.services_pendientes===1?'service pendiente':'services pendientes'}</span>`:''}</div>`:''}
    </div>`;}).join('') : '<div class="vacio"><b>Sin datos</b>Todavía no se calculó el resumen.</div>';
}
function num(n){ return (+n||0).toLocaleString('es-AR'); }
/* Descarga de CSV para la oficina (solo Coordinación; el PIN va en el cuerpo del POST, no en la URL). */
async function descargar(tipo, boton){
  boton.disabled=true;
  try{
    const r=await fetch('/api/export/'+tipo+'.csv',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({base:S.base,pin:S.pin})});
    if(!r.ok){ const j=await r.json().catch(()=>({})); aviso(j.error||'No se pudo descargar'); return; }
    const nombre=((r.headers.get('Content-Disposition')||'').match(/filename="([^"]+)"/)||[])[1]||tipo+'.csv';
    const a=document.createElement('a'); a.href=URL.createObjectURL(await r.blob()); a.download=nombre;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    aviso('Descargado ✓');
  }catch(e){ aviso('Sin señal: no se pudo descargar'); }
  finally{ boton.disabled=false; }
}

/* ===== Lista ===== */
function mostrarLista(){
  $('vPrincipal').classList.remove('oculto'); $('vIngreso').classList.add('oculto'); $('vLista').classList.remove('oculto'); $('pie').classList.remove('oculto'); $('hAvance').classList.remove('oculto');
  $('hBase').textContent = S.base + ' · CUIT ' + fmtCuit(S.cuit);
  const circ=[...new Set(S.cajones.map(c=>c.circuito).filter(Boolean))].sort();
  $('circuitos').innerHTML = circ.length>1 ? ['<button class="chip on" data-c="">Todos los circuitos</button>'].concat(circ.map(c=>`<button class="chip" data-c="${esc(c)}">Circuito ${esc(c)}</button>`)).join('') : '';
  $('circuitos').classList.toggle('oculto', circ.length<=1);
  moverPildora(); pedirGps(); pintar(); enviarCola();
}
function distancia(a1,o1,a2,o2){
  const R=6371000,r=Math.PI/180,dA=(a2-a1)*r,dO=(o2-o1)*r;
  const x=Math.sin(dA/2)**2+Math.cos(a1*r)*Math.cos(a2*r)*Math.sin(dO/2)**2;
  return 2*R*Math.asin(Math.sqrt(x));
}
function fmtDist(m){ return m==null?'':(m<1000?Math.round(m)+' m':(m/1000).toFixed(1).replace('.',',')+' km'); }
const NOMBRE={libre:'Libre',ocupado_bien:'Cargando bien',infraccion:'Infracción'};
const TILDE='<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const CHEV='<svg class="chev" viewBox="0 0 8 14"><path d="M1 1l6 6-6 6"/></svg>';
const LLAVE_PATH='<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>';
const LLAVE='<svg viewBox="0 0 24 24" aria-hidden="true">'+LLAVE_PATH+'</svg>';
const MARCA_SRV='<svg class="srv-mk" viewBox="0 0 24 24" role="img" aria-label="Service pendiente"><title>Service pendiente</title>'+LLAVE_PATH+'</svg>';
/* Textos cortos de los tipos de service (para Coordinación). Las claves son las mismas que valida el backend. */
const TIPO_CORTO={demarcacion:'Demarcación',cartel:'Cartel',obstruccion:'Obstrucción',ubicacion:'Mal ubicado o inexistente',otro:'Otro'};

function pintar(){
  const total=S.cajones.length, hechos=S.cajones.filter(c=>S.hoy[c.id]).length;
  $('hNum').textContent = `${hechos}/${total}`;
  $('hBarra').style.transform = 'scaleX('+(total? hechos/total : 0)+')';
  let l = S.cajones.map(c=>Object.assign({},c,{d:S.pos?distancia(S.pos.lat,S.pos.lng,c.lat,c.lng):null}));
  if(S.circuito) l=l.filter(c=>c.circuito===S.circuito);
  if(S.filtro==='pend') l=l.filter(c=>!S.hoy[c.id]);
  l.sort((a,b)=>(a.d??1e9)-(b.d??1e9) || a.direccion.localeCompare(b.direccion));
  $('lista').innerHTML = l.length ? '<div class="grupo">'+l.map(c=>{
    const h=S.hoy[c.id];
    return `<button class="caj ${h?h.estado:''}" data-id="${esc(c.id)}">
      <span class="est-ico">${h?TILDE:''}</span>
      <div><div class="dir">${esc(c.direccion)}${S.services[c.id]?MARCA_SRV:''}</div>
      <div class="meta">${h?`${NOMBRE[h.estado]} · ${h.hora}`:`${c.circuito?'Circuito '+esc(c.circuito)+' · ':''}${esc(c.horario)}`}</div></div>
      <div class="dist">${fmtDist(c.d)}</div>${CHEV}</button>`;
  }).join('')+'</div>' : `<div class="card vacio">${S.filtro==='pend'&&total?'<b>¡Listo por hoy!</b>Todos los cajones de esta vista ya se controlaron.':'<b>Sin cajones</b>No hay cajones cargados para esta base.'}</div>`;
  const q=cola().length;
  $('pieTxt').className='cola'+(q?' pend':'');
  $('pieTxt').innerHTML = '<i></i>'+(q ? `${q} por enviar · esperando señal` : 'Todo enviado');
}
function moverPildora(id='filtros'){
  const on=document.querySelector(`#${id} button.on`), pil=document.querySelector(`#${id} .pil`);
  if(!on||!on.offsetWidth) return;
  pil.style.width=on.offsetWidth+'px'; pil.style.transform=`translateX(${on.offsetLeft-2}px)`;
}

/* ===== GPS ===== */
function pedirGps(){
  const g=$('gps');
  if(!navigator.geolocation){ g.className='gps mal'; $('gpsTxt').textContent='Este teléfono no da ubicación'; return; }
  $('gpsTxt').textContent='Buscando ubicación…';
  navigator.geolocation.getCurrentPosition(p=>{
    S.pos={lat:p.coords.latitude,lng:p.coords.longitude,acc:Math.round(p.coords.accuracy),t:Date.now()};
    g.className='gps ok'; $('gpsTxt').textContent=`Ubicación tomada · ±${S.pos.acc} m`; pintar();
  },err=>{
    g.className='gps mal';
    $('gpsTxt').textContent = err.code===1 ? 'Ubicación bloqueada: activala para este sitio' : 'No se pudo tomar la ubicación';
  },{enableHighAccuracy:true,timeout:15000,maximumAge:20000});
}

/* ===== Hoja inferior con resorte (interrumpible, se arrastra con el dedo) ===== */
const H={y:0,v:0,dest:0,raf:0,alto:0,abierta:false,cerrada:true};
function altoHoja(){ return $('hoja').getBoundingClientRect().height + 40; }
function ponerY(y){
  H.y=y; $('hoja').style.transform=`translateY(${y}px)`;
  $('scrim').style.opacity = Math.max(0, Math.min(1, 1 - y/(H.alto||1)));
}
/* Resorte críticamente amortiguado (sin rebote) con "respuesta" en segundos; arranca desde la posición y velocidad actuales. */
function resorte(dest, {respuesta=.35, amort=1, alFinal}={}){
  cancelAnimationFrame(H.raf); H.dest=dest;
  if(POCO_MOV){ ponerY(dest); alFinal&&alFinal(); return; }
  const w=2*Math.PI/respuesta, k=w*w, c=2*amort*w;
  let t0=performance.now();
  const paso=(t)=>{
    let dt=Math.min(.032,(t-t0)/1000); t0=t;
    const a=-k*(H.y-dest)-c*H.v; H.v+=a*dt; ponerY(H.y+H.v*dt);
    if(Math.abs(H.v)<5 && Math.abs(H.y-dest)<.5){ H.v=0; ponerY(dest); alFinal&&alFinal(); return; }
    H.raf=requestAnimationFrame(paso);
  };
  H.raf=requestAnimationFrame(paso);
}
function mostrarHoja(){
  const h=$('hoja'); H.abierta=true;
  h.style.transform='translateY(110%)'; h.offsetHeight; H.alto=altoHoja();
  if(H.cerrada){ ponerY(H.alto); H.cerrada=false; }
  H.v=0; $('scrim').style.pointerEvents='auto'; resorte(0,{respuesta:.38});
}
function cerrar(vel=0){
  if(!H.abierta) return; H.abierta=false;
  document.activeElement && document.activeElement.blur && document.activeElement.blur();
  H.alto=altoHoja(); H.v=vel; $('scrim').style.pointerEvents='none';
  resorte(H.alto,{respuesta:.32,alFinal:()=>{ $('hoja').style.transform='translateY(110%)'; H.cerrada=true; }});
}
/* Arrastre: sigue al dedo 1:1, resiste hacia arriba, decide cerrar o volver según hacia dónde iba el gesto. */
(function(){
  const h=$('hoja'); let ini=null, hist=[];
  h.addEventListener('pointerdown',e=>{
    if(!H.abierta) return;
    const enAsa = e.target.closest('#asa') || (h.scrollTop<=0 && !e.target.closest('input,textarea,select,button'));
    if(!enAsa) return;
    ini={py:e.clientY, y0:H.y, id:e.pointerId, activo:false}; hist=[{y:e.clientY,t:e.timeStamp}];
  });
  h.addEventListener('pointermove',e=>{
    if(!ini||e.pointerId!==ini.id) return;
    const dy=e.clientY-ini.py;
    if(!ini.activo){ if(Math.abs(dy)<8) return; ini.activo=true; cancelAnimationFrame(H.raf); h.setPointerCapture(e.pointerId); ini.py=e.clientY; ini.y0=H.y; }
    let y=ini.y0+(e.clientY-ini.py);
    if(y<0){ const d=H.alto||600; y=-(-y*d*.55)/(d+.55*-y); }
    ponerY(y); hist.push({y:e.clientY,t:e.timeStamp}); if(hist.length>6) hist.shift();
  });
  const fin=e=>{
    if(!ini) return; const act=ini.activo; ini=null; if(!act) return;
    const a=hist[0], b=hist[hist.length-1]; const v = b&&a&&b.t>a.t ? (b.y-a.y)/((b.t-a.t)/1000) : 0;
    const proy = H.y + (v/1000)*.998/(1-.998);
    if(proy > H.alto*.45 || v>900) cerrar(v); else { H.v=v; resorte(0,{respuesta:.3,amort:.85}); }
  };
  h.addEventListener('pointerup',fin); h.addEventListener('pointercancel',fin);
})();

/* ===== Registrar ===== */
function abrir(id){
  const c=S.cajones.find(x=>x.id===id); if(!c) return;
  S.sel=c; S.estado=null;
  $('mDir').textContent=c.direccion;
  $('mMeta').textContent=(c.circuito?'Circuito '+c.circuito+' · ':'')+c.horario;
  document.querySelectorAll('.est').forEach(b=>b.classList.remove('sel'));
  $('mActa').classList.remove('on'); $('iActa').value=''; $('iObs').value=''; $('eModal').textContent='';
  abrirSrv(false); document.querySelectorAll('input[name=srvTipo]').forEach(x=>x.checked=false); $('iSrvCom').value=''; actualizarSrvCom();
  let aviso='';
  if(S.hoy[id]) aviso=`Ya se controló hoy a las ${S.hoy[id].hora} (${NOMBRE[S.hoy[id].estado]}). Podés registrar otra pasada.`;
  else if(!S.pos) aviso='Sin ubicación: el registro queda marcado "sin GPS".';
  else { const d=distancia(S.pos.lat,S.pos.lng,c.lat,c.lng);
    if(d>DIST_LEJOS_M) aviso=`Estás a ${fmtDist(d)} de este cajón. Si ya llegaste, tocá "Actualizar". Si guardás igual, queda marcado como registrado de lejos.`; }
  if(S.services[id]) aviso=(aviso?aviso+' ':'')+'Este cajón ya tiene un service pendiente.';
  $('mAvisoTxt').textContent=aviso; $('mAviso').classList.toggle('oculto',!aviso);
  $('hoja').scrollTop=0; mostrarHoja(); pedirGps();
}
function elegir(e){
  S.estado=e; document.querySelectorAll('.est').forEach(b=>b.classList.toggle('sel',b.dataset.e===e));
  $('mActa').classList.toggle('on', e==='infraccion'); vibrar(8);
  if(e==='infraccion') setTimeout(()=>$('iActa').focus(),250);
}
/* ===== Pedir service (solo o junto con la visita) ===== */
function abrirSrv(si){
  S.srv=si; $('bSrv').setAttribute('aria-expanded',si?'true':'false');
  const p=$('mSrv'); if(si) p.hidden=false;
  requestAnimationFrame(()=>p.classList.toggle('on',si));
  if(!si) setTimeout(()=>{ if(!S.srv) p.hidden=true; },300);
  if(si) setTimeout(()=>p.scrollIntoView({block:'nearest',behavior:POCO_MOV?'auto':'smooth'}),120);
}
function tiposSrv(){ return [...document.querySelectorAll('input[name=srvTipo]:checked')].map(x=>x.value); }
function actualizarSrvCom(){
  const otro=document.querySelector('input[name=srvTipo][value=otro]').checked;
  $('lSrvCom').textContent = otro ? 'Comentario del service (obligatorio con "Otro")' : 'Comentario del service (opcional)';
  $('iSrvCom').required=otro; $('cSrvCom').textContent=$('iSrvCom').value.length+'/200';
}
function nuevoUuid(){ return crypto.randomUUID?crypto.randomUUID():Date.now()+'-'+Math.random(); }
function servicesEnCola(){ const o={}; cola().forEach(r=>{ if(r.action==='service') o[r.cajon_id]=(o[r.cajon_id]||0)+1; }); return o; }

function guardar(){
  $('eModal').textContent='';
  const mal=(t,foco)=>{ $('eModal').textContent=t; vibrar([30,40,30]); foco?foco.focus():$('eModal').scrollIntoView({block:'nearest'}); };
  const tipos=S.srv?tiposSrv():[], com=$('iSrvCom').value.trim();
  if(!S.estado && !S.srv) return mal('Elegí cómo encontraste el cajón.');
  const acta=$('iActa').value.trim();
  if(S.estado==='infraccion' && !(parseInt(acta,10)>=1)) return mal('Cargá cuántas actas labraste.',$('iActa'));
  if(S.srv && !tipos.length) return mal('Marcá qué necesita el cajón, o tocá "Pedir service" para cancelarlo.');
  if(S.srv && tipos.includes('otro') && !com) return mal('Con "Otro", contá en el comentario qué pasa.',$('iSrvCom'));
  const comun={base:S.base,pin:S.pin,cuit:S.cuit,cajon_id:S.sel.id,lat:S.pos?S.pos.lat:'',lng:S.pos?S.pos.lng:'',precision_m:S.pos?S.pos.acc:'',ts_celular:new Date().toISOString()};
  const c=cola();
  if(S.estado){
    c.push(Object.assign({action:'registrar',estado:S.estado,cantidad_actas:S.estado==='infraccion'?parseInt(acta,10):'',observacion:$('iObs').value.trim(),uuid:nuevoUuid()},comun));
    // Se marca enseguida y se manda en segundo plano: si no hay señal queda en cola.
    S.hoy[S.sel.id]={estado:S.estado,hora:new Date().toTimeString().slice(0,5)};
  }
  if(S.srv){
    c.push(Object.assign({action:'service',tipos:tipos,comentario:com.slice(0,200),uuid:nuevoUuid()},comun));
    S.services[S.sel.id]=(S.services[S.sel.id]||0)+1;
  }
  guardarCola(c);
  vibrar(15); cerrar(); pintar(); aviso(S.estado&&S.srv?'Guardado y service pedido ✓':(S.srv?'Service pedido ✓':'Guardado ✓')); enviarCola();
}
let enviando=false;
async function enviarCola(){
  if(enviando) return; enviando=true;
  try{
    let c=cola();
    while(c.length){
      const acc=c[0].action||'registrar';   // la cola guarda visitas y pedidos de service; cada uno lleva su uuid
      const r=await api(acc,c[0]).catch(()=>null);
      if(!r) break;                          // sin señal: se reintenta después
      if(!r.ok) aviso((acc==='service'?'No se guardó un pedido de service: ':'No se guardó un registro: ')+(r.error||'error'));
      c=cola(); c.shift(); guardarCola(c);
    }
  } finally { enviando=false; if(S.cajones.length) pintar(); }
}
async function refrescarHoy(){
  if(!S.base||!S.cajones.length) return;
  try{ const r=await api('hoy',{base:S.base,pin:S.pin}); if(r.ok){ S.hoy=Object.assign({},r.hoy, S.hoy); if(r.services) S.services=Object.assign({},r.services,servicesEnCola()); pintar(); } }catch(e){}
}

/* ===== Utilidades y eventos ===== */
function esc(s){ return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m])); }
/* CUIT: 11 números con dígito verificador (módulo 11). */
function cuitValido(c){
  if(!/^\d{11}$/.test(c)) return false;
  const w=[5,4,3,2,7,6,5,4,3,2]; let s=0; for(let i=0;i<10;i++) s+=+c[i]*w[i];
  let v=11-(s%11); if(v===11) v=0; if(v===10) return false; return v===+c[10];
}
function fmtCuit(c){ c=String(c||'').replace(/\D/g,''); return c.length===11? c.slice(0,2)+'-'+c.slice(2,10)+'-'+c.slice(10) : c; }
function vibrar(p){ try{ navigator.vibrate && navigator.vibrate(p); }catch(e){} }
let tt; function aviso(t){ const e=$('toast'); e.textContent=t; e.classList.add('on'); clearTimeout(tt); tt=setTimeout(()=>e.classList.remove('on'),2400); }

$('bEntrar').onclick=entrar;
$('bSalir').onclick=salir;
$('bGps').onclick=pedirGps;
$('bCancelar').onclick=()=>cerrar();
$('bGuardar').onclick=guardar;
$('bSrv').onclick=()=>{ abrirSrv(!S.srv); vibrar(8); };
document.querySelectorAll('input[name=srvTipo]').forEach(x=>x.onchange=actualizarSrvCom);
$('iSrvCom').oninput=actualizarSrvCom;
$('scrim').onclick=()=>cerrar();
document.addEventListener('keydown',e=>{ if(e.key==='Escape') cerrar(); });
document.querySelectorAll('.est').forEach(b=>b.onclick=()=>elegir(b.dataset.e));
$('lista').onclick=e=>{ const b=e.target.closest('.caj'); if(b) abrir(b.dataset.id); };
$('filtros').onclick=e=>{ const b=e.target.closest('button'); if(!b) return; S.filtro=b.dataset.f; document.querySelectorAll('#filtros button').forEach(x=>x.classList.toggle('on',x===b)); moverPildora(); pintar(); };
$('circuitos').onclick=e=>{ const b=e.target.closest('.chip'); if(!b) return; S.circuito=b.dataset.c; document.querySelectorAll('#circuitos .chip').forEach(x=>x.classList.toggle('on',x===b)); pintar(); };
addEventListener('scroll',()=>$('cab').classList.toggle('sombra',scrollY>4),{passive:true});
addEventListener('resize',()=>{ moverPildora(); moverPildora('zonas'); });
window.addEventListener('online',enviarCola);
setInterval(()=>{ enviarCola(); refrescarHoy(); },60000);
setInterval(()=>{ if(S.resumen && !document.hidden) cargarResumen(); },120000);
$('bRecalc').onclick=()=>cargarResumen(true);
$('exportar').onclick=e=>{ const b=e.target.closest('button[data-x]'); if(b) descargar(b.dataset.x,b); };
$('zonas').onclick=e=>{ const b=e.target.closest('button'); if(!b) return; S.zona=b.dataset.z; lsSet('zona',S.zona); pintarZonas(); vibrar(8); if(S.resumen) pintarResumen(S.resumen); };
document.addEventListener('visibilitychange',()=>{ if(!document.hidden && S.cajones.length){ pedirGps(); refrescarHoy(); } });

cargarBases();
