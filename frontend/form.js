function renderRecentForm(root, player, state) {
  root.replaceChildren();
  if (!player) return;
  const events = new Map(state.events.map(event => [Number(event.id), event]));
  const games = state.attendance
    .filter(row => Number(row.player_id) === Number(player.id) && ['present', 'late'].includes(row.status))
    .map(row => ({...row, event: events.get(Number(row.event_id))}))
    .filter(row => row.event?.report_submitted_at && row.event.division === player.division)
    .sort((a, b) => (a.event.date + a.event.time).localeCompare(b.event.date + b.event.time)
      || a.event.id - b.event.id)
    .slice(-10);
  if (!games.length) return;

  function add(parent, tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  }
  const br = player.division === 'BR';
  const metrics = br
    ? [['kills', 'Éliminations'], ['damage', 'Dégâts'], ['revives', 'Sauvetages']]
    : [['kills', 'Éliminations'], ['objective_score', 'Objectif'], ['assists', 'Assistances']];
  const number = new Intl.NumberFormat('fr-FR', {maximumFractionDigits: 1});
  const panel = add(root, 'article', 'rr-form');
  const head = add(panel, 'header', 'rr-form-head');
  add(head, 'h2', '', 'FORME RÉCENTE');
  const metric = add(head, 'select', '');
  metric.setAttribute('aria-label', 'Statistique à comparer');
  for (const [field, label] of metrics) add(metric, 'option', '', label).value = field;
  const insight = add(panel, 'p', 'rr-form-insight');
  insight.setAttribute('aria-live', 'polite');
  const bars = add(panel, 'div', 'rr-form-bars');
  const detail = add(panel, 'div', 'rr-form-detail');
  detail.setAttribute('aria-live', 'polite');
  let selected = games.length - 1;
  const date = game => game.event.date.split('-').reverse().join('/');

  function selectGame(index) {
    selected = index;
    Array.from(bars.children).forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
    const game = games[index];
    detail.replaceChildren();
    add(detail, 'strong', '', [date(game), game.event.name, game.won && 'Victoire', game.is_mvp && 'MVP']
      .filter(Boolean).join(' · '));
    const stats = metrics.map(([field, label]) => label + ' ' + number.format(game[field]));
    stats.push('Morts ' + number.format(game.deaths));
    if (br && game.placement > 0) stats.push('Top ' + game.placement);
    add(detail, 'span', '', stats.join(' · '));
  }

  function draw() {
    const values = games.map(game => Number(game[metric.value] || 0));
    const max = Math.max(...values);
    const average = values.reduce((sum, value) => sum + value, 0) / games.length;
    const count = games.length === 1 ? '1 match joué' : games.length + ' derniers matchs joués';
    insight.textContent = count + ' · Moyenne ' + number.format(average) + ' · Record sur la période ' + number.format(max);
    bars.replaceChildren();
    games.forEach((game, i) => {
      const button = add(bars, 'button', '');
      button.type = 'button';
      button.setAttribute('aria-label', [date(game), game.event.name, metric.selectedOptions[0].textContent, values[i]].join(', '));
      add(button, 'b', '', number.format(values[i]));
      const bar = add(button, 'span', '');
      bar.style.height = (max ? 90 * values[i] / max : 0) + 'px';
      add(button, 'small', '', date(game).slice(0, 5));
      button.addEventListener('click', () => selectGame(i));
    });
    selectGame(selected);
    // Ajuster uniquement le défilement horizontal du graphique.
    // Le match consulté peut être plus ancien que la dernière barre visible.
    const focusBar=bars.children[selected];
    const delta=focusBar.getBoundingClientRect().left-bars.getBoundingClientRect().left;
    bars.scrollLeft+=delta-(bars.clientWidth-focusBar.offsetWidth)/2;
  }
  metric.addEventListener('change', draw);
  draw();
}
