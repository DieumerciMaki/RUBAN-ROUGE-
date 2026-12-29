const $=(selector,root=document)=>root.querySelector(selector);
const $$=(selector,root=document)=>[...root.querySelectorAll(selector)];
const escapeHtml=value=>String(value??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
// Calcul local : aucune synchronisation avec le compte en jeu.
const plan=$('#deposit-plan');
function previewDeposit(){
  const {banked,held}=plan.elements;
  const bar=$('progress',plan), text=$('output',plan);
  if(!banked.validity.valid||!held.validity.valid){
    bar.value=0;
    text.textContent='Entre des nombres entiers (0 à 100 déposées, 0 à 999 en poche).';
    return;
  }
  const deposit=banked.valueAsNumber, pocket=held.valueAsNumber;
  bar.value=Math.min(100,deposit+pocket);
  text.textContent=deposit===100?'Objectif atteint.':bar.value===100?
    'Dépose maintenant : il ne te manque que '+(100-deposit)+' pièce(s) pour gagner.':
    'Après dépôt : '+bar.value+'/100 · Encore '+(100-bar.value)+' pièce(s) à trouver et déposer.';
}
plan.addEventListener('submit',event=>event.preventDefault());
plan.addEventListener('input',previewDeposit);
plan.addEventListener('reset',()=>setTimeout(previewDeposit,0));
document.getElementById('year').textContent=new Date().getFullYear();
// Le temps de jeu s’applique au match en Point stratégique et à la manche ailleurs.
const lobby=$('#lobby-check');
const rules={hp:[250,600],ct:[3,90],sd:[9,120]};
const fields=lobby.elements;
const outcome=$('output',lobby);
function configureLobby(){
  const mode=fields.mode.value;
  $('#score-label').textContent=mode==='hp'?'Score limite':'Manches gagnantes';
  $('#time-label').textContent=mode==='hp'?'Durée (s)':'Manche (s)';
  const extra=$('fieldset',lobby);
  extra.hidden=extra.disabled=mode!=='sd';
  fields.cap.required=mode==='sd';
  outcome.textContent='';
}
fields.mode.onchange=()=>{
  fields.score.value=fields.seconds.value=fields.cap.value='';
  fields.overtime.checked=false;
  configureLobby();
};
configureLobby();
lobby.oninput=()=>{outcome.textContent=''};
lobby.onsubmit=e=>{
  e.preventDefault();
  const mode=fields.mode.value;
  const [score,seconds]=rules[mode], changes=[];
  if(fields.score.valueAsNumber!==score)changes.push($('#score-label').textContent+' → '+score);
  if(fields.seconds.valueAsNumber!==seconds)changes.push($('#time-label').textContent+' → '+seconds);
  if(!fields.invites.checked)changes.push('Autorise les invitations.');
  if(mode==='sd'){
    if(!fields.overtime.checked)changes.push('Active les prolongations.');
    if(fields.cap.valueAsNumber!==20)changes.push('Plafond des prolongations → 20');
  }
  outcome.dataset.ok=String(!changes.length);
  outcome.textContent=changes.length?'À corriger\n'+changes.join('\n'):'Réglages saisis conformes pour ce mode.';
};

const menuButton=$('.menu-toggle');
const mobileNav=$('.mobile-nav');
function setMenu(open){
  mobileNav.classList.toggle('open',open);
  mobileNav.inert=!open;
  mobileNav.setAttribute('aria-hidden',String(!open));
  menuButton.setAttribute('aria-expanded',String(open));
  menuButton.setAttribute('aria-label',open?'Fermer le menu':'Ouvrir le menu');
}
menuButton.addEventListener('click',()=>setMenu(!mobileNav.classList.contains('open')));
mobileNav.addEventListener('click',event=>{if(event.target.closest('a'))setMenu(false)});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && mobileNav.classList.contains('open')){
    setMenu(false);
    menuButton.focus();
  }
});
for(const type of ['pointerdown','focusin'])document.addEventListener(type,event=>{
  if(!event.target.closest('.mobile-nav,.menu-toggle'))setMenu(false);
});
matchMedia('(max-width:1000px)').addEventListener('change',()=>setMenu(false));

