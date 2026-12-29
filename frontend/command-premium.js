const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=v=>String(v??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const SQUADS=['TEAM APEX','TEAM BRAVO (TB)','TEAM CHARLIE (TC)','TEAM ALPHA (TA)','ÉQUIPE SPÉCIALE BR'];
let state={user:null,players:[],events:[],attendance:[],settings:{},recruits:[],users:[],auditLogs:[]};
const titles={command:'COMMANDEMENT',performance:'PERFORMANCE',roster:'ÉQUIPES',operations:'OPÉRATIONS',attendance:'RAPPORTS DE MATCH',recruitment:'CANDIDATURES',administration:'CONTRÔLE SUPRÊME'};
const typeLabel={scrim:'SCRIM',tournament:'TOURNOI',league:'LIGUE'};
const roleLabel={admin:'ADMINISTRATEUR',vice_captain:'CAPITAINE',member:'JOUEUR'};
const statusLabel={present:'PRÉSENT',late:'RETARD',absent:'ABSENT',unknown:'NON RENSEIGNÉ'};

async function api(path,options={}){
  const response=await fetch('/api'+path,{...options,headers:{'Content-Type':'application/json',...options.headers}});
  // Une session expirée doit aussi effacer les données privées du DOM.
  if(response.status===401 && state.user && path!=='/auth/login'){
    $('#shell').hidden=true;
    activeSheet='';
    drafts.clear();
    location.reload();
    throw new Error('Session expirée');
  }
  const data=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(data?.error||'Erreur '+response.status);
  if(data===null)throw new Error('Réponse du serveur illisible');
  return data;
}
// Un ancien délai ne doit pas effacer le message suivant.
let toastTimer;
function toast(message,error=false){const el=$('#toast');el.textContent=message;el.style.borderColor=error?'#ff737b':'#f02b35';el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),error?6500:3800)}
function formatDate(value,short=false){if(!value)return '—';return new Intl.DateTimeFormat('fr-FR',short?{day:'2-digit',month:'short'}:{day:'2-digit',month:'long',year:'numeric'}).format(new Date(value+'T12:00:00'))}
function formatDuration(seconds){const n=Number(seconds||0);return n?`${Math.floor(n/60)}m ${n%60}s`:'0m'}
function canWrite(){return ['admin','vice_captain'].includes(state.user?.access_role)}
function isSupreme(){return state.user?.access_role==='admin'&&state.user.username?.toUpperCase()==='MOBUTU'}
function activePlayers(){return state.players.filter(player=>!player.is_admin)}

async function loadAdmin(){if(state.user.access_role!=='admin')return;const [recruits,users,auditLogs]=await Promise.all([api('/recruitment-applications'),api('/users'),api('/audit-logs')]);state.recruits=recruits;state.users=users;state.auditLogs=auditLogs}
async function enter(){
  const boot=await api('/bootstrap');state={...state,...boot,user:boot.user};await loadAdmin();
  $('#gate').hidden=true;$('#shell').hidden=false;$('#operator-name').textContent=state.user.display_name;
  const operatorId=state.user.username.toUpperCase();
  $('#operator-role').textContent=operatorId==='MOBUTU'?'ADMIN SUPRÊME':operatorId==='BROKMAN'?'DEV · CAPITAINE BR':operatorId==='DARK'?'CAPITAINE BR':roleLabel[state.user.access_role];
  $('#operator-scope').textContent=isSupreme()?'VISION GLOBALE':state.user.squad;
  $('#hero-name').textContent=(state.user.display_name||state.user.username).replace(/\s+R><R$/i,'');
  $('#today').textContent=new Intl.DateTimeFormat('fr-FR',{day:'2-digit',month:'short',year:'numeric'}).format(new Date()).toUpperCase();
  $$('.admin-only').forEach(el=>el.hidden=state.user.access_role!=='admin');$$('.write-only').forEach(el=>el.hidden=!canWrite());syncDivisionControls();renderAll();navigate('command');
}
async function boot(){try{state.user=await api('/me');await enter()}catch{$('#gate').hidden=false;$('#shell').hidden=true}}

$('#logout').addEventListener('click',async()=>{
  rememberSheet();
  if(sendingReport)return toast('Envoi du rapport en cours.',true);
  if(drafts.size&&!confirm('Quitter le portail et abandonner les rapports non envoyés ?'))return;
  try{
    await api('/auth/logout',{method:'POST'});
    activeSheet='';
    drafts.clear();
    location.reload();
  }catch(error){toast('Déconnexion impossible. Réessaie avant de quitter ce poste.',true)}
});
function navigate(view){if(!$('#view-'+view))return;
  if(view==='attendance' && $('#view-attendance').classList.contains('active')){
    toggleRail(false);
    return;
  }
  $$('.view').forEach(el=>el.classList.toggle('active',el.id==='view-'+view));$$('.nav-command').forEach(el=>el.classList.toggle('active',el.dataset.view===view));
  for(const link of $$('.nav-command')){
    if(link.dataset.view===view)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  const title=$('#view-title');
  title.textContent=titles[view];
  title.tabIndex=-1;
  title.focus({preventScroll:true});
  document.title=titles[view]+' · Red Ribbon';
  toggleRail(false);if(view==='performance')renderPerformance();if(view==='attendance')renderAttendance();if(view==='recruitment')renderRecruitment();if(view==='administration')renderAdmin()}
$$('.nav-command').forEach(button=>button.addEventListener('click',()=>navigate(button.dataset.view)));$$('[data-jump]').forEach(button=>button.addEventListener('click',()=>navigate(button.dataset.jump)));
document.addEventListener('click',event=>{
  if(!event.target.closest('#rail,#rail-toggle'))toggleRail(false);
});
window.matchMedia('(min-width: 1001px)').addEventListener('change',e=>{
  if(e.matches)toggleRail(false);
});
function toggleRail(open){
  $('#rail').classList.toggle('open',open);
  $('#rail-toggle').setAttribute('aria-expanded',String(open));
  if(open) $('#rail .nav-command.active')?.focus();
}
// Échap ferme en priorité la fenêtre modale active.
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && !document.querySelector('dialog[open]') && $('#rail').classList.contains('open')){
    toggleRail(false);
    $('#rail-toggle').focus();
  }
});
$('#rail-toggle').addEventListener('click',()=>toggleRail(!$('#rail').classList.contains('open')));

