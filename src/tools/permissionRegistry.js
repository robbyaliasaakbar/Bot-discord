import { DESTRUCTIVE_TOOLS } from './confirmations.js';
import { createJsonStore } from '../utils/jsonStore.js';
import { loadConfig } from '../config.js';

const SNOWFLAKE_REGEX = /^\d{17,20}$/;

export const TOOL_CATEGORIES = [
  {
    id: 'info',
    label: 'Informasi Server',
    description: 'Membaca informasi server, member, role, dan daftar channel.',
  },
  {
    id: 'voice',
    label: 'Voice Channel',
    description: 'Masuk dan keluar dari voice atau stage channel.',
  },
  {
    id: 'music',
    label: 'Musik',
    description: 'Memutar lagu, mengatur antrean, volume, jeda, dan loop.',
  },
  {
    id: 'media_files',
    label: 'Media & File',
    description: 'Mengirim file hasil, membuat gambar, dan mengedit gambar.',
  },
  {
    id: 'moderation',
    label: 'Moderasi Server',
    description: 'Mengelola member, role, channel, voice moderasi, dan pembersihan pesan.',
  },
  {
    id: 'memory',
    label: 'Memori Jangka Panjang',
    description: 'Mengelola profil member dan catatan komunitas di memory.md dan memory.json.',
  },
];

function defTool({
  name,
  category,
  label,
  description,
  publicDefault = false,
  highRisk = false,
}) {
  const destructive = DESTRUCTIVE_TOOLS.has(name);
  return {
    name,
    category,
    label,
    description,
    highRisk,
    destructive,
    defaultRoles: {
      super_admin: true,
      discord_admin: true,
      member: highRisk ? false : Boolean(publicDefault),
    },
    defaultRequireConfirmation: {
      super_admin: destructive,
      discord_admin: destructive,
      member: destructive,
    },
  };
}