if(matchMedia('(pointer:fine)').matches){
  const glow=$('.cursor-glow'), motion=matchMedia('(prefers-reduced-motion:reduce)');
  let frame,x,y;
  document.addEventListener('pointermove',event=>{
    if(motion.matches)return;
    x=event.clientX;y=event.clientY;
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      glow.style.left=x+'px';glow.style.top=y+'px';
      frame=null;
    });
  });
}
const revealObserver=window.IntersectionObserver && new IntersectionObserver(entries=>entries.forEach(entry=>{if(entry.isIntersecting){entry.target.classList.add('visible');revealObserver.unobserve(entry.target)}}),{threshold:.12});
for(const element of $$('.reveal')){
  if(revealObserver)revealObserver.observe(element);
  else element.classList.add('visible');
}

let publicData={people:[],events:[],results:[]};
let rosterUnavailable=false;
const OFFICIAL_STAFF=[{pseudo:'MOBUTU R><R',role:'ADMIN SUPRÊME',nat:'',color:'#f02b35',is_admin:true}];
let loadingFeed=false;
async function loadPublicData(){
  // Les boutons de l’effectif et du palmarès relancent le même chargement.
  if(loadingFeed)return;
  loadingFeed=true;
  // Une panne du flux ne doit pas obliger à recharger toute la page.
  const alert=$('#feed-alert');
  const retry=$('button',alert);
  retry.disabled=true;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),15000);
  try{
    const response=await fetch('/api/public',{signal:controller.signal});
    if(!response.ok)throw new Error('Service indisponible');
    publicData=await response.json();
    if(!Array.isArray(publicData.people)||!Array.isArray(publicData.events))throw new Error('Flux incomplet');
    rosterUnavailable=false;
    // Une sélection faite pendant le chargement reste prioritaire.
    renderPeople($('.tabs .active').dataset.tab);renderEvents();renderResults();
    alert.hidden=true;
  }catch(error){
    alert.hidden=false;
    publicData={people:[],events:[],results:[]};
    rosterUnavailable=true;
    renderPeople($('.tabs .active').dataset.tab);
    $('#event-list').textContent='Calendrier indisponible pour le moment.';
    $('.events-choice').hidden=true;
    for(const lane of $$('.public-result-empty'))lane.textContent='Résultats indisponibles pour le moment.';
  }finally{
    clearTimeout(timer);
    retry.disabled=false;
    loadingFeed=false;
  }
}

