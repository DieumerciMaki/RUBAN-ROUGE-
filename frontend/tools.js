// Les listes utilisent uniquement les données déjà filtrées par le serveur pour ce compte.
function toolBar(board) {
  const id = board.id + '-tools';
  document.getElementById(id)?.remove();
  const bar = document.createElement('div');
  bar.className = 'rr-tools';
  bar.id = id;
  board.before(bar);
  return bar;
}

function toolSearch(bar, label) {
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = label;
  search.setAttribute('aria-label', label);
  bar.append(search);
  return search;
}

function toolSearchKey(text) {
  // NFKD permet de retrouver les pseudos stylisés et les chiffres pleine largeur.
  return String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replaceAll('œ','oe').replaceAll('æ','ae').replace(/[’‘]/g,"'");
}

function toolFilter(search, rows, apply, include = () => true) {
  const count = document.createElement('output');
  search.parentElement.append(count);
  // Conserver les données métier, pas les boutons ni les valeurs possibles des menus.
  const index = new Map(rows.map(row => [row, toolSearchKey(row.dataset.searchText ?? row.textContent)]));
  function update() {
    const words = toolSearchKey(search.value.trim()).split(/\s+/);
    let matches = 0;
    for (const row of rows) {
      row.hidden = !include(row) || !words.every(word => index.get(row).includes(word));
      if (!row.hidden) matches++;
    }
    count.textContent = matches ? matches + ' / ' + rows.length : 'Aucun résultat';
    apply?.();
  }
  search.addEventListener('input', update);
  update();
  return update;
}

function toolSelect(bar, label, options) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', label);
  for (const [key, text] of Object.entries(options)) select.add(new Option(text, key));
  bar.append(select);
  return select;
}

function enhanceRoster() {
  const board = $('#roster-board'), bar = toolBar(board);
  const rows = $$('.roster-row', board);
  if (!rows.length) return bar.remove();
  const search = toolSearch(bar, 'Pseudo, UID, rôle ou pays');
  const sort = toolSelect(bar, 'Trier les joueurs', {
    default: 'Ordre initial', name: 'Pseudo A–Z', presence: 'Régularité décroissante',
    events_played:'Matchs joués', mvps:'Titres MVP'
  });
  const players = new Map(activePlayers().map(p => [p.pseudo, p]));
  const roles = [...new Set([...players.values()].map(p=>p.role).filter(Boolean))].sort();
  const role = toolSelect(bar, 'Rôle du joueur', {'':'Tous les rôles', ...Object.fromEntries(roles.map(r=>[r,r]))});
  role.hidden = roles.length < 2;
  const experience = toolSelect(bar, 'Expérience de match', {
    all:'Tous les profils', debut:'Aucun match joué', played:'Au moins un match'
  });
  const name = row => $('.roster-name', row).textContent;
  const rate = row => Number(players.get(name(row))?.presence || 0);
  for (const row of rows) {
    const p = players.get(name(row));
    if (p) row.dataset.searchText = [p.pseudo, p.uid, p.role, p.nat, p.squad].join(' ');
  }
  if (canWrite()) for (const row of rows) {
    const player = players.get(name(row));
    if (!player) continue;
    const link = document.createElement('button');
    link.className = 'rr-player-link';
    link.textContent = player.pseudo;
    link.title = 'Voir les performances';
    link.onclick = () => {
      $('#performance-player').value = String(player.id);
      navigate('performance');
    };
    $('.roster-name',row).replaceChildren(link);
  }
  sort.onchange = () => {
    for (const section of $$('.squad-section', board)) {
      const members = rows.filter(row => section.contains(row));
      if (sort.value === 'name') members.sort((a,b) => name(a).localeCompare(name(b), 'fr'));
      if (sort.value === 'presence') members.sort((a,b) => rate(b) - rate(a));
      if (['events_played','mvps'].includes(sort.value)) {
        const value = row => Number(players.get(name(row))?.[sort.value] || 0);
        members.sort((a,b) => value(b)-value(a));
      }
      members.forEach((row,index) => {
        row.parentElement.append(row);
        $('.roster-num',row).textContent = String(index+1).padStart(2,'0');
      });
    }
  };
  const refreshRoster = toolFilter(search, rows, () => {
    bar.querySelector('textarea')?.remove();
    for (const section of $$('.squad-section', board)) {
      section.hidden = !!(search.value.trim() || role.value || experience.value !== 'all') && !$('.roster-row:not([hidden])', section);
    }
  }, row=> {
    const p = players.get(name(row));
    if (role.value && p?.role !== role.value) return false;
    return experience.value === 'all' || (Number(p?.events_played || 0)>0) === (experience.value === 'played');
  });
  role.onchange=experience.onchange=refreshRoster;
  const copy = document.createElement('button');
  copy.textContent = 'Copier la sélection';
  copy.onclick = async () => {
    // Aucun UID, contact ou identifiant de connexion dans le message.
    const lines = $$('.roster-row:not([hidden])',board).map(row=>{
      const p = players.get(name(row));
      return [p?.squad,name(row),p?.role].filter(Boolean).join(' · ');
    });
    if (!lines.length) return toast('Aucun joueur à copier',true);
    const summary = lines.join('\n');
    try {
      await navigator.clipboard.writeText(summary);
      toast('Effectif copié');
    } catch {
      const manual = bar.querySelector('textarea') || document.createElement('textarea');
      manual.readOnly = true;
      manual.setAttribute('aria-label','Effectif à copier');
      manual.value = summary;
      bar.append(manual);
      manual.select();
    }
  };
  bar.append(copy);
  const reset = document.createElement('button');
  reset.textContent = 'Tout réinitialiser';
  reset.onclick = () => {
    search.value = role.value = '';
    experience.value = 'all';
    sort.value = 'default';
    sort.onchange();
    refreshRoster();
    search.focus();
  };
  bar.append(reset);
}