export const TOOL_CATALOG = [
  // 1. info (4)
  defTool({
    name: 'get_server_info',
    category: 'info',
    label: 'Info Server',
    description: 'Melihat ringkasan server, jumlah member, dan izin Aisyah.',
    publicDefault: false,
  }),
  defTool({
    name: 'get_member_info',
    category: 'info',
    label: 'Info Member',
    description: 'Melihat detail profil, role, dan status voice seorang member.',
    publicDefault: false,
  }),
  defTool({
    name: 'list_roles',
    category: 'info',
    label: 'Daftar Role',
    description: 'Melihat seluruh role beserta posisi hierarki di server.',
    publicDefault: false,
  }),
  defTool({
    name: 'list_channels',
    category: 'info',
    label: 'Daftar Channel',
    description: 'Melihat seluruh channel teks, voice, dan kategori di server.',
    publicDefault: false,
  }),

  // 2. voice (2)
  defTool({
    name: 'join_voice_channel',
    category: 'voice',
    label: 'Masuk Voice',
    description: 'Memasukkan Aisyah ke voice atau stage channel.',
    publicDefault: true,
  }),
  defTool({
    name: 'leave_voice_channel',
    category: 'voice',
    label: 'Keluar Voice',
    description: 'Mengeluarkan Aisyah dari voice atau stage channel.',
    publicDefault: true,
  }),

  // 3. music (8)
  defTool({
    name: 'play_music',
    category: 'music',
    label: 'Putar Musik',
    description: 'Memutar lagu dari judul atau URL dan menambah antrean.',
    publicDefault: true,
  }),
  defTool({
    name: 'pause_music',
    category: 'music',
    label: 'Jeda Musik',
    description: 'Menjeda sementara lagu yang sedang diputar.',
    publicDefault: true,
  }),
  defTool({
    name: 'resume_music',
    category: 'music',
    label: 'Lanjut Musik',
    description: 'Melanjutkan lagu yang sedang dijeda.',
    publicDefault: true,
  }),
  defTool({
    name: 'skip_music',
    category: 'music',
    label: 'Lewati Lagu',
    description: 'Melompat ke lagu berikutnya di antrean.',
    publicDefault: true,
  }),
  defTool({
    name: 'stop_music',
    category: 'music',
    label: 'Hentikan Musik',
    description: 'Menghentikan musik dan membersihkan antrean.',
    publicDefault: true,
  }),
  defTool({
    name: 'get_music_queue',
    category: 'music',
    label: 'Lihat Antrean',
    description: 'Melihat lagu yang sedang diputar dan antrean berikutnya.',
    publicDefault: true,
  }),
  defTool({
    name: 'set_music_volume',
    category: 'music',
    label: 'Atur Volume',
    description: 'Mengubah volume musik dari 0 sampai 150 persen.',
    publicDefault: true,
  }),
  defTool({
    name: 'set_music_loop',
    category: 'music',
    label: 'Atur Loop',
    description: 'Mengatur mode pengulangan off, track, atau queue.',
    publicDefault: true,
  }),

  // 4. media_files (3)
  defTool({
    name: 'send_file',
    category: 'media_files',
    label: 'Kirim File',
    description: 'Membuat dan mengirim lampiran teks atau dokumen docx.',
    publicDefault: true,
  }),
  defTool({
    name: 'generate_image',
    category: 'media_files',
    label: 'Buat Gambar',
    description: 'Membuat gambar baru dari deskripsi teks.',
    publicDefault: true,
  }),
  defTool({
    name: 'edit_image',
    category: 'media_files',
    label: 'Edit Gambar',
    description: 'Mengedit gambar lampiran berdasarkan instruksi.',
    publicDefault: true,
  }),

  // 5. moderation (14) - semuanya highRisk: true
  defTool({
    name: 'update_member_roles',
    category: 'moderation',
    label: 'Ubah Role Member',
    description: 'Menambah atau melepas role pada seorang member.',
    highRisk: true,
  }),
  defTool({
    name: 'create_role',
    category: 'moderation',
    label: 'Buat Role',
    description: 'Membuat role baru di server Discord.',
    highRisk: true,
  }),
  defTool({
    name: 'delete_role',
    category: 'moderation',
    label: 'Hapus Role',
    description: 'Menghapus role secara permanen dari server.',
    highRisk: true,
  }),
  defTool({
    name: 'move_member_voice',
    category: 'moderation',
    label: 'Pindah/Putus Voice Member',
    description: 'Memindahkan atau memutus member dari voice channel.',
    highRisk: true,
  }),
  defTool({
    name: 'voice_moderate_member',
    category: 'moderation',
    label: 'Moderasi Voice Member',
    description: 'Mengatur server mute atau server deafen pada member.',
    highRisk: true,
  }),
  defTool({
    name: 'create_channel',
    category: 'moderation',
    label: 'Buat Channel',
    description: 'Membuat channel atau kategori baru di server.',
    highRisk: true,
  }),
  defTool({
    name: 'edit_channel',
    category: 'moderation',
    label: 'Ubah Channel',
    description: 'Mengubah nama, topik, kategori, atau slowmode channel.',
    highRisk: true,
  }),
  defTool({
    name: 'delete_channel',
    category: 'moderation',
    label: 'Hapus Channel',
    description: 'Menghapus channel atau kategori dari server.',
    highRisk: true,
  }),
  defTool({
    name: 'set_nickname',
    category: 'moderation',
    label: 'Ubah Nickname',
    description: 'Mengubah atau mereset nickname member di server.',
    highRisk: true,
  }),
  defTool({
    name: 'kick_member',
    category: 'moderation',
    label: 'Kick Member',
    description: 'Mengeluarkan member dari server Discord.',
    highRisk: true,
  }),
  defTool({
    name: 'timeout_member',
    category: 'moderation',
    label: 'Timeout Member',
    description: 'Membisukan sementara member atau melepas timeout.',
    highRisk: true,
  }),
  defTool({
    name: 'ban_member',
    category: 'moderation',
    label: 'Ban Member',
    description: 'Memblokir member secara permanen dari server.',
    highRisk: true,
  }),
  defTool({
    name: 'unban_member',
    category: 'moderation',
    label: 'Unban Member',
    description: 'Mencabut blokir akun dari daftar ban server.',
    highRisk: true,
  }),
  defTool({
    name: 'purge_messages',
    category: 'moderation',
    label: 'Hapus Pesan Massal',
    description: 'Menghapus beberapa pesan terbaru di channel saat ini.',
    highRisk: true,
  }),

  // 6. memory (6) - semuanya highRisk: true
  defTool({
    name: 'save_member_profile',
    category: 'memory',
    label: 'Simpan Profil Member',
    description: 'Menambah atau memperbarui Data Character Member.',
    highRisk: true,
  }),
  defTool({
    name: 'delete_member_profile',
    category: 'memory',
    label: 'Hapus Profil Member',
    description: 'Menghapus profil Data Character Member.',
    highRisk: true,
  }),
  defTool({
    name: 'save_memory',
    category: 'memory',
    label: 'Simpan Memori',
    description: 'Menyimpan atau memperbarui catatan memori jangka panjang.',
    highRisk: true,
  }),
  defTool({
    name: 'list_memories',
    category: 'memory',
    label: 'Lihat Memori',
    description: 'Melihat daftar profil member dan catatan memori tersimpan.',
    highRisk: true,
  }),
  defTool({
    name: 'delete_memory',
    category: 'memory',
    label: 'Hapus Satu Memori',
    description: 'Menghapus satu catatan memori berdasarkan ID atau kata kunci.',
    highRisk: true,
  }),
  defTool({
    name: 'clear_memories',
    category: 'memory',
    label: 'Bersihkan Memori Server',
    description: 'Menghapus catatan memori di server (menjaga catatan Super Admin).',
    highRisk: true,
  }),
];

