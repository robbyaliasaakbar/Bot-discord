import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const VALID_MEMORY_CATEGORIES = new Set(['member', 'rule', 'event', 'fact', 'general']);

function normalizeSingleLine(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function deterministicMemoryId(seed) {
  const hash = createHash('sha1').update(String(seed)).digest('hex').slice(0, 8);
  return `mem_${hash}`;
}

function generateMemoryId() {
  return `mem_${randomBytes(4).toString('hex')}`;
}

function extractSnowflakeFromText(text) {
  const match = String(text || '').match(/<@!?(\d{17,20})>|user_id[:=]\s*(\d{17,20})/i);
  return match ? match[1] || match[2] : null;
}

export function parseMemoryMarkdown(rawMarkdown) {
  const lines = String(rawMarkdown || '')
    .replace(/\r\n/g, '\n')
    .split('\n');

  let currentGuildId = 'global';
  const entries = [];
  const seenIds = new Set();

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (/^##\s+global\b/i.test(trimmed)) {
      currentGuildId = 'global';
      continue;
    }

    const serverHeading = trimmed.match(/^##\s+(?:server|guild)\s+(\d{17,20})\b/i);
    if (serverHeading) {
      currentGuildId = serverHeading[1];
      continue;
    }

    if (/^##\s+/i.test(trimmed)) {
      // Abaikan heading template seperti "## Server (Isi ID Server Discord)"
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (!bulletMatch) continue;

    let body = bulletMatch[1].trim();
    if (!body) continue;

    let id = null;
    const idMatch = body.match(/^\[id:([^\]]+)\]\s*(.+)$/i);
    if (idMatch) {
      id = idMatch[1].trim();
      body = idMatch[2].trim();
    }

    let category = null;
    let userId = null;
    let lock = 'super_admin';
    let createdBy = null;
    let updatedAt = null;

    const metaMatch = body.match(/^\(([^)]+)\)\s+(.+)$/);
    if (metaMatch) {
      const metaRaw = metaMatch[1];
      const maybeContent = metaMatch[2].trim();
      if (/(category|user_id|user|lock|by|updated):/i.test(metaRaw)) {
        body = maybeContent;
        for (const part of metaRaw.split('|')) {
          const colonIdx = part.indexOf(':');
          if (colonIdx === -1) continue;
          const key = part.slice(0, colonIdx).trim().toLowerCase();
          const val = part.slice(colonIdx + 1).trim();
          if (!val || val === '-' || val === 'null') continue;

          if (key === 'category' && VALID_MEMORY_CATEGORIES.has(val.toLowerCase())) {
            category = val.toLowerCase();
          } else if ((key === 'user_id' || key === 'user') && /^\d{17,20}$/.test(val)) {
            userId = val;
          } else if (key === 'lock' && (val === 'super_admin' || val === 'admin')) {
            lock = val;
          } else if (key === 'by') {
            createdBy = val;
          } else if (key === 'updated') {
            updatedAt = val;
          }
        }
      }
    }

    const content = normalizeSingleLine(body);
    if (!content) continue;

    if (!userId) {
      userId = extractSnowflakeFromText(content);
    }
    if (!category) {
      category = userId ? 'member' : 'general';
    }
    if (!id) {
      id = deterministicMemoryId(`${currentGuildId}:${userId || ''}:${content}`);
    }
    while (seenIds.has(id)) {
      id = `${id}_${i}`;
    }
    seenIds.add(id);

    entries.push({
      id,
      guildId: currentGuildId,
      category,
      userId: userId || null,
      lock,
      content,
      createdBy: createdBy || (lock === 'super_admin' ? 'manual/super_admin' : 'admin'),
      updatedAt: updatedAt || null,
    });
  }

  return entries;
}

