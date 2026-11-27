import { apiGet, apiPut } from '../api.js';
import {
  el,
  formatBytes,
  formatTimestamp,
  mount,
  renderSafeMarkdown,
} from '../dom.js';
import { setDirtySection } from '../state.js';
import { openBackupDrawer } from '../components/backupDrawer.js';
import { icon } from '../components/icons.js';
import { conflictDialog } from '../components/modal.js';
import { toastError, toastInfo, toastSuccess } from '../components/toast.js';

function extractTocHeadings(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const headings = [];
  let offset = 0;
  let headingIdx = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(/^(#{1,3})\s+(.+)$/);
    if (match) {
      const level = match[1].length;
      if (level <= 2) {
        headings.push({
          level,
          title: match[2].trim(),
          lineNumber: i + 1,
          offset,
          headingIdx,
        });
      }
      headingIdx += 1;
    }
    offset += line.length + 1;
  }
  return headings;
}

/**
 * Memindai bagian di bawah `# Character` sampai heading level-1 `# ` berikutnya (non-blocking).
 */
function runCopywritingLinter(text) {
  const norm = String(text || '').replace(/\r\n/g, '\n');
  const lines = norm.split('\n');
  const findings = [];

  let inCharacterSection = false;
  let offset = 0;
  let hasCharacterHeading = false;

  const rules = [
    { id: 'em-dash', label: 'Em-dash (—)', re: /\u2014/g },
    { id: 'en-dash', label: 'En-dash (–)', re: /\u2013/g },
    { id: 'semicolon', label: 'Titik koma (;)', re: /;/g },
    { id: 'plus', label: 'Tanda tambah (+)', re: /\+/g },
    { id: 'emoji', label: 'Emoji', re: /\p{Extended_Pictographic}/gu },
  ];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^#\s+character\b/i.test(line.trim())) {
      inCharacterSection = true;
      hasCharacterHeading = true;
      offset += line.length + 1;
      continue;
    }
    if (inCharacterSection && /^#\s+/.test(line.trim())) {
      inCharacterSection = false;
    }

    if (inCharacterSection) {
      for (const rule of rules) {
        rule.re.lastIndex = 0;
        let m;
        while ((m = rule.re.exec(line)) !== null) {
          const start = offset + m.index;
          const end = start + m[0].length;
          const snippetStart = Math.max(0, m.index - 18);
          const snippetEnd = Math.min(line.length, m.index + m[0].length + 18);
          findings.push({
            rule: rule.label,
            lineNumber: i + 1,
            column: m.index + 1,
            start,
            end,
            matchText: m[0],
            snippet: line.slice(snippetStart, snippetEnd).trim(),
          });
          if (findings.length >= 120) break;
        }
        if (findings.length >= 120) break;
      }
    }

    offset += line.length + 1;
    if (findings.length >= 120) break;
  }

  return { hasCharacterHeading, findings };
}

