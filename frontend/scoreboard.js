function scoreboardDuration(s) {
  return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's';
}

function scoreboardSummary(event, rows, personalId) {
  // Ne jamais inclure les autres joueurs dans une copie du score individuel.
  const individual = personalId != null;
  const selected = individual ? rows.filter(r => Number(r.player_id) === Number(personalId)) : rows;
  const kills = selected.reduce((sum, r) => sum + Number(r.kills), 0);
  const label = individual ? 'Score individuel' :
    kills + (kills===1?' élimination':' éliminations') + ' · ' + selected.length + (selected.length===1?' joueur':' joueurs');
  return [
    (event.is_published ? 'Ruban Rouge' : 'Interne · Ruban Rouge') + ' / ' + event.squad,
    event.date + ' · ' + (event.result_title || event.name),
    label,
    ...selected.map(r => (r.is_mvp ? '★ MVP ' : '') + r.name + ' · ' +
      [r.kills, r.deaths, r.assists].join('/') + ' K/M/A · ' +
      (event.division === 'BR'
        ? [r.placement && 'Top ' + r.placement, r.damage + ' dégâts', r.revives + (r.revives===1?' sauvetage':' sauvetages'),
           r.survival_seconds && 'Survie ' + scoreboardDuration(r.survival_seconds)].filter(Boolean).join(' · ')
        : r.objective_score + ' pts objectif'))
  ].join('\n');
}

function scoreboardRows(event, state) {
  const players = new Map(state.players.map(p => [Number(p.id), p.pseudo]));
  const rows = state.attendance
    .filter(r => Number(r.event_id) === Number(event.id) && ['present', 'late'].includes(r.status))
    .map(r => ({
      ...r,
      name: (players.get(Number(r.player_id)) || 'Ancien joueur').replace(/\s+R><R$/i, ''),
      kd: r.kills / Math.max(1, r.deaths),
      differential: r.kills - r.deaths,
      kda: (Number(r.kills)+Number(r.assists||0))/Math.max(1,r.deaths),
      placement: r.placement || null
    }));
  // Sans élimination collective, aucune part ne peut être calculée.
  const totalKills = rows.reduce((sum, row) => sum + Number(row.kills), 0);
  for (const row of rows) row.share = totalKills ? row.kills / totalKills : null;
  return rows;
}

