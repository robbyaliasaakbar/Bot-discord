const SNOWFLAKE_RE = /^\d{17,20}$/;

export function isSnowflake(value) {
  return SNOWFLAKE_RE.test(String(value || '').trim());
}

export function clear(node) {
  if (node && typeof node.replaceChildren === 'function') {
    node.replaceChildren();
  }
  return node;
}

export function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    for (const [key, val] of Object.entries(attrs)) {
      if (val === null || val === undefined || val === false) continue;
      if (key === 'style') {
        // CSP ketat melarang atribut inline style=""
        continue;
      }
      if (key === 'className' || key === 'class') {
        node.className = Array.isArray(val) ? val.filter(Boolean).join(' ') : String(val);
      } else if (key === 'dataset' && typeof val === 'object') {
        for (const [dKey, dVal] of Object.entries(val)) {
          if (dVal !== undefined && dVal !== null) {
            node.dataset[dKey] = String(dVal);
          }
        }
      } else if (key.startsWith('on') && typeof val === 'function') {
        const eventName = key.slice(2).toLowerCase();
        node.addEventListener(eventName, val);
      } else if (key === 'value' && ('value' in node)) {
        node.value = String(val);
      } else if (key === 'checked' && ('checked' in node)) {
        node.checked = Boolean(val);
      } else if (key === 'disabled' || key === 'readOnly' || key === 'required' || key === 'hidden' || key === 'multiple' || key === 'selected') {
        if (val) {
          node[key] = true;
          if (key === 'hidden') node.setAttribute('hidden', '');
        }
      } else if (key === 'htmlFor') {
        node.setAttribute('for', String(val));
      } else if (val === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(val));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

export function mount(parent, ...children) {
  clear(parent);
  appendChildren(parent, children);
  return parent;
}

function appendInlineMarkdown(target, text) {
  const str = String(text || '');
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIdx = 0;
  let match;

  while ((match = tokenRe.exec(str)) !== null) {
    if (match.index > lastIdx) {
      target.appendChild(document.createTextNode(str.slice(lastIdx, match.index)));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      target.appendChild(el('code', { className: 'md-code-inline' }, token.slice(1, -1)));
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      target.appendChild(el('strong', null, token.slice(2, -2)));
    } else if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      target.appendChild(el('em', null, token.slice(1, -1)));
    } else {
      target.appendChild(document.createTextNode(token));
    }
    lastIdx = tokenRe.lastIndex;
  }

  if (lastIdx < str.length) {
    target.appendChild(document.createTextNode(str.slice(lastIdx)));
  }
}

export function renderSafeMarkdown(container, markdownText) {
  clear(container);
  const lines = String(markdownText || '').replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let headingCounter = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      container.appendChild(el('pre', { className: 'md-pre' }, codeLines.join('\n')));
      continue;
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const cls = level === 1 ? 'md-h1' : level === 2 ? 'md-h2' : 'md-h3';
      const hNode = el(`h${level}`, {
        className: cls,
        dataset: { headingIdx: String(headingCounter) },
      });
      headingCounter += 1;
      appendInlineMarkdown(hNode, headingMatch[2].trim());
      container.appendChild(hNode);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const qNode = el('blockquote', { className: 'md-quote' });
      appendInlineMarkdown(qNode, quoteLines.join(' '));
      container.appendChild(qNode);
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const ul = el('ul', { className: 'md-ul' });
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        const li = el('li');
        appendInlineMarkdown(li, lines[i].trim().replace(/^[-*]\s+/, ''));
        ul.appendChild(li);
        i += 1;
      }
      container.appendChild(ul);
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const ol = el('ol', { className: 'md-ol' });
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        const li = el('li');
        appendInlineMarkdown(li, lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        ol.appendChild(li);
        i += 1;
      }
      container.appendChild(ol);
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3})\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('```') &&
      !/^>\s?/.test(lines[i].trim()) &&
      !/^[-*]\s+/.test(lines[i].trim()) &&
      !/^\d+[.)]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    const pNode = el('p', { className: 'md-p' });
    appendInlineMarkdown(pNode, paraLines.join(' '));
    container.appendChild(pNode);
  }
}

export function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (!Number.isFinite(num) || num <= 0) return '0 B';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatDurationSeconds(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds || 0)));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}h ${h}j ${m}m`;
  if (h > 0) return `${h}j ${m}m ${s}d`;
  if (m > 0) return `${m}m ${s}d`;
  return `${s}d`;
}

export function formatMsClock(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
  const totalSec = Math.max(0, Math.floor(Number(ms) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatTimestamp(isoString) {
  if (!isoString) return '—';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return String(isoString);
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatTimeOnly(isoString) {
  if (!isoString) return '--:--:--';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function initialsFromName(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'ID';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}