export const CONTROL_CATALOG = [
  {
    name: 'music_button_toggle_pause',
    category: 'music',
    label: 'Tombol Pause/Resume Musik',
    description: 'Mengontrol izin menekan tombol Pause atau Resume pada pesan pemutar musik.',
    linkedTools: ['pause_music', 'resume_music'],
    defaultRoles: {
      super_admin: true,
      discord_admin: true,
      member: true,
    },
  },
  {
    name: 'music_button_skip',
    category: 'music',
    label: 'Tombol Skip Musik',
    description: 'Mengontrol izin menekan tombol Skip pada pesan pemutar musik.',
    linkedTools: ['skip_music'],
    defaultRoles: {
      super_admin: true,
      discord_admin: true,
      member: true,
    },
  },
  {
    name: 'music_button_stop',
    category: 'music',
    label: 'Tombol Stop Musik',
    description: 'Mengontrol izin menekan tombol Stop pada pesan pemutar musik.',
    linkedTools: ['stop_music'],
    defaultRoles: {
      super_admin: true,
      discord_admin: true,
      member: true,
    },
  },
  {
    name: 'music_button_loop',
    category: 'music',
    label: 'Tombol Loop Musik',
    description: 'Mengontrol izin menekan tombol Loop pada pesan pemutar musik.',
    linkedTools: ['set_music_loop'],
    defaultRoles: {
      super_admin: true,
      discord_admin: true,
      member: true,
    },
  },
  {
    name: 'music_button_queue',
    category: 'music',
    label: 'Tombol Antrean Musik',
    description: 'Mengontrol izin menekan tombol Queue pada pesan pemutar musik.',
    linkedTools: ['get_music_queue'],
    defaultRoles: {
      super_admin: true,
      discord_admin: true,
      member: true,
    },
  },
  {
    name: 'bypass_image_cooldown',
    category: 'media_files',
    label: 'Bebas Cooldown Gambar',
    description: 'Melewati jeda cooldown pembuatan dan edit gambar bagi peran atau user terpilih.',
    linkedTools: ['generate_image', 'edit_image'],
    defaultRoles: {
      super_admin: false,
      discord_admin: false,
      member: false,
    },
  },
];

export const TOOL_CATALOG_BY_NAME = new Map(TOOL_CATALOG.map((item) => [item.name, item]));
export const CONTROL_CATALOG_BY_NAME = new Map(CONTROL_CATALOG.map((item) => [item.name, item]));
export const HIGH_RISK_TOOL_NAMES = new Set(
  TOOL_CATALOG.filter((item) => item.highRisk).map((item) => item.name)
);
export const DESTRUCTIVE_TOOL_NAMES = new Set(DESTRUCTIVE_TOOLS);
export const PUBLIC_DEFAULT_TOOL_NAMES = new Set(
  TOOL_CATALOG.filter((item) => item.defaultRoles.member).map((item) => item.name)
);

function normalizeChannelIdList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  for (const item of list) {
    const id = String(item || '').trim();
    if (SNOWFLAKE_REGEX.test(id)) {
      seen.add(id);
    }
  }
  return [...seen];
}

function validateChannelIdList(list, fieldName, toolName) {
  if (!Array.isArray(list)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      details: { field: fieldName, toolName },
      error: `${fieldName} pada ${toolName} harus berupa array ID channel Discord.`,
    };
  }
  const seen = new Set();
  for (const item of list) {
    const id = String(item || '').trim();
    if (!SNOWFLAKE_REGEX.test(id)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: fieldName, toolName, channelId: item },
        error: `Channel ID "${id || item}" pada ${toolName}.${fieldName} tidak valid (wajib 17 sampai 20 digit).`,
      };
    }
    seen.add(id);
  }
  return { ok: true, values: [...seen] };
}

function normalizeNameList(list, validMap) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  for (const item of list) {
    const name = String(item || '').trim();
    if (validMap.has(name)) {
      seen.add(name);
    }
  }
  return [...seen];
}

export function normalizeAuthorityRole(authority) {
  if (!authority) return 'member';
  if (typeof authority === 'string') {
    const lower = authority.trim().toLowerCase();
    if (lower === 'super_admin' || lower === 'discord_admin' || lower === 'member') {
      return lower;
    }
    return 'member';
  }
  if (authority.isSuperAdmin || authority.roleLabel === 'super_admin') {
    return 'super_admin';
  }
  if (authority.isDiscordAdmin || authority.roleLabel === 'discord_admin') {
    return 'discord_admin';
  }
  if (authority.roleLabel === 'member') {
    return 'member';
  }
  if (authority.isAuthorizedAdmin) {
    return 'discord_admin';
  }
  return 'member';
}

export function createDefaultPermissions() {
  const tools = {};
  for (const meta of TOOL_CATALOG) {
    tools[meta.name] = {
      enabled: true,
      roles: { ...meta.defaultRoles },
      requireConfirmation: { ...meta.defaultRequireConfirmation },
      allowedChannelIds: [],
      deniedChannelIds: [],
    };
  }

  const controls = {};
  for (const meta of CONTROL_CATALOG) {
    controls[meta.name] = {
      enabled: true,
      roles: { ...meta.defaultRoles },
    };
  }

  return {
    version: 1,
    tools,
    controls,
    userOverrides: {},
  };
}