function renderAll(){renderCommand();renderPerformance();renderRoster();renderOperations();renderAttendance();renderRecruitment();renderAdmin()}
function renderCommand(){
  const players=activePlayers(),rates=players.map(p=>Number(p.presence||0));const rate=rates.length?Math.round(rates.reduce((a,b)=>a+b,0)/rates.length):0;const pending=state.recruits.filter(r=>r.status==='pending').length;
  $('#metric-members').textContent=players.length;$('#metric-events').textContent=state.events.length;$('#metric-rate').textContent=rate+'%';$('#metric-recruits').textContent=pending;$('#recruit-badge').textContent=pending;
  const upcoming=[...state.events].filter(e=>new Date(`${e.date}T${e.time}`)>=new Date()).sort((a,b)=>(a.date+a.time).localeCompare(b.date+b.time)).slice(0,4);
  // Hors saison, le tableau affiche les dernières rencontres jouées.
  $('#fixture-heading').textContent=upcoming.length?'PROCHAINES OPÉRATIONS':'DERNIÈRES OPÉRATIONS';
  $('#command-events').innerHTML=(upcoming.length?upcoming:state.events.slice(-4).reverse()).map(e=>`<button class="operation-line" style="width:100%;background:none;color:inherit;text-align:left;cursor:pointer;border:0" data-event-detail="${e.id}"><span class="operation-date">${esc(formatDate(e.date,true).split(' ')[0])}</span><div><strong>${esc(e.name)}</strong><small>${esc(formatDate(e.date))} / ${esc(e.time)} · ${esc(e.squad)}</small></div><span class="op-type">${esc(typeLabel[e.type]||e.type)}</span></button>`).join('')||'<div class="empty">AUCUNE OPÉRATION ENREGISTRÉE</div>';
  $('#command-roster').innerHTML=players.slice(0,5).map(p=>`<div class="member-line"><span class="member-initial">${esc(p.pseudo.charAt(0))}</span><div><strong>${esc(p.pseudo)}</strong><small>${esc(p.squad)} · ${esc(p.role)}</small></div><span class="tag">${Number(p.presence||0)}%</span></div>`).join('')||'<div class="empty">EFFECTIF VIDE</div>';
  renderPalmares();
}

function eventStats(event){const records=state.attendance.filter(r=>Number(r.event_id)===Number(event.id)&&['present','late'].includes(r.status));const sum=field=>records.reduce((total,r)=>total+Number(r[field]||0),0);const kills=sum('kills'),deaths=sum('deaths');return {records,participants:records.length,kills,deaths,assists:sum('assists'),damage:sum('damage'),objective:sum('objective_score'),revives:sum('revives'),kd:deaths?(kills/deaths).toFixed(2):kills.toFixed(2),mvp:records.find(r=>r.is_mvp)}}
function renderPalmares(){const root=$('#palmares-board');if(!root)return;
// Les six cartes ne doivent pas masquer les rapports encore à examiner.
const results=[...state.events].filter(e=>e.report_submitted_at).sort((a,b)=>(isSupreme()?a.is_published-b.is_published:0)||String(b.report_submitted_at).localeCompare(String(a.report_submitted_at))).slice(0,6);root.innerHTML=results.length?results.map(event=>{const stats=eventStats(event);return `<button class="palmares-card" data-event-detail="${event.id}">${event.result_screenshot?`<img loading="lazy" src="${esc(event.result_screenshot)}" alt="Capture du résultat ${esc(event.name)}">`:'<div class="palmares-no-image">R&gt;&lt;R</div>'}<div class="palmares-overlay"><span>${esc(event.squad)} · ${esc(typeLabel[event.type]||event.type)} · ${esc(formatDate(event.date,true))}</span><h3>${esc(event.result_title||event.name)}</h3><p>${esc(event.result_summary||`${stats.participants} joueurs · ${stats.kills} éliminations`)}</p><i class="publication-status ${event.is_published?'public':'pending'}">${event.is_published?'SITE OFFICIEL':'EN ATTENTE DE MOBUTU'}</i><b>VOIR LE RAPPORT →</b></div></button>`}).join(''):'<div class="palmares-empty"><span>ESPACE DE VALIDATION</span><strong>Les rapports envoyés par les capitaines apparaîtront ici.</strong><small>MOBUTU choisit ensuite ceux qui seront visibles sur le site officiel.</small></div>';wireEventDetails()}
function showEventStats(eventId){const event=state.events.find(e=>Number(e.id)===Number(eventId));if(!event)return;const s=eventStats(event),mvp=s.mvp?state.players.find(p=>Number(p.id)===Number(s.mvp.player_id)):null;const root=$('#event-stats-content');root.innerHTML=`<span class="micro">MATCH INTELLIGENCE / ${esc(typeLabel[event.type]||event.type)}</span><div class="event-detail-head"><div><h2>${esc(event.result_title||event.name)}</h2><p>${esc(event.result_summary||event.notes||'Aucun résumé envoyé pour cette opération.')}</p></div><time>${esc(formatDate(event.date))} · ${esc(event.time)}</time></div>${event.result_screenshot?`<img class="event-result-image" src="${esc(event.result_screenshot)}" alt="Capture du résultat">`:''}<div class="event-metrics"><article><span>JOUEURS</span><strong>${s.participants}</strong></article><article><span>KILLS</span><strong>${s.kills}</strong></article><article><span>K/D ÉQUIPE</span><strong>${s.kd}</strong></article><article><span>ASSISTS</span><strong>${s.assists}</strong></article><article><span>DÉGÂTS</span><strong>${s.damage}</strong></article><article><span>MVP</span><strong>${esc(mvp?.pseudo?.replace(/\s+R><R$/i,'')||'—')}</strong></article></div><div class="event-report-meta"><span>${event.is_published?'PUBLIÉ SUR LE SITE OFFICIEL':event.report_submitted_at?'RAPPORT INTERNE VERROUILLÉ':'EN ATTENTE DE RAPPORT'}</span><small>${event.report_submitted_by_name?`Envoyé par ${esc(event.report_submitted_by_name)} · `:''}${event.report_submitted_at?new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium',timeStyle:'short'}).format(new Date(event.report_submitted_at.replace(' ','T')+'Z')):'Pas encore envoyé'}</small></div>${isSupreme()&&event.report_submitted_at&&!event.is_published?`<div class="event-publish-control"><p>Ce rapport est encore privé. Vérifie les données avant de l’envoyer au palmarès public.</p><button class="action" data-publish-event="${event.id}">PUBLIER SUR LE SITE OFFICIEL</button></div>`:''}`;renderScoreboard(root,event,state);const publish=root.querySelector('[data-publish-event]');if(publish)publish.onclick=async()=>{if(!confirm('Publier ce résultat sur le site officiel ? Il deviendra visible par tous.'))return;
// Une confirmation correspond à une seule requête de publication.
publish.disabled=true;
const feedback=root.querySelector('[role=alert]')||document.createElement('p');
feedback.setAttribute('role','alert');
feedback.textContent='';
publish.after(feedback);
try{await api(`/events/${event.id}/publish`,{method:'PUT',body:'{}'});$('#event-stats-dialog').close();await refresh();toast('Résultat publié sur le site officiel')}catch(e){feedback.textContent=e.message;publish.disabled=false;if(!root.closest("dialog").open)toast(e.message,true)}};$('#event-stats-dialog').showModal()}
function wireEventDetails(){$$('[data-event-detail]').forEach(button=>button.onclick=()=>showEventStats(button.dataset.eventDetail))}