export function renderMemoryMarkdown(entries) {
  const lines = [
    '# Memori Khusus Aisyah',
    '',
    'File ini menyimpan catatan memori jangka panjang Aisyah (terpisah dari `prompt.md`).',
    'Mas bisa mengedit file ini langsung kapan saja — perubahan otomatis disinkronkan ke `data/memory.json`, dan Aisyah membaca datanya dari `data/memory.json`.',
    '',
    '> Tips: Baris bullet biasa (`- isi catatan`) juga otomatis terbaca sebagai `lock:super_admin`. Untuk catatan member, kaitkan dengan `user_id` agar Aisyah tetap kenal walau member mengganti nickname.',
    '',
  ];

  const globalEntries = entries.filter((e) => e.guildId === 'global');
  lines.push('## Global (Semua Server)');
  for (const entry of globalEntries) {
    lines.push(formatMarkdownEntryLine(entry));
  }

  const guildIds = [...new Set(entries.filter((e) => e.guildId !== 'global').map((e) => e.guildId))];
  guildIds.sort();

  for (const guildId of guildIds) {
    lines.push('');
    lines.push(`## Server ${guildId}`);
    for (const entry of entries.filter((e) => e.guildId === guildId)) {
      lines.push(formatMarkdownEntryLine(entry));
    }
  }

  lines.push('');
  return lines.join('\n');
}

function formatMarkdownEntryLine(entry) {
  const metaParts = [
    `category:${entry.category || 'general'}`,
    `user_id:${entry.userId || '-'}`,
    `lock:${entry.lock === 'admin' ? 'admin' : 'super_admin'}`,
  ];
  if (entry.createdBy) {
    metaParts.push(`by:${normalizeSingleLine(entry.createdBy).replace(/[()|]/g, '')}`);
  }
  return `- [id:${entry.id}] (${metaParts.join(' | ')}) ${normalizeSingleLine(entry.content)}`;
}

async function writeFileAtomic(targetPath, data) {
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  await fs.writeFile(tempPath, data, 'utf8');
  await fs.rename(tempPath, targetPath);
}