// La délégation reste active même après une actualisation du palmarès.
const viewer=$('#capture-viewer');
let currentCapture;
// Les erreurs de chargement des images ne remontent pas en phase de propagation.
$('#public-results').addEventListener('error',e=>{
  if(!e.target.matches('.result-media img'))return;
  const fallback=document.createElement('div');
  fallback.className='result-monogram';
  fallback.textContent='R><R';
  $('.view-capture',e.target.parentElement)?.remove();
  e.target.replaceWith(fallback);
},true);
$('#public-results').addEventListener('click',event=>{
  const trigger=event.target.closest('.view-capture');
  if(!trigger)return;
  currentCapture=trigger;
  const captures=$$('.view-capture');
  const single=captures.length<2;
  $('#capture-prev').hidden=$('#capture-next').hidden=single;
  const source=$('img',trigger.parentElement);
  const image=$('img',viewer);
  const card=trigger.closest('.public-result-card');
  $('#capture-caption').textContent=(single?'':(captures.indexOf(trigger)+1)+' / '+captures.length+' · ')+$('h3',card).textContent+' · '+$('.result-copy small',card).textContent;
  image.alt=source.alt;
  image.src=source.src;
  if(!viewer.open)viewer.showModal();
});
viewer.addEventListener('close',()=>$('img',viewer).removeAttribute('src'));
function browseCapture(delta){
  const list=$$('.view-capture');
  const index=list.indexOf(currentCapture);
  if(list.length)list[(index+delta+list.length)%list.length].click();
}
let swipeStart;
viewer.addEventListener('touchstart',e=>{
  swipeStart=e.touches.length===1?e.touches[0]:null;
},{passive:true});
viewer.addEventListener('touchend',e=>{
  const start=swipeStart;
  swipeStart=null;
  if(!start||e.touches.length||window.visualViewport?.scale>1)return;
  const end=e.changedTouches[0];
  const dx=end.clientX-start.clientX;
  if(Math.abs(dx)>55&&Math.abs(dx)>2*Math.abs(end.clientY-start.clientY))browseCapture(dx<0?1:-1);
},{passive:true});
$('#capture-prev').onclick=()=>browseCapture(-1);
$('#capture-next').onclick=()=>browseCapture(1);
viewer.addEventListener('keydown',event=>{
  if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
    event.preventDefault();
    browseCapture(event.key==='ArrowLeft'?-1:1);
  }
});
function renderResults(){
  const root=$('#public-results'),results=publicData.results||[];
  // Les dégâts complètent les éliminations en BR, les assistances restent visibles en MJ.
  const dateLabel=value=>{
    const date=new Date(value+'T12:00:00');
    if(Number.isNaN(date.getTime()))return 'Date à confirmer';
    return date.toLocaleDateString('fr-FR',{day:'2-digit',month:'long',year:'numeric'});
  };
  const card=result=>{const kd=Number(result.deaths)?(Number(result.kills)/Number(result.deaths)).toFixed(2):Number(result.kills).toFixed(2);return `<article class="public-result-card reveal visible"><div class="result-media">${result.result_screenshot?`<button class="view-capture" aria-label="Agrandir la capture de ${escapeHtml(result.result_title||result.name)}">Agrandir ↗</button><img loading="lazy" src="${escapeHtml(result.result_screenshot)}" alt="Capture officielle — ${escapeHtml(result.result_title||result.name)}">`:`<div class="result-monogram">R&gt;&lt;R</div>`}<span>${escapeHtml(result.squad||result.division)} · ${escapeHtml((result.type||'MATCH').toUpperCase())}</span></div><div class="result-copy"><small>${dateLabel(result.date)}</small><h3>${escapeHtml(result.result_title||result.name)}</h3><p>${escapeHtml(result.result_summary||'Rapport officiel Red Ribbon.')}</p><div class="result-stats"><div><b>${Number(result.participants||0)}</b><span>JOUEURS</span></div><div><b>${Number(result.kills||0)}</b><span>KILLS</span></div><div><b>${kd}</b><span>K/D</span></div><div><b>${Number((result.division==='BR'?result.damage:result.assists)||0)}</b><span>${result.division==='BR'?'DÉGÂTS':'ASSISTS'}</span></div></div>${result.mvp?`<div class="result-mvp"><span>MVP</span><strong>${escapeHtml(result.mvp.replace(/\s+R><R$/i,''))}</strong></div>`:''}</div></article>`};
  const lanes=[['MJ','DIVISION 01','MULTIJOUEUR'],['BR','DIVISION 02','BATTLE ROYALE']];
  root.innerHTML=lanes.map(([division,index,title])=>{const divisionResults=results.filter(result=>(result.division||'MJ').toUpperCase()===division);return `<section class="result-lane ${division==='BR'?'br':''}"><header><div><span>${index}</span><h3>${title}</h3></div><b>${division}</b></header><div class="result-lane-grid">${divisionResults.length?divisionResults.map(card).join(''):`<div class="public-result-empty"><strong>Palmarès ${division} en construction.</strong><span>Les prochains rapports officiels apparaîtront ici.</span></div>`}</div></section>`}).join('')
}