export function mountPromptView(container) {
  let destroyed = false;
  let serverContent = '';
  let draftContent = '';
  let fallbackPrompt = '';
  let promptMeta = { exists: false, source: 'fallback', sha256: null, sizeBytes: 0, updatedAt: null };

  let mode = 'split'; // 'edit' | 'split' | 'preview'
  let fontMode = 'sans'; // 'sans' | 'mono'
  let showToc = true;
  let showLinter = true;
  let isFullscreen = false;
  let saving = false;

  const root = el('div');
  const dirtyBadge = el('span', { className: 'badge badge-crimson-solid', hidden: true }, 'BELUM DISIMPAN');
  const saveBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      onClick: () => handleSave(false),
    },
    icon('check', 14),
    'Simpan (Ctrl+S)'
  );

  const fallbackBanner = el('div', { className: 'alert-banner mb-4', hidden: true });
  const statsBar = el('div', { className: 'flex-between mb-3' });
  const workspaceEl = el('div', { className: 'prompt-workspace' });
  const tocPanel = el('aside', { className: 'prompt-toc-panel', 'aria-label': 'Daftar Isi Heading' });
  const splitContainer = el('div', { className: 'prompt-editor-split is-split' });
  const previewPane = el('div', { className: 'prompt-preview-pane' });
  const linterSlot = el('div');

  const textarea = el('textarea', {
    className: 'prompt-textarea',
    'aria-label': 'Editor System Prompt',
    spellcheck: 'false',
    placeholder: '# Character\nTulis identitas dan instruksi Aisyah di sini…',
  });

  function updateDirtyState() {
    const isDirty = draftContent !== serverContent;
    setDirtySection('prompt', isDirty);
    dirtyBadge.hidden = !isDirty;
    saveBtn.disabled = saving || !isDirty;
  }

  function updateStatsAndPreview() {
    const chars = draftContent.length;
    const linesCount = draftContent === '' ? 0 : draftContent.replace(/\r\n/g, '\n').split('\n').length;
    const words = draftContent.trim() ? draftContent.trim().split(/\s+/).length : 0;
    const estTokens = Math.ceil(chars / 4);

    mount(
      statsBar,
      el(
        'div',
        { className: 'flex-row' },
        el('span', { className: 'badge mono' }, `${chars} karakter`),
        el('span', { className: 'badge mono' }, `${linesCount} baris`),
        el('span', { className: 'badge mono' }, `${words} kata`),
        el('span', { className: 'badge badge-solid mono' }, `~${estTokens} token`)
      ),
      el(
        'div',
        { className: 'muted-text mono' },
        `sha256:${String(promptMeta.sha256 || '').slice(0, 10)} · ${formatBytes(promptMeta.sizeBytes)} · ${formatTimestamp(promptMeta.updatedAt)}`
      )
    );

    if (mode !== 'edit') {
      renderSafeMarkdown(previewPane, draftContent);
    }

    renderToc();
    renderLinter();
  }

  function jumpToHeading(heading) {
    if (mode === 'preview') {
      const target = previewPane.querySelector(`[data-heading-idx="${heading.headingIdx}"]`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    textarea.focus();
    const end = heading.offset + heading.title.length + heading.level + 1;
    textarea.setSelectionRange(heading.offset, Math.min(end, draftContent.length));
    const totalLines = Math.max(1, draftContent.split('\n').length);
    const ratio = (heading.lineNumber - 1) / totalLines;
    textarea.scrollTop = Math.max(0, ratio * textarea.scrollHeight - 24);

    if (mode === 'split') {
      const target = previewPane.querySelector(`[data-heading-idx="${heading.headingIdx}"]`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function renderToc() {
    if (!showToc) {
      tocPanel.hidden = true;
      workspaceEl.className = 'prompt-workspace is-toc-hidden';
      return;
    }
    tocPanel.hidden = false;
    workspaceEl.className = 'prompt-workspace';

    const headings = extractTocHeadings(draftContent);
    if (headings.length === 0) {
      mount(
        tocPanel,
        el('div', { className: 'field-label mb-2' }, 'Daftar Isi (# / ##)'),
        el('p', { className: 'muted-text' }, 'Belum ada heading Markdown.')
      );
      return;
    }

    mount(
      tocPanel,
      el('div', { className: 'field-label mb-2' }, 'Daftar Isi (# / ##)'),
      el(
        'ul',
        { className: 'toc-list' },
        ...headings.map((h) =>
          el(
            'li',
            null,
            el(
              'button',
              {
                type: 'button',
                className: h.level === 2 ? 'toc-btn is-level-2' : 'toc-btn',
                onClick: () => jumpToHeading(h),
              },
              `${h.title}`
            )
          )
        )
      )
    );
  }

  function focusFinding(f) {
    if (mode === 'preview') {
      mode = 'split';
      applyLayoutModes();
    }
    textarea.focus();
    textarea.setSelectionRange(f.start, f.end);
    const totalLines = Math.max(1, draftContent.split('\n').length);
    const ratio = (f.lineNumber - 1) / totalLines;
    textarea.scrollTop = Math.max(0, ratio * textarea.scrollHeight - 80);
  }

  function renderLinter() {
    if (!showLinter) {
      mount(linterSlot);
      return;
    }

    const { hasCharacterHeading, findings } = runCopywritingLinter(draftContent);
    const head = el(
      'div',
      { className: 'paper-card-head' },
      el(
        'div',
        null,
        el(
          'div',
          { className: 'flex-row' },
          el('h3', { className: 'card-title' }, 'Copywriting Linter (# Character)'),
          el(
            'span',
            { className: findings.length > 0 ? 'badge badge-crimson-outline mono' : 'badge badge-solid mono' },
            `${findings.length} temuan`
          ),
          el('span', { className: 'badge' }, 'NON-BLOCKING')
        ),
        el(
          'p',
          { className: 'muted-text mt-2' },
          hasCharacterHeading
            ? 'Memeriksa karakter terlarang di bawah # Character (em-dash —, en-dash –, titik koma ;, tanda +, dan emoji). Klik temuan untuk menyorot di editor.'
            : 'Heading # Character belum ditemukan di naskah ini; linter otomatis aktif saat bagian # Character ada.'
        )
      )
    );

    if (!hasCharacterHeading || findings.length === 0) {
      mount(
        linterSlot,
        el(
          'section',
          { className: 'linter-panel paper-card' },
          head,
          el(
            'p',
            { className: 'muted-text' },
            hasCharacterHeading
              ? 'Bersih: tidak ditemukan em-dash, en-dash, titik koma, tanda +, maupun emoji di bawah # Character.'
              : 'Tidak ada bagian # Character untuk dipindai.'
          )
        )
      );
      return;
    }

    mount(
      linterSlot,
      el(
        'section',
        { className: 'linter-panel' },
        el('div', { className: 'paper-card' }, head),
        el(
          'ul',
          { className: 'linter-list' },
          ...findings.map((f) =>
            el(
              'li',
              null,
              el(
                'button',
                {
                  type: 'button',
                  className: 'linter-item-btn',
                  onClick: () => focusFinding(f),
                },
                el(
                  'div',
                  null,
                  el('span', { className: 'badge badge-crimson-outline mono' }, `Baris ${f.lineNumber}:${f.column}`),
                  ' ',
                  el('strong', null, f.rule),
                  ' ',
                  el('span', { className: 'muted-text mono' }, `…${f.snippet}…`)
                ),
                el('span', { className: 'label-nippo' }, 'Sorot')
              )
            )
          )
        )
      )
    );
  }

  function applyLayoutModes() {
    textarea.className = fontMode === 'mono' ? 'prompt-textarea is-mono' : 'prompt-textarea';

    if (mode === 'edit') {
      splitContainer.className = 'prompt-editor-split';
      mount(splitContainer, textarea);
    } else if (mode === 'preview') {
      splitContainer.className = 'prompt-editor-split';
      renderSafeMarkdown(previewPane, draftContent);
      mount(splitContainer, previewPane);
    } else {
      splitContainer.className = 'prompt-editor-split is-split';
      renderSafeMarkdown(previewPane, draftContent);
      mount(splitContainer, textarea, previewPane);
    }

    const contentHost = document.getElementById('main-content');
    if (contentHost) {
      if (isFullscreen) contentHost.classList.add('is-fullscreen');
      else contentHost.classList.remove('is-fullscreen');
    }
    renderToolbar();
  }

  const toolbarSlot = el('div', { className: 'flex-between mb-3' });

  function renderToolbar() {
    const modeBtns = ['edit', 'split', 'preview'].map((m) =>
      el(
        'button',
        {
          type: 'button',
          className: mode === m ? 'subtab-btn is-active' : 'subtab-btn',
          onClick: () => {
            mode = m;
            applyLayoutModes();
          },
        },
        m === 'edit' ? 'Edit' : m === 'split' ? 'Split' : 'Preview'
      )
    );

    const fontBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-sm',
        onClick: () => {
          fontMode = fontMode === 'sans' ? 'mono' : 'sans';
          applyLayoutModes();
        },
      },
      `Font: ${fontMode === 'mono' ? 'ChivoMono' : 'Supreme'}`
    );

    const tocBtn = el(
      'button',
      {
        type: 'button',
        className: showToc ? 'btn btn-primary btn-sm' : 'btn btn-sm',
        onClick: () => {
          showToc = !showToc;
          renderToc();
          renderToolbar();
        },
      },
      'Daftar Isi'
    );

    const lintBtn = el(
      'button',
      {
        type: 'button',
        className: showLinter ? 'btn btn-primary btn-sm' : 'btn btn-sm',
        onClick: () => {
          showLinter = !showLinter;
          renderLinter();
          renderToolbar();
        },
      },
      'Linter'
    );

    const fsBtn = el(
      'button',
      {
        type: 'button',
        className: isFullscreen ? 'btn btn-primary btn-sm' : 'btn btn-sm',
        onClick: () => {
          isFullscreen = !isFullscreen;
          applyLayoutModes();
        },
      },
      icon('expand', 14),
      isFullscreen ? 'Keluar Lebar' : 'Fokus Penuh'
    );

    mount(
      toolbarSlot,
      el('div', { className: 'flex-row' }, ...modeBtns),
      el('div', { className: 'flex-row' }, fontBtn, tocBtn, lintBtn, fsBtn)
    );
  }

  function renderFallbackNotice() {
    if (promptMeta.source !== 'fallback') {
      fallbackBanner.hidden = true;
      return;
    }
    fallbackBanner.hidden = false;
    mount(
      fallbackBanner,
      el(
        'div',
        { className: 'alert-banner-copy' },
        icon('alert', 16),
        el(
          'div',
          null,
          el('strong', null, 'Berkas prompt.md belum terisi — Bot memakai Fallback Prompt.'),
          el('p', { className: 'muted-text mt-2' }, 'Anda dapat memuat teks fallback bawaan ke editor lalu menyimpannya sebagai prompt.md.')
        )
      ),
      el(
        'div',
        { className: 'alert-banner-actions' },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            onClick: () => {
              if (!fallbackPrompt) {
                toastInfo('Teks fallback tidak tersedia.');
                return;
              }
              draftContent = fallbackPrompt;
              textarea.value = draftContent;
              updateDirtyState();
              updateStatsAndPreview();
              toastInfo('Teks fallback dimuat ke editor.');
            },
          },
          'Muat Teks Fallback'
        )
      )
    );
  }

  async function handleSave(forceOverwrite = false) {
    if (saving) return;
    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Menyimpan…';

    try {
      const payload = {
        content: draftContent,
        ...(forceOverwrite ? {} : { expectedHash: promptMeta.sha256 }),
      };
      const res = await apiPut('/api/prompt', payload);
      if (destroyed) return;
      serverContent = draftContent;
      promptMeta = {
        exists: true,
        source: draftContent.trim() ? 'file' : 'fallback',
        sha256: res.sha256,
        sizeBytes: res.sizeBytes,
        updatedAt: res.updatedAt,
      };
      renderFallbackNotice();
      updateDirtyState();
      updateStatsAndPreview();
      toastSuccess('System prompt berhasil disimpan dan langsung aktif di bot.');
    } catch (err) {
      if (destroyed) return;
      if (err.status === 409 || err.code === 'CONFLICT_MODIFIED') {
        const fresh = await apiGet('/api/prompt').catch(() => null);
        const choice = await conflictDialog({
          targetName: 'prompt.md',
          serverText: fresh?.content ?? '',
          draftText: draftContent,
          serverUpdatedAt: err.details?.serverUpdatedAt || fresh?.updatedAt,
        });
        if (choice === 'reload' && fresh) {
          serverContent = fresh.content || '';
          draftContent = serverContent;
          textarea.value = draftContent;
          promptMeta = {
            exists: fresh.exists,
            source: fresh.source,
            sha256: fresh.sha256,
            sizeBytes: fresh.sizeBytes,
            updatedAt: fresh.updatedAt,
          };
          renderFallbackNotice();
          updateDirtyState();
          updateStatsAndPreview();
        } else if (choice === 'overwrite') {
          saving = false;
          await handleSave(true);
          return;
        }
      } else {
        toastError(err.message);
      }
    } finally {
      if (!destroyed) {
        saving = false;
        saveBtn.replaceChildren(icon('check', 14), 'Simpan (Ctrl+S)');
        updateDirtyState();
      }
    }
  }

  async function loadPrompt() {
    try {
      const data = await apiGet('/api/prompt');
      if (destroyed) return;
      serverContent = data.content || '';
      draftContent = serverContent;
      fallbackPrompt = data.fallbackPrompt || '';
      promptMeta = {
        exists: Boolean(data.exists),
        source: data.source || 'fallback',
        sha256: data.sha256,
        sizeBytes: data.sizeBytes,
        updatedAt: data.updatedAt,
      };
      textarea.value = draftContent;
      renderFallbackNotice();
      updateDirtyState();
      applyLayoutModes();
      updateStatsAndPreview();
    } catch (err) {
      if (!destroyed && err.status !== 401) {
        toastError(err.message);
      }
    }
  }

  textarea.addEventListener('input', () => {
    draftContent = textarea.value;
    updateDirtyState();
    updateStatsAndPreview();
  });

  const onKeyDown = (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      if (draftContent !== serverContent) {
        handleSave(false);
      }
    } else if (ev.key === 'Escape' && isFullscreen) {
      isFullscreen = false;
      applyLayoutModes();
    }
  };
  document.addEventListener('keydown', onKeyDown);

  mount(workspaceEl, tocPanel, splitContainer);

  mount(
    root,
    el(
      'header',
      { className: 'page-header' },
      el(
        'div',
        { className: 'page-header-copy' },
        el('p', { className: 'eyebrow-pill' }, '04 / PERSONA & NASKAH'),
        el('h1', { className: 'page-title' }, 'SYSTEM PROMPT'),
        el(
          'p',
          { className: 'editorial-lead mt-2' },
          'Sunting prompt.md dengan TOC jump, pratinjau aman tanpa XSS, linter gaya naskah, dan backup versi.'
        )
      ),
      el(
        'div',
        { className: 'page-header-actions' },
        dirtyBadge,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-sm',
            onClick: () =>
              openBackupDrawer({
                target: 'prompt',
                targetLabel: 'prompt.md',
                getCurrentContent: () => draftContent,
                onRestored: () => loadPrompt(),
              }),
          },
          icon('history', 14),
          'Riwayat Backup'
        ),
        saveBtn
      )
    ),
    fallbackBanner,
    toolbarSlot,
    statsBar,
    workspaceEl,
    linterSlot
  );

  mount(container, root);
  applyLayoutModes();
  loadPrompt();

  return () => {
    destroyed = true;
    document.removeEventListener('keydown', onKeyDown);
    const contentHost = document.getElementById('main-content');
    contentHost?.classList.remove('is-fullscreen');
    setDirtySection('prompt', false);
  };
}
