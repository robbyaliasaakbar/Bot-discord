import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from './fileLock.js';

export const VALID_MEMORY_CATEGORIES = new Set(['member', 'rule', 'event', 'fact', 'general']);
export const VALID_PROFILE_ROLES = new Set(['super_admin', 'discord_admin', 'member']);

const ROLE_RANK = {
  member: 1,
  discord_admin: 2,
  super_admin: 3,
};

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

/**
 * Menormalkan nilai role ke 3 kategori resmi: super_admin, discord_admin, atau member.
 * Community Bot dan seluruh role lainnya otomatis diubah menjadi member.
 */
export function normalizeMemberRole(rawRole) {
  const beforePipe = String(rawRole || '').split('|')[0];
  const cleaned = normalizeSingleLine(beforePipe)
    .replace(/^@/, '')
    .toLowerCase();

  if (!cleaned) return 'member';

  const compact = cleaned.replace(/[\s-]+/g, '_');
  if (
    compact === 'super_admin' ||
    compact === 'superadmin' ||
    /\bsuper[\s_-]*admin\b/i.test(cleaned)
  ) {
    return 'super_admin';
  }

  if (
    compact === 'discord_admin' ||
    compact === 'administrator' ||
    compact === 'admin_discord' ||
    /\b(discord[\s_-]*admin|administrator)\b/i.test(cleaned)
  ) {
    return 'discord_admin';
  }

  return 'member';
}

function higherRole(roleA, roleB) {
  const normA = normalizeMemberRole(roleA);
  const normB = normalizeMemberRole(roleB);
  return ROLE_RANK[normA] >= ROLE_RANK[normB] ? normA : normB;
}

function isMemberSectionHeading(trimmedLine) {
  return /^#{1,3}\s+data\s+character\s+member\b/i.test(trimmedLine);
}

function isOtherSectionHeading(trimmedLine) {
  if (!/^#{1,3}\s+/.test(trimmedLine)) return false;
  if (isMemberSectionHeading(trimmedLine)) return false;
  // Heading utama judul file "# Memori Khusus..." dilewati jika muncul di baris paling atas
  if (/^#\s+memori\b/i.test(trimmedLine)) return false;
  return true;
}

function matchProfileField(trimmedLine) {
  const stripped = trimmedLine.replace(/^[-*]\s+/, '').trim();
  const colonIdx = stripped.indexOf(':');
  if (colonIdx === -1) return null;

  const rawKey = stripped.slice(0, colonIdx).trim().toLowerCase().replace(/\s+/g, ' ');
  const rawValue = stripped.slice(colonIdx + 1).trim();

  if (rawKey === 'role') {
    return { field: 'role', value: rawValue };
  }
  if (
    rawKey === 'nickname' ||
    rawKey === 'calling_user' ||
    rawKey === 'calling user' ||
    rawKey === 'panggilan'
  ) {
    return { field: 'calling_user', value: rawValue };
  }
  if (rawKey === 'gender' || rawKey === 'jenis kelamin') {
    return { field: 'gender', value: rawValue };
  }
  if (
    rawKey === 'siapa dia' ||
    rawKey === 'character_user_id' ||
    rawKey === 'character' ||
    rawKey === 'kepribadian' ||
    rawKey === 'deskripsi' ||
    rawKey === 'bio'
  ) {
    return { field: 'character_user_id', value: rawValue };
  }

  return null;
}

function matchProfileHeader(trimmedLine) {
  // Hindari salah deteksi jika ternyata merupakan field di dalam blok profil
  if (matchProfileField(trimmedLine)) return null;

  const explicitUserMatch = trimmedLine.match(
    /^(?:(?:\d+[.)]|[-*])\s+)?(?:user_id|id)\s*[:=]\s*<@!?(\d{17,20})>|^(?:(?:\d+[.)]|[-*])\s+)?(?:user_id|id)\s*[:=]\s*(\d{17,20})\b/i
  );
  if (explicitUserMatch) {
    return explicitUserMatch[1] || explicitUserMatch[2];
  }

  const numberedMentionMatch = trimmedLine.match(
    /^(?:\d+[.)]|[-*])\s+<@!?(\d{17,20})>\s*$/
  );
  if (numberedMentionMatch) {
    return numberedMentionMatch[1];
  }

  const numberedRawIdMatch = trimmedLine.match(/^\d+[.)]\s+(\d{17,20})\b/);
  if (numberedRawIdMatch) {
    return numberedRawIdMatch[1];
  }

  return null;
}