function category(person){if((person.division||'').toUpperCase()==='BR')return 'br';if((person.division||'').toUpperCase()==='MJ')return 'mp';const role=(person.role||'').toLowerCase();if(/battle|\bbr\b/.test(role))return 'br';if(/multi|\bmj\b|\bmp\b|slayer|sniper|flex|support|igl/.test(role))return 'mp';return 'member'}
function initials(name){
  const parts=name.replace(/\s*R><R\s*$/i,'').trim().split(/\s+/).slice(0,2);
  // Un emoji ou une lettre accentuée peut occuper plusieurs unités UTF-16.
  const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter('fr'):null;
  return parts.map(part=>segmenter?[...segmenter.segment(part)][0]?.segment:Array.from(part)[0]).join('').toUpperCase()||'RR';
}
// Uniformiser les accents pour que « equipe » retrouve aussi « Équipe ».
const searchable=value=>value.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const search=$('#roster-search');
search.addEventListener('input',()=>renderPeople($('.tabs .active').dataset.tab));
const squadFilter=$('#squad-filter');
squadFilter.onchange=()=>renderPeople($('.tabs .active').dataset.tab);
const rosterOrder=$('#roster-order');
rosterOrder.onchange=squadFilter.onchange;
$('#roster-reset').onclick=()=>{
  rosterOrder.value='';squadFilter.value='';search.value='';
  renderPeople($('.tabs .active').dataset.tab);
  search.focus();
};
function renderPeople(tab){
  const roster=tab==='staff'?OFFICIAL_STAFF:publicData.people.filter(person=>category(person)===tab);
  const query=searchable(search.value.trim());
  $('.roster-search').hidden=tab==='staff'||!roster.length;
  const squads=[...new Set(roster.map(p=>p.squad).filter(Boolean))].sort();
  const previous=squadFilter.value;
  squadFilter.replaceChildren(new Option('Toutes les équipes',''),...squads.map(name=>new Option(name,name)));
  if(squads.includes(previous))squadFilter.value=previous;
  squadFilter.hidden=squads.length<2;
  $('.roster-controls').hidden=tab==='staff'||!roster.length;
  // Chaque mot peut correspondre à un champ différent de la même fiche.
  const tokens=query.split(/\s+/);
  const people=roster.filter(p=>{
    if(squadFilter.value && p.squad!==squadFilter.value)return false;
    const profile=searchable([p.pseudo,p.squad,p.role,p.nat].join(' '));
    return tokens.every(word=>profile.includes(word));
  });
  const sortKey=rosterOrder.value;
  if(sortKey)people.sort((a,b)=>String(a[sortKey]||'').localeCompare(b[sortKey]||'','fr',{numeric:true}));
  $('.roster-search output').textContent=people.length+' sur '+roster.length+' profil'+(roster.length>1?'s':'');
  if(rosterUnavailable&&tab!=='staff'){
    const grid=$('#people-grid');
    grid.textContent='Effectif indisponible. ';
    const retry=document.createElement('button');
    retry.type='button';retry.textContent='Réessayer';
    retry.onclick=()=>{retry.disabled=true;loadPublicData()};
    grid.append(retry);
    return;
  }
  if(!people.length&&roster.length){
    $('#people-grid').textContent='Aucun joueur trouvé. Essaie un autre pseudo, pays ou rôle.';
    return;
  }
  if(!people.length){$('#people-grid').innerHTML=`<div class="empty-roster"><div><strong>Roster ${tab==="mp"?"MJ":"BR"} en préparation</strong><p>La composition officielle sera publiée ici dès sa validation. Tu peux déjà proposer ton profil au staff.</p><a class="text-link" href="#recrutement">Déposer une candidature ↗</a></div></div>`;
    $('.empty-roster a').onclick=()=>{
      division.value=tab.toUpperCase();
      suggestRoles();
    };
    return;
  }
  // Un champ de couleur ne doit pas pouvoir ajouter de propriétés CSS.
  const accent=value=>/^#[0-9a-f]{6}$/i.test(value)?value:'#f02b35';
  $('#people-grid').innerHTML=people.map(person=>`<article class="person-card" style="--person-color:${accent(person.color)}"><div class="person-avatar">${escapeHtml(initials(person.pseudo))}</div><div class="person-meta"><small>${tab==='staff'?'DIRECTION':escapeHtml(person.squad||'ROSTER '+tab.toUpperCase())}</small><h3>${escapeHtml(person.pseudo)}</h3><p>${escapeHtml(person.role||'Membre')}${person.nat?' · '+escapeHtml(person.nat):''}</p></div></article>`).join('')
}
const tabs=$$('.tabs button');
function activateRoster(tab){
  search.value="";
  squadFilter.value="";
  tabs.forEach(item=>{
    const active=item===tab;
    item.classList.toggle('active',active);
    item.setAttribute('aria-selected',String(active));
    item.tabIndex=active?0:-1;
  });
  $('#people-grid').setAttribute('aria-labelledby',tab.id);
  renderPeople(tab.dataset.tab);
}
tabs.forEach((tab,index)=>{
  tab.id='tab-'+tab.dataset.tab;
  tab.setAttribute('role','tab');
  tab.setAttribute('aria-controls','people-grid');
  tab.addEventListener('click',()=>activateRoster(tab));
  tab.addEventListener('keydown',e=>{
    // Les flèches parcourent la liste en boucle, sans déplacer la page.
    const next={ArrowRight:index+1,ArrowLeft:index-1,Home:0,End:tabs.length-1}[e.key];
    if(!Number.isInteger(next))return;
    e.preventDefault();
    const target=tabs[(next+tabs.length)%tabs.length];
    activateRoster(target);
    target.focus();
  });
});
activateRoster(tabs[0]);
for(const link of $$('[data-roster]')){
  link.onclick=()=>activateRoster(tabs.find(tab=>tab.dataset.tab===link.dataset.roster));
}