function renderScoreboard(root, event, state) {
  const rows = scoreboardRows(event,state);
  if (!rows.length) return;
  const percent = new Intl.NumberFormat('fr-FR', {style: 'percent', maximumFractionDigits: 1});

  const columns = [
    ['name', 'Joueur'], ['kills', 'Kills'], ['deaths', 'Morts'], ['assists', 'Assists'],
    ['kd', 'K/D', n => n.toFixed(2)],
    ['differential','Écart', n => n>0 ? '+'+n : String(n)],
    ['kda','KDA', n => n.toFixed(2)],
    ['share', 'Part des kills', n => percent.format(n)],
    ['won','Victoire', won => won ? 'Oui' : '—'],
    ...(event.division === 'BR'
      ? [['placement', 'Place'], ['damage', 'Dégâts'], ['revives', 'Sauvetages'], ['survival_seconds', 'Survie', scoreboardDuration]]
      : [['objective_score', 'Objectif']])
  ];
  function add(parent, tag, text, className) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  }

  const board = document.createElement('section');
  board.className = 'rr-score';
  root.insertBefore(board, root.querySelector('.event-report-meta'));
  const bar = add(board, 'div', null, 'rr-score-bar');
  add(bar, 'h3', 'Classement · ' + event.squad);
  const copy = add(bar, 'button', 'Copier le résumé');
  copy.type = 'button';
  const feedback = add(board, 'div');
  let copyRequest = 0;
  feedback.setAttribute('role', 'status');
  const scroll = add(board, 'div', null, 'rr-score-scroll');
  scroll.tabIndex = 0;
  scroll.setAttribute('role','region');
  scroll.setAttribute('aria-label','Classement défilant. Utiliser les flèches pour parcourir les colonnes.');
  const table = add(scroll, 'table');
  const toggle = add(bar, 'button', '');
  toggle.type = 'button';
  let compact = matchMedia('(max-width: 600px)').matches;
  function setDensity(){
    table.classList.toggle('rr-score-compact',compact);
    toggle.textContent = compact ? 'Toutes les statistiques' : 'Vue compacte';
    // Un tri actif doit rester visible lorsque sa colonne est masquée.
    if (compact && key && !['name','kills','deaths','assists'].includes(key)) sort('kills');
    scroll.scrollLeft = 0;
  }
  toggle.onclick = () => { compact = !compact; setDensity(); };
  table.setAttribute('aria-label', 'Statistiques individuelles du match');
  const header = add(add(table, 'thead'), 'tr');
  const body = add(table, 'tbody');
  // La copie suit le filtre, mais la part des kills reste calculée sur toute l’équipe.
  let personal = false;
  if (rows.length>1 && rows.some(r=>Number(r.player_id)===Number(state.user?.player_id))) {
    const mine = add(bar, 'button', 'Mon score uniquement');
    mine.type = 'button';
    mine.setAttribute('aria-pressed','false');
    mine.onclick = () => {
      personal = !personal;
      copy.textContent = personal ? 'Copier mon score' : 'Copier le résumé';
      copyRequest++;
      feedback.replaceChildren();
      mine.setAttribute('aria-pressed',String(personal));
      mine.textContent = personal ? 'Voir toute l’équipe' : 'Mon score uniquement';
      for (const row of body.rows) row.hidden = personal && !row.classList.contains('rr-score-me');
    };
  }
  let key, direction;
  const buttons = columns.map(([field, label]) => {
    const th = add(header, 'th');
    th.scope = 'col';
    const button = add(th, 'button', label);
    if (field==='differential') button.title='Éliminations moins morts';
    if (field==='kda') button.title='(Éliminations + assistances) / morts, minimum une mort';
    button.type = 'button';
    button.onclick = () => sort(field);
    return button;
  });

  function sort(field) {
    copyRequest++;
    direction = key === field ? -direction : ['placement', 'name', 'deaths'].includes(field) ? 1 : -1;
    key = field;
    buttons.forEach((button, index) => {
      const th = button.parentElement;
      if (columns[index][0] === key) th.setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      else th.removeAttribute('aria-sort');
    });
    const byName = (a,b) => a.name.localeCompare(b.name, 'fr') || a.player_id-b.player_id;
    rows.sort((a, b) => {
      // Les valeurs inconnues restent en dernier, quel que soit le sens du tri.
      if (a[key] == null || b[key] == null) return Number(a[key] == null) - Number(b[key] == null) || byName(a,b);
      if (key === 'name') return direction * byName(a,b);
      return direction * (a[key] - b[key]) || byName(a,b);
    });
    body.replaceChildren();
    for (const row of rows) {
      const tr = add(body, 'tr');
      // L'identifiant reste stable même si le pseudo ou l'ordre de tri change.
      const mine = Number(state.user?.player_id) === Number(row.player_id);
      if (mine) tr.classList.add('rr-score-me');
      tr.hidden = personal && !mine;
      for (const [field, , format] of columns) {
        const value = row[field];
        const cell = add(tr, field === 'name' ? 'th' : 'td', value == null ? '—' : format ? format(value) : value);
        if (field === 'name') {
          cell.scope = 'row';
          if (mine) add(cell, 'span', 'Vous', 'rr-score-you');
          if (row.is_mvp) add(cell, 'span', 'MVP');
        }
      }
    }
    feedback.replaceChildren();
  }
  sort('kills');
  setDensity();

  copy.onclick = async () => {
    const request = ++copyRequest;
    const summary = scoreboardSummary(event, rows, personal ? state.user.player_id : null);
    try {
      await navigator.clipboard.writeText(summary);
      if (request !== copyRequest) return;
      feedback.textContent = 'Résumé copié.';
    } catch {
      if (request !== copyRequest) return;
      feedback.textContent = 'Copie manuelle du résumé';
      const text = add(feedback, 'textarea');
      text.setAttribute('aria-label', 'Résumé du match');
      text.readOnly = true;
      text.rows = Math.min(9,summary.split('\n').length+1);
      text.value = summary;
      text.focus();
      text.select();
    }
  };
}