function buildDefaultToolEntry(meta) {
  return {
    enabled: true,
    roles: { ...meta.defaultRoles },
    requireConfirmation: { ...meta.defaultRequireConfirmation },
    allowedChannelIds: [],
    deniedChannelIds: [],
  };
}

function buildDefaultControlEntry(meta) {
  return {
    enabled: true,
    roles: { ...meta.defaultRoles },
  };
}

export function normalizePermissions(raw, { botAdminUserIds } = {}) {
  const defaults = createDefaultPermissions();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const rawTools = raw.tools && typeof raw.tools === 'object' ? raw.tools : {};
  const rawControls = raw.controls && typeof raw.controls === 'object' ? raw.controls : {};
  const rawOverrides =
    raw.userOverrides && typeof raw.userOverrides === 'object' && !Array.isArray(raw.userOverrides)
      ? raw.userOverrides
      : {};

  const tools = {};
  for (const meta of TOOL_CATALOG) {
    const base = defaults.tools[meta.name];
    const incoming =
      rawTools[meta.name] && typeof rawTools[meta.name] === 'object' ? rawTools[meta.name] : {};
    const incomingRoles =
      incoming.roles && typeof incoming.roles === 'object' ? incoming.roles : {};

    let reqConfirmSuper = base.requireConfirmation.super_admin;
    if (meta.destructive) {
      if (typeof incoming.requireConfirmation === 'boolean') {
        reqConfirmSuper = incoming.requireConfirmation;
      } else if (
        incoming.requireConfirmation &&
        typeof incoming.requireConfirmation === 'object' &&
        typeof incoming.requireConfirmation.super_admin === 'boolean'
      ) {
        reqConfirmSuper = incoming.requireConfirmation.super_admin;
      }
    }

    tools[meta.name] = {
      enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : base.enabled,
      roles: {
        // Guardrail 1: super_admin tidak bisa di-set false
        super_admin: true,
        discord_admin:
          typeof incomingRoles.discord_admin === 'boolean'
            ? incomingRoles.discord_admin
            : base.roles.discord_admin,
        // Guardrail 2: 20 highRisk tools selalu false untuk member
        member: meta.highRisk
          ? false
          : typeof incomingRoles.member === 'boolean'
            ? incomingRoles.member
            : base.roles.member,
      },
      // Guardrail 3: Untuk 6 destructive tools, discord_admin & member selalu wajib konfirmasi
      requireConfirmation: meta.destructive
        ? {
            super_admin: reqConfirmSuper,
            discord_admin: true,
            member: true,
          }
        : {
            super_admin: false,
            discord_admin: false,
            member: false,
          },
      allowedChannelIds: normalizeChannelIdList(incoming.allowedChannelIds),
      deniedChannelIds: normalizeChannelIdList(incoming.deniedChannelIds),
    };
  }

  const controls = {};
  for (const meta of CONTROL_CATALOG) {
    const base = defaults.controls[meta.name];
    const incoming =
      rawControls[meta.name] && typeof rawControls[meta.name] === 'object'
        ? rawControls[meta.name]
        : {};
    const incomingRoles =
      incoming.roles && typeof incoming.roles === 'object' ? incoming.roles : {};

    controls[meta.name] = {
      enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : base.enabled,
      roles: {
        super_admin:
          typeof incomingRoles.super_admin === 'boolean'
            ? incomingRoles.super_admin
            : base.roles.super_admin,
        discord_admin:
          typeof incomingRoles.discord_admin === 'boolean'
            ? incomingRoles.discord_admin
            : base.roles.discord_admin,
        member:
          typeof incomingRoles.member === 'boolean'
            ? incomingRoles.member
            : base.roles.member,
      },
    };
  }

  const adminIdSet =
    botAdminUserIds instanceof Set
      ? new Set([...botAdminUserIds].map(String))
      : new Set();

  const userOverrides = {};
  for (const [rawId, entry] of Object.entries(rawOverrides)) {
    const userId = String(rawId || '').trim();
    if (!SNOWFLAKE_REGEX.test(userId)) continue;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;

    const allowTools = normalizeNameList(entry.allowTools, TOOL_CATALOG_BY_NAME).filter(
      (name) => !HIGH_RISK_TOOL_NAMES.has(name)
    );
    const denyTools = adminIdSet.has(userId)
      ? []
      : normalizeNameList(entry.denyTools, TOOL_CATALOG_BY_NAME);
    const allowControls = normalizeNameList(entry.allowControls, CONTROL_CATALOG_BY_NAME);
    const denyControls = normalizeNameList(entry.denyControls, CONTROL_CATALOG_BY_NAME);

    // Hindari konflik allow & deny pada item yang sama (deny menang)
    const denyToolSet = new Set(denyTools);
    const denyControlSet = new Set(denyControls);

    userOverrides[userId] = {
      allowTools: allowTools.filter((name) => !denyToolSet.has(name)),
      denyTools,
      allowControls: allowControls.filter((name) => !denyControlSet.has(name)),
      denyControls,
      ...(typeof entry.note === 'string' && entry.note.trim()
        ? { note: entry.note.trim().slice(0, 200) }
        : {}),
    };
  }

  return {
    version: 1,
    tools,
    controls,
    userOverrides,
  };
}