function selectedPerformancePlayer(){const players=activePlayers();if(canWrite()){const id=Number($('#performance-player').value||players[0]?.id);return players.find(p=>Number(p.id)===id)}return players.find(p=>Number(p.id)===Number(state.user.player_id))}
function renderPerformance(){
  const picker=$('#performance-player'),players=activePlayers();if(!picker)return;
  if(canWrite()){
    const previous=picker.value;
    picker.replaceChildren(...players.map(p=>new Option(p.pseudo+' · '+p.squad,p.id)));
    if(players.some(p=>String(p.id)===previous))picker.value=previous;
  }
  const p=selectedPerformancePlayer(),root=$('#performance-content');if(!p){root.innerHTML='<div class="empty">AUCUN PROFIL JOUEUR LIÉ À CE COMPTE</div>';return}
  const matches=Number(p.events_played||0),winRate=matches?Math.round(Number(p.wins||0)*100/matches):0,regularity=Math.min(100,Number(p.presence||0));
  const division=(p.division||'MJ').toUpperCase();const contextual=division==='BR'?[['DÉGÂTS MOY.',Math.round(p.avg_damage||0)],['PLACEMENT MOY.',Number(p.avg_placement||0).toFixed(1)],['SURVIE MOY.',formatDuration(p.avg_survival_seconds)],['SAUVETAGES',p.revives||0]]:[['SCORE OBJECTIF MOY.',Math.round(p.avg_objective||0)],['ASSISTANCES',p.assists||0],['MVP',p.mvps||0],['VICTOIRES',p.wins||0]];
  const eventIndex=new Map(state.events.map(e=>[Number(e.id),e]));
  const history=state.attendance.filter(r=>Number(r.player_id)===Number(p.id)).map(r=>({...r,event:eventIndex.get(Number(r.event_id))})).filter(r=>r.event).sort((a,b)=>(b.event.date+b.event.time).localeCompare(a.event.date+a.event.time));
  root.innerHTML=`<div class="performance-hero"><div class="player-signal"><div class="signal-ring" style="--score:${regularity}"><div><strong>${regularity}%</strong><span>RÉGULARITÉ</span></div></div></div><div class="player-identity"><span>${esc(division)} / ${esc(p.squad)}</span><h2>${esc(p.pseudo)}</h2><p>${esc(p.role)} · UID ${esc(p.uid)}</p><div class="performance-tags"><b>${matches} MATCH${matches!==1?'S':''}</b><b>${winRate}% WIN RATE</b><b>${Number(p.kd_ratio||0).toFixed(2)} K/D</b></div></div><div class="combat-score"><span>IMPACT TOTAL</span><strong>${Number(p.score||0).toLocaleString('fr-FR')}</strong><small>${Number(p.monthly_score||0)} pts ce mois</small></div></div>
  <div class="intel-grid"><article><span>KILLS</span><strong>${p.kills||0}</strong><small>${matches?(p.kills/matches).toFixed(1)+" par match":"Aucun match joué"}</small></article><article><span>K/D RATIO</span><strong>${Number(p.kd_ratio||0).toFixed(2)}</strong><small>${p.deaths||0} morts enregistrées</small></article><article><span>ASSISTANCES / MATCH</span><strong>${matches?(p.assists/matches).toFixed(1):"—"}</strong><small>${p.assists||0} au total</small></article>${contextual.map(x=>`<article><span>${x[0]}</span><strong>${x[1]}</strong><small>Données des rapports officiels</small></article>`).join('')}</div>
  <article class="match-history"><div class="module-head"><span>DERNIERS RAPPORTS</span><b>${esc(division)}</b></div>${history.length?history.map(r=>`<button class="match-line" style="width:100%;color:inherit;background:none;border:0;text-align:left;cursor:pointer" data-event-detail="${r.event_id}"><time>${esc(formatDate(r.event.date,true))}</time><div><strong>${esc(r.event.name)}</strong><small>${esc(typeLabel[r.event.type]||r.event.type)} · ${esc(statusLabel[r.status])}</small></div><b>${["present","late"].includes(r.status)?r.kills+" K / "+r.deaths+" D":"—"}</b><span>${[r.won?'VICTOIRE':'',r.is_mvp?'MVP':''].filter(Boolean).join(' · ')||'VOIR →'}</span></button>`).join(''):'<div class="empty">LES STATISTIQUES APPARAÎTRONT APRÈS LE PREMIER RAPPORT</div>'}</article>`;
  // Garder un historique compact lors de l’ouverture du profil.
  const lines=$$('.match-line',root);
  if(lines.length>6){
    const more=document.createElement('button');
    more.className='action';
    let size=6;
    function limit(){
      lines.forEach((line,i)=>line.hidden=i>=size);
      more.textContent='Afficher la suite ('+(lines.length-size)+')';
      more.hidden=size>=lines.length;
    }
    more.onclick=()=>{size+=6;limit()};
    $('.match-history',root).append(more);
    limit();
  }
  // La sélection d’un autre joueur remplace les boutons de son historique.
  wireEventDetails();
  const recent=document.createElement('div');
  renderRecentForm(recent,p,state);
  if(recent.childElementCount)root.querySelector('.match-history').before(recent);
}
$('#performance-player').addEventListener('change',renderPerformance);

