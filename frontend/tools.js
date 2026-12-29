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

function toolFilter(search, rows, apply, include = () => true) {
  const count = document.createElement('output');
  search.parentElement.append(count);
  const normalize = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function update() {
    const needle = normalize(search.value.trim());
    let matches = 0;
    for (const row of rows) {
      row.hidden = !include(row) || !normalize(row.textContent).includes(needle);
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
    default: 'Ordre initial', name: 'Pseudo A–Z', presence: 'Régularité décroissante'
  });
  const players = new Map(activePlayers().map(p => [p.pseudo, p]));
  const name = row => $('.roster-name', row).textContent;
  const rate = row => Number(players.get(name(row))?.presence || 0);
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
    for (const section of $('.squad-section', board)) {
      const members = rows.filter(row => section.contains(row));
      if (sort.value === 'name') members.sort((a,b) => name(a).localeCompare(name(b), 'fr'));
      if (sort.value === 'presence') members.sort((a,b) => rate(b) - rate(a));
      members.forEach((row,index) => {
        row.parentElement.append(row);
        $('.roster-num',row).textContent = String(index+1).padStart(2,'0');
      });
    }
  };
  toolFilter(search, rows, () => {
    for (const section of $$('.squad-section', board)) {
      section.hidden = !!search.value.trim() && !$('.roster-row:not([hidden])', section);
    }
  });
}

function enhanceOperations() {
  const board = $('#ops-board'), bar = toolBar(board);
  const rows = $('.operation-result', board);
  if (!rows.length) return bar.remove();
  const search = toolSearch(bar, 'Rechercher une opération ou une équipe');
  const byId = new Map(state.events.map(event => [String(event.id),event]));
  const eventOf = row => byId.get($('[data-event-detail]',row).dataset.eventDetail);
  for (const row of rows) {
    const event = eventOf(row);
    const actions = document.createElement('div');
    actions.className = 'rr-op-links';
    row.append(actions);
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
  const schedule = toolSelect(bar, 'Période', {
    all:'Toutes les dates', next:'À venir', past:'Passées'
  });
  // Les horaires saisis par le capitaine sont exprimés en heure locale.
  const starts = row => new Date(eventOf(row).date + 'T' + eventOf(row).time);
  const update = toolFilter(search, rows, null, row => {
    const event = eventOf(row);
    if (schedule.value === 'next' && starts(row) < Date.now()) return false;
    if (schedule.value === 'past' && starts(row) >= Date.now()) return false;
    if (filter.value === 'open') return !event.report_submitted_at;
    if (filter.value === 'sent') return event.report_submitted_at && !event.is_published;
    if (filter.value === 'public') return event.is_published;
    return true;
  });
  filter.onchange = update;
  schedule.onchange = () => {
    const ordered = schedule.value === 'next' ? rows.slice().reverse() : rows;
    board.append(...ordered);
    update();
  };
}
function enhanceMatch() {}