export function validatePermissionsMutation(
  input,
  currentPermissions,
  { botAdminUserIds } = {}
) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      details: { field: 'root' },
      error: 'Payload permissions harus berupa objek JSON.',
    };
  }

  const base = normalizePermissions(currentPermissions, { botAdminUserIds });
  const next = structuredClone(base);

  if (input.tools !== undefined) {
    if (!input.tools || typeof input.tools !== 'object' || Array.isArray(input.tools)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'tools' },
        error: 'Field tools harus berupa objek map.',
      };
    }

    for (const [toolName, patch] of Object.entries(input.tools)) {
      const meta = TOOL_CATALOG_BY_NAME.get(toolName);
      if (!meta) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: 'tools', toolName },
          error: `Tool "${toolName}" tidak terdaftar dalam katalog.`,
        };
      }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: `tools.${toolName}`, toolName },
          error: `Konfigurasi untuk tool "${toolName}" harus berupa objek.`,
        };
      }

      const currentTool = next.tools[toolName] || buildDefaultToolEntry(meta);

      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `tools.${toolName}.enabled`, toolName },
            error: `tools.${toolName}.enabled harus berupa boolean.`,
          };
        }
        currentTool.enabled = patch.enabled;
      }

      if (patch.roles !== undefined) {
        if (!patch.roles || typeof patch.roles !== 'object' || Array.isArray(patch.roles)) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `tools.${toolName}.roles`, toolName },
            error: `tools.${toolName}.roles harus berupa objek.`,
          };
        }

        if (patch.roles.super_admin === false) {
          return {
            ok: false,
            code: 'GUARDRAIL_VIOLATION',
            details: { role: 'super_admin', toolName },
            error: `Guardrail: akses super_admin untuk tool "${toolName}" tidak boleh dinonaktifkan.`,
          };
        }

        if (meta.highRisk && patch.roles.member === true) {
          return {
            ok: false,
            code: 'GUARDRAIL_VIOLATION',
            details: { role: 'member', toolName },
            error: `Guardrail: tool berisiko tinggi "${toolName}" selalu terkunci OFF untuk member.`,
          };
        }

        if (patch.roles.discord_admin !== undefined) {
          if (typeof patch.roles.discord_admin !== 'boolean') {
            return {
              ok: false,
              code: 'VALIDATION_ERROR',
              details: { field: `tools.${toolName}.roles.discord_admin`, toolName },
              error: `tools.${toolName}.roles.discord_admin harus berupa boolean.`,
            };
          }
          currentTool.roles.discord_admin = patch.roles.discord_admin;
        }

        if (patch.roles.member !== undefined) {
          if (typeof patch.roles.member !== 'boolean') {
            return {
              ok: false,
              code: 'VALIDATION_ERROR',
              details: { field: `tools.${toolName}.roles.member`, toolName },
              error: `tools.${toolName}.roles.member harus berupa boolean.`,
            };
          }
          currentTool.roles.member = meta.highRisk ? false : patch.roles.member;
        }

        currentTool.roles.super_admin = true;
      }

      if (patch.requireConfirmation !== undefined) {
        if (meta.destructive) {
          if (typeof patch.requireConfirmation === 'boolean') {
            if (patch.requireConfirmation === false) {
              return {
                ok: false,
                code: 'GUARDRAIL_VIOLATION',
                details: { role: 'discord_admin', toolName },
                error: `Guardrail: konfirmasi Yes/No untuk tool destruktif "${toolName}" wajib aktif bagi discord_admin.`,
              };
            }
            currentTool.requireConfirmation = {
              super_admin: true,
              discord_admin: true,
              member: true,
            };
          } else if (
            patch.requireConfirmation &&
            typeof patch.requireConfirmation === 'object' &&
            !Array.isArray(patch.requireConfirmation)
          ) {
            if (patch.requireConfirmation.discord_admin === false) {
              return {
                ok: false,
                code: 'GUARDRAIL_VIOLATION',
                details: { role: 'discord_admin', toolName },
                error: `Guardrail: discord_admin tetap wajib melewati konfirmasi Yes/No pada "${toolName}".`,
              };
            }
            if (patch.requireConfirmation.member === false) {
              return {
                ok: false,
                code: 'GUARDRAIL_VIOLATION',
                details: { role: 'member', toolName },
                error: `Guardrail: member tidak boleh menonaktifkan konfirmasi pada "${toolName}".`,
              };
            }
            if (patch.requireConfirmation.super_admin !== undefined) {
              if (typeof patch.requireConfirmation.super_admin !== 'boolean') {
                return {
                  ok: false,
                  code: 'VALIDATION_ERROR',
                  details: { field: `tools.${toolName}.requireConfirmation.super_admin`, toolName },
                  error: `requireConfirmation.super_admin pada "${toolName}" harus boolean.`,
                };
              }
              currentTool.requireConfirmation.super_admin = patch.requireConfirmation.super_admin;
            }
            currentTool.requireConfirmation.discord_admin = true;
            currentTool.requireConfirmation.member = true;
          } else {
            return {
              ok: false,
              code: 'VALIDATION_ERROR',
              details: { field: `tools.${toolName}.requireConfirmation`, toolName },
              error: `requireConfirmation pada "${toolName}" harus berupa objek atau boolean.`,
            };
          }
        } else {
          currentTool.requireConfirmation = {
            super_admin: false,
            discord_admin: false,
            member: false,
          };
        }
      }

      if (patch.allowedChannelIds !== undefined) {
        const check = validateChannelIdList(patch.allowedChannelIds, 'allowedChannelIds', toolName);
        if (!check.ok) return check;
        currentTool.allowedChannelIds = check.values;
      }

      if (patch.deniedChannelIds !== undefined) {
        const check = validateChannelIdList(patch.deniedChannelIds, 'deniedChannelIds', toolName);
        if (!check.ok) return check;
        currentTool.deniedChannelIds = check.values;
      }

      next.tools[toolName] = currentTool;
    }
  }

  if (input.controls !== undefined) {
    if (!input.controls || typeof input.controls !== 'object' || Array.isArray(input.controls)) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'controls' },
        error: 'Field controls harus berupa objek map.',
      };
    }

    for (const [controlName, patch] of Object.entries(input.controls)) {
      const meta = CONTROL_CATALOG_BY_NAME.get(controlName);
      if (!meta) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: 'controls', controlName },
          error: `Control "${controlName}" tidak terdaftar dalam katalog.`,
        };
      }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: `controls.${controlName}`, controlName },
          error: `Konfigurasi untuk control "${controlName}" harus berupa objek.`,
        };
      }

      const currentControl = next.controls[controlName] || buildDefaultControlEntry(meta);

      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `controls.${controlName}.enabled`, controlName },
            error: `controls.${controlName}.enabled harus berupa boolean.`,
          };
        }
        currentControl.enabled = patch.enabled;
      }

      if (patch.roles !== undefined) {
        if (!patch.roles || typeof patch.roles !== 'object' || Array.isArray(patch.roles)) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `controls.${controlName}.roles`, controlName },
            error: `controls.${controlName}.roles harus berupa objek.`,
          };
        }
        for (const roleKey of ['super_admin', 'discord_admin', 'member']) {
          if (patch.roles[roleKey] !== undefined) {
            if (typeof patch.roles[roleKey] !== 'boolean') {
              return {
                ok: false,
                code: 'VALIDATION_ERROR',
                details: { field: `controls.${controlName}.roles.${roleKey}`, controlName },
                error: `controls.${controlName}.roles.${roleKey} harus berupa boolean.`,
              };
            }
            currentControl.roles[roleKey] = patch.roles[roleKey];
          }
        }
      }

      next.controls[controlName] = currentControl;
    }
  }

  if (input.userOverrides !== undefined) {
    if (
      !input.userOverrides ||
      typeof input.userOverrides !== 'object' ||
      Array.isArray(input.userOverrides)
    ) {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        details: { field: 'userOverrides' },
        error: 'userOverrides harus berupa objek dengan key user ID Discord.',
      };
    }

    const nextOverrides = {};
    for (const [rawUserId, rawEntry] of Object.entries(input.userOverrides)) {
      const userId = String(rawUserId || '').trim();
      if (!SNOWFLAKE_REGEX.test(userId)) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: 'userOverrides', userId: rawUserId },
          error: `User ID "${rawUserId}" pada userOverrides tidak valid (wajib 17 sampai 20 digit angka).`,
        };
      }

      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          details: { field: `userOverrides.${userId}`, userId },
          error: `Entri userOverrides untuk ${userId} harus berupa objek.`,
        };
      }

      const allowToolsRaw = rawEntry.allowTools === undefined ? [] : rawEntry.allowTools;
      const denyToolsRaw = rawEntry.denyTools === undefined ? [] : rawEntry.denyTools;
      const allowControlsRaw = rawEntry.allowControls === undefined ? [] : rawEntry.allowControls;
      const denyControlsRaw = rawEntry.denyControls === undefined ? [] : rawEntry.denyControls;

      for (const [fieldName, arr] of [
        ['allowTools', allowToolsRaw],
        ['denyTools', denyToolsRaw],
        ['allowControls', allowControlsRaw],
        ['denyControls', denyControlsRaw],
      ]) {
        if (!Array.isArray(arr)) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `userOverrides.${userId}.${fieldName}`, userId },
            error: `${fieldName} untuk user ${userId} harus berupa array.`,
          };
        }
      }

      const allowTools = [];
      for (const rawTool of allowToolsRaw) {
        const toolName = String(rawTool || '').trim();
        const meta = TOOL_CATALOG_BY_NAME.get(toolName);
        if (!meta) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `userOverrides.${userId}.allowTools`, userId, toolName },
            error: `Tool "${toolName}" pada allowTools user ${userId} tidak dikenal.`,
          };
        }
        if (meta.highRisk) {
          return {
            ok: false,
            code: 'GUARDRAIL_VIOLATION',
            details: { role: 'member', toolName, userId },
            error: `Guardrail: tool berisiko tinggi "${toolName}" tidak boleh diberikan melalui userOverrides.`,
          };
        }
        if (!allowTools.includes(toolName)) allowTools.push(toolName);
      }

      const denyTools = [];
      for (const rawTool of denyToolsRaw) {
        const toolName = String(rawTool || '').trim();
        if (!TOOL_CATALOG_BY_NAME.has(toolName)) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `userOverrides.${userId}.denyTools`, userId, toolName },
            error: `Tool "${toolName}" pada denyTools user ${userId} tidak dikenal.`,
          };
        }
        if (!denyTools.includes(toolName)) denyTools.push(toolName);
      }

      const allowControls = [];
      for (const rawCtrl of allowControlsRaw) {
        const controlName = String(rawCtrl || '').trim();
        if (!CONTROL_CATALOG_BY_NAME.has(controlName)) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `userOverrides.${userId}.allowControls`, userId, controlName },
            error: `Control "${controlName}" pada allowControls user ${userId} tidak dikenal.`,
          };
        }
        if (!allowControls.includes(controlName)) allowControls.push(controlName);
      }

      const denyControls = [];
      for (const rawCtrl of denyControlsRaw) {
        const controlName = String(rawCtrl || '').trim();
        if (!CONTROL_CATALOG_BY_NAME.has(controlName)) {
          return {
            ok: false,
            code: 'VALIDATION_ERROR',
            details: { field: `userOverrides.${userId}.denyControls`, userId, controlName },
            error: `Control "${controlName}" pada denyControls user ${userId} tidak dikenal.`,
          };
        }
        if (!denyControls.includes(controlName)) denyControls.push(controlName);
      }

      const denyToolSet = new Set(denyTools);
      const denyCtrlSet = new Set(denyControls);

      nextOverrides[userId] = {
        allowTools: allowTools.filter((t) => !denyToolSet.has(t)),
        denyTools,
        allowControls: allowControls.filter((c) => !denyCtrlSet.has(c)),
        denyControls,
        ...(typeof rawEntry.note === 'string' && rawEntry.note.trim()
          ? { note: rawEntry.note.trim().slice(0, 200) }
          : {}),
      };
    }

    next.userOverrides = nextOverrides;
  }

  return {
    ok: true,
    policy: normalizePermissions(next, { botAdminUserIds }),
  };
}