function renderRoster(){
  const players=activePlayers(),mjCount=players.filter(p=>(p.division||'MJ').toUpperCase()==='MJ').length,brCount=players.filter(p=>(p.division||'MJ').toUpperCase()==='BR').length;
  const divisions=isSupreme()?[['MJ','DIVISION MULTIJOUEUR',mjCount],['BR','DIVISION BATTLE ROYALE',brCount]]:state.user.division==='BR'?[['BR','DIVISION BATTLE ROYALE',brCount]]:[['MJ','DIVISION MULTIJOUEUR',mjCount]];
  const capacity=`<div class="division-capacity ${divisions.length===1?'single':''}">${divisions.map(item=>`<article><span>${item[1]}</span><strong>${item[2]}<small>/ 30</small></strong><div><i style="width:${Math.min(100,item[2]/30*100)}%"></i></div></article>`).join('')}</div>`;
  const visibleSquads=isSupreme()?SQUADS:[state.user.squad];
  $('#roster-board').innerHTML=capacity+visibleSquads.map((squad,index)=>{const members=players.filter(p=>(p.squad||'TEAM APEX').toUpperCase()===squad.toUpperCase());const division=squad==='ÉQUIPE SPÉCIALE BR'?'BATTLE ROYALE':'MULTIJOUEUR';return `<section class="squad-section"><header><div><span>UNIT 0${index+1} / ${esc(division)}</span><h2>${esc(squad)}</h2></div><b>${members.length}<small> JOUEUR${members.length!==1?'S':''}</small></b></header><div>${members.length?members.map((p,i)=>`<div class="roster-row"><span class="roster-num">${String(i+1).padStart(2,'0')}</span><div><div class="roster-name">${esc(p.pseudo)}</div><small>UID ${esc(p.uid)}</small></div><span class="tag">${esc(p.role)}</span><small>${esc(p.nat)} · ${Number(p.presence||0)}% RÉG.</small>${canWrite()?`<button class="delete" data-delete-player="${p.id}">RETIRER</button>`:'<span></span>'}</div>`).join(''):'<div class="squad-empty">COMPOSITION EN COURS · PLACES DISPONIBLES DANS LA DIVISION</div>'}</div></section>`}).join('');
  $$('[data-delete-player]').forEach(button=>button.addEventListener('click',async()=>{if(!confirm('Retirer ce membre de l’effectif ?'))return;try{await api('/players/'+button.dataset.deletePlayer,{method:'DELETE'});await refresh();toast('Membre retiré')}catch(e){toast(e.message,true)}}));
  // Les outils se rattachent aux lignes recréées après chaque actualisation.
  enhanceRoster();
}
function renderOperations(){$('#ops-board').innerHTML=[...state.events].sort((a,b)=>(b.date+b.time).localeCompare(a.date+a.time)).map(e=>`<div class="operation-line operation-result"><button class="operation-main" data-event-detail="${e.id}"><span class="operation-date">${esc(formatDate(e.date,true))}</span><div><strong>${esc(e.name)}</strong><small>${esc(e.report_submitted_at?(e.result_title||'Rapport interne disponible'):(e.notes||'En attente du rapport de match'))}</small></div><span class="op-type">${esc(e.squad)} / ${esc(typeLabel[e.type]||e.type)} / ${esc(e.time)} / ${esc(e.players)} PL.</span><b class="report-state ${e.is_published?'published':e.report_submitted_at?'pending':''}">${e.is_published?'PUBLIC ✓':e.report_submitted_at?'VALIDATION MOBUTU':'À COMPLÉTER'}</b></button>${canWrite()&&!e.report_submitted_at?`<button class="delete" data-delete-event="${e.id}">SUPPRIMER</button>`:''}</div>`).join('')||'<div class="empty">AUCUNE OPÉRATION PLANIFIÉE</div>';wireEventDetails();$$('[data-delete-event]').forEach(button=>button.addEventListener('click',async()=>{const target=state.events.find(e=>String(e.id)===button.dataset.deleteEvent);if(!target||!confirm('Supprimer « '+target.name+' » du '+formatDate(target.date)+' ?'))return;try{await api('/events/'+button.dataset.deleteEvent,{method:'DELETE'});await refresh();toast('Opération supprimée')}catch(e){toast(e.message,true)}}));enhanceOperations()}

