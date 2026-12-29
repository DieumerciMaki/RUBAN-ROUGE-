function renderRecentForm(root, player, state) {
  root.replaceChildren();
  if (!player) return;
  const events = new Map(state.events.map(event => [Number(event.id), event]));
  const recent = state.attendance
    .filter(row => Number(row.player_id) === Number(player.id) && ['present', 'late'].includes(row.status))
    .map(row => ({...row, event: events.get(Number(row.event_id))}))
    .filter(row => row.event?.report_submitted_at && row.event.division === player.division
      && (!player.squad || !row.event.squad || row.event.squad === player.squad))
    .sort((a, b) => (a.event.date + a.event.time).localeCompare(b.event.date + b.event.time)
      || a.event.id - b.event.id)
    .slice(-10);
  if (!recent.length) return;
  let games = recent;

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
  if(br)metrics.push(['survival_seconds','Survie']);
  metrics.push(['deaths','Morts']);
  const number = new Intl.NumberFormat('fr-FR', {maximumFractionDigits: 1});
  const formatStat=(key,value)=>key==='survival_seconds'
    ? Math.floor(Math.round(value)/60)+'m '+String(Math.round(value)%60).padStart(2,'0')+'s'
    : number.format(value);
  const panel = add(root, 'article', 'rr-form');
  const head = add(panel, 'header', 'rr-form-head');
  add(head, 'h2', '', 'FORME RÉCENTE');
  const controls = add(head, 'div', 'rr-form-controls');
  const metric = add(controls, 'select', '');
  metric.setAttribute('aria-label', 'Statistique à comparer');
  for (const [field, label] of metrics) add(metric, 'option', '', label).value = field;
  if (recent.length > 5) {
    const period = add(controls, 'select', '');
    period.setAttribute('aria-label', 'Période de comparaison');
    for (const size of [10, 5]) add(period, 'option', '', size + ' matchs').value = size;
    period.addEventListener('change', () => {
      // Conserver le match consulté tant qu’il appartient à la période choisie.
      const current = games[selected];
      games = recent.slice(-Number(period.value));
      selected = games.includes(current) ? games.indexOf(current) : games.length - 1;
      draw();
    });
  }
  const insight = add(panel, 'p', 'rr-form-insight');
  insight.setAttribute('aria-live', 'polite');
  const awards = add(panel, 'div', 'rr-form-awards');
  awards.setAttribute('aria-live', 'polite');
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
    const stats = metrics.map(([field, label]) => label + ' ' + formatStat(field,game[field]||0));
    stats.push('K/D ' + number.format(game.kills / Math.max(1,game.deaths)));
    if (br && game.placement > 0) stats.push('Top ' + game.placement);
    add(detail, 'span', '', stats.join(' · '));
    if(games.length>1){
      const field=metric.value;
      const average=games.reduce((sum,item)=>sum+Number(item[field]||0),0)/games.length;
      const delta=(game[field]||0)-average;
      const label=metric.selectedOptions[0].textContent;
      const difference=formatStat(field,Math.abs(delta));
      add(detail,'span','',label+' · '+(difference===formatStat(field,0)?'Dans la moyenne':
        (delta>0?'+':'−')+difference+' par rapport à la moyenne'));
    }
  }

  function draw() {
    // La série actuelle part du dernier match et s’arrête au premier revers.
    let streak = 0;
    for (let i = games.length - 1; i >= 0 && games[i].won; i--) streak++;
    awards.replaceChildren();
    add(awards, 'span', '', 'Série en cours · ' + streak + (streak > 1 ? ' victoires' : ' victoire'));
    add(awards, 'span', '', 'MVP · ' + games.filter(game => game.is_mvp).length + ' / ' + games.length);
    const wins=games.filter(game=>game.won).length;
    add(awards,'span','', 'Victoires · '+wins+'/'+games.length+' ('+number.format(100*wins/games.length)+' %)');
    const values = games.map(game => Number(game[metric.value] || 0));
    const max = Math.max(...values);
    const average = values.reduce((sum, value) => sum + value, 0) / games.length;
    const count = games.length === 1 ? '1 match joué' : games.length + ' derniers matchs joués';
    insight.textContent = count + ' · Moyenne ' + formatStat(metric.value,average) + (metric.value==='deaths'?' · Minimum '+number.format(Math.min(...values)):' · Record sur la période '+formatStat(metric.value,max));
    bars.replaceChildren();
    games.forEach((game, i) => {
      const button = add(bars, 'button', '');
      button.type = 'button';
      button.setAttribute('aria-label', [date(game), game.event.name, metric.selectedOptions[0].textContent, formatStat(metric.value,values[i])].join(', '));
      add(button, 'b', '', formatStat(metric.value,values[i]));
      const bar = add(button, 'span', '');
      bar.style.height = (max ? 90 * values[i] / max : 0) + 'px';
      add(button, 'small', '', date(game).slice(0, 5));
      button.addEventListener('click', () => selectGame(i));
      button.addEventListener('keydown',e=>{
        const target={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:games.length-1}[e.key];
        if(!Number.isInteger(target))return;
        e.preventDefault();
        const index=Math.max(0,Math.min(target,games.length-1));
        bars.children[index].focus();
        selectGame(index);
      });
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