export function evaluateToolAccess({
  toolName,
  authority,
  userId = null,
  channelId = null,
  permissions = null,
}) {
  const meta = TOOL_CATALOG_BY_NAME.get(toolName);
  if (!meta) {
    return {
      allowed: false,
      reason: 'unknown_tool',
      error: `Perintah "${toolName}" tidak dikenal.`,
    };
  }

  const role = normalizeAuthorityRole(authority);
  const policy = permissions?.tools?.[toolName] || buildDefaultToolEntry(meta);

  if (policy.enabled === false) {
    return {
      allowed: false,
      reason: 'tool_disabled_globally',
      error: `Maaf, fitur ${meta.label} sedang dinonaktifkan sementara oleh pengelola server.`,
    };
  }

  const deniedChannels = Array.isArray(policy.deniedChannelIds) ? policy.deniedChannelIds : [];
  const allowedChannels = Array.isArray(policy.allowedChannelIds) ? policy.allowedChannelIds : [];
  const cleanChannelId = channelId ? String(channelId) : null;

  if (cleanChannelId && deniedChannels.includes(cleanChannelId)) {
    return {
      allowed: false,
      reason: 'channel_denied',
      error: `Perintah ${meta.label} sedang dibatasi dan tidak dapat dipakai di channel ini.`,
    };
  }

  if (allowedChannels.length > 0 && (!cleanChannelId || !allowedChannels.includes(cleanChannelId))) {
    return {
      allowed: false,
      reason: 'channel_not_allowed',
      error: `Perintah ${meta.label} hanya diizinkan di channel tertentu saja.`,
    };
  }

  // Guardrail 2: seluruh 20 tool highRisk terkunci OFF untuk member
  if (meta.highRisk && role === 'member') {
    return {
      allowed: false,
      reason: 'high_risk_locked',
      error:
        'Akses ditolak. Aku hanya mau menuruti perintah dari Super Admin dan Administrator server saja, bukan member biasa.',
    };
  }

  // Guardrail 1: super_admin selalu memiliki akses penuh (kecuali disabled global / channel restriction)
  // dan userOverrides[id].denyTools diabaikan untuk super_admin
  if (role === 'super_admin') {
    return { allowed: true, reason: 'super_admin' };
  }

  let allowed = Boolean(policy.roles?.[role]);
  const cleanUserId = userId ? String(userId) : null;
  const override = cleanUserId ? permissions?.userOverrides?.[cleanUserId] : null;

  if (override) {
    if (Array.isArray(override.denyTools) && override.denyTools.includes(toolName)) {
      allowed = false;
    } else if (
      Array.isArray(override.allowTools) &&
      override.allowTools.includes(toolName) &&
      !(meta.highRisk && role === 'member')
    ) {
      allowed = true;
    }
  }

  if (!allowed) {
    return {
      allowed: false,
      reason: 'permission_denied',
      error:
        role === 'member'
          ? 'Akses ditolak. Kamu belum memiliki izin untuk menjalankan perintah ini.'
          : 'Akses ditolak. Perintah ini sedang dinonaktifkan untuk peran Administrator server.',
    };
  }

  return { allowed: true, reason: 'allowed' };
}