export function createMemoryStore({ mdPath, jsonPath, maxEntries = 100 }) {
  let queue = Promise.resolve();

  function withLock(task) {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  async function readJsonSafe() {
    try {
      const raw = await fs.readFile(jsonPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.entries)) {
        return parsed;
      }
    } catch {
      // ignore missing/invalid json
    }
    return null;
  }

  async function writeBothFromEntries(entries, { writeMd = true } = {}) {
    if (writeMd) {
      const mdText = renderMemoryMarkdown(entries);
      await writeFileAtomic(mdPath, mdText);
    }

    const mdStat = await fs.stat(mdPath);
    const payload = {
      version: 1,
      source: {
        mdFile: path.basename(mdPath),
        mdMtimeMs: mdStat.mtimeMs,
        mdSize: mdStat.size,
        syncedAt: new Date().toISOString(),
      },
      entries,
    };

    await writeFileAtomic(jsonPath, `${JSON.stringify(payload, null, 2)}\n`);
    return payload;
  }

  async function syncAndReadJsonUnlocked() {
    let mdStat = null;
    try {
      mdStat = await fs.stat(mdPath);
    } catch {
      mdStat = null;
    }

    const existingJson = await readJsonSafe();

    // Kasus 1: Kedua file belum ada -> inisialisasi kosong
    if (!mdStat && !existingJson) {
      return writeBothFromEntries([], { writeMd: true });
    }

    // Kasus 2: memory.md hilang tapi data/memory.json masih ada -> pulihkan memory.md dari JSON
    if (!mdStat && existingJson) {
      return writeBothFromEntries(existingJson.entries, { writeMd: true });
    }

    // Kasus 3: data/memory.json sudah sinkron dengan mtime & size memory.md -> langsung pakai data/memory.json
    if (
      existingJson &&
      existingJson.source?.mdMtimeMs === mdStat.mtimeMs &&
      existingJson.source?.mdSize === mdStat.size
    ) {
      return existingJson;
    }

    // Kasus 4: memory.md baru diubah manual atau data/memory.json belum ada -> kompilasi ulang JSON dari memory.md
    const rawMd = await fs.readFile(mdPath, 'utf8');
    const parsedEntries = parseMemoryMarkdown(rawMd);
    const payload = await writeBothFromEntries(parsedEntries, { writeMd: false });
    return payload;
  }

  async function getEntries() {
    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      return data.entries;
    });
  }

  async function listMemories({ guildId, userId = null, category = null } = {}) {
    const entries = await getEntries();
    return entries.filter((entry) => {
      if (guildId && entry.guildId !== guildId && entry.guildId !== 'global') {
        return false;
      }
      if (userId && entry.userId !== userId) {
        return false;
      }
      if (category && entry.category !== category) {
        return false;
      }
      return true;
    });
  }

  async function saveMemory({
    id = null,
    guildId = 'global',
    category = 'general',
    userId = null,
    content,
    invokerName = 'admin',
    isSuperAdmin = false,
  }) {
    const cleanContent = normalizeSingleLine(content);
    if (!cleanContent) {
      return { ok: false, error: 'Isi catatan memori tidak boleh kosong.' };
    }
    if (cleanContent.length > 500) {
      return { ok: false, error: 'Isi catatan memori maksimal 500 karakter per entri.' };
    }

    const cleanCategory = VALID_MEMORY_CATEGORIES.has(String(category || '').toLowerCase())
      ? String(category).toLowerCase()
      : userId
        ? 'member'
        : 'general';

    const cleanUserId = userId && /^\d{17,20}$/.test(String(userId)) ? String(userId) : null;
    const targetGuild = guildId === 'global' ? 'global' : String(guildId || 'global');

    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      const entries = [...data.entries];
      const nowIso = new Date().toISOString();
      const lockLevel = isSuperAdmin ? 'super_admin' : 'admin';

      if (id) {
        const idx = entries.findIndex((e) => e.id === String(id).trim());
        if (idx === -1) {
          return { ok: false, error: `Catatan memori dengan ID "${id}" tidak ditemukan.` };
        }
        const existing = entries[idx];
        if (existing.lock === 'super_admin' && !isSuperAdmin) {
          return {
            ok: false,
            error:
              'Akses ditolak: catatan ini dikunci sama Super Admin kesayanganku, jadi Administrator biasa nggak boleh ngubah ya~ 💋',
          };
        }

        const updated = {
          ...existing,
          guildId: targetGuild || existing.guildId,
          category: cleanCategory,
          userId: cleanUserId ?? existing.userId,
          lock: isSuperAdmin ? 'super_admin' : existing.lock,
          content: cleanContent,
          createdBy: invokerName || existing.createdBy,
          updatedAt: nowIso,
        };
        entries[idx] = updated;
        await writeBothFromEntries(entries, { writeMd: true });
        return { ok: true, action: 'updated', entry: updated };
      }

      if (entries.length >= maxEntries) {
        return {
          ok: false,
          error: `Memori sudah penuh (${maxEntries} catatan). Hapus catatan yang tidak diperlukan dulu.`,
        };
      }

      let newId = generateMemoryId();
      const existingIds = new Set(entries.map((e) => e.id));
      while (existingIds.has(newId)) {
        newId = generateMemoryId();
      }

      const created = {
        id: newId,
        guildId: targetGuild,
        category: cleanCategory,
        userId: cleanUserId,
        lock: lockLevel,
        content: cleanContent,
        createdBy: normalizeSingleLine(invokerName || lockLevel),
        updatedAt: nowIso,
      };
      entries.push(created);
      await writeBothFromEntries(entries, { writeMd: true });
      return { ok: true, action: 'created', entry: created };
    });
  }

  async function deleteMemory({ id = null, query = null, guildId, isSuperAdmin = false }) {
    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      const entries = [...data.entries];

      let targetIndex = -1;
      if (id) {
        targetIndex = entries.findIndex((e) => e.id === String(id).trim());
        if (targetIndex === -1) {
          return { ok: false, error: `Catatan memori dengan ID "${id}" tidak ditemukan.` };
        }
      } else if (query) {
        const needle = String(query).trim().toLowerCase();
        const matches = entries
          .map((entry, idx) => ({ entry, idx }))
          .filter(
            ({ entry }) =>
              (!guildId || entry.guildId === guildId || entry.guildId === 'global') &&
              (entry.content.toLowerCase().includes(needle) ||
                entry.id.toLowerCase() === needle ||
                entry.userId === needle)
          );

        if (matches.length === 0) {
          return { ok: false, error: `Tidak ditemukan catatan memori yang cocok dengan "${query}".` };
        }
        if (matches.length > 1) {
          return {
            ok: false,
            error: `Ditemukan ${matches.length} catatan memori yang cocok. Sebutkan memory_id pastinya agar tidak salah hapus.`,
            candidates: matches.slice(0, 10).map(({ entry }) => ({
              id: entry.id,
              category: entry.category,
              user_id: entry.userId,
              lock: entry.lock,
              content: entry.content,
            })),
          };
        }
        targetIndex = matches[0].idx;
      } else {
        return { ok: false, error: 'Sebutkan memory_id atau kata kunci catatan yang akan dihapus.' };
      }

      const target = entries[targetIndex];
      if (target.lock === 'super_admin' && !isSuperAdmin) {
        return {
          ok: false,
          error:
            'Akses ditolak: catatan ini dikunci sama Super Admin kesayanganku, jadi Administrator biasa nggak boleh hapus ya~ 💋',
        };
      }

      entries.splice(targetIndex, 1);
      await writeBothFromEntries(entries, { writeMd: true });
      return { ok: true, deleted: target };
    });
  }

  async function clearMemories({ guildId, scope = 'server', isSuperAdmin = false }) {
    if (scope === 'all' && !isSuperAdmin) {
      return {
        ok: false,
        error:
          'Akses ditolak: cuma Super Admin aja yang boleh hapus seluruh ingatan global/semua server ya~ 💋',
      };
    }

    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      const entries = [...data.entries];

      let deletedCount = 0;
      let skippedLocked = 0;
      const remaining = [];

      for (const entry of entries) {
        const inScope = scope === 'all' ? true : entry.guildId === guildId;
        if (!inScope) {
          remaining.push(entry);
          continue;
        }
        if (entry.lock === 'super_admin' && !isSuperAdmin) {
          skippedLocked += 1;
          remaining.push(entry);
          continue;
        }
        deletedCount += 1;
      }

      if (deletedCount === 0) {
        return {
          ok: false,
          error:
            skippedLocked > 0
              ? 'Nggak ada catatan yang bisa aku hapus nih (catatan Super Admin tetap aku jaga aman).'
              : 'Ingatanku di server ini emang masih kosong kok.',
        };
      }

      await writeBothFromEntries(remaining, { writeMd: true });
      return {
        ok: true,
        deleted_count: deletedCount,
        skipped_super_admin_locked: skippedLocked,
      };
    });
  }

  async function getMemoryContext({ guildId, relatedUserIds = [] } = {}) {
    const entries = await listMemories({ guildId });
    if (entries.length === 0) {
      return { text: '', totalCount: 0, matchedUsersCount: 0 };
    }

    const relatedSet = new Set(
      (relatedUserIds || []).map((id) => String(id || '').trim()).filter(Boolean)
    );

    const userMatched = [];
    const generalList = [];

    for (const entry of entries) {
      if (entry.userId && relatedSet.has(entry.userId)) {
        userMatched.push(entry);
      } else {
        generalList.push(entry);
      }
    }

    const lines = [];
    let charCount = 0;
    const MAX_CONTEXT_CHARS = 4500;

    if (userMatched.length > 0) {
      lines.push(
        '[Memori Khusus User di Percakapan Ini (terikat ke user_id — tetap akurat walau nickname berubah):]'
      );
      for (const entry of userMatched) {
        const line = `- [user_id:${entry.userId} | ${entry.category}] ${entry.content}`;
        if (charCount + line.length > MAX_CONTEXT_CHARS) break;
        lines.push(line);
        charCount += line.length;
      }
    }

    if (generalList.length > 0 && charCount < MAX_CONTEXT_CHARS) {
      if (lines.length > 0) lines.push('');
      lines.push('[Memori & Catatan Komunitas Tersimpan (dari data/memory.json):]');
      for (const entry of generalList.slice(0, 50)) {
        const userTag = entry.userId ? ` | user_id:${entry.userId}` : '';
        const scopeTag = entry.guildId === 'global' ? ' | global' : '';
        const line = `- [${entry.category}${userTag}${scopeTag}] ${entry.content}`;
        if (charCount + line.length > MAX_CONTEXT_CHARS) break;
        lines.push(line);
        charCount += line.length;
      }
    }

    return {
      text: lines.join('\n'),
      totalCount: entries.length,
      matchedUsersCount: userMatched.length,
    };
  }

  return {
    mdPath,
    jsonPath,
    sync: () => withLock(syncAndReadJsonUnlocked),
    listMemories,
    saveMemory,
    deleteMemory,
    clearMemories,
    getMemoryContext,
  };
}