const eventDivision=$('#event-division');
eventDivision.onchange=renderEvents;
function renderEvents(){
  $('.events-choice').hidden=!publicData.events.length;
  if(!publicData.events.length){$('#event-list').innerHTML='<div class="event-row"><span>—</span><div><small>CALENDRIER</small><strong>Prochaines activités à venir</strong></div></div>';return}
  // Aucune conversion de fuseau : conserver l’heure saisie par le capitaine.
  const labels={scrim:'SCRIM',tournament:'TOURNOI',league:'LIGUE / RÉUNION'};
  const now=new Date();
  const fixtures=publicData.events.filter(e=>!eventDivision.value||eventDivision.value===e.division);
  if(!fixtures.length){
    $('#event-list').textContent='Aucune opération prévue pour cette division.';
    return;
  }
  $('#event-list').innerHTML=fixtures.map((event,index)=>{const date=new Date(`${event.date}T${event.time||'00:00'}`);return `<div class="event-row"><span>${String(index+1).padStart(2,'0')}</span><div><small>${date.toDateString()===now.toDateString()?'AUJOURD’HUI · ':''}${escapeHtml(labels[event.type]||event.type)}${event.squad?' · '+escapeHtml(event.squad):''}</small><strong>${escapeHtml(event.name)}</strong></div><time datetime="${escapeHtml(event.date)}T${escapeHtml(event.time||'00:00')}">${Number.isNaN(date.getTime())?'Date à confirmer':date.toLocaleDateString('fr-FR',{day:'2-digit',month:'short',year:'numeric'})} · ${escapeHtml(event.time||'—')}</time></div>`}).join('')
}
const division=$('#recruit-form select[name="division"]');
function suggestRoles(){
  // Garder la saisie libre pour les profils polyvalents.
  const roles=division.value==='BR'?['Shotcaller','Entry','Support','Sniper']:
    division.value==='MP'?['IGL','Slayer','Objective','Anchor','Flex']:['IGL','Slayer','Support'];
  $('#role-options').replaceChildren(...roles.map(role=>new Option(role,role)));
}
division.addEventListener('change',suggestRoles);
$('#recruit-form').addEventListener('reset',()=>setTimeout(suggestRoles,0));
const message=$('#recruit-form textarea[name="message"]');
function showSpace(){
  const remaining=message.maxLength-message.value.length;
  $('#message-room').textContent=remaining+' / '+message.maxLength+' caractères restants';
}
message.addEventListener('input',showSpace);
message.form.addEventListener('reset',()=>setTimeout(showSpace,0));
showSpace();
$$('[data-division]').forEach(link=>link.addEventListener('click',()=>{
  division.value=link.dataset.division;
  suggestRoles();
}));
suggestRoles();

// Un champ ne contenant que des espaces satisfait « required » mais pas le serveur.
for(const field of $$('#recruit-form input[name][required]')){
  field.addEventListener('input',()=>field.setCustomValidity(''));
}
$('#recruit-form').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget;const button=$('.submit-btn',form);
  if(button.disabled)return;
  for(const field of $$('input[name][required]',form)){
    if(field.value.trim())continue;
    field.setCustomValidity('Merci de renseigner ce champ.');
    field.reportValidity();
    return;
  }
  const status=$('#form-status');status.className='form-status';status.textContent='Transmission en cours…';button.disabled=true;
  const controller=new AbortController();
  // Une réponse tardive peut cacher un enregistrement réussi. Ne jamais renvoyer automatiquement.
  const timeout=setTimeout(()=>controller.abort(),20000);
  try{
    const payload=Object.fromEntries(new FormData(form));
    const response=await fetch('/api/public/applications',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:controller.signal
    });
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'Envoi impossible');
    if(typeof data?.message!=='string'||!data.message.trim())throw new Error('Envoi non confirmé. Vérifie auprès du staff avant de renvoyer.');
    status.textContent=data.message;
    // Ne pas effacer les retouches effectuées pendant la requête.
    if(Object.entries(payload).every(([key,value])=>form.elements.namedItem(key).value===value)){
      form.reset();
    }else{
      status.textContent+=' Les modifications faites pendant l’envoi restent dans le formulaire.';
      $('.consent input',form).checked=false;
    }
  }
  catch(error){
    status.classList.add('error');
    status.textContent=error instanceof TypeError||error.name==='AbortError'||error instanceof SyntaxError
      ? 'Envoi non confirmé. Tes réponses restent ici. Vérifie auprès du staff avant de renvoyer.'
      : error.message;
  }
  finally{clearTimeout(timeout);button.disabled=false}
});

