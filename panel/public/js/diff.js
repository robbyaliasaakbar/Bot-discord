import { el } from './dom.js';

function splitLines(text) {
  const norm = String(text ?? '').replace(/\r\n/g, '\n');
  if (norm === '') return [];
  return norm.split('\n');
}

export function computeLineDiff(oldText, newText) {
  const a = splitLines(oldText);
  const b = splitLines(newText);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const rows = [];
  for (let i = 0; i < prefix; i++) {
    rows.push({ type: 'eq', oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);

  if (midA.length * midB.length <= 250000) {
    const m = midA.length;
    const n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          dp[i][j] = dp[i + 1][j + 1] + 1;
        } else {
          dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        rows.push({
          type: 'eq',
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midA[i],
        });
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        rows.push({
          type: 'del',
          oldLine: prefix + i + 1,
          newLine: null,
          text: midA[i],
        });
        i += 1;
      } else {
        rows.push({
          type: 'add',
          oldLine: null,
          newLine: prefix + j + 1,
          text: midB[j],
        });
        j += 1;
      }
    }
    while (i < m) {
      rows.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midA[i] });
      i += 1;
    }
    while (j < n) {
      rows.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midB[j] });
      j += 1;
    }
  } else {
    for (let i = 0; i < midA.length; i++) {
      rows.push({ type: 'del', oldLine: prefix + i + 1, newLine: null, text: midA[i] });
    }
    for (let j = 0; j < midB.length; j++) {
      rows.push({ type: 'add', oldLine: null, newLine: prefix + j + 1, text: midB[j] });
    }
  }

  for (let k = 0; k < suffix; k++) {
    const idxA = a.length - suffix + k;
    const idxB = b.length - suffix + k;
    rows.push({
      type: 'eq',
      oldLine: idxA + 1,
      newLine: idxB + 1,
      text: a[idxA],
    });
  }

  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.type === 'add') added += 1;
    else if (r.type === 'del') removed += 1;
  }

  return { rows, added, removed };
}

export function renderDiffView(oldText, newText, { onlyChanges = false } = {}) {
  const diff = computeLineDiff(oldText, newText);
  const visibleRows = onlyChanges
    ? diff.rows.filter((r) => r.type !== 'eq')
    : diff.rows;

  const summary = el(
    'div',
    { className: 'flex-between mb-2' },
    el(
      'div',
      { className: 'flex-row' },
      el('span', { className: 'badge badge-solid mono' }, `+${diff.added} baris`),
      el('span', { className: 'badge badge-crimson-outline mono' }, `-${diff.removed} baris`)
    ),
    el(
      'span',
      { className: 'muted-text mono' },
      `${diff.rows.length} baris dibandingkan`
    )
  );

  if (diff.added === 0 && diff.removed === 0) {
    return el(
      'div',
      null,
      summary,
      el('div', { className: 'linen-card muted-text' }, 'Tidak ada perbedaan baris antara kedua versi.')
    );
  }

  const list = el('div', { className: 'diff-container' });
  for (const row of visibleRows) {
    const cls = row.type === 'add' ? 'diff-row is-add' : row.type === 'del' ? 'diff-row is-del' : 'diff-row';
    const sigil = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
    list.appendChild(
      el(
        'div',
        { className: cls },
        el('span', { className: 'diff-ln' }, row.oldLine !== null ? String(row.oldLine) : ''),
        el('span', { className: 'diff-ln' }, row.newLine !== null ? String(row.newLine) : ''),
        el('span', { className: 'diff-sigil' }, sigil),
        el('span', { className: 'diff-text' }, row.text || ' ')
      )
    );
  }

  return el('div', null, summary, list);
}