function foldCalendarLine(line) {
  // RFC 5545 : la limite est en octets, sans découper un caractère UTF-8.
  const encoder = new TextEncoder();
  let length = 0, folded = '';
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (length + size > 75) {
      folded += '\r\n ';
      length = 1;
    }
    folded += char;
    length += size;
  }
  return folded;
}

function operationCalendar(events, reminder = 0) {
  // Conserver une date flottante, sans forcer UTC sur les horaires de l'équipe.
  const escape = value => String(value).replace(/[\\;,]/g,'\\$&').replace(/[\r\n]+/g,'\\n');
  return [
    'BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Red Ribbon//Operations//FR',
    ...events.flatMap(event => [
    'BEGIN:VEVENT',
    'UID:operation-' + event.id + '@red-ribbon.local',
    'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+Z$/,'Z'),
    'DTSTART:' + event.date.replace(/-/g,'') + 'T' + event.time.slice(0,5).replace(':','') + '00',
    'SUMMARY:' + escape(event.squad + ' · ' + event.name),
    ...([15,30,60].includes(reminder) ? [
      'BEGIN:VALARM','TRIGGER:-PT' + reminder + 'M','ACTION:DISPLAY',
      'DESCRIPTION:' + escape(event.name),'END:VALARM'
    ] : []),
    'END:VEVENT']),
    'END:VCALENDAR',''
  ].map(foldCalendarLine).join('\r\n');
}