$('#feed-alert button').addEventListener('click',loadPublicData);
loadPublicData();

async function initThree(){
  // Le logo statique reste visible même sans téléchargement de Three.js.
  if(!revealObserver||navigator.connection?.saveData)return;
  if(matchMedia('(prefers-reduced-motion:reduce)').matches)return;
  try{
    const THREE=await import('three');const canvas=$('#hero-canvas');const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true});renderer.setPixelRatio(Math.min(devicePixelRatio,1.8));renderer.outputColorSpace=THREE.SRGBColorSpace;
    const scene=new THREE.Scene();const camera=new THREE.PerspectiveCamera(38,1,.1,100);camera.position.set(0,0,8);
    const group=new THREE.Group();group.position.set(2.3,.15,0);scene.add(group);
    const red=new THREE.MeshPhysicalMaterial({color:0xf02b35,metalness:.4,roughness:.2,clearcoat:1,clearcoatRoughness:.15});
    const dark=new THREE.MeshStandardMaterial({color:0x151515,metalness:.9,roughness:.25});
    const ribbon=new THREE.Mesh(new THREE.TorusKnotGeometry(1.45,.23,180,20,2,3),red);ribbon.scale.set(.83,1.25,.83);group.add(ribbon);
    const core=new THREE.Mesh(new THREE.IcosahedronGeometry(1.22,1),dark);core.rotation.z=.5;group.add(core);
    const wire=new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.7,1)),new THREE.LineBasicMaterial({color:0xffffff,transparent:true,opacity:.13}));group.add(wire);
    const ring=new THREE.Mesh(new THREE.TorusGeometry(2.25,.012,8,120),new THREE.MeshBasicMaterial({color:0xf02b35,transparent:true,opacity:.42}));ring.rotation.x=1.15;ring.rotation.y=.35;group.add(ring);
    scene.add(new THREE.AmbientLight(0xffffff,1.25));const key=new THREE.PointLight(0xff2635,45,14);key.position.set(4,3,4);scene.add(key);const rim=new THREE.PointLight(0xffffff,18,12);rim.position.set(-3,-2,5);scene.add(rim);
    let pointer={x:0,y:0};window.addEventListener('pointermove',e=>{pointer.x=(e.clientX/innerWidth-.5)*.45;pointer.y=(e.clientY/innerHeight-.5)*.3});
    const resize=()=>{const rect=canvas.getBoundingClientRect();renderer.setSize(rect.width,rect.height,false);camera.aspect=rect.width/rect.height;camera.updateProjectionMatrix();group.position.x=rect.width<800?1.35:2.25};resize();window.addEventListener('resize',resize);
    const clock=new THREE.Clock();function animate(){const t=clock.getElapsedTime();group.rotation.y=t*.14+pointer.x;group.rotation.x=Math.sin(t*.32)*.12+pointer.y;ribbon.rotation.z=t*.08;core.rotation.y=-t*.12;renderer.render(scene,camera);frame=requestAnimationFrame(animate)}
    let frame=null,inView=false;
    const motion=matchMedia('(prefers-reduced-motion:reduce)');
    function syncAnimation(){
      const active=inView&&!document.hidden&&!motion.matches;
      if(active && frame===null)animate();
      else if(!active && frame!==null){
        cancelAnimationFrame(frame);
        frame=null;
      }
    }
    new IntersectionObserver(([entry])=>{
      inView=entry.isIntersecting;
      syncAnimation();
    }).observe(canvas);
    motion.addEventListener('change',syncAnimation);
    document.addEventListener('visibilitychange',syncAnimation);
  }catch(error){console.info('Mode graphique simplifié actif.')}
}
initThree();