export function parseMemoryMarkdown(rawMarkdown) {
  const lines = String(rawMarkdown || '')
    .replace(/\r\n/g, '\n')
    .split('\n');

  let inMemberSection = false;
  let currentProfile = null;
  const memberProfiles = [];
  const profileIndexById = new Map();

  let currentGuildId = 'global';
  const entries = [];
  const seenIds = new Set();

  function flushCurrentProfile() {
    if (!currentProfile || !currentProfile.user_id) {
      currentProfile = null;
      return;
    }

    const normalizedProfile = {
      user_id: currentProfile.user_id,
      role: normalizeMemberRole(currentProfile.role),
      calling_user: normalizeSingleLine(currentProfile.calling_user),
      gender: normalizeSingleLine(currentProfile.gender),
      character_user_id: normalizeSingleLine(currentProfile.character_user_id),
    };

    const existingIdx = profileIndexById.get(normalizedProfile.user_id);
    if (existingIdx !== undefined) {
      const prev = memberProfiles[existingIdx];
      memberProfiles[existingIdx] = {
        user_id: normalizedProfile.user_id,
        role: normalizedProfile.role || prev.role,
        calling_user: normalizedProfile.calling_user || prev.calling_user,
        gender: normalizedProfile.gender || prev.gender,
        character_user_id: normalizedProfile.character_user_id || prev.character_user_id,
      };
    } else {
      profileIndexById.set(normalizedProfile.user_id, memberProfiles.length);
      memberProfiles.push(normalizedProfile);
    }

    currentProfile = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    if (isMemberSectionHeading(trimmed)) {
      flushCurrentProfile();
      inMemberSection = true;
      continue;
    }

    if (isOtherSectionHeading(trimmed)) {
      flushCurrentProfile();
      inMemberSection = false;
    }

    if (inMemberSection) {
      const headerUserId = matchProfileHeader(trimmed);
      if (headerUserId) {
        flushCurrentProfile();
        currentProfile = {
          user_id: headerUserId,
          role: 'member',
          calling_user: '',
          gender: '',
          character_user_id: '',
        };
        continue;
      }

      if (currentProfile) {
        const fieldMatch = matchProfileField(trimmed);
        if (fieldMatch) {
          if (fieldMatch.field === 'role') {
            currentProfile.role = normalizeMemberRole(fieldMatch.value);
          } else {
            currentProfile[fieldMatch.field] = normalizeSingleLine(fieldMatch.value);
          }
          continue;
        }

        // Baris lanjutan deskripsi di dalam blok member digabungkan ke character_user_id
        if (!/^>/.test(trimmed) && !/^#/.test(trimmed)) {
          currentProfile.character_user_id = normalizeSingleLine(
            [currentProfile.character_user_id, trimmed].filter(Boolean).join(' ')
          );
        }
      }
      continue;
    }

    if (/^##\s+(?:global|catatan\s+umum)\b/i.test(trimmed)) {
      currentGuildId = 'global';
      continue;
    }

    const serverHeading = trimmed.match(/^##\s+(?:server|guild)\s+(\d{17,20})\b/i);
    if (serverHeading) {
      currentGuildId = serverHeading[1];
      continue;
    }

    if (/^##\s+/i.test(trimmed) || /^#\s+/.test(trimmed)) {
      // Abaikan heading template atau judul utama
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

  flushCurrentProfile();

  return { memberProfiles, entries };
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

export function renderMemoryMarkdown(input) {
  const memberProfiles = Array.isArray(input)
    ? []
    : Array.isArray(input?.memberProfiles)
      ? input.memberProfiles
      : [];
  const entries = Array.isArray(input)
    ? input
    : Array.isArray(input?.entries)
      ? input.entries
      : [];

  const lines = [
    '# Memori Khusus Aisyah',
    '',
    'File ini menyimpan ingatan jangka panjang Aisyah, terpisah dari `prompt.md`.',
    'Mas bisa mengedit file ini langsung kapan saja, perubahan otomatis disinkronkan ke `data/memory.json`, dan Aisyah membaca datanya dari `data/memory.json`.',
    '',
    '# Data Character Member',
    '',
  ];

  memberProfiles.forEach((profile, index) => {
    lines.push(`${index + 1}. user_id: ${profile.user_id}`);
    lines.push(`- Role: ${normalizeMemberRole(profile.role)}`);
    lines.push(`- Nickname: ${normalizeSingleLine(profile.calling_user) || '-'}`);
    lines.push(`- Gender: ${normalizeSingleLine(profile.gender) || '-'}`);
    lines.push(`- Siapa Dia: ${normalizeSingleLine(profile.character_user_id) || '-'}`);
    lines.push('');
  });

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

function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

async function writeFileAtomic(targetPath, data) {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`
  );
  try {
    await fs.writeFile(tempPath, data, 'utf8');
    await fs.rename(tempPath, targetPath);
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }
}

function normalizeStorePayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const entries = Array.isArray(raw.entries) ? raw.entries : [];
  const memberProfiles = Array.isArray(raw.memberProfiles)
    ? raw.memberProfiles
        .filter((p) => p && /^\d{17,20}$/.test(String(p.user_id || '')))
        .map((p) => ({
          user_id: String(p.user_id),
          role: normalizeMemberRole(p.role),
          calling_user: normalizeSingleLine(p.calling_user),
          gender: normalizeSingleLine(p.gender),
          character_user_id: normalizeSingleLine(p.character_user_id),
        }))
    : [];

  return {
    version: raw.version || 2,
    source: raw.source || null,
    memberProfiles,
    entries,
  };
}

export function createMemoryStore({ mdPath, jsonPath, maxEntries = 100 }) {
  let configuredMaxEntries =
    typeof maxEntries === 'function' ? maxEntries : Number(maxEntries) || 100;
  let queue = Promise.resolve();

  function resolveMaxEntries() {
    const raw =
      typeof configuredMaxEntries === 'function' ? configuredMaxEntries() : configuredMaxEntries;
    const parsed = Number.parseInt(raw, 10);
    return Number.isInteger(parsed) && parsed >= 1 ? parsed : 100;
  }

  function setMaxEntries(nextMax) {
    if (typeof nextMax === 'function') {
      configuredMaxEntries = nextMax;
    } else {
      const parsed = Number.parseInt(nextMax, 10);
      if (Number.isInteger(parsed) && parsed >= 1) {
        configuredMaxEntries = parsed;
      }
    }
    return resolveMaxEntries();
  }

  function withLock(task) {
    const runTask = () => withFileLock(mdPath, task);
    const run = queue.then(runTask, runTask);
    queue = run.catch(() => {});
    return run;
  }

  async function readJsonSafe() {
    try {
      const raw = await fs.readFile(jsonPath, 'utf8');
      return normalizeStorePayload(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  async function writeBoth(
    { memberProfiles = [], entries = [] },
    { writeMd = true, rawMdText = null } = {}
  ) {
    let mdText = rawMdText;
    if (writeMd) {
      mdText = renderMemoryMarkdown({ memberProfiles, entries });
      await writeFileAtomic(mdPath, mdText);
    } else if (typeof mdText !== 'string') {
      mdText = await fs.readFile(mdPath, 'utf8');
    }

    const mdStat = await fs.stat(mdPath);
    const mdSha256 = sha256Hex(mdText);
    const payload = {
      version: 2,
      source: {
        mdFile: path.basename(mdPath),
        mdMtimeMs: mdStat.mtimeMs,
        mdSize: mdStat.size,
        mdSha256,
        syncedAt: new Date().toISOString(),
      },
      memberProfiles,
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

    // Kasus 1: Kedua file belum ada, buat template kosong
    if (!mdStat && !existingJson) {
      return writeBoth({ memberProfiles: [], entries: [] }, { writeMd: true });
    }

    // Kasus 2: memory.md hilang tetapi data/memory.json masih ada, pulihkan memory.md dari JSON
    if (!mdStat && existingJson) {
      return writeBoth(
        { memberProfiles: existingJson.memberProfiles, entries: existingJson.entries },
        { writeMd: true }
      );
    }

    const rawMd = await fs.readFile(mdPath, 'utf8');
    const mdSha256 = sha256Hex(rawMd);

    // Kasus 3: data/memory.json sudah sinkron dengan mtime, ukuran, dan sha256 memory.md
    if (
      existingJson &&
      existingJson.version >= 2 &&
      existingJson.source?.mdMtimeMs === mdStat.mtimeMs &&
      existingJson.source?.mdSize === mdStat.size &&
      existingJson.source?.mdSha256 === mdSha256
    ) {
      return existingJson;
    }

    // Kasus 4: memory.md baru diedit manual, sha256 berbeda, atau data/memory.json belum ada, kompilasi ulang JSON
    const parsed = parseMemoryMarkdown(rawMd);
    return writeBoth(parsed, { writeMd: false, rawMdText: rawMd });
  }

  async function listMemberProfiles({ userId = null, role = null } = {}) {
    const data = await withLock(syncAndReadJsonUnlocked);
    return data.memberProfiles.filter((profile) => {
      if (userId && profile.user_id !== String(userId)) return false;
      if (role && profile.role !== normalizeMemberRole(role)) return false;
      return true;
    });
  }

  async function getMemberProfile(userId) {
    if (!userId) return null;
    const profiles = await listMemberProfiles({ userId: String(userId) });
    return profiles[0] || null;
  }

  async function saveMemberProfile({
    userId,
    role = null,
    callingUser = undefined,
    gender = undefined,
    characterUserId = undefined,
    actualTargetRole = null,
    invokerId = null,
    invokerRole = 'member',
  }) {
    const cleanUserId = userId && /^\d{17,20}$/.test(String(userId)) ? String(userId) : null;
    if (!cleanUserId) {
      return { ok: false, error: 'Target user_id Discord tidak valid.' };
    }

    const callerRole = normalizeMemberRole(invokerRole);
    if (callerRole === 'member') {
      return {
        ok: false,
        error:
          'Akses ditolak. Aku hanya mau menuruti perintah dari Super Admin dan Administrator server saja, bukan member biasa.',
      };
    }

    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      const memberProfiles = [...data.memberProfiles];
      const existingIdx = memberProfiles.findIndex((p) => p.user_id === cleanUserId);
      const existing = existingIdx !== -1 ? memberProfiles[existingIdx] : null;
      const isSelf = Boolean(invokerId && String(invokerId) === cleanUserId);
      const liveTargetRole = actualTargetRole ? normalizeMemberRole(actualTargetRole) : null;

      if (callerRole === 'discord_admin') {
        const effectiveTargetRole = existing
          ? liveTargetRole
            ? higherRole(existing.role, liveTargetRole)
            : existing.role
          : liveTargetRole || 'member';

        if (effectiveTargetRole === 'super_admin') {
          return {
            ok: false,
            error:
              'Akses ditolak. Profil milik Super Admin tidak dapat diubah oleh Administrator server.',
          };
        }

        if (effectiveTargetRole === 'discord_admin' && !isSelf) {
          return {
            ok: false,
            error:
              'Akses ditolak. Administrator server hanya dapat mengubah profil member atau profil miliknya sendiri.',
          };
        }

        if (role !== null && role !== undefined && String(role).trim() !== '' && String(role).trim().toLowerCase() !== 'auto') {
          const requestedRole = normalizeMemberRole(role);
          if (requestedRole !== effectiveTargetRole) {
            return {
              ok: false,
              error:
                'Akses ditolak. Administrator server tidak diperbolehkan mengubah role pada profil member.',
            };
          }
        }
      }

      const currentMaxEntries = resolveMaxEntries();
      if (!existing && memberProfiles.length >= currentMaxEntries) {
        return {
          ok: false,
          error: `Kapasitas profil member sudah penuh (${currentMaxEntries} member).`,
        };
      }

      const cleanCallingUser =
        callingUser !== undefined ? normalizeSingleLine(callingUser) : undefined;
      const cleanGender = gender !== undefined ? normalizeSingleLine(gender) : undefined;
      const cleanCharacter =
        characterUserId !== undefined ? normalizeSingleLine(characterUserId) : undefined;

      if (!existing && !cleanCallingUser && !cleanCharacter) {
        return {
          ok: false,
          error: 'Sebutkan minimal nama panggilan atau deskripsi karakter untuk profil baru.',
        };
      }

      if (
        existing &&
        cleanCallingUser === undefined &&
        cleanGender === undefined &&
        cleanCharacter === undefined &&
        (role === null || role === undefined || callerRole !== 'super_admin')
      ) {
        return {
          ok: false,
          error: 'Sebutkan data yang ingin diperbarui (calling_user, gender, atau character_user_id).',
        };
      }

      let resolvedRole;
      if (callerRole === 'super_admin') {
        if (role !== null && role !== undefined && String(role).trim() !== '' && String(role).trim().toLowerCase() !== 'auto') {
          resolvedRole = normalizeMemberRole(role);
        } else if (liveTargetRole) {
          resolvedRole = liveTargetRole;
        } else if (existing) {
          resolvedRole = existing.role;
        } else {
          resolvedRole = 'member';
        }
      } else {
        resolvedRole = existing ? existing.role : isSelf ? 'discord_admin' : 'member';
      }

      const nextProfile = {
        user_id: cleanUserId,
        role: resolvedRole,
        calling_user:
          cleanCallingUser !== undefined ? cleanCallingUser : existing?.calling_user || '',
        gender: cleanGender !== undefined ? cleanGender : existing?.gender || '',
        character_user_id:
          cleanCharacter !== undefined ? cleanCharacter : existing?.character_user_id || '',
      };

      if (nextProfile.calling_user.length > 100) {
        return { ok: false, error: 'Nama panggilan (calling_user) maksimal 100 karakter.' };
      }
      if (nextProfile.gender.length > 60) {
        return { ok: false, error: 'Isi gender maksimal 60 karakter.' };
      }
      if (nextProfile.character_user_id.length > 500) {
        return { ok: false, error: 'Deskripsi karakter (character_user_id) maksimal 500 karakter.' };
      }

      if (existingIdx !== -1) {
        memberProfiles[existingIdx] = nextProfile;
      } else {
        memberProfiles.push(nextProfile);
      }

      await writeBoth({ memberProfiles, entries: data.entries }, { writeMd: true });
      return {
        ok: true,
        action: existingIdx !== -1 ? 'updated' : 'created',
        profile: nextProfile,
      };
    });
  }

  async function deleteMemberProfile({
    userId,
    actualTargetRole = null,
    invokerRole = 'member',
  }) {
    const cleanUserId = userId && /^\d{17,20}$/.test(String(userId)) ? String(userId) : null;
    if (!cleanUserId) {
      return { ok: false, error: 'Target user_id Discord tidak valid.' };
    }

    const callerRole = normalizeMemberRole(invokerRole);
    if (callerRole === 'member') {
      return {
        ok: false,
        error:
          'Akses ditolak. Aku hanya mau menuruti perintah dari Super Admin dan Administrator server saja, bukan member biasa.',
      };
    }

    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      const memberProfiles = [...data.memberProfiles];
      const targetIdx = memberProfiles.findIndex((p) => p.user_id === cleanUserId);

      if (targetIdx === -1) {
        return {
          ok: false,
          error: `Profil member dengan user_id ${cleanUserId} tidak ditemukan di Data Character Member.`,
        };
      }

      const existing = memberProfiles[targetIdx];
      const liveTargetRole = actualTargetRole ? normalizeMemberRole(actualTargetRole) : null;
      const effectiveRole = liveTargetRole
        ? higherRole(existing.role, liveTargetRole)
        : existing.role;

      if (callerRole === 'discord_admin' && effectiveRole !== 'member') {
        return {
          ok: false,
          error:
            'Akses ditolak. Administrator server hanya diperbolehkan menghapus profil member, tidak boleh menghapus profil Super Admin atau Administrator server.',
        };
      }

      const [deleted] = memberProfiles.splice(targetIdx, 1);
      await writeBoth({ memberProfiles, entries: data.entries }, { writeMd: true });
      return {
        ok: true,
        deleted_profile: deleted,
      };
    });
  }

  async function listMemories({ guildId, userId = null, category = null } = {}) {
    const data = await withLock(syncAndReadJsonUnlocked);
    return data.entries.filter((entry) => {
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
    invokerId = null,
    invokerName = 'admin',
    invokerRole = null,
    isSuperAdmin = false,
    actualTargetRole = null,
  }) {
    const callerRole = invokerRole
      ? normalizeMemberRole(invokerRole)
      : isSuperAdmin
        ? 'super_admin'
        : 'discord_admin';

    if (callerRole === 'member') {
      return {
        ok: false,
        error:
          'Akses ditolak. Aku hanya mau menuruti perintah dari Super Admin dan Administrator server saja, bukan member biasa.',
      };
    }

    const callerIsSuper = callerRole === 'super_admin';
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
      const memberProfiles = data.memberProfiles;
      const nowIso = new Date().toISOString();
      const lockLevel = callerIsSuper ? 'super_admin' : 'admin';

      if (!callerIsSuper && cleanUserId) {
        const storedProfile = memberProfiles.find((p) => p.user_id === cleanUserId);
        const liveTargetRole = actualTargetRole ? normalizeMemberRole(actualTargetRole) : null;
        const effectiveTargetRole = storedProfile
          ? liveTargetRole
            ? higherRole(storedProfile.role, liveTargetRole)
            : storedProfile.role
          : liveTargetRole || 'member';
        const isSelf = Boolean(invokerId && String(invokerId) === cleanUserId);

        if (effectiveTargetRole === 'super_admin') {
          return {
            ok: false,
            error:
              'Akses ditolak. Catatan untuk Super Admin tidak dapat ditambah atau diubah oleh Administrator server.',
          };
        }
        if (effectiveTargetRole === 'discord_admin' && !isSelf) {
          return {
            ok: false,
            error:
              'Akses ditolak. Administrator server hanya boleh menyimpan catatan untuk member atau dirinya sendiri.',
          };
        }
      }

      if (id) {
        const idx = entries.findIndex((e) => e.id === String(id).trim());
        if (idx === -1) {
          return { ok: false, error: `Catatan memori dengan ID "${id}" tidak ditemukan.` };
        }
        const existing = entries[idx];
        if (existing.lock === 'super_admin' && !callerIsSuper) {
          return {
            ok: false,
            error:
              'Akses ditolak. Catatan memori ini dikunci oleh Super Admin dan tidak dapat diubah oleh Administrator server.',
          };
        }

        const updated = {
          ...existing,
          guildId: targetGuild || existing.guildId,
          category: cleanCategory,
          userId: cleanUserId ?? existing.userId,
          lock: callerIsSuper ? 'super_admin' : existing.lock,
          content: cleanContent,
          createdBy: invokerName || existing.createdBy,
          updatedAt: nowIso,
        };
        entries[idx] = updated;
        await writeBoth({ memberProfiles, entries }, { writeMd: true });
        return { ok: true, action: 'updated', entry: updated };
      }

      const currentMaxEntries = resolveMaxEntries();
      if (entries.length >= currentMaxEntries) {
        return {
          ok: false,
          error: `Memori sudah penuh (${currentMaxEntries} catatan). Hapus catatan yang tidak diperlukan dulu.`,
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
      await writeBoth({ memberProfiles, entries }, { writeMd: true });
      return { ok: true, action: 'created', entry: created };
    });
  }

  async function deleteMemory({
    id = null,
    query = null,
    guildId,
    invokerRole = null,
    isSuperAdmin = false,
  }) {
    const callerRole = invokerRole
      ? normalizeMemberRole(invokerRole)
      : isSuperAdmin
        ? 'super_admin'
        : 'discord_admin';

    if (callerRole === 'member') {
      return {
        ok: false,
        error:
          'Akses ditolak. Aku hanya mau menuruti perintah dari Super Admin dan Administrator server saja, bukan member biasa.',
      };
    }

    const callerIsSuper = callerRole === 'super_admin';

    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      const entries = [...data.entries];
      const memberProfiles = data.memberProfiles;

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
      if (target.lock === 'super_admin' && !callerIsSuper) {
        return {
          ok: false,
          error:
            'Akses ditolak. Catatan memori ini dikunci oleh Super Admin dan tidak dapat dihapus oleh Administrator server.',
        };
      }

      entries.splice(targetIndex, 1);
      await writeBoth({ memberProfiles, entries }, { writeMd: true });
      return { ok: true, deleted: target };
    });
  }

  async function clearMemories({
    guildId,
    scope = 'server',
    invokerRole = null,
    isSuperAdmin = false,
  }) {
    const callerRole = invokerRole
      ? normalizeMemberRole(invokerRole)
      : isSuperAdmin
        ? 'super_admin'
        : 'discord_admin';

    if (callerRole === 'member') {
      return {
        ok: false,
        error:
          'Akses ditolak. Aku hanya mau menuruti perintah dari Super Admin dan Administrator server saja, bukan member biasa.',
      };
    }

    const callerIsSuper = callerRole === 'super_admin';

    if (scope === 'all' && !callerIsSuper) {
      return {
        ok: false,
        error:
          'Akses ditolak. Hanya Super Admin yang boleh menghapus seluruh ingatan global atau semua server.',
      };
    }

    return withLock(async () => {
      const data = await syncAndReadJsonUnlocked();
      const entries = [...data.entries];
      const memberProfiles = data.memberProfiles;

      let deletedCount = 0;
      let skippedLocked = 0;
      const remaining = [];

      for (const entry of entries) {
        const inScope = scope === 'all' ? true : entry.guildId === guildId;
        if (!inScope) {
          remaining.push(entry);
          continue;
        }
        if (entry.lock === 'super_admin' && !callerIsSuper) {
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
              ? 'Tidak ada catatan yang bisa aku hapus karena catatan milik Super Admin tetap aku lindungi.'
              : 'Ingatanku di server ini masih kosong.',
        };
      }

      await writeBoth({ memberProfiles, entries: remaining }, { writeMd: true });
      return {
        ok: true,
        deleted_count: deletedCount,
        skipped_super_admin_locked: skippedLocked,
      };
    });
  }

  async function getMemoryContext({ guildId, relatedUserIds = [] } = {}) {
    const data = await withLock(syncAndReadJsonUnlocked);
    const memberProfiles = data.memberProfiles || [];
    const entries = (data.entries || []).filter(
      (entry) => !guildId || entry.guildId === guildId || entry.guildId === 'global'
    );

    const profilesByUserId = new Map();
    for (const profile of memberProfiles) {
      profilesByUserId.set(profile.user_id, profile);
    }

    if (memberProfiles.length === 0 && entries.length === 0) {
      return {
        text: '',
        totalCount: 0,
        profileCount: 0,
        entryCount: 0,
        matchedUsersCount: 0,
        memberProfiles,
        profilesByUserId,
      };
    }

    const relatedSet = new Set(
      (relatedUserIds || []).map((id) => String(id || '').trim()).filter(Boolean)
    );

    const lines = [];
    let charCount = 0;
    const MAX_CONTEXT_CHARS = 6500;
    let matchedProfilesCount = 0;

    if (memberProfiles.length > 0) {
      // Utamakan profil member yang sedang aktif di pesan ini, lalu lengkapi seluruh daftar member terdaftar
      const prioritized = [
        ...memberProfiles.filter((p) => relatedSet.has(p.user_id)),
        ...memberProfiles.filter((p) => !relatedSet.has(p.user_id)),
      ];
      matchedProfilesCount = memberProfiles.filter((p) => relatedSet.has(p.user_id)).length;

      lines.push(
        '[Data Character Member Terdaftar (dari data/memory.json, terikat ke user_id meski ganti nickname):]'
      );
      for (const p of prioritized) {
        const parts = [
          `user_id:${p.user_id}`,
          `role:${p.role}`,
          `calling_user:${p.calling_user || '-'}`,
          `gender:${p.gender || '-'}`,
          `character_user_id:${p.character_user_id || '-'}`,
        ];
        const line = `- ${parts.join(' | ')}`;
        if (charCount + line.length > MAX_CONTEXT_CHARS) break;
        lines.push(line);
        charCount += line.length;
      }
    }

    const userMatchedEntries = [];
    const generalEntries = [];
    for (const entry of entries) {
      if (entry.userId && relatedSet.has(entry.userId)) {
        userMatchedEntries.push(entry);
      } else {
        generalEntries.push(entry);
      }
    }

    if (userMatchedEntries.length > 0 && charCount < MAX_CONTEXT_CHARS) {
      if (lines.length > 0) lines.push('');
      lines.push('[Catatan Tambahan User di Percakapan Ini:]');
      for (const entry of userMatchedEntries) {
        const line = `- [user_id:${entry.userId} | ${entry.category}] ${entry.content}`;
        if (charCount + line.length > MAX_CONTEXT_CHARS) break;
        lines.push(line);
        charCount += line.length;
      }
    }

    if (generalEntries.length > 0 && charCount < MAX_CONTEXT_CHARS) {
      if (lines.length > 0) lines.push('');
      lines.push('[Catatan Komunitas Tersimpan (dari data/memory.json):]');
      for (const entry of generalEntries.slice(0, 50)) {
        const userTag = entry.userId ? ` | user_id:${entry.userId}` : '';
        const scopeTag = entry.guildId === 'global' ? ' | global' : '';
        const line = `- [${entry.category}${userTag}${scopeTag}] ${entry.content}`;
        if (charCount + line.length > MAX_CONTEXT_CHARS) break;
        lines.push(line);
        charCount += line.length;
      }
    }

    const matchedEntryUsersCount = new Set(
      userMatchedEntries.map((e) => e.userId).filter(Boolean)
    ).size;

    return {
      text: lines.join('\n'),
      totalCount: memberProfiles.length + entries.length,
      profileCount: memberProfiles.length,
      entryCount: entries.length,
      matchedUsersCount: Math.max(matchedProfilesCount, matchedEntryUsersCount),
      memberProfiles,
      profilesByUserId,
    };
  }

  return {
    mdPath,
    jsonPath,
    setMaxEntries,
    getMaxEntries: resolveMaxEntries,
    withLock,
    sync: () => withLock(syncAndReadJsonUnlocked),
    listMemberProfiles,
    getMemberProfile,
    saveMemberProfile,
    deleteMemberProfile,
    listMemories,
    saveMemory,
    deleteMemory,
    clearMemories,
    getMemoryContext,
  };
}