export function evaluateControlAccess({
  controlName,
  authority,
  userId = null,
  permissions = null,
}) {
  const meta = CONTROL_CATALOG_BY_NAME.get(controlName);
  if (!meta) {
    return {
      allowed: false,
      reason: 'unknown_control',
      error: `Kontrol "${controlName}" tidak dikenal.`,
    };
  }

  const role = normalizeAuthorityRole(authority);
  const policy = permissions?.controls?.[controlName] || buildDefaultControlEntry(meta);

  if (policy.enabled === false) {
    return {
      allowed: false,
      reason: 'control_disabled_globally',
      error: 'Tombol kontrol ini sedang dinonaktifkan sementara.',
    };
  }

  let allowed = Boolean(policy.roles?.[role]);
  const cleanUserId = userId ? String(userId) : null;
  const override = cleanUserId ? permissions?.userOverrides?.[cleanUserId] : null;

  if (override) {
    if (Array.isArray(override.denyControls) && override.denyControls.includes(controlName)) {
      allowed = false;
    } else if (
      Array.isArray(override.allowControls) &&
      override.allowControls.includes(controlName)
    ) {
      allowed = true;
    }
  }

  if (!allowed) {
    return {
      allowed: false,
      reason: 'control_denied',
      error: 'Akses ditolak. Kamu tidak memiliki izin untuk memakai tombol kontrol ini.',
    };
  }

  return { allowed: true, reason: 'allowed' };
}