function attendanceRecord(eventId,playerId){return state.attendance.find(r=>Number(r.event_id)===Number(eventId)&&Number(r.player_id)===Number(playerId))||{status:'unknown',kills:0,deaths:0,assists:0,damage:0,objective_score:0,placement:0,survival_seconds:0,revives:0,won:0,is_mvp:0}}
function renderAttendance(){
  const select=$('#attendance-event'), selected=select.value;
  // Deux équipes peuvent jouer le même tournoi le même jour.
  const ordered=[...state.events].sort((a,b)=>Number(!!a.report_submitted_at)-Number(!!b.report_submitted_at)
    || (b.date+b.time).localeCompare(a.date+a.time));
  select.replaceChildren(new Option('SÉLECTIONNER UNE OPÉRATION',''));
  for(const e of ordered){
    const status=e.is_published?'Public':e.report_submitted_at?'Verrouillé':'À saisir';
    select.add(new Option([status,e.squad,e.name,formatDate(e.date),e.time].join(' · '),e.id));
  }
  if(ordered.some(e=>String(e.id)===selected))select.value=selected;
  renderAttendanceRows();
}
function statInput(field,label,value,disabled){return `<label><span>${label}</span><input data-field="${field}" type="number" min="0" value="${Number(value||0)}" ${disabled?'disabled':''}></label>`}
// Les brouillons restent dans cet onglet, jamais dans le stockage partagé du navigateur.
const drafts=new Map();
let activeSheet='';
function rememberSheet(){
  if(!activeSheet)return;
  const fields=new Map();
  for(const row of $$('.attendance-card')){
    const values={};
    for(const input of $$('[data-field]',row)){
      if(input.type==='checkbox'?input.checked:input.value!==input.defaultValue &&
         (input.tagName!=='SELECT'||input.value!=='unknown')){
        values[input.dataset.field]=input.type==='checkbox'?true:input.value;
      }
    }
    if(Object.keys(values).length)fields.set(row.dataset.player,values);
  }
  const title=$('#result-title').value, summary=$('#result-summary').value;
  const file=$('#result-screenshot').files[0];
  if(title||summary||file||fields.size)drafts.set(activeSheet,{title,summary,file,fields});
  else drafts.delete(activeSheet);
}
window.addEventListener('beforeunload',event=>{
  rememberSheet();
  if(!drafts.size)return;
  event.preventDefault();
  event.returnValue=true;
});
function restoreSheet(){
  const draft=drafts.get(activeSheet);
  if(!draft)return;
  $('#result-title').value=draft.title;
  $('#result-summary').value=draft.summary;
  if(draft.file){
    const transfer=new DataTransfer();
    transfer.items.add(draft.file);
    $('#result-screenshot').files=transfer.files;
    $('#result-screenshot').dispatchEvent(new Event('change'));
  }
  // Les joueurs peuvent changer d'ordre entre deux consultations.
  for(const row of $$('.attendance-card')){
    const values=draft.fields.get(row.dataset.player);
    if(!values)continue;
    for(const input of $$('[data-field]',row)){
      const value=values[input.dataset.field];
      if(value===undefined)continue;
      if(input.type==='checkbox')input.checked=value;
      else input.value=value;
    }
  }
}
function renderAttendanceRows(){
  rememberSheet();
  activeSheet='';
  for(const id of drafts.keys()){
    if(!state.events.some(e=>String(e.id)===id&&!e.report_submitted_at))drafts.delete(id);
  }
  const eventId=$('#attendance-event').value,event=state.events.find(e=>String(e.id)===String(eventId)),board=$('#attendance-board'),editor=$('#result-editor'),lock=$('#report-lock'),save=$('#save-attendance');
  // Une capture ne doit jamais suivre le capitaine sur une autre opération.
  clearCapture();
  if(!event){board.innerHTML='<div class="empty">SÉLECTIONNE UNE OPÉRATION POUR OUVRIR LA FEUILLE DE MATCH</div>';editor.hidden=true;lock.hidden=true;save.disabled=false;save.textContent='ENVOYER ET VERROUILLER';enhanceMatch();return}
  const locked=Boolean(event.report_submitted_at),disabled=locked||!canWrite();editor.hidden=false;lock.hidden=!locked;save.disabled=locked;save.textContent=locked?'RAPPORT DÉJÀ VERROUILLÉ':'ENVOYER ET VERROUILLER';
  $('#result-title').value=event.result_title||'';$('#result-summary').value=event.result_summary||'';$('#result-title').disabled=disabled;$('#result-summary').disabled=disabled;$('#result-screenshot').disabled=disabled;
  const preview=$('#result-preview');if(event.result_screenshot){preview.src=event.result_screenshot;preview.hidden=false}else{preview.removeAttribute('src');preview.hidden=true}
  if(locked)lock.innerHTML=`<b>${event.is_published?'RAPPORT PUBLIÉ SUR LE SITE OFFICIEL':'RAPPORT INTERNE EN ATTENTE DE MOBUTU'}</b><span>Envoyé par ${esc(event.report_submitted_by_name||'un capitaine')} le ${new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium',timeStyle:'short'}).format(new Date(event.report_submitted_at.replace(' ','T')+'Z'))}. Consultation uniquement : aucun second envoi n’est possible.</span>`;
  const players=activePlayers().filter(p=>p.division===event.division && p.squad===event.squad);
  board.innerHTML=players.length?players.map(p=>{const r=attendanceRecord(eventId,p.id),br=(p.division||'MJ').toUpperCase()==='BR';return `<article class="attendance-card ${locked?'locked':''}" data-player="${p.id}"><header><div><span>${esc(p.squad)}</span><strong>${esc(p.pseudo)}</strong></div><select data-field="status" ${disabled?'disabled':''}><option value="unknown" ${r.status==='unknown'?'selected':''}>NON RENSEIGNÉ</option><option value="present" ${r.status==='present'?'selected':''}>PRÉSENT</option><option value="late" ${r.status==='late'?'selected':''}>RETARD</option><option value="absent" ${r.status==='absent'?'selected':''}>ABSENT</option></select></header><div class="stat-entry">${statInput('kills','KILLS',r.kills,disabled)}${statInput('deaths','MORTS',r.deaths,disabled)}${statInput('assists','ASSISTS',r.assists,disabled)}${br?statInput('damage','DÉGÂTS',r.damage,disabled)+statInput('placement','PLACE',r.placement,disabled)+statInput('survival_seconds','SURVIE (SEC.)',r.survival_seconds,disabled)+statInput('revives','SAUVETAGES',r.revives,disabled):statInput('objective_score','SCORE OBJECTIF',r.objective_score,disabled)}<label class="check-stat"><input data-field="won" type="checkbox" ${r.won?'checked':''} ${disabled?'disabled':''}><span>VICTOIRE</span></label><label class="check-stat"><input data-field="is_mvp" type="checkbox" ${r.is_mvp?'checked':''} ${disabled?'disabled':''}><span>MVP</span></label></div></article>`}).join(''):'<div class="empty">AJOUTE D’ABORD DES JOUEURS À L’EFFECTIF POUR CRÉER CE RAPPORT</div>';
  if(!disabled){
    activeSheet=eventId;
    restoreSheet();
  }
  enhanceMatch();
}
function readScreenshot(file){if(!file)return Promise.resolve('');if(file.size>5*1024*1024)return Promise.reject(new Error('La capture dépasse 5 Mo'));return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(new Error('Impossible de lire la capture'));reader.readAsDataURL(file)})}
function clearCapture(){
  const preview=$('#result-preview');
  if(preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  preview.removeAttribute('src');
  preview.hidden=true;
  $('#result-screenshot').value='';
}
$('#result-screenshot').addEventListener('change',event=>{
  const file=event.target.files[0], preview=$('#result-preview');
  if(!file)return clearCapture();
  if(file.size>5*1024*1024 || !['image/png','image/jpeg','image/webp'].includes(file.type)){
    clearCapture();
    return toast('Choisis une capture PNG, JPG ou WebP de 5 Mo maximum.',true);
  }
  if(preview.src.startsWith('blob:')) URL.revokeObjectURL(preview.src);
  preview.src=URL.createObjectURL(file);
  preview.hidden=false;
});
$('#attendance-event').addEventListener('change',renderAttendanceRows);
let sendingReport=false;
$('#save-attendance').addEventListener('click',async()=>{
  if(sendingReport)return;
  const eventId=$('#attendance-event').value;
  const event=state.events.find(e=>String(e.id)===eventId);
  if(!event||event.report_submitted_at)return;
  const records=$$('.attendance-card').map(row=>{
    const record={player_id:Number(row.dataset.player)};
    for(const input of $$('[data-field]',row)){
      record[input.dataset.field]=input.type==='checkbox'?Number(input.checked):
        input.tagName==='SELECT'?input.value:Number(input.value||0);
    }
    return record;
  });
  const result_title=$('#result-title').value.trim();
  if(!result_title)return toast('Ajoute un titre au résultat',true);
  const result_summary=$('#result-summary').value.trim();
  const participants=records.filter(r=>['present','late'].includes(r.status));
  const kills=participants.reduce((sum,r)=>sum+r.kills,0);
  if(!confirm([event.squad+' · '+event.name,result_title,
    participants.length+' en jeu · '+kills+' éliminations',
    'Envoyer et verrouiller ce rapport interne ?'].join('\n')))return;
  sendingReport=true;
  const view=$('#view-attendance');
  view.inert=true;
  try{
    const screenshot_data=await readScreenshot($('#result-screenshot').files[0]);
    await api('/events/'+eventId+'/attendance',{method:'PUT',
      body:JSON.stringify({records,result_title,result_summary,screenshot_data})});
    drafts.delete(eventId);
    if(activeSheet===eventId)activeSheet='';
    // Même si l’actualisation échoue, un envoi confirmé reste définitif.
    event.report_submitted_at=new Date().toISOString().slice(0,19).replace('T',' ');
    $('#save-attendance').disabled=true;
    try{await refresh()}catch{
      return toast('Rapport envoyé. Recharge la page pour voir les statistiques.',true);
    }
    toast('Rapport interne verrouillé · En attente de MOBUTU');
  }catch(e){toast(e.message,true)}
  finally{sendingReport=false;view.inert=false}
});

function contactLink(contact){
  // Ne pas déduire un indicatif à partir du pays ou d’un pseudo Discord.
  const number=contact.replace(/[ ()-]/g,'');
  return /^\+[1-9]\d{7,14}$/.test(number)
    ? '<a target="_blank" rel="noopener noreferrer" style="color:inherit" href="https://wa.me/'+number.slice(1)+'">'+esc(contact)+' ↗</a>'
    : esc(contact);
}
$('#candidate-division').onchange=()=>renderRecruitment();
let recruitFilter='all';function renderRecruitment(){if(state.user?.access_role!=='admin')return;
// Le formulaire public utilise le code MP pour la division MJ.
const division=$('#candidate-division').value;
const list=state.recruits.filter(r=>(!division||division===r.division)&&(recruitFilter==='all'||r.status===recruitFilter));$('#candidate-board').innerHTML=list.map(r=>`<div class="candidate-row"><span class="tag">${esc(r.division==='MP'?'MJ':r.division)}</span><div><h3>${esc(r.pseudo)}</h3><p>Reçu le ${esc(new Date(r.created_at.replace(" ","T")+"Z").toLocaleDateString("fr-FR"))}${r.age?" · "+esc(r.age)+" ans":""}</p><p>${esc(r.player_role)} / ${esc(r.country)}${r.rank?' / '+esc(r.rank):''}</p><p>${esc(r.message||'Aucune présentation')}</p></div><div><p>CONTACT WHATSAPP / DISCORD</p><h3>${contactLink(r.contact)}</h3></div><select aria-label="Statut de ${esc(r.pseudo)}" data-recruit="${r.id}"><option value="pending" ${r.status==='pending'?'selected':''}>NOUVEAU</option><option value="contacted" ${r.status==='contacted'?'selected':''}>CONTACTÉ</option><option value="accepted" ${r.status==='accepted'?'selected':''}>ACCEPTÉ</option><option value="rejected" ${r.status==='rejected'?'selected':''}>REFUSÉ</option></select></div>`).join('')||'<div class="empty">AUCUNE CANDIDATURE DANS CE FILTRE</div>';$$('[data-recruit]').forEach(select=>select.addEventListener('change',async()=>{
// Éviter deux changements concurrents pour une même candidature.
select.disabled=true;
try{await api('/recruitment-applications/'+select.dataset.recruit,{method:'PUT',body:JSON.stringify({status:select.value})});await refresh();toast('Candidature mise à jour')}catch(e){
  select.value=list.find(r=>String(r.id)===select.dataset.recruit).status;
  toast(e.message,true);
}finally{select.disabled=false}}))}
$$('.filter').forEach(button=>button.addEventListener('click',()=>{$$('.filter').forEach(b=>b.classList.remove('active'));button.classList.add('active');recruitFilter=button.dataset.filter;renderRecruitment()}));

const actionText={"application.created":'Nouvelle candidature',"application.status_changed":'Candidature traitée',"player_account.created":'Compte joueur créé',"admin_account.created":'Compte suprême activé',"performance.report_saved":'Rapport de match enregistré',"result.published":'Résultat publié sur le site officiel',"event.created":'Opération programmée',"account.role_changed":'Niveau d’accès modifié',"settings.updated":'Identité mise à jour'};
function renderAdmin(){if(state.user?.access_role!=='admin')return;
  // La gestion de l'identité du clan est réservée à MOBUTU.
  $('#settings-form').closest('article').hidden=!isSupreme();
  if(!isSupreme()){
    titles.administration='ADMINISTRATION';
    $('.nav-command[data-view="administration"] span').textContent='Administration';
    $('#view-administration .micro').textContent=state.user.squad;
    $('#view-administration h1').textContent='MON ÉQUIPE';
  }
  $('#account-list').innerHTML=state.users.map(u=>{const username=u.username.toUpperCase(),label=username==='MOBUTU'?'ADMIN SUPRÊME':username==='BROKMAN'?'DEV · CAPITAINE BR':username==='DARK'?'CAPITAINE BR':roleLabel[u.access_role];return `<div class="account-line"><div><strong>${esc(u.display_name)}</strong><small>@${esc(u.username)} · ${esc(label)} · ${esc(u.squad)}</small></div><select aria-label="Accès de ${esc(u.username)}" data-user="${u.id}" ${u.id===state.user.id?'disabled':''}><option value="member" ${u.access_role==='member'?'selected':''}>JOUEUR</option><option value="vice_captain" ${u.access_role==='vice_captain'?'selected':''}>CAPITAINE</option><option value="admin" ${u.access_role==='admin'?'selected':''}>ADMINISTRATEUR</option></select></div>`}).join('')||'<div class="empty">AUCUN COMPTE</div>';
  const search=$('#account-find');
  search.oninput=()=>{
    const keyword=search.value.trim().toLocaleLowerCase('fr');
    $$('#account-list .account-line').forEach(row=>{
      row.hidden=!row.firstElementChild.textContent.toLocaleLowerCase('fr').includes(keyword);
    });
  };
  search.oninput();
  $('#admin-recruits').innerHTML=state.recruits.slice(0,6).map(r=>`<div class="admin-recruit"><span class="status-dot ${esc(r.status)}"></span><div><strong>${esc(r.pseudo)}</strong><small>${esc(r.division)} · ${esc(r.country)} · ${esc(r.contact)}</small></div><b>${esc(r.status)}</b></div>`).join('')||'<div class="empty">AUCUNE CANDIDATURE</div>';
  // Le serveur borne déjà la liste des journaux accessibles.
  const more=$('#more-logs');
  let count=10;
  function drawLogs(){
    more.hidden=count>=state.auditLogs.length;
      $('#audit-log').innerHTML=state.auditLogs.slice(0,count).map(log=>`<div class="audit-row"><span></span><div><strong>${esc(actionText[log.action]||log.action)}</strong><small>${esc(log.actor_name)} · ${esc(log.target_label)}${log.details?' · '+esc(log.details):''}</small></div><time>${new Intl.DateTimeFormat('fr-FR',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(log.created_at.replace(' ','T')+'Z'))}</time></div>`).join('')||'<div class="empty">LE JOURNAL EST PRÊT</div>';
  }
  more.onclick=()=>{count+=10;drawLogs()};
  drawLogs();
  $('#setting-name').value=state.settings.team_name||'RUBAN ROUGE';$('#setting-region').value=state.settings.region||'Afrique';$$('[data-user]').forEach(select=>select.addEventListener('change',async()=>{
// Vérifier le destinataire avant de modifier ses droits.
const user=state.users.find(u=>String(u.id)===select.dataset.user);
if(!confirm(user.username+' · Attribuer le rôle '+roleLabel[select.value]+' ?')){
  select.value=user.access_role;
  return;
}
select.disabled=true;
try{await api('/users/'+select.dataset.user,{method:'PUT',body:JSON.stringify({access_role:select.value})});await refresh();toast('Accès mis à jour')}catch(e){select.value=user.access_role;toast(e.message,true)}finally{select.disabled=false}}));
}
$('#settings-form').addEventListener('submit',async event=>{event.preventDefault();try{await api('/settings',{method:'PUT',body:JSON.stringify({team_name:$('#setting-name').value,region:$('#setting-region').value})});await refresh();toast('Identité enregistrée')}catch(e){toast(e.message,true)}});

$$('[data-open]').forEach(button=>button.addEventListener('click',()=>$('#'+button.dataset.open).showModal()));
$('#event-dialog').addEventListener('beforetoggle',event=>{
  if(event.newState!=='open')return;
  const input=$('#event-form').elements.date;
  const now=new Date();
  // Les dates du calendrier sont locales et ne doivent pas basculer à minuit UTC.
  if(!input.value)input.value=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
});
function squadOptions(division){return division==='BR'?['ÉQUIPE SPÉCIALE BR']:SQUADS.slice(0,4)}
function syncSquads(){const select=$('#account-squad');select.innerHTML=squadOptions($('#account-division').value).map(name=>`<option>${esc(name)}</option>`).join('');if(!isSupreme())select.value=state.user.squad}
function syncEventSquads(){$('#mj-rules').hidden=$('#event-division').value!=='MJ';const select=$('#event-squad');select.innerHTML=squadOptions($('#event-division').value).map(name=>`<option>${esc(name)}</option>`).join('');if(!isSupreme())select.value=state.user.squad}
$('#account-division').addEventListener('change',syncSquads);$('#event-division').addEventListener('change',syncEventSquads);
function syncDivisionControls(){const division=state.user?.division||'MJ',locked=!isSupreme();$('#account-division').disabled=locked;$('#account-squad').disabled=locked;$('#event-division').disabled=locked;$('#event-squad').disabled=locked;if(locked){$('#account-division').value=division;$('#event-division').value=division}syncSquads();syncEventSquads()}
const initialPassword=$('#player-form').elements.password;
function revealInitial(visible){
  initialPassword.type=visible?'text':'password';
  $('#show-initial').textContent=(visible?'Masquer':'Afficher')+' le mot de passe';
}
$('#show-initial').onclick=()=>revealInitial(initialPassword.type==='password');
$('#generate-pass').onclick=()=>{
  // 18 octets produisent 24 caractères Base64 sans remplissage.
  initialPassword.value=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  revealInitial(true);
  initialPassword.select();
};
$('#player-dialog').addEventListener('close',()=>revealInitial(false));
// Même après annulation, le secret ne reste pas affiché à la réouverture.
$('#player-dialog').addEventListener('close',()=>{
  $('#player-form').elements.password.value='';
  $('#player-form .form-message').textContent='';
});
$('#player-form').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget;
const button=form.querySelector("[type=submit]");
if(button.disabled)return;
button.disabled=true;
try{const payload=Object.fromEntries(new FormData(form));payload.division=isSupreme()?$('#account-division').value:state.user.division;payload.squad=isSupreme()?$('#account-squad').value:state.user.squad;await api('/admin/player-accounts',{method:'POST',body:JSON.stringify(payload)});$('#player-dialog').close();form.reset();if(!isSupreme())$("#account-division").value=state.user.division;syncSquads();await refresh();toast(`Compte ${payload.username} créé dans ${payload.squad}`)}catch(e){$('.form-message',form).textContent=e.message}finally{button.disabled=false}});
$('#event-form').addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget;
// Le réseau peut être lent pendant les scrims.
const submit=form.querySelector('[type=submit]');
if(submit.disabled)return;
submit.disabled=true;
const payload=Object.fromEntries(new FormData(form));payload.division=isSupreme()?$('#event-division').value:state.user.division;payload.squad=isSupreme()?$('#event-squad').value:state.user.squad;payload.players=Number(payload.players||12);
// Des équipes différentes peuvent jouer au même moment.
const clash=state.events.find(e=>e.squad===payload.squad && e.date===payload.date && e.time===payload.time);
if(clash&&!confirm(clash.name+' est déjà prévu à cette heure pour '+clash.squad+'. Programmer aussi cette opération ?')){
  submit.disabled=false;
  return;
}
try{await api('/events',{method:'POST',body:JSON.stringify(payload)});$('#event-dialog').close();form.reset();if(!isSupreme())$("#event-division").value=state.user.division;syncEventSquads();await refresh();toast(`Opération programmée pour ${payload.squad}`)}catch(e){$('.form-message',form).textContent=e.message}finally{submit.disabled=false}});
async function refresh(){const boot=await api('/bootstrap');state={...state,...boot,user:boot.user};await loadAdmin();renderAll()}
boot();
