// All lists use the current account's already scoped data.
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

function toolFilter(search, rows, apply) {
  const count = document.createElement('output');
  search.parentElement.append(count);
  const normalize = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function update() {
    const needle = normalize(search.value.trim());
    let matches = 0;
    for (const row of rows) {
      row.hidden = !normalize(row.textContent).includes(needle);
      if (!row.hidden) matches++;
    }
    count.textContent = matches ? matches + ' / ' + rows.length : 'Aucun résultat';
    apply?.();
  }
  search.addEventListener('input', update);
  update();
  return update;
}

function enhanceRoster() {
  const board = $('#roster-board'), bar = toolBar(board);
  const rows = $$('.roster-row', board);
  if (!rows.length) return bar.remove();
  const search = toolSearch(bar, 'Pseudo, UID, rôle ou pays');
  toolFilter(search, rows, () => {
    for (const section of $$('.squad-section', board)) {
      section.hidden = !!search.value.trim() && !$('.roster-row:not([hidden])', section);
    }
  });
}

function enhanceOperations() {}
function enhanceMatch() {}