function downloadOperations(events, minutes) {
  const calendar = operationCalendar(events, Number(minutes));
  const link = document.createElement('a');
  link.download = events.length === 1 ? 'rr-' + events[0].id + '.ics' : 'planning-rr.ics';
  link.href = URL.createObjectURL(new Blob([calendar],{type:'text/calendar;charset=utf-8'}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function nextFixtures(events, now = Date.now()) {
  // Le titre ou la date peuvent avoir été modifiés après l’envoi du rapport.
  const start = e => new Date(e.date+'T'+e.time).getTime();
  return events.filter(e=>!e.report_submitted_at && start(e)>=now).sort((a,b)=>start(a)-start(b)||a.id-b.id);
}

function fixtureMessage(events) {
  // Liste blanche pour ne pas diffuser les consignes privées de match.
  return events.map(event=>event.date.split('-').reverse().join('/')+' · '+event.time+
    ' · '+event.squad+' · '+event.name).join('\n');
}

function enhanceOperations() {
  const board = $('#ops-board'), bar = toolBar(board);
  const rows = $$('.operation-result', board);
  if (!rows.length) return bar.remove();
  const search = toolSearch(bar, 'Rechercher une opération ou une équipe');
  const byId = new Map(state.events.map(event => [String(event.id),event]));
  const eventOf = row => byId.get($('[data-event-detail]',row).dataset.eventDetail);
  const reminder = toolSelect(bar,'Rappel calendrier', {
    0:'Sans rappel', 15:'Rappel · 15 min', 30:'Rappel · 30 min', 60:'Rappel · 1 h'
  });
  reminder.hidden = !nextFixtures(state.events).length;
  for (const row of rows) {
    const event = eventOf(row);
    const actions = document.createElement('div');
    row.dataset.searchText = [event.name,event.squad,event.result_title,event.notes,event.date].join(' ');
    actions.className = 'rr-op-links';
    row.append(actions);
    if (/^\d{4}-\d{2}-\d{2}$/.test(event.date) && /^\d{2}:\d{2}$/.test(event.time)
        && nextFixtures([event]).length) {
      const calendar = document.createElement('button');
      calendar.className = 'rr-tool';
      calendar.textContent = 'Ajouter à mon calendrier (.ics)';
      calendar.onclick = () => downloadOperations([event], reminder.value);
      actions.append(calendar);
    }
    if (canWrite() && !event.report_submitted_at) {
      const report = document.createElement('button');
      report.className = 'rr-tool';
      report.textContent = 'Remplir le rapport';
      report.onclick = () => {
        $('#attendance-event').value = String(event.id);
        navigate('attendance');
        $('#result-title').focus();
      };
      actions.append(report);
    }
  }
  const filter = toolSelect(bar, 'État du rapport', {
    all: 'Tous les rapports', open: 'À remplir', sent: 'Internes', public: 'Publiés'
  });
  const squads = [...new Set(state.events.map(e => e.squad))];
  const team = toolSelect(bar, 'Équipe concernée', {all:'Toutes les équipes', ...Object.fromEntries(squads.map(s=>[s,s]))});
  team.hidden = squads.length <= 1;
  const type = toolSelect(bar, 'Format de compétition', {all:'Tous les formats', ...typeLabel});
  const schedule = toolSelect(bar, 'Période', {
    all:'Toutes les dates', next:'À venir', today:'Aujourd’hui', week:'7 prochains jours', past:'Passées'
  });
  // Les horaires saisis par le capitaine sont exprimés en heure locale.
  const starts = row => new Date(eventOf(row).date + 'T' + eventOf(row).time);
  const exportPlan = document.createElement('button');
  bar.append(exportPlan);
  const copyPlan = document.createElement('button');
  copyPlan.textContent = 'Copier le planning';
  bar.append(copyPlan);
  copyPlan.onclick = async () => {
    const message = fixtureMessage(upcoming());
    if (!message) return toast('Aucune rencontre à venir.',true);
    try {
      await navigator.clipboard.writeText(message);
      toast('Planning copié');
    } catch {
      const area = bar.querySelector('textarea') || document.createElement('textarea');
      area.readOnly = true;
      area.setAttribute('aria-label','Planning à copier');
      area.value = message;
      bar.append(area);
      area.select();
    }
  };
  const upcoming = () => nextFixtures(rows.filter(row => !row.hidden).map(eventOf));
  exportPlan.onclick = () => {
    const events = upcoming();
    if (events.length) downloadOperations(events, reminder.value);
  };
  const update = toolFilter(search, rows, () => {
    const count = upcoming().length;
    bar.querySelector('textarea')?.remove();
    copyPlan.hidden = !count;
    exportPlan.hidden = count < 2;
    exportPlan.textContent = 'Exporter le planning · ' + count + ' matchs (.ics)';
  }, row => {
    const event = eventOf(row);
    if (schedule.value === 'next' && starts(row) < Date.now()) return false;
    if (team.value !== 'all' && team.value !== event.squad) return false;
    if (type.value !== 'all' && type.value !== event.type) return false;
    if (schedule.value === 'past' && starts(row) >= Date.now()) return false;
    if (schedule.value === 'today' && starts(row).toDateString() !== new Date().toDateString()) return false;
    if (schedule.value === 'week') {
      const end = new Date();
      end.setDate(end.getDate()+7);
      if (starts(row) < Date.now() || starts(row) >= end) return false;
    }
    if (filter.value === 'open') return !event.report_submitted_at;
    if (filter.value === 'sent') return event.report_submitted_at && !event.is_published;
    if (filter.value === 'public') return event.is_published;
    return true;
  });
  filter.onchange = team.onchange = type.onchange = update;
  const reset = document.createElement('button');
  reset.textContent = 'Effacer les filtres';
  bar.append(reset);
  reset.onclick = () => {
    search.value = '';
    filter.value = team.value = type.value = schedule.value = 'all';
    schedule.onchange();
    search.focus();
  };
  schedule.onchange = () => {
    const ordered = ['next','today','week'].includes(schedule.value) ? rows.slice().reverse() : rows;
    board.append(...ordered);
    update();
  };
}
// Même borne entière que l’API : éviter une capture envoyée pour un rapport irrecevable.
const reportMaximum = 2147483647;
function reportInputError(input, played) {
  if (!input.validity.valid) return true;
  if (input.type === 'checkbox') return !played && input.checked;
  const value = Number(input.value);
  return !Number.isInteger(value) || value < 0 || value > reportMaximum || (!played && value !== 0);
}

function enhanceMatch() {
  const board = $('#attendance-board'), bar = toolBar(board);
  const cards = $$('.attendance-card', board);
  // Une nouvelle feuille remplace les cartes précédentes et leur récapitulatif.
  board.oninput = null;
  board.onchange = null;
  const save = $('#save-attendance');
  save.removeAttribute('title');
  if (!cards.length) {
    save.disabled = true;
    return bar.remove();
  }
  const field = (card, key) => $('[data-field="' + key + '"]', card);
  const played = card => ['present','late'].includes(field(card,'status').value);
  for (const input of $$('input[type=number][data-field]',board)) input.max = String(reportMaximum);
  const search = toolSearch(bar, 'Retrouver un joueur');
  for(const card of cards) {
    const name = $('header strong',card).textContent;
    card.dataset.searchText = name;
    field(card,'status').setAttribute('aria-label','Présence · '+name);
    for (const input of $$('input[data-field]',card)) {
      const label = input.closest('label')?.textContent.trim() || input.dataset.field;
      input.setAttribute('aria-label',label+' · '+name);
    }
  }
  // On conserve les cartes dans le DOM pour enregistrer aussi les joueurs masqués.
  const mode = toolSelect(bar, 'Lignes de match', {
    all:'Tous les joueurs', played:'En jeu', late:'En retard', absent:'Absents', unknown:'À renseigner', errors:'À corriger'
  });
  const filterNote = document.createElement('span');
  bar.append(filterNote);
  const refilter = toolFilter(search, cards, () => {
    const hidden = cards.filter(card => card.hidden).length;
    filterNote.hidden = hidden === 0;
    filterNote.textContent = hidden === 1 ? 'Une ligne masquée reste incluse dans le rapport.'
      : hidden + ' lignes masquées restent incluses dans le rapport.';
  }, card => {
    if (mode.value === 'played') return played(card);
    if (['unknown','late','absent'].includes(mode.value)) return field(card,'status').value === mode.value;
    if (mode.value === 'errors') return card.classList.contains('rr-inconsistent');
    return true;
  });
  mode.onchange = refilter;
  const resetView = document.createElement('button');
  resetView.textContent = 'Afficher tout';
  resetView.onclick = () => {
    search.value = '';
    mode.value = 'all';
    refilter();
    search.focus();
  };
  bar.append(resetView);
  const totals = document.createElement('output');
  const progress = document.createElement('progress');
  progress.max = cards.length;
  progress.setAttribute('aria-label', 'Présences renseignées');
  bar.append(progress);
  bar.append(totals);
  const warning = document.createElement('span');
  warning.setAttribute('role','alert');
  bar.append(warning);
  const repair = document.createElement('button');
  repair.textContent = 'Voir les lignes à corriger';
  repair.onclick = () => {
    // Une recherche par pseudo peut masquer la ligne qui bloque la feuille.
    search.value = '';
    mode.value = 'errors';
    refilter();
    $('.rr-inconsistent [aria-invalid="true"]',board)?.focus();
  };
  repair.hidden = true;
  bar.append(repair);
  function update() {
    const active = cards.filter(played);
    progress.value = cards.filter(card => field(card,'status').value !== 'unknown').length;
    progress.title = progress.value + ' / ' + cards.length + ' présences renseignées';
    const late = active.filter(card => field(card,'status').value === 'late').length;
    const absent = progress.value - active.length;
    // Une ligne non jouée serait exclue des statistiques même si elle contient des kills.
    if (!field(cards[0],'status').disabled) {
      const invalid = cards.filter(card => {
        const inputs = $$('input[data-field]',card);
        const inGame = played(card);
        let error = false;
        for (const input of inputs) {
          const bad = reportInputError(input, inGame);
          input.setAttribute('aria-invalid', String(bad));
          error ||= bad;
        }
        card.classList.toggle('rr-inconsistent',error);
        return error;
      });
      repair.hidden = !invalid.length;
      warning.textContent = invalid.length
        ? 'Vérifie les présences et les valeurs entières de 0 à 2 147 483 647. Joueurs concernés : ' +
          invalid.map(card => $('header strong',card).textContent).join(', ') : '';
      if (!active.length && !invalid.length) warning.textContent = 'Indique au moins un joueur présent ou en retard.';
      save.disabled = !!invalid.length || !active.length;
      save.title = warning.textContent;
    }
    const sum = key => active.reduce((n, card) => n + Number(field(card,key).value), 0);
    totals.textContent = progress.title + ' · ' + active.length + ' en jeu · ' +
      late + (late===1?' retard · ':' retards · ') + absent + (absent===1?' absence · ':' absences · ') +
      sum('kills') + ' élim. · ' + sum('deaths') + ' morts · ' + sum('assists') + ' assist.';
    const mvp = active.find(card => field(card,'is_mvp').checked);
    // Les champs dépendent du mode de la rencontre.
    totals.textContent += field(cards[0],'damage')
      ? ' · ' + sum('damage') + ' dégâts · ' + sum('revives') + ' sauvetages'
      : ' · ' + sum('objective_score') + ' pts objectif';
    if (mvp) totals.textContent += ' · MVP ' + $('header strong',mvp).textContent;
    // Conserver la ligne en cours d'édition jusqu'à la fin de la saisie.
    if (!board.contains(document.activeElement)) refilter();
  }
  board.onchange = refilter;
  if (!field(cards[0],'status').disabled) {
    const fill = document.createElement('button');
    const undo = document.createElement('button');
    const changed = new Set();
    undo.hidden = true;
    undo.textContent = 'Annuler les présences groupées';
    undo.onclick = () => {
      for (const status of changed) if (status.value==='present') status.value='unknown';
      changed.clear();
      undo.hidden = true;
      update();
    };
    // Une retouche manuelle est prioritaire, même si le statut redevient présent.
    for (const card of cards) field(card,'status').addEventListener('change', event=>{
      changed.delete(event.target);
      undo.hidden = !changed.size;
    });
    fill.textContent = 'Présents · non renseignés visibles';
    fill.onclick = () => {
      const next = cards.filter(card=>!card.hidden && field(card,'status').value==='unknown');
      if (!next.length) return toast('Aucune présence visible à compléter.');
      changed.clear();
      // Les absences et retards déjà renseignés restent prioritaires.
      for (const card of next) {
        const status = field(card,'status');
        status.value = 'present';
        changed.add(status);
      }
      undo.hidden = false;
      update();
    };
    bar.append(fill,undo);
  }
  board.oninput = event => {
    // Le palmarès ne montre qu'un MVP par opération.
    if (event.target.dataset.field === 'is_mvp' && event.target.checked) {
      for (const card of cards) {
        const mvp = field(card,'is_mvp');
        if (mvp !== event.target) mvp.checked = false;
      }
    }
    update();
  };
  update();
}