export function shouldRequireConfirmation(toolName, permissions, authority) {
  if (!DESTRUCTIVE_TOOLS.has(toolName)) {
    return false;
  }

  const role = normalizeAuthorityRole(authority);
  // Guardrail 3: hanya super_admin yang boleh menonaktifkan konfirmasi destruktif untuk dirinya sendiri;
  // discord_admin dan member selalu wajib konfirmasi Yes/No.
  if (role !== 'super_admin') {
    return true;
  }

  const req = permissions?.tools?.[toolName]?.requireConfirmation;
  if (typeof req === 'boolean') {
    return req;
  }
  if (req && typeof req === 'object') {
    return req.super_admin !== false;
  }
  return true;
}

export function getPermissionsCatalog() {
  return {
    categories: TOOL_CATEGORIES,
    toolsMeta: TOOL_CATALOG,
    controlsMeta: CONTROL_CATALOG,
  };
}

export function createPermissionsStore({ filePath, botAdminUserIds } = {}) {
  const cfg = filePath && botAdminUserIds ? null : loadConfig();
  const targetPath = filePath || cfg.permissionsJsonFile;
  const adminIds = botAdminUserIds || cfg?.botAdminUserIds || new Set();

  const store = createJsonStore({
    filePath: targetPath,
    defaultValue: createDefaultPermissions,
    normalize: (raw) => normalizePermissions(raw, { botAdminUserIds: adminIds }),
    bootstrapOnMissing: true,
  });

  async function load() {
    const res = await store.read();
    return {
      ...res,
      policy: res.data,
    };
  }

  async function savePermissions(input, { expectedHash = null } = {}) {
    const res = await store.update(
      (current) => {
        const validated = validatePermissionsMutation(input, current, {
          botAdminUserIds: adminIds,
        });
        if (!validated.ok) return validated;
        return { ok: true, data: validated.policy };
      },
      { expectedHash }
    );

    if (!res.ok) return res;
    return {
      ok: true,
      policy: res.data,
      data: res.data,
      sha256: res.sha256,
      sizeBytes: res.sizeBytes,
      updatedAt: res.updatedAt,
    };
  }

  async function resetPermissions({ expectedHash = null } = {}) {
    const res = await store.write(createDefaultPermissions(), { expectedHash });
    if (!res.ok) return res;
    return {
      ok: true,
      policy: res.data,
      data: res.data,
      sha256: res.sha256,
      sizeBytes: res.sizeBytes,
      updatedAt: res.updatedAt,
    };
  }

  return {
    filePath: store.filePath,
    load,
    savePermissions,
    resetPermissions,
    getCachedSnapshot: store.getCachedSnapshot,
    getCatalog: getPermissionsCatalog,
  };
}
