import { ChannelType, PermissionFlagsBits } from 'discord.js';
import {
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  VoiceConnectionStatus,
} from '@discordjs/voice';
import {
  createPendingConfirmation,
  DESTRUCTIVE_TOOLS,
  getConfirmationTtlMs,
} from './confirmations.js';
import {
  evaluateControlAccess,
  evaluateToolAccess,
  PUBLIC_DEFAULT_TOOL_NAMES,
  shouldRequireConfirmation,
} from './permissionRegistry.js';
import { acquireImageSlot, completeImageSlot, getImageCooldownMs } from './imageCooldown.js';
import { editImageWithProvider, generateImageWithProvider } from '../ai/images.js';
import {
  buildDocxBufferFromText,
  MAX_OUTPUT_FILE_BYTES,
  sanitizeOutputFilename,
} from '../utils/attachments.js';
import {
  checkVoiceControlPermission,
  getMusicQueueState,
  pauseMusicInGuild,
  playMusicInGuild,
  resumeMusicInGuild,
  setMusicLoopInGuild,
  setMusicVolumeInGuild,
  skipMusicInGuild,
  stopMusicPlayback,
} from '../music/player.js';

const defaultVoiceApi = {
  joinVoiceChannel,
  getVoiceConnection,
  entersState,
  VoiceConnectionStatus,
};

export const PUBLIC_TOOL_NAMES = PUBLIC_DEFAULT_TOOL_NAMES;
export { DESTRUCTIVE_TOOLS };

export const discordTools = [
  {
    type: 'function',
    function: {
      name: 'get_server_info',
      description:
        'Mengambil informasi server Discord saat ini (nama server, jumlah member, role tertinggi Aisyah, dan izin yang dimiliki Aisyah).',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_member_info',
      description:
        'Mengambil detail member Discord berdasarkan user_id, mention, atau username/display name (termasuk role dan status voice).',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord (angka) atau username/nama tampilan member.',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_roles',
      description:
        'Mengambil daftar semua role yang ada di server Discord beserta ID, posisi hierarki, dan apakah Aisyah bisa mengelolanya.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_channels',
      description:
        'Mengambil daftar semua channel dan kategori di server Discord (text, voice, category, stage, forum, announcement).',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: ['all', 'text', 'voice', 'category', 'announcement', 'stage', 'forum'],
            description: 'Opsional: filter tipe channel (default: all).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_member_roles',
      description:
        'Menambah dan/atau melepas role pada seorang member Discord (bisa untuk assign role baru, mencabut role, atau memindahkan role).',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord, mention, atau username/nama tampilan member.',
          },
          add_roles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Daftar nama role atau role ID yang ingin ditambahkan ke member.',
          },
          remove_roles: {
            type: 'array',
            items: { type: 'string' },
            description: 'Daftar nama role atau role ID yang ingin dilepas dari member.',
          },
          reason: {
            type: 'string',
            description: 'Alasan perubahan role (tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_role',
      description: 'Membuat role baru di server Discord.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Nama role baru.',
          },
          color: {
            type: 'string',
            description: 'Opsional: warna hex role, misalnya "#3498DB".',
          },
          hoist: {
            type: 'boolean',
            description:
              'Opsional: apakah member dengan role ini ditampilkan terpisah di daftar member (default false).',
          },
          mentionable: {
            type: 'boolean',
            description: 'Opsional: apakah role ini boleh di-mention semua member (default false).',
          },
          reason: {
            type: 'string',
            description: 'Alasan pembuatan role (tercatat di Audit Log Discord).',
          },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_role',
      description: 'Menghapus role tertentu dari server Discord.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'Role ID atau nama role yang akan dihapus.',
          },
          reason: {
            type: 'string',
            description: 'Alasan penghapusan role (tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'join_voice_channel',
      description:
        'Memasukkan Aisyah ke dalam voice/stage channel. Jika parameter channel dikosongkan atau user berkata "masuk sini"/"voice sini", otomatis masuk ke voice channel tempat pengirim sedang berada.',
      parameters: {
        type: 'object',
        properties: {
          channel: {
            type: 'string',
            description:
              'Opsional: nama atau ID voice/stage channel tujuan. Kosongkan jika ingin masuk ke voice channel tempat pengirim berada.',
          },
          self_deaf: {
            type: 'boolean',
            description: 'Opsional: apakah Aisyah self-deafen saat masuk voice (default true).',
          },
          self_mute: {
            type: 'boolean',
            description: 'Opsional: apakah Aisyah self-mute saat masuk voice (default false).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'leave_voice_channel',
      description:
        'Mengeluarkan Aisyah dari voice atau stage channel yang sedang dimasukinya di server ini.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'play_music',
      description:
        'Memutar musik dari judul lagu atau URL (YouTube, SoundCloud, atau link audio). Otomatis masuk ke voice channel pengirim atau menambahkan ke antrean jika sedang memutar lagu lain.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Judul lagu/artis yang dicari atau URL lagu/playlist.',
          },
          volume: {
            type: 'integer',
            description: 'Opsional: atur volume awal 0 sampai 150 (default 100).',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'pause_music',
      description: 'Menjeda sementara (pause) lagu yang sedang diputar.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'resume_music',
      description: 'Melanjutkan lagu yang sedang di-pause.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'skip_music',
      description: 'Melewati (skip) lagu yang sedang diputar menuju lagu berikutnya di antrean.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'stop_music',
      description: 'Menghentikan musik dan membersihkan seluruh antrean lagu.',
      parameters: {
        type: 'object',
        properties: {
          leave_voice: {
            type: 'boolean',
            description: 'Opsional: true jika sekaligus mengeluarkan Aisyah dari voice channel (default false).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_music_queue',
      description: 'Melihat lagu yang sedang diputar, status volume/loop, dan daftar antrean lagu.',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_music_volume',
      description: 'Mengatur volume musik secara langsung (0 sampai 150 persen).',
      parameters: {
        type: 'object',
        properties: {
          volume: {
            type: 'integer',
            description: 'Tingkat volume dalam persen (0 sampai 150, normalnya 50 sampai 100).',
          },
        },
        required: ['volume'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_music_loop',
      description: 'Mengatur mode pengulangan (loop) musik: off, track (ulang 1 lagu), atau queue (ulang seluruh antrean).',
      parameters: {
        type: 'object',
        properties: {
          mode: {
            type: 'string',
            enum: ['off', 'track', 'queue'],
            description: 'Mode loop: off, track, atau queue.',
          },
        },
        required: ['mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'send_file',
      description:
        'Membuat file baru atau mengirim ulang file hasil edit (md, txt, json, csv, kode, html, docx, atau ekstensi teks lainnya) sebagai lampiran di Discord.',
      parameters: {
        type: 'object',
        properties: {
          filename: {
            type: 'string',
            description:
              'Nama file beserta ekstensinya (contoh: "hasil-edit.md", "script.js", "laporan.docx").',
          },
          content: {
            type: 'string',
            description: 'Isi lengkap file yang sudah dibuat atau diedit.',
          },
          format: {
            type: 'string',
            enum: ['auto', 'text', 'docx'],
            description:
              'Opsional: gunakan "docx" untuk dokumen Word atau "auto" untuk mendeteksi dari ekstensi filename (default: auto).',
          },
        },
        required: ['filename', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description:
        'Membuat gambar baru berdasarkan deskripsi/prompt teks lalu mengirimkannya ke Discord (terkena jeda cooldown 1 menit per user setelah selesai).',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Deskripsi visual lengkap gambar yang ingin dibuat.',
          },
          size: {
            type: 'string',
            enum: ['1024x1024', '1024x1536', '1536x1024', 'auto'],
            description: 'Opsional: rasio/ukuran gambar (default: 1024x1024).',
          },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_image',
      description:
        'Mengedit gambar yang dilampirkan user di pesan atau di pesan yang di-reply berdasarkan instruksi perubahan (terkena jeda cooldown 1 menit per user setelah selesai).',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Instruksi perubahan yang ingin diterapkan pada gambar.',
          },
          attachment_index: {
            type: 'integer',
            description: 'Opsional: indeks gambar lampiran yang akan diedit (default 0 untuk gambar pertama).',
          },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'move_member_voice',
      description:
        'Memindahkan member yang sedang berada di voice/stage channel ke voice/stage channel lain, atau memutus koneksinya dari voice.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord, mention, atau username/nama tampilan member.',
          },
          channel: {
            type: ['string', 'null'],
            description:
              'Nama atau ID voice/stage channel tujuan. Isi "disconnect" atau null untuk mengeluarkan member dari voice channel.',
          },
          reason: {
            type: 'string',
            description: 'Alasan pemindahan/disconnect voice (tercatat di Audit Log Discord).',
          },
        },
        required: ['target', 'channel'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'voice_moderate_member',
      description:
        'Mengatur server mute atau server deafen terhadap member yang sedang berada di voice channel.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord, mention, atau username/nama tampilan member.',
          },
          server_mute: {
            type: 'boolean',
            description: 'true untuk server mute, false untuk unmute.',
          },
          server_deafen: {
            type: 'boolean',
            description: 'true untuk server deafen, false untuk undeafen.',
          },
          reason: {
            type: 'string',
            description: 'Alasan aksi voice moderation (tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_channel',
      description: 'Membuat channel atau kategori baru di server Discord.',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description: 'Nama channel atau kategori baru.',
          },
          type: {
            type: 'string',
            enum: ['text', 'voice', 'category', 'announcement', 'stage', 'forum'],
            description: 'Tipe channel yang dibuat (default: text).',
          },
          category: {
            type: 'string',
            description:
              'Opsional: nama atau ID kategori induk tempat channel diletakkan (tidak berlaku jika type=category).',
          },
          topic: {
            type: 'string',
            description: 'Opsional: deskripsi/topik channel (untuk text/announcement/forum).',
          },
          slowmode_seconds: {
            type: 'integer',
            description: 'Opsional: jeda slowmode dalam detik (0 sampai 21600).',
          },
          reason: {
            type: 'string',
            description: 'Alasan pembuatan channel (tercatat di Audit Log Discord).',
          },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_channel',
      description:
        'Mengubah pengaturan channel atau kategori (nama, topik, slowmode, atau memindahkan channel ke kategori tertentu).',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'Channel ID, mention <#id>, atau nama channel yang akan diubah.',
          },
          name: {
            type: 'string',
            description: 'Opsional: nama baru channel.',
          },
          topic: {
            type: 'string',
            description: 'Opsional: topik/deskripsi baru channel (isi "" untuk menghapus topik).',
          },
          category: {
            type: ['string', 'null'],
            description:
              'Opsional: nama/ID kategori baru, atau "none"/null untuk mengeluarkan channel dari kategori.',
          },
          slowmode_seconds: {
            type: 'integer',
            description: 'Opsional: slowmode baru dalam detik (0 sampai 21600).',
          },
          reason: {
            type: 'string',
            description: 'Alasan perubahan channel (tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_channel',
      description: 'Menghapus channel atau kategori tertentu dari server Discord.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'Channel ID, mention <#id>, atau nama channel yang akan dihapus.',
          },
          reason: {
            type: 'string',
            description: 'Alasan penghapusan channel (tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_nickname',
      description:
        'Mengubah atau menghapus (reset) nickname seorang member di server Discord.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord, mention, atau username/nama tampilan member.',
          },
          nickname: {
            type: ['string', 'null'],
            description:
              'Nickname baru (maksimal 32 karakter). Isi string kosong "" atau null untuk mereset ke username asli.',
          },
          reason: {
            type: 'string',
            description: 'Alasan perubahan nickname (tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'kick_member',
      description: 'Mengeluarkan (kick) seorang member dari server Discord.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord atau username/nama tampilan member yang akan di-kick.',
          },
          reason: {
            type: 'string',
            description: 'Alasan kick (akan tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'timeout_member',
      description:
        'Membisukan sementara (timeout) seorang member selama durasi menit tertentu, atau 0 menit untuk mencabut timeout.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord atau username/nama tampilan member.',
          },
          duration_minutes: {
            type: 'integer',
            description:
              'Durasi timeout dalam menit (1 sampai 40320 = 28 hari). Isi 0 untuk melepas timeout.',
          },
          reason: {
            type: 'string',
            description: 'Alasan timeout (akan tercatat di Audit Log Discord).',
          },
        },
        required: ['target', 'duration_minutes'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ban_member',
      description: 'Memblokir (ban) seorang member secara permanen dari server Discord.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord atau username/nama tampilan member yang akan di-ban.',
          },
          reason: {
            type: 'string',
            description: 'Alasan ban (akan tercatat di Audit Log Discord).',
          },
          delete_message_days: {
            type: 'integer',
            description:
              'Jumlah hari riwayat pesan member yang ikut dihapus saat ban (0 sampai 7, default 0).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'unban_member',
      description: 'Mencabut blokir (unban) user yang sebelumnya di-ban dari server Discord.',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: 'User ID Discord atau username akun yang sedang di-ban.',
          },
          reason: {
            type: 'string',
            description: 'Alasan unban (akan tercatat di Audit Log Discord).',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'purge_messages',
      description:
        'Menghapus beberapa pesan terbaru di channel saat ini (maksimal 100 pesan, pesan berusia lebih dari 14 hari dilewati oleh Discord).',
      parameters: {
        type: 'object',
        properties: {
          count: {
            type: 'integer',
            description: 'Jumlah pesan terbaru yang akan dihapus (1 sampai 100).',
          },
          target: {
            type: 'string',
            description:
              'Opsional: jika diisi user_id atau username, hanya menghapus pesan milik user tersebut.',
          },
        },
        required: ['count'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_member_profile',
      description:
        'Menambahkan atau memperbarui profil member pada bagian Data Character Member di memory.md dan data/memory.json (terikat permanen ke user_id meski member mengganti nickname). Super Admin bebas mengakses semua profil, sedangkan Administrator server hanya boleh menambah atau mengubah profil member biasa dan profil miliknya sendiri tanpa mengubah role.',
      parameters: {
        type: 'object',
        properties: {
          target_user: {
            type: 'string',
            description:
              'User ID Discord, mention <@id>, atau username atau nama tampilan member. Isi dengan user ID pengirim jika sedang memperbarui profil sendiri.',
          },
          calling_user: {
            type: 'string',
            description:
              'Nama panggilan (Nickname) yang harus digunakan Aisyah saat menyapa atau menyebut member ini.',
          },
          gender: {
            type: 'string',
            description:
              'Gender member (misalnya Laki laki, Cowo, Perempuan, atau Cewe).',
          },
          character_user_id: {
            type: 'string',
            description:
              'Deskripsi siapa member ini, karakter, kebiasaan, atau kepribadiannya agar Aisyah tahu cara meresponsnya.',
          },
          role: {
            type: 'string',
            enum: ['auto', 'super_admin', 'discord_admin', 'member'],
            description:
              'Khusus Super Admin. Isi super_admin, discord_admin, member, atau auto untuk membaca langsung dari server Discord. Administrator server tidak diizinkan mengubah field role.',
          },
        },
        required: ['target_user'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_member_profile',
      description:
        'Menghapus profil member dari bagian Data Character Member di memory.md dan data/memory.json. Super Admin dapat menghapus profil discord_admin dan member, sedangkan Administrator server hanya dapat menghapus profil dengan role member.',
      parameters: {
        type: 'object',
        properties: {
          target_user: {
            type: 'string',
            description:
              'User ID Discord, mention <@id>, atau username atau nama tampilan member yang profilnya akan dihapus.',
          },
        },
        required: ['target_user'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_memory',
      description:
        'Menyimpan atau memperbarui catatan memori umum jangka panjang Aisyah seperti aturan server, jadwal event, atau fakta komunitas (terpisah dari Data Character Member). Untuk menyimpan atau mengubah profil karakter member (calling_user, gender, character_user_id, role), gunakan save_member_profile.',
      parameters: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description:
              'Isi fakta atau catatan yang harus diingat Aisyah (contoh: "Panggilannya Bang Jaka, jago backend Node.js").',
          },
          target_user: {
            type: 'string',
            description:
              'Opsional namun wajib jika tentang member: User ID Discord, mention <@id>, atau username/nama tampilan member agar catatan terikat permanen ke user_id.',
          },
          category: {
            type: 'string',
            enum: ['member', 'rule', 'event', 'fact', 'general'],
            description: 'Kategori catatan (default: member jika target_user diisi, selain itu general).',
          },
          memory_id: {
            type: 'string',
            description: 'Opsional: ID catatan lama (misal mem_abc123) jika ingin memperbarui catatan yang sudah ada.',
          },
          scope: {
            type: 'string',
            enum: ['server', 'global'],
            description: 'Cakupan memori: "server" (default) atau "global" (khusus Super Admin).',
          },
        },
        required: ['content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_memories',
      description:
        'Melihat daftar catatan memori khusus Aisyah yang tersimpan di data/memory.json untuk server ini (dan global).',
      parameters: {
        type: 'object',
        properties: {
          target_user: {
            type: 'string',
            description: 'Opsional: filter memori milik member tertentu (user_id, mention, atau nama).',
          },
          category: {
            type: 'string',
            enum: ['member', 'rule', 'event', 'fact', 'general'],
            description: 'Opsional: filter berdasarkan kategori catatan.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_memory',
      description:
        'Menghapus satu catatan memori khusus Aisyah berdasarkan memory_id atau kata kunci.',
      parameters: {
        type: 'object',
        properties: {
          memory_id: {
            type: 'string',
            description: 'ID catatan memori yang akan dihapus (misal mem_abc123).',
          },
          query: {
            type: 'string',
            description: 'Kata kunci atau user_id jika tidak menyebutkan memory_id.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'clear_memories',
      description:
        'Menghapus seluruh catatan memori di server ini (memerlukan konfirmasi tombol Yes atau No, catatan milik Super Admin tetap dilindungi jika dijalankan oleh Administrator biasa).',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
];

export function isBotAdmin(userId, botAdminUserIds) {
  if (!userId || !botAdminUserIds || botAdminUserIds.size === 0) {
    return false;
  }
  return botAdminUserIds.has(String(userId));
}

export function isDiscordAdministrator(member, guild) {
  if (!member) return false;
  if (guild?.ownerId && member.id === guild.ownerId) {
    return true;
  }
  return Boolean(member.permissions?.has?.(PermissionFlagsBits.Administrator));
}

export function getCallerAuthority({
  invokerId,
  invokerMember,
  guild,
  botAdminUserIds,
  isBot = Boolean(invokerMember?.user?.bot),
}) {
  if (isBot) {
    return {
      isAuthorizedAdmin: false,
      isSuperAdmin: false,
      isDiscordAdmin: false,
      roleLabel: 'member',
    };
  }
  const isSuperAdmin = isBotAdmin(invokerId, botAdminUserIds);
  if (isSuperAdmin) {
    return {
      isAuthorizedAdmin: true,
      isSuperAdmin: true,
      isDiscordAdmin: false,
      roleLabel: 'super_admin',
    };
  }
  const isDiscordAdmin = isDiscordAdministrator(invokerMember, guild);
  if (isDiscordAdmin) {
    return {
      isAuthorizedAdmin: true,
      isSuperAdmin: false,
      isDiscordAdmin: true,
      roleLabel: 'discord_admin',
    };
  }
  return {
    isAuthorizedAdmin: false,
    isSuperAdmin: false,
    isDiscordAdmin: false,
    roleLabel: 'member',
  };
}

/**
 * Memetakan posisi aktual user di Discord menjadi salah satu dari 3 role resmi:
 * super_admin (pemilik di BOT_ADMIN_USER_IDS), discord_admin (Administrator/Owner server), atau member.
 */
export function resolveMemberRoleFromDiscord({ userId, member, guild, botAdminUserIds }) {
  return getCallerAuthority({
    invokerId: userId,
    invokerMember: member,
    guild,
    botAdminUserIds,
  }).roleLabel;
}

export function validateSuperAdminProtection({ targetId, invokerIsSuperAdmin, botAdminUserIds }) {
  if (!invokerIsSuperAdmin && isBotAdmin(targetId, botAdminUserIds)) {
    return 'Akses ditolak. Super Admin berada di kasta tertinggi dan tidak dapat dikenai perintah apa pun, termasuk oleh Administrator server.';
  }
  return null;
}

export function parseSnowflakeId(input) {
  const cleaned = String(input || '').trim();
  const mentionMatch = cleaned.match(/^<@!?(\d{17,20})>$/);
  if (mentionMatch) return mentionMatch[1];
  if (/^\d{17,20}$/.test(cleaned)) return cleaned;
  return null;
}

export function parseRoleId(input) {
  const cleaned = String(input || '').trim();
  const mentionMatch = cleaned.match(/^<@&(\d{17,20})>$/);
  if (mentionMatch) return mentionMatch[1];
  if (/^\d{17,20}$/.test(cleaned)) return cleaned;
  return null;
}

export function parseChannelId(input) {
  const cleaned = String(input || '').trim();
  const mentionMatch = cleaned.match(/^<#(\d{17,20})>$/);
  if (mentionMatch) return mentionMatch[1];
  if (/^\d{17,20}$/.test(cleaned)) return cleaned;
  return null;
}

export function normalizeRoleColor(input) {
  if (input === undefined || input === null || String(input).trim() === '') {
    return { hex: null };
  }
  const raw = String(input).trim();
  if (!/^#?[0-9a-fA-F]{6}$/.test(raw)) {
    return {
      error: `Format warna "${raw}" tidak valid. Gunakan format hex 6 digit seperti "#3498DB".`,
    };
  }
  return { hex: `#${raw.replace(/^#/, '').toUpperCase()}` };
}

export function validateModerationTarget({
  targetId,
  invokerId,
  invokerIsSuperAdmin = false,
  botUserId,
  guildOwnerId,
  botAdminUserIds,
}) {
  if (!targetId) {
    return 'Target user ID tidak valid.';
  }
  if (targetId === botUserId) {
    return 'Tentu saja aku tidak mau menindak diriku sendiri.';
  }
  if (targetId === invokerId) {
    return 'Perintah dibatalkan karena targetnya adalah akun kamu sendiri.';
  }
  const superAdminError = validateSuperAdminProtection({
    targetId,
    invokerIsSuperAdmin,
    botAdminUserIds,
  });
  if (superAdminError) {
    return superAdminError;
  }
  if (guildOwnerId && targetId === guildOwnerId) {
    return 'Tindakan ini tidak dapat dilakukan terhadap Owner server.';
  }
  return null;
}

function normalizeStringArray(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean);
  }
  if (typeof value === 'string' && value.trim()) {
    return [value.trim()];
  }
  return [];
}

function formatChannelType(type) {
  switch (type) {
    case ChannelType.GuildText:
      return 'text';
    case ChannelType.GuildVoice:
      return 'voice';
    case ChannelType.GuildCategory:
      return 'category';
    case ChannelType.GuildAnnouncement:
      return 'announcement';
    case ChannelType.GuildStageVoice:
      return 'stage';
    case ChannelType.GuildForum:
      return 'forum';
    case ChannelType.GuildMedia:
      return 'media';
    default:
      return String(type);
  }
}

function parseChannelTypeInput(typeInput) {
  switch (String(typeInput || 'text').trim().toLowerCase()) {
    case 'text':
      return ChannelType.GuildText;
    case 'voice':
      return ChannelType.GuildVoice;
    case 'category':
      return ChannelType.GuildCategory;
    case 'announcement':
      return ChannelType.GuildAnnouncement;
    case 'stage':
      return ChannelType.GuildStageVoice;
    case 'forum':
      return ChannelType.GuildForum;
    default:
      return null;
  }
}

async function resolveGuildMember(guild, targetInput) {
  const raw = String(targetInput || '').trim();
  if (!raw) {
    return { error: 'Target member belum disebutkan.' };
  }

  const snowflakeId = parseSnowflakeId(raw);
  if (snowflakeId) {
    try {
      const member = await guild.members.fetch(snowflakeId);
      return { member };
    } catch {
      return { error: `Member dengan ID ${snowflakeId} tidak ditemukan di server ini.` };
    }
  }

  const query = raw.replace(/^@/, '').trim();
  if (!query) {
    return { error: 'Nama target member tidak valid.' };
  }

  try {
    const found = await guild.members.search({ query, limit: 5 });
    if (found.size === 0) {
      return { error: `Member "${query}" tidak ditemukan di server ini.` };
    }

    const normalized = query.toLowerCase();
    const exactMatches = found.filter((m) => {
      const candidates = [m.user.username, m.user.globalName, m.displayName]
        .filter(Boolean)
        .map((v) => v.toLowerCase());
      return candidates.includes(normalized);
    });

    if (exactMatches.size === 1) {
      return { member: exactMatches.first() };
    }

    if (found.size === 1) {
      return { member: found.first() };
    }

    return {
      error: `Ditemukan beberapa member yang mirip dengan "${query}". Tolong sebutkan @mention atau user_id pastinya.`,
      candidates: [...found.values()].map((m) => ({
        user_id: m.id,
        username: m.user.username,
        display_name: m.displayName,
      })),
    };
  } catch (err) {
    return { error: `Gagal mencari member "${query}": ${err?.message || 'error tidak diketahui'}` };
  }
}

async function resolveGuildRole(guild, targetInput) {
  const raw = String(targetInput || '').trim();
  if (!raw) {
    return { error: 'Nama atau ID role belum disebutkan.' };
  }

  const roles = await guild.roles.fetch();
  const roleId = parseRoleId(raw);
  if (roleId) {
    const role = roles.get(roleId);
    if (!role) {
      return { error: `Role dengan ID ${roleId} tidak ditemukan di server ini.` };
    }
    return { role };
  }

  const normalized = raw.replace(/^@/, '').trim().toLowerCase();
  if (!normalized) {
    return { error: 'Nama role tidak valid.' };
  }

  const allRoles = [...roles.values()].filter((role) => role.id !== guild.id);
  const exactMatches = allRoles.filter((role) => role.name.toLowerCase() === normalized);
  if (exactMatches.length === 1) {
    return { role: exactMatches[0] };
  }
  if (exactMatches.length > 1) {
    return {
      error: `Ditemukan lebih dari satu role bernama "${raw}". Gunakan role_id pastinya.`,
      candidates: exactMatches.map((r) => ({ role_id: r.id, name: r.name })),
    };
  }

  const partialMatches = allRoles.filter((role) => role.name.toLowerCase().includes(normalized));
  if (partialMatches.length === 1) {
    return { role: partialMatches[0] };
  }
  if (partialMatches.length > 1) {
    return {
      error: `Ditemukan beberapa role yang mirip dengan "${raw}". Sebutkan nama persis atau role ID pastinya.`,
      candidates: partialMatches.slice(0, 10).map((r) => ({ role_id: r.id, name: r.name })),
    };
  }

  return { error: `Role "${raw}" tidak ditemukan di server ini.` };
}

async function resolveGuildChannel(guild, targetInput, allowedTypes = null, filterFn = null) {
  const raw = String(targetInput || '').trim();
  if (!raw) {
    return { error: 'Nama atau ID channel belum disebutkan.' };
  }

  const channels = await guild.channels.fetch();
  const channelId = parseChannelId(raw);
  if (channelId) {
    const ch = channels.get(channelId);
    if (!ch || (filterFn && !filterFn(ch))) {
      return { error: `Channel dengan ID ${channelId} tidak ditemukan atau tidak bisa diakses.` };
    }
    if (allowedTypes && !allowedTypes.includes(ch.type)) {
      return {
        error: `Channel #${ch.name} bertipe "${formatChannelType(ch.type)}", bukan tipe yang diharapkan.`,
      };
    }
    return { channel: ch };
  }

  const normalized = raw.replace(/^#/, '').trim().toLowerCase();
  const hyphenated = normalized.replace(/\s+/g, '-');
  if (!normalized) {
    return { error: 'Nama channel tidak valid.' };
  }

  const candidates = [...channels.values()].filter(
    (ch) => ch && (!allowedTypes || allowedTypes.includes(ch.type)) && (!filterFn || filterFn(ch))
  );

  const exactMatches = candidates.filter((ch) => {
    const lowerName = ch.name.toLowerCase();
    return lowerName === normalized || lowerName === hyphenated;
  });

  if (exactMatches.length === 1) {
    return { channel: exactMatches[0] };
  }
  if (exactMatches.length > 1) {
    return {
      error: `Ditemukan beberapa channel bernama "${raw}". Gunakan channel_id pastinya.`,
      candidates: exactMatches.map((c) => ({
        channel_id: c.id,
        name: c.name,
        type: formatChannelType(c.type),
        category: c.parent?.name || null,
      })),
    };
  }

  const partialMatches = candidates.filter((ch) => {
    const lowerName = ch.name.toLowerCase();
    return lowerName.includes(normalized) || lowerName.includes(hyphenated);
  });

  if (partialMatches.length === 1) {
    return { channel: partialMatches[0] };
  }
  if (partialMatches.length > 1) {
    return {
      error: `Ditemukan beberapa channel yang mirip dengan "${raw}". Sebutkan nama persis atau channel ID pastinya.`,
      candidates: partialMatches.slice(0, 10).map((c) => ({
        channel_id: c.id,
        name: c.name,
        type: formatChannelType(c.type),
        category: c.parent?.name || null,
      })),
    };
  }

  return { error: `Channel "${raw}" tidak ditemukan di server ini.` };
}

async function getBotMember(guild) {
  return guild.members.me || (await guild.members.fetchMe());
}

function queueConfirmation({ toolName, confirmedArgs, summary, context }) {
  const ttlMs = context.confirmationTtlMs ?? getConfirmationTtlMs(context.settings);
  const entry = createPendingConfirmation({
    toolName,
    args: confirmedArgs,
    summary,
    invokerId: context.invokerId,
    guildId: context.guild.id,
    channelId: context.channel?.id || null,
    triggerMessageId: context.triggerMessageId || null,
    ttlMs,
  });

  if (Array.isArray(context.pendingConfirmations)) {
    context.pendingConfirmations.push({
      id: entry.id,
      toolName,
      summary,
      ttlSeconds: entry.ttlSeconds,
    });
  }

  return {
    ok: true,
    pending_confirmation: true,
    confirmation_id: entry.id,
    ttl_seconds: entry.ttlSeconds,
    summary,
    instruction:
      'Tombol konfirmasi Yes atau No akan muncul otomatis di bawah balasanmu. Jangan mengaku aksi sudah selesai, jelaskan rencananya secara singkat dan minta pengirim menekan tombol Yes atau No.',
  };
}

export const publicDiscordTools = discordTools.filter((tool) =>
  PUBLIC_TOOL_NAMES.has(tool.function?.name)
);

export function getToolsForUser(isAdminOrContext) {
  if (typeof isAdminOrContext === 'boolean') {
    return isAdminOrContext ? discordTools : publicDiscordTools;
  }

  if (isAdminOrContext && typeof isAdminOrContext === 'object') {
    const {
      authority,
      userId = null,
      channelId = null,
      permissions = null,
      isBotAdmin: legacyAdmin = false,
    } = isAdminOrContext;

    if (permissions) {
      return discordTools.filter((tool) => {
        const toolName = tool.function?.name;
        return evaluateToolAccess({
          toolName,
          authority,
          userId,
          channelId,
          permissions,
        }).allowed;
      });
    }

    const isElevated =
      Boolean(authority?.isAuthorizedAdmin) ||
      authority === 'super_admin' ||
      authority === 'discord_admin' ||
      Boolean(legacyAdmin);
    return isElevated ? discordTools : publicDiscordTools;
  }

  return publicDiscordTools;
}

export async function executeDiscordTool(toolName, args = {}, context = {}) {
  const {
    guild,
    channel,
    invokerId,
    invokerMember,
    botUserId,
    triggerMessageId,
    confirmationMessageId,
    botAdminUserIds,
    confirmed = false,
    permissions = null,
    settings = null,
  } = context;

  let resolvedInvokerMember = invokerMember || null;
  if (!isBotAdmin(invokerId, botAdminUserIds) && !resolvedInvokerMember && guild?.members?.fetch && invokerId) {
    resolvedInvokerMember = await guild.members.fetch(invokerId).catch(() => null);
  }

  const authority = getCallerAuthority({
    invokerId,
    invokerMember: resolvedInvokerMember,
    guild,
    botAdminUserIds,
  });
  const isSuperAdmin = authority.isSuperAdmin;
  const adminAllowed = authority.isAuthorizedAdmin;

  // Evaluasi izin tool dinamis (fallback fail-closed ke PUBLIC_TOOL_NAMES jika permissions tidak disertakan)
  if (permissions) {
    const access = evaluateToolAccess({
      toolName,
      authority,
      userId: invokerId,
      channelId: channel?.id || context.channelId || null,
      permissions,
    });
    if (!access.allowed) {
      return {
        ok: false,
        error: access.error,
      };
    }
  } else if (!adminAllowed && !PUBLIC_TOOL_NAMES.has(toolName)) {
    return {
      ok: false,
      error:
        'Akses ditolak. Aku hanya mau menuruti perintah dari Super Admin dan Administrator server saja, bukan member biasa.',
    };
  }

  if (!guild) {
    return { ok: false, error: 'Perintah ini hanya bisa dijalankan di dalam server Discord.' };
  }

  const botMember = await getBotMember(guild);

  switch (toolName) {
    case 'get_server_info': {
      return {
        ok: true,
        server: {
          id: guild.id,
          name: guild.name,
          member_count: guild.memberCount,
          owner_id: guild.ownerId,
          bot_highest_role: botMember.roles.highest?.name || null,
          bot_highest_role_position: botMember.roles.highest?.position ?? null,
          bot_is_administrator: botMember.permissions.has(PermissionFlagsBits.Administrator),
          bot_permissions: {
            kick_members: botMember.permissions.has(PermissionFlagsBits.KickMembers),
            ban_members: botMember.permissions.has(PermissionFlagsBits.BanMembers),
            moderate_members: botMember.permissions.has(PermissionFlagsBits.ModerateMembers),
            manage_messages: botMember.permissions.has(PermissionFlagsBits.ManageMessages),
            manage_roles: botMember.permissions.has(PermissionFlagsBits.ManageRoles),
            manage_channels: botMember.permissions.has(PermissionFlagsBits.ManageChannels),
            manage_nicknames: botMember.permissions.has(PermissionFlagsBits.ManageNicknames),
            move_members: botMember.permissions.has(PermissionFlagsBits.MoveMembers),
            mute_members: botMember.permissions.has(PermissionFlagsBits.MuteMembers),
            deafen_members: botMember.permissions.has(PermissionFlagsBits.DeafenMembers),
          },
        },
      };
    }

    case 'get_member_info': {
      const resolved = await resolveGuildMember(guild, args.target);
      if (resolved.error) return { ok: false, ...resolved };
      const { member } = resolved;
      const voiceState = await member.voice.fetch(true).catch(() => member.voice);

      return {
        ok: true,
        member: {
          user_id: member.id,
          username: member.user.username,
          display_name: member.displayName,
          nickname: member.nickname,
          is_bot: member.user.bot,
          joined_at: member.joinedAt ? member.joinedAt.toISOString() : null,
          highest_role: member.roles.highest?.name || null,
          roles: member.roles.cache
            .filter((role) => role.id !== guild.id)
            .sort((a, b) => b.position - a.position)
            .map((role) => ({ id: role.id, name: role.name })),
          voice_channel: voiceState?.channel
            ? { id: voiceState.channel.id, name: voiceState.channel.name }
            : null,
          timed_out_until: member.communicationDisabledUntil
            ? member.communicationDisabledUntil.toISOString()
            : null,
          is_super_admin: isBotAdmin(member.id, botAdminUserIds),
          is_discord_administrator: isDiscordAdministrator(member, guild),
          bot_can_kick: member.kickable,
          bot_can_ban: member.bannable,
          bot_can_timeout: member.moderatable,
          bot_can_manage: member.manageable,
        },
      };
    }

    case 'list_roles': {
      const roles = await guild.roles.fetch();
      const list = [...roles.values()]
        .filter((role) => role.id !== guild.id)
        .sort((a, b) => b.position - a.position)
        .map((role) => ({
          id: role.id,
          name: role.name,
          position: role.position,
          hex_color: role.hexColor,
          managed: role.managed,
          editable_by_bot: role.editable,
          mentionable: role.mentionable,
          hoist: role.hoist,
        }));

      return {
        ok: true,
        bot_highest_role: {
          name: botMember.roles.highest?.name || null,
          position: botMember.roles.highest?.position ?? null,
        },
        roles: list,
      };
    }

    case 'list_channels': {
      const channels = await guild.channels.fetch();
      const filterType = args.type && args.type !== 'all' ? parseChannelTypeInput(args.type) : null;

      const list = [...channels.values()]
        .filter((ch) => ch && (filterType === null || ch.type === filterType))
        .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
        .map((ch) => ({
          id: ch.id,
          name: ch.name,
          type: formatChannelType(ch.type),
          parent_id: ch.parentId || null,
          parent_name: ch.parent?.name || null,
          ...(ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice
            ? {
                voice_members: [...(ch.members?.values() || [])].map((m) => ({
                  user_id: m.id,
                  display_name: m.displayName,
                })),
              }
            : {}),
        }));

      return { ok: true, total: list.length, channels: list };
    }

    case 'update_member_roles': {
      if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Manage Roles di server ini.' };
      }

      const addInputs = normalizeStringArray(args.add_roles);
      const removeInputs = normalizeStringArray(args.remove_roles);
      if (addInputs.length === 0 && removeInputs.length === 0) {
        return {
          ok: false,
          error: 'Sebutkan minimal satu role pada add_roles atau remove_roles.',
        };
      }

      const resolvedMember = await resolveGuildMember(guild, args.target);
      if (resolvedMember.error) return { ok: false, ...resolvedMember };
      const { member } = resolvedMember;

      const superAdminGuard = validateSuperAdminProtection({
        targetId: member.id,
        invokerIsSuperAdmin: isSuperAdmin,
        botAdminUserIds,
      });
      if (superAdminGuard) return { ok: false, error: superAdminGuard };

      const resolvedAdd = [];
      for (const roleInput of addInputs) {
        const res = await resolveGuildRole(guild, roleInput);
        if (res.error) return { ok: false, ...res };
        resolvedAdd.push(res.role);
      }

      const resolvedRemove = [];
      for (const roleInput of removeInputs) {
        const res = await resolveGuildRole(guild, roleInput);
        if (res.error) return { ok: false, ...res };
        resolvedRemove.push(res.role);
      }

      for (const role of [...resolvedAdd, ...resolvedRemove]) {
        if (role.id === guild.id) {
          return { ok: false, error: 'Role @everyone tidak dapat diubah.' };
        }
        if (role.managed) {
          return {
            ok: false,
            error: `Role "${role.name}" dikelola otomatis oleh integrasi Discord sehingga tidak bisa diubah manual.`,
          };
        }
        if (!role.editable) {
          return {
            ok: false,
            error: `Tidak bisa mengelola role "${role.name}" karena posisi rolenya pada pengaturan Roles berada di atas atau sejajar dengan role tertinggi Aisyah (${botMember.roles.highest?.name || 'Aisyah'}).`,
          };
        }
      }

      const addSet = new Set(resolvedAdd.map((r) => r.id));
      const conflict = resolvedRemove.find((r) => addSet.has(r.id));
      if (conflict) {
        return {
          ok: false,
          error: `Role "${conflict.name}" tercantum di add_roles dan remove_roles sekaligus.`,
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);

      const toRemove = resolvedRemove.filter((role) => member.roles.cache.has(role.id));
      const notPresent = resolvedRemove.filter((role) => !member.roles.cache.has(role.id));
      const toAdd = resolvedAdd.filter((role) => !member.roles.cache.has(role.id));
      const alreadyHad = resolvedAdd.filter((role) => member.roles.cache.has(role.id));

      if (toRemove.length > 0) {
        await member.roles.remove(toRemove, reason);
      }
      if (toAdd.length > 0) {
        await member.roles.add(toAdd, reason);
      }

      const refreshed = await guild.members.fetch(member.id).catch(() => member);

      return {
        ok: true,
        action: 'update_member_roles',
        target_user_id: member.id,
        target_name: member.displayName,
        added: toAdd.map((r) => ({ id: r.id, name: r.name })),
        removed: toRemove.map((r) => ({ id: r.id, name: r.name })),
        already_had: alreadyHad.map((r) => ({ id: r.id, name: r.name })),
        not_present: notPresent.map((r) => ({ id: r.id, name: r.name })),
        current_roles: refreshed.roles.cache
          .filter((r) => r.id !== guild.id)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name })),
        reason,
      };
    }

    case 'create_role': {
      if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Manage Roles di server ini.' };
      }

      const name = String(args.name || '').trim();
      if (!name || name.length > 100) {
        return { ok: false, error: 'Nama role harus diisi antara 1 sampai 100 karakter.' };
      }

      const colorCheck = normalizeRoleColor(args.color);
      if (colorCheck.error) return { ok: false, error: colorCheck.error };

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      const created = await guild.roles.create({
        name,
        ...(colorCheck.hex ? { colors: { primaryColor: colorCheck.hex } } : {}),
        hoist: Boolean(args.hoist),
        mentionable: Boolean(args.mentionable),
        reason,
      });

      return {
        ok: true,
        action: 'create_role',
        role: {
          id: created.id,
          name: created.name,
          hex_color: created.hexColor,
          hoist: created.hoist,
          mentionable: created.mentionable,
          position: created.position,
        },
        reason,
      };
    }

    case 'delete_role': {
      if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Manage Roles di server ini.' };
      }

      const resolved = await resolveGuildRole(guild, args.target);
      if (resolved.error) return { ok: false, ...resolved };
      const { role } = resolved;

      if (role.id === guild.id) {
        return { ok: false, error: 'Role @everyone tidak dapat dihapus.' };
      }
      if (role.managed) {
        return {
          ok: false,
          error: `Role "${role.name}" dikelola oleh integrasi Discord sehingga tidak bisa dihapus manual.`,
        };
      }
      if (!role.editable) {
        return {
          ok: false,
          error: `Tidak bisa menghapus role "${role.name}" karena posisi rolenya berada di atas atau sejajar dengan role tertinggi Aisyah.`,
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      const roleInfo = { id: role.id, name: role.name };

      if (
        confirmed !== true &&
        shouldRequireConfirmation('delete_role', permissions, authority)
      ) {
        return queueConfirmation({
          toolName: 'delete_role',
          confirmedArgs: { target: role.id, reason },
          summary: `Hapus role **${role.name}**`,
          context: { ...context, guild, channel, invokerId, triggerMessageId },
        });
      }

      await role.delete(reason);

      return {
        ok: true,
        action: 'delete_role',
        deleted_role: roleInfo,
        reason,
      };
    }

    case 'join_voice_channel': {
      const voiceApi = context.voiceApi || defaultVoiceApi;
      const rawChannel = String(args.channel || '').trim();
      const invokerAliases = new Set(['sini', 'disini', 'di sini', 'here', 'current', 'tempatku', 'tempat ku']);
      const shouldCheckInvoker = !rawChannel || invokerAliases.has(rawChannel.toLowerCase());

      const invokerMember =
        shouldCheckInvoker || !adminAllowed
          ? await guild.members.fetch(invokerId).catch(() => null)
          : null;

      if (!adminAllowed && !invokerMember) {
        return {
          ok: false,
          error: 'Gagal memverifikasi data member kamu di server ini.',
        };
      }

      let targetChannel = null;

      if (shouldCheckInvoker) {
        const invokerVoice = invokerMember
          ? await invokerMember.voice.fetch(true).catch(() => invokerMember.voice)
          : null;

        if (invokerVoice?.channelId) {
          targetChannel =
            invokerVoice.channel || (await guild.channels.fetch(invokerVoice.channelId).catch(() => null));
        } else if (!rawChannel) {
          return {
            ok: false,
            error:
              'Kamu sedang tidak berada di voice channel mana pun, dan belum menyebutkan nama voice channel tujuan.',
          };
        }
      }

      if (!targetChannel) {
        const channelAccessFilter = adminAllowed
          ? null
          : (ch) => {
              const p = ch.permissionsFor?.(invokerMember);
              return !p || p.has(PermissionFlagsBits.ViewChannel);
            };

        const resolvedChannel = await resolveGuildChannel(
          guild,
          rawChannel,
          [ChannelType.GuildVoice, ChannelType.GuildStageVoice],
          channelAccessFilter
        );
        if (resolvedChannel.error) {
          if (shouldCheckInvoker) {
            return {
              ok: false,
              error: `Kamu sedang tidak berada di voice channel mana pun, dan tidak ada voice channel bernama "${rawChannel}".`,
            };
          }
          return { ok: false, ...resolvedChannel };
        }
        targetChannel = resolvedChannel.channel;
      }

      if (!adminAllowed) {
        const invokerPerms = targetChannel.permissionsFor?.(invokerMember);
        if (
          invokerPerms &&
          (!invokerPerms.has(PermissionFlagsBits.ViewChannel) ||
            !invokerPerms.has(PermissionFlagsBits.Connect))
        ) {
          return {
            ok: false,
            error: `Kamu tidak punya izin akses atau Connect ke voice channel #${targetChannel.name}.`,
          };
        }
      }

      const perms = targetChannel.permissionsFor?.(botMember);
      if (
        perms &&
        (!perms.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.Connect))
      ) {
        return {
          ok: false,
          error: `Aisyah belum memiliki izin View Channel atau Connect di voice channel #${targetChannel.name}.`,
        };
      }

      if (
        targetChannel.type === ChannelType.GuildVoice &&
        targetChannel.userLimit > 0 &&
        !targetChannel.members?.has(botMember.id) &&
        (targetChannel.members?.size ?? 0) >= targetChannel.userLimit &&
        !perms?.has(PermissionFlagsBits.MoveMembers)
      ) {
        return {
          ok: false,
          error: `Voice channel #${targetChannel.name} sudah penuh (${targetChannel.userLimit} orang).`,
        };
      }

      const existing = voiceApi.getVoiceConnection(guild.id);
      if (
        existing &&
        existing.joinConfig?.channelId === targetChannel.id &&
        existing.state?.status === voiceApi.VoiceConnectionStatus.Ready
      ) {
        return {
          ok: true,
          action: 'join_voice_channel',
          channel: {
            id: targetChannel.id,
            name: targetChannel.name,
            type: formatChannelType(targetChannel.type),
          },
          already_connected: true,
        };
      }

      const connection = voiceApi.joinVoiceChannel({
        channelId: targetChannel.id,
        guildId: guild.id,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: args.self_deaf === undefined ? true : Boolean(args.self_deaf),
        selfMute: args.self_mute === undefined ? false : Boolean(args.self_mute),
      });

      if (!connection._aisyahBound && typeof connection.on === 'function') {
        connection._aisyahBound = true;
        connection.on('error', (err) => {
          console.error('[Voice Error]', err?.message || err);
        });
        connection.on(voiceApi.VoiceConnectionStatus.Disconnected, async () => {
          try {
            await Promise.race([
              voiceApi.entersState(connection, voiceApi.VoiceConnectionStatus.Signalling, 5_000),
              voiceApi.entersState(connection, voiceApi.VoiceConnectionStatus.Connecting, 5_000),
            ]);
          } catch {
            stopMusicPlayback(guild.id);
            if (connection.state?.status !== voiceApi.VoiceConnectionStatus.Destroyed) {
              connection.destroy();
            }
          }
        });
      }

      try {
        await voiceApi.entersState(connection, voiceApi.VoiceConnectionStatus.Ready, 15_000);
      } catch {
        if (connection.state?.status !== voiceApi.VoiceConnectionStatus.Destroyed) {
          connection.destroy();
        }
        return {
          ok: false,
          error: `Gagal terhubung ke voice channel #${targetChannel.name} (koneksi voice timeout).`,
        };
      }

      return {
        ok: true,
        action: 'join_voice_channel',
        channel: {
          id: targetChannel.id,
          name: targetChannel.name,
          type: formatChannelType(targetChannel.type),
        },
        already_connected: false,
      };
    }

    case 'leave_voice_channel': {
      const voiceApi = context.voiceApi || defaultVoiceApi;
      const existing = voiceApi.getVoiceConnection(guild.id);
      const botVoice = await botMember.voice.fetch(true).catch(() => botMember.voice);

      if (!existing && !botVoice?.channelId) {
        return {
          ok: false,
          error: 'Aku sedang tidak berada di voice channel mana pun di server ini.',
        };
      }

      const currentChannelId = botVoice?.channelId || existing?.joinConfig?.channelId || null;
      const currentChannel =
        botVoice?.channel ||
        (currentChannelId ? await guild.channels.fetch(currentChannelId).catch(() => null) : null);

      if (!adminAllowed) {
        const invokerMember = await guild.members.fetch(invokerId).catch(() => null);
        if (!invokerMember) {
          return { ok: false, error: 'Aku tidak bisa memverifikasi data dirimu di server ini.' };
        }
        const invokerPerms = currentChannel?.permissionsFor?.(invokerMember);
        if (invokerPerms && !invokerPerms.has(PermissionFlagsBits.ViewChannel)) {
          return {
            ok: false,
            error: 'Aku sedang berada di voice channel privat yang tidak bisa kamu akses.',
          };
        }
      }

      const leftChannel = currentChannel
        ? { id: currentChannel.id, name: currentChannel.name }
        : { id: currentChannelId, name: null };

      stopMusicPlayback(guild.id);

      if (existing && existing.state?.status !== voiceApi.VoiceConnectionStatus.Destroyed) {
        existing.destroy();
      } else if (botVoice?.channelId) {
        await botMember.voice.disconnect().catch(() => {});
      }

      return {
        ok: true,
        action: 'leave_voice_channel',
        left_channel: leftChannel,
      };
    }

    case 'play_music': {
      const invokerMember = await guild.members.fetch(invokerId).catch(() => null);
      if (!invokerMember) {
        return { ok: false, error: 'Gagal memverifikasi data member kamu di server ini.' };
      }

      const musicSettings = context.musicSettings || settings?.music || null;
      const result = await playMusicInGuild({
        guild,
        textChannel: channel,
        invokerMember,
        invokerName: invokerMember.displayName || invokerMember.user?.username || 'Member',
        isAdmin: adminAllowed,
        query: args.query,
        volume: args.volume,
        musicSettings,
        controlsPolicy: permissions?.controls || null,
        ...(context.musicDeps || {}),
      });

      if (
        result.ok &&
        result.show_controls &&
        musicSettings?.controlsEnabled !== false &&
        typeof context.onMusicControls === 'function'
      ) {
        context.onMusicControls();
      }

      return result;
    }

    case 'pause_music': {
      const permCheck = await checkVoiceControlPermission({
        guild,
        invokerId,
        isAdmin: adminAllowed,
        ...(context.musicDeps?.voiceDeps ? { voiceDeps: context.musicDeps.voiceDeps } : {}),
      });
      if (!permCheck.ok) return permCheck;
      return pauseMusicInGuild(guild.id);
    }

    case 'resume_music': {
      const permCheck = await checkVoiceControlPermission({
        guild,
        invokerId,
        isAdmin: adminAllowed,
        ...(context.musicDeps?.voiceDeps ? { voiceDeps: context.musicDeps.voiceDeps } : {}),
      });
      if (!permCheck.ok) return permCheck;
      return resumeMusicInGuild(guild.id);
    }

    case 'skip_music': {
      const permCheck = await checkVoiceControlPermission({
        guild,
        invokerId,
        isAdmin: adminAllowed,
        ...(context.musicDeps?.voiceDeps ? { voiceDeps: context.musicDeps.voiceDeps } : {}),
      });
      if (!permCheck.ok) return permCheck;

      const result = skipMusicInGuild(guild.id);
      const controlsEnabled = (context.musicSettings || settings?.music)?.controlsEnabled !== false;
      if (
        result.ok &&
        result.show_controls &&
        controlsEnabled &&
        typeof context.onMusicControls === 'function'
      ) {
        context.onMusicControls();
      }
      return result;
    }

    case 'stop_music': {
      const permCheck = await checkVoiceControlPermission({
        guild,
        invokerId,
        isAdmin: adminAllowed,
        ...(context.musicDeps?.voiceDeps ? { voiceDeps: context.musicDeps.voiceDeps } : {}),
      });
      if (!permCheck.ok) return permCheck;

      const stopRes = stopMusicPlayback(guild.id);
      let leftVoice = false;

      if (args.leave_voice) {
        const voiceApi = context.voiceApi || defaultVoiceApi;
        const existing = voiceApi.getVoiceConnection(guild.id);
        if (existing && existing.state?.status !== voiceApi.VoiceConnectionStatus.Destroyed) {
          existing.destroy();
          leftVoice = true;
        } else if (botMember.voice?.channelId) {
          await botMember.voice.disconnect().catch(() => {});
          leftVoice = true;
        }
      }

      if (!stopRes.had_active && !leftVoice) {
        return { ok: false, error: 'Tidak ada lagu yang sedang aku putar.' };
      }

      return {
        ok: true,
        action: 'stop_music',
        stopped: stopRes.had_active,
        left_voice: leftVoice,
      };
    }

    case 'get_music_queue': {
      if (!adminAllowed) {
        const botVoice = await botMember.voice.fetch(true).catch(() => botMember.voice);
        if (botVoice?.channel) {
          const invokerMember = await guild.members.fetch(invokerId).catch(() => null);
          const invokerPerms = invokerMember ? botVoice.channel.permissionsFor?.(invokerMember) : null;
          if (invokerPerms && !invokerPerms.has(PermissionFlagsBits.ViewChannel)) {
            return {
              ok: false,
              error: 'Aku sedang berada di voice channel privat yang tidak bisa kamu akses.',
            };
          }
        }
      }
      return getMusicQueueState(guild.id);
    }

    case 'set_music_volume': {
      const permCheck = await checkVoiceControlPermission({
        guild,
        invokerId,
        isAdmin: adminAllowed,
        ...(context.musicDeps?.voiceDeps ? { voiceDeps: context.musicDeps.voiceDeps } : {}),
      });
      if (!permCheck.ok) return permCheck;
      return setMusicVolumeInGuild(guild.id, args.volume);
    }

    case 'set_music_loop': {
      const permCheck = await checkVoiceControlPermission({
        guild,
        invokerId,
        isAdmin: adminAllowed,
        ...(context.musicDeps?.voiceDeps ? { voiceDeps: context.musicDeps.voiceDeps } : {}),
      });
      if (!permCheck.ok) return permCheck;
      return setMusicLoopInGuild(guild.id, args.mode);
    }

    case 'send_file': {
      const content = typeof args.content === 'string' ? args.content : '';
      if (!content.trim()) {
        return { ok: false, error: 'Isi file (content) tidak boleh kosong.' };
      }

      const safeFilename = sanitizeOutputFilename(args.filename);
      const isDocx =
        args.format === 'docx' ||
        (args.format !== 'text' && safeFilename.toLowerCase().endsWith('.docx'));

      const buffer = isDocx
        ? await buildDocxBufferFromText(content)
        : Buffer.from(content, 'utf8');

      if (buffer.length > MAX_OUTPUT_FILE_BYTES) {
        return {
          ok: false,
          error: `Ukuran file hasil terlalu besar (${buffer.length} byte, maksimal ${MAX_OUTPUT_FILE_BYTES} byte).`,
        };
      }

      if (Array.isArray(context.outputAttachments)) {
        context.outputAttachments.push({
          buffer,
          name: safeFilename,
          kind: isDocx ? 'docx' : 'text',
        });
      }

      return {
        ok: true,
        action: 'send_file',
        filename: safeFilename,
        format: isDocx ? 'docx' : 'text',
        size_bytes: buffer.length,
      };
    }

    case 'generate_image': {
      const prompt = String(args.prompt || '').trim();
      if (!prompt) {
        return { ok: false, error: 'Deskripsi gambar (prompt) belum diisi.' };
      }

      const bypassCooldown =
        Boolean(context.bypassImageCooldown) ||
        (permissions
          ? evaluateControlAccess({
              controlName: 'bypass_image_cooldown',
              authority,
              userId: invokerId,
              permissions,
            }).allowed
          : false);

      const imageConfig = context.imageConfig || {};
      const cooldownMs =
        imageConfig.cooldownMs ??
        (settings?.media?.imageCooldownSeconds !== undefined
          ? settings.media.imageCooldownSeconds * 1000
          : getImageCooldownMs());

      const slot = acquireImageSlot(invokerId, Date.now(), { bypass: bypassCooldown });
      if (!slot.ok) {
        if (typeof context.onHardcodedReply === 'function') {
          context.onHardcodedReply(slot.message, slot);
        }
        return {
          ok: false,
          cooldown_active: true,
          remaining_seconds: slot.remainingSeconds ?? null,
          error: slot.message,
        };
      }

      const generateFn = context.imageDeps?.generateImage || generateImageWithProvider;

      try {
        const result = await generateFn({
          prompt,
          size: args.size || '1024x1024',
          model: imageConfig.model,
          baseURL: imageConfig.baseURL,
          apiKey: imageConfig.apiKey,
          timeoutMs: imageConfig.timeoutMs,
        });

        const filename = `aisyah-image.${result.ext || 'png'}`;
        if (Array.isArray(context.outputAttachments)) {
          context.outputAttachments.push({
            buffer: result.buffer,
            name: filename,
            kind: 'image',
          });
        }

        const cooldownInfo = completeImageSlot(invokerId, true, cooldownMs, Date.now(), {
          bypass: bypassCooldown,
        });
        return {
          ok: true,
          action: 'generate_image',
          filename,
          size_bytes: result.buffer.length,
          revised_prompt: result.revisedPrompt || null,
          cooldown_seconds: cooldownInfo.cooldownSeconds,
          next_available_unix: cooldownInfo.readyAtUnix,
        };
      } catch (err) {
        completeImageSlot(invokerId, false, cooldownMs, Date.now(), { bypass: bypassCooldown });
        return {
          ok: false,
          error: err?.message || 'Gagal membuat gambar.',
        };
      }
    }

    case 'edit_image': {
      const prompt = String(args.prompt || '').trim();
      if (!prompt) {
        return { ok: false, error: 'Instruksi edit gambar (prompt) belum diisi.' };
      }

      const images = Array.isArray(context.inputImages) ? context.inputImages : [];
      const index = Number.isInteger(args.attachment_index) ? args.attachment_index : 0;
      const targetImage = images[index];

      if (!targetImage) {
        return {
          ok: false,
          error:
            'Tidak ada gambar yang dilampirkan pada pesan atau pesan yang di-reply untuk diedit.',
        };
      }

      const bypassCooldown =
        Boolean(context.bypassImageCooldown) ||
        (permissions
          ? evaluateControlAccess({
              controlName: 'bypass_image_cooldown',
              authority,
              userId: invokerId,
              permissions,
            }).allowed
          : false);

      const imageConfig = context.imageConfig || {};
      const cooldownMs =
        imageConfig.cooldownMs ??
        (settings?.media?.imageCooldownSeconds !== undefined
          ? settings.media.imageCooldownSeconds * 1000
          : getImageCooldownMs());

      const slot = acquireImageSlot(invokerId, Date.now(), { bypass: bypassCooldown });
      if (!slot.ok) {
        if (typeof context.onHardcodedReply === 'function') {
          context.onHardcodedReply(slot.message, slot);
        }
        return {
          ok: false,
          cooldown_active: true,
          remaining_seconds: slot.remainingSeconds ?? null,
          error: slot.message,
        };
      }

      const editFn = context.imageDeps?.editImage || editImageWithProvider;

      try {
        const result = await editFn({
          imageBuffer: targetImage.buffer,
          mimeType: targetImage.mimeType || 'image/png',
          filename: targetImage.name || 'image.png',
          prompt,
          model: imageConfig.model,
          baseURL: imageConfig.baseURL,
          apiKey: imageConfig.apiKey,
          timeoutMs: imageConfig.timeoutMs,
        });

        const filename = `aisyah-edited.${result.ext || 'png'}`;
        if (Array.isArray(context.outputAttachments)) {
          context.outputAttachments.push({
            buffer: result.buffer,
            name: filename,
            kind: 'image',
          });
        }

        const cooldownInfo = completeImageSlot(invokerId, true, cooldownMs, Date.now(), {
          bypass: bypassCooldown,
        });
        return {
          ok: true,
          action: 'edit_image',
          filename,
          source_image: targetImage.name,
          size_bytes: result.buffer.length,
          cooldown_seconds: cooldownInfo.cooldownSeconds,
          next_available_unix: cooldownInfo.readyAtUnix,
        };
      } catch (err) {
        completeImageSlot(invokerId, false, cooldownMs, Date.now(), { bypass: bypassCooldown });
        return {
          ok: false,
          error: err?.message || 'Gagal mengedit gambar.',
        };
      }
    }

    case 'move_member_voice': {
      if (!botMember.permissions.has(PermissionFlagsBits.MoveMembers)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Move Members di server ini.' };
      }

      const resolvedMember = await resolveGuildMember(guild, args.target);
      if (resolvedMember.error) return { ok: false, ...resolvedMember };
      const { member } = resolvedMember;

      const superAdminGuard = validateSuperAdminProtection({
        targetId: member.id,
        invokerIsSuperAdmin: isSuperAdmin,
        botAdminUserIds,
      });
      if (superAdminGuard) return { ok: false, error: superAdminGuard };

      const voiceState = await member.voice.fetch(true).catch(() => member.voice);
      if (!voiceState?.channelId) {
        return {
          ok: false,
          error: `${member.displayName} sedang tidak berada di voice channel mana pun.`,
        };
      }

      const fromChannel = voiceState.channel
        ? { id: voiceState.channel.id, name: voiceState.channel.name }
        : { id: voiceState.channelId, name: null };

      const rawChannel =
        args.channel === null || args.channel === undefined ? '' : String(args.channel).trim();
      const shouldDisconnect =
        args.channel === null || rawChannel.toLowerCase() === 'disconnect' || rawChannel === '';

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);

      if (shouldDisconnect) {
        await member.voice.setChannel(null, reason);
        return {
          ok: true,
          action: 'move_member_voice',
          target_user_id: member.id,
          target_name: member.displayName,
          from_channel: fromChannel,
          to_channel: null,
          disconnected: true,
          reason,
        };
      }

      const resolvedChannel = await resolveGuildChannel(guild, rawChannel, [
        ChannelType.GuildVoice,
        ChannelType.GuildStageVoice,
      ]);
      if (resolvedChannel.error) return { ok: false, ...resolvedChannel };

      const targetChannel = resolvedChannel.channel;
      await member.voice.setChannel(targetChannel, reason);

      return {
        ok: true,
        action: 'move_member_voice',
        target_user_id: member.id,
        target_name: member.displayName,
        from_channel: fromChannel,
        to_channel: { id: targetChannel.id, name: targetChannel.name },
        disconnected: false,
        reason,
      };
    }

    case 'voice_moderate_member': {
      const hasMute = typeof args.server_mute === 'boolean';
      const hasDeaf = typeof args.server_deafen === 'boolean';

      if (!hasMute && !hasDeaf) {
        return {
          ok: false,
          error: 'Isi minimal salah satu antara server_mute atau server_deafen (true/false).',
        };
      }
      if (hasMute && !botMember.permissions.has(PermissionFlagsBits.MuteMembers)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Mute Members di server ini.' };
      }
      if (hasDeaf && !botMember.permissions.has(PermissionFlagsBits.DeafenMembers)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Deafen Members di server ini.' };
      }

      const resolvedMember = await resolveGuildMember(guild, args.target);
      if (resolvedMember.error) return { ok: false, ...resolvedMember };
      const { member } = resolvedMember;

      const superAdminGuard = validateSuperAdminProtection({
        targetId: member.id,
        invokerIsSuperAdmin: isSuperAdmin,
        botAdminUserIds,
      });
      if (superAdminGuard) return { ok: false, error: superAdminGuard };

      const voiceState = await member.voice.fetch(true).catch(() => member.voice);
      if (!voiceState?.channelId) {
        return {
          ok: false,
          error: `${member.displayName} sedang tidak berada di voice channel mana pun.`,
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      if (hasMute) {
        await member.voice.setMute(args.server_mute, reason);
      }
      if (hasDeaf) {
        await member.voice.setDeaf(args.server_deafen, reason);
      }

      return {
        ok: true,
        action: 'voice_moderate_member',
        target_user_id: member.id,
        target_name: member.displayName,
        ...(hasMute ? { server_mute: args.server_mute } : {}),
        ...(hasDeaf ? { server_deafen: args.server_deafen } : {}),
        reason,
      };
    }

    case 'create_channel': {
      if (!botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Manage Channels di server ini.' };
      }

      const name = String(args.name || '').trim();
      if (!name || name.length > 100) {
        return { ok: false, error: 'Nama channel harus diisi (1 sampai 100 karakter).' };
      }

      const channelType = parseChannelTypeInput(args.type || 'text');
      if (channelType === null) {
        return {
          ok: false,
          error: 'Tipe channel tidak valid. Pilih: text, voice, category, announcement, stage, atau forum.',
        };
      }

      let parentId;
      if (args.category && channelType !== ChannelType.GuildCategory) {
        const resolvedCat = await resolveGuildChannel(guild, args.category, [
          ChannelType.GuildCategory,
        ]);
        if (resolvedCat.error) return { ok: false, ...resolvedCat };
        parentId = resolvedCat.channel.id;
      }

      let rateLimitPerUser;
      if (args.slowmode_seconds !== undefined) {
        const secs = Number(args.slowmode_seconds);
        if (!Number.isInteger(secs) || secs < 0 || secs > 21600) {
          return { ok: false, error: 'slowmode_seconds harus bilangan bulat antara 0 sampai 21600.' };
        }
        rateLimitPerUser = secs;
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      const created = await guild.channels.create({
        name,
        type: channelType,
        ...(parentId ? { parent: parentId } : {}),
        ...(args.topic !== undefined ? { topic: String(args.topic).slice(0, 1024) } : {}),
        ...(rateLimitPerUser !== undefined ? { rateLimitPerUser } : {}),
        reason,
      });

      return {
        ok: true,
        action: 'create_channel',
        channel: {
          id: created.id,
          name: created.name,
          type: formatChannelType(created.type),
          parent_id: created.parentId || null,
          parent_name: created.parent?.name || null,
        },
        reason,
      };
    }

    case 'edit_channel': {
      if (!botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Manage Channels di server ini.' };
      }

      const resolved = await resolveGuildChannel(guild, args.target);
      if (resolved.error) return { ok: false, ...resolved };
      const targetChannel = resolved.channel;

      const editOptions = {};
      if (args.name !== undefined) {
        const newName = String(args.name || '').trim();
        if (!newName || newName.length > 100) {
          return { ok: false, error: 'Nama baru channel harus 1 sampai 100 karakter.' };
        }
        editOptions.name = newName;
      }

      if (args.topic !== undefined) {
        if (
          targetChannel.type !== ChannelType.GuildText &&
          targetChannel.type !== ChannelType.GuildAnnouncement &&
          targetChannel.type !== ChannelType.GuildForum
        ) {
          return { ok: false, error: 'Channel tipe ini tidak mendukung pengaturan topic.' };
        }
        editOptions.topic = args.topic === null ? null : String(args.topic).slice(0, 1024);
      }

      if (args.slowmode_seconds !== undefined) {
        if (targetChannel.type === ChannelType.GuildCategory) {
          return { ok: false, error: 'Kategori tidak mendukung pengaturan slowmode.' };
        }
        const secs = Number(args.slowmode_seconds);
        if (!Number.isInteger(secs) || secs < 0 || secs > 21600) {
          return { ok: false, error: 'slowmode_seconds harus bilangan bulat antara 0 sampai 21600.' };
        }
        editOptions.rateLimitPerUser = secs;
      }

      if (args.category !== undefined) {
        if (targetChannel.type === ChannelType.GuildCategory) {
          return { ok: false, error: 'Kategori tidak bisa dimasukkan ke dalam kategori lain.' };
        }
        if (
          args.category === null ||
          String(args.category).trim() === '' ||
          String(args.category).trim().toLowerCase() === 'none'
        ) {
          editOptions.parent = null;
        } else {
          const resolvedCat = await resolveGuildChannel(guild, args.category, [
            ChannelType.GuildCategory,
          ]);
          if (resolvedCat.error) return { ok: false, ...resolvedCat };
          editOptions.parent = resolvedCat.channel.id;
        }
      }

      if (Object.keys(editOptions).length === 0) {
        return {
          ok: false,
          error: 'Tidak ada perubahan yang diminta (isi minimal salah satu: name, topic, category, slowmode_seconds).',
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      editOptions.reason = reason;

      const updated = await guild.channels.edit(targetChannel.id, editOptions);

      return {
        ok: true,
        action: 'edit_channel',
        channel: {
          id: updated.id,
          name: updated.name,
          type: formatChannelType(updated.type),
          parent_id: updated.parentId || null,
          parent_name: updated.parent?.name || null,
          topic: updated.topic ?? null,
          rate_limit_per_user: updated.rateLimitPerUser ?? null,
        },
        reason,
      };
    }

    case 'delete_channel': {
      if (!botMember.permissions.has(PermissionFlagsBits.ManageChannels)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Manage Channels di server ini.' };
      }

      const resolved = await resolveGuildChannel(guild, args.target);
      if (resolved.error) return { ok: false, ...resolved };
      const targetChannel = resolved.channel;

      const allChannels = await guild.channels.fetch();
      const nonCategoryCount = [...allChannels.values()].filter(
        (ch) => ch && ch.type !== ChannelType.GuildCategory
      ).length;
      if (targetChannel.type !== ChannelType.GuildCategory && nonCategoryCount <= 1) {
        return {
          ok: false,
          error: 'Dibatalkan: tidak boleh menghapus satu-satunya channel yang tersisa di server.',
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      const deletedInfo = {
        id: targetChannel.id,
        name: targetChannel.name,
        type: formatChannelType(targetChannel.type),
        was_current_channel: targetChannel.id === channel?.id,
      };

      if (
        confirmed !== true &&
        shouldRequireConfirmation('delete_channel', permissions, authority)
      ) {
        return queueConfirmation({
          toolName: 'delete_channel',
          confirmedArgs: { target: targetChannel.id, reason },
          summary: `Hapus ${deletedInfo.type} channel **#${targetChannel.name}**`,
          context: { ...context, guild, channel, invokerId, triggerMessageId },
        });
      }

      await guild.channels.delete(targetChannel.id, reason);

      return {
        ok: true,
        action: 'delete_channel',
        deleted_channel: deletedInfo,
        reason,
      };
    }

    case 'set_nickname': {
      const resolvedMember = await resolveGuildMember(guild, args.target);
      if (resolvedMember.error) return { ok: false, ...resolvedMember };
      const { member } = resolvedMember;

      const superAdminGuard = validateSuperAdminProtection({
        targetId: member.id,
        invokerIsSuperAdmin: isSuperAdmin,
        botAdminUserIds,
      });
      if (superAdminGuard) return { ok: false, error: superAdminGuard };

      const isSelf = member.id === botUserId;
      if (isSelf) {
        if (
          !botMember.permissions.has(PermissionFlagsBits.ChangeNickname) &&
          !botMember.permissions.has(PermissionFlagsBits.ManageNicknames)
        ) {
          return {
            ok: false,
            error: 'Aisyah belum memiliki izin Change Nickname atau Manage Nicknames di server ini.',
          };
        }
      } else {
        if (!botMember.permissions.has(PermissionFlagsBits.ManageNicknames)) {
          return { ok: false, error: 'Aisyah belum memiliki izin Manage Nicknames di server ini.' };
        }
        if (member.id === guild.ownerId) {
          return {
            ok: false,
            error: 'Tidak dapat mengubah nickname Owner server karena batasan dari Discord.',
          };
        }
        if (!member.manageable) {
          return {
            ok: false,
            error: `Tidak dapat mengubah nickname ${member.displayName} karena posisi role Aisyah masih lebih rendah atau sejajar dengannya.`,
          };
        }
      }

      const rawNick =
        args.nickname === undefined || args.nickname === null ? '' : String(args.nickname).trim();
      if (rawNick.length > 32) {
        return { ok: false, error: 'Nickname Discord maksimal 32 karakter.' };
      }

      const newNickname = rawNick === '' ? null : rawNick;
      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      const previousNickname = member.nickname;

      await member.setNickname(newNickname, reason);

      return {
        ok: true,
        action: 'set_nickname',
        target_user_id: member.id,
        username: member.user.username,
        previous_nickname: previousNickname,
        new_nickname: newNickname,
        reason,
      };
    }

    case 'kick_member': {
      if (!botMember.permissions.has(PermissionFlagsBits.KickMembers)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Kick Members di server ini.' };
      }

      const resolved = await resolveGuildMember(guild, args.target);
      if (resolved.error) return { ok: false, ...resolved };
      const { member } = resolved;

      const guardError = validateModerationTarget({
        targetId: member.id,
        invokerId,
        invokerIsSuperAdmin: isSuperAdmin,
        botUserId,
        guildOwnerId: guild.ownerId,
        botAdminUserIds,
      });
      if (guardError) return { ok: false, error: guardError };

      if (!member.kickable) {
        return {
          ok: false,
          error: `Tidak dapat mengeluarkan ${member.displayName} karena posisi role Aisyah di server ini masih lebih rendah atau sejajar dengannya.`,
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);

      if (
        confirmed !== true &&
        shouldRequireConfirmation('kick_member', permissions, authority)
      ) {
        return queueConfirmation({
          toolName: 'kick_member',
          confirmedArgs: { target: member.id, reason },
          summary: `Kick **${member.displayName}** (<@${member.id}>) dari server`,
          context: { ...context, guild, channel, invokerId, triggerMessageId },
        });
      }

      await member.kick(reason);

      return {
        ok: true,
        action: 'kick_member',
        target_user_id: member.id,
        target_name: member.displayName,
        reason,
      };
    }

    case 'timeout_member': {
      if (!botMember.permissions.has(PermissionFlagsBits.ModerateMembers)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Moderate Members (Timeout) di server ini.' };
      }

      const minutes = Number(args.duration_minutes);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 40320) {
        return {
          ok: false,
          error: 'Durasi timeout harus berupa bilangan bulat antara 0 sampai 40320 menit (28 hari).',
        };
      }

      const resolved = await resolveGuildMember(guild, args.target);
      if (resolved.error) return { ok: false, ...resolved };
      const { member } = resolved;

      const guardError = validateModerationTarget({
        targetId: member.id,
        invokerId,
        invokerIsSuperAdmin: isSuperAdmin,
        botUserId,
        guildOwnerId: guild.ownerId,
        botAdminUserIds,
      });
      if (guardError) return { ok: false, error: guardError };

      if (!member.moderatable) {
        return {
          ok: false,
          error: `Tidak dapat memberikan timeout kepada ${member.displayName} karena posisi role Aisyah masih lebih rendah atau sejajar dengannya.`,
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      const durationMs = minutes === 0 ? null : minutes * 60 * 1000;
      await member.timeout(durationMs, reason);

      return {
        ok: true,
        action: 'timeout_member',
        target_user_id: member.id,
        target_name: member.displayName,
        duration_minutes: minutes,
        reason,
      };
    }

    case 'ban_member': {
      if (!botMember.permissions.has(PermissionFlagsBits.BanMembers)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Ban Members di server ini.' };
      }

      const deleteDays =
        args.delete_message_days === undefined ? 0 : Number(args.delete_message_days);
      if (!Number.isInteger(deleteDays) || deleteDays < 0 || deleteDays > 7) {
        return {
          ok: false,
          error: 'Jumlah hari riwayat pesan harus bilangan bulat antara 0 sampai 7 hari.',
        };
      }

      const resolved = await resolveGuildMember(guild, args.target);
      if (resolved.error) return { ok: false, ...resolved };
      const { member } = resolved;

      const guardError = validateModerationTarget({
        targetId: member.id,
        invokerId,
        invokerIsSuperAdmin: isSuperAdmin,
        botUserId,
        guildOwnerId: guild.ownerId,
        botAdminUserIds,
      });
      if (guardError) return { ok: false, error: guardError };

      if (!member.bannable) {
        return {
          ok: false,
          error: `Tidak dapat memblokir ${member.displayName} karena posisi role Aisyah masih lebih rendah atau sejajar dengannya.`,
        };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);

      if (
        confirmed !== true &&
        shouldRequireConfirmation('ban_member', permissions, authority)
      ) {
        const deleteNote = deleteDays > 0 ? `, sekaligus hapus riwayat chat ${deleteDays} hari` : '';
        return queueConfirmation({
          toolName: 'ban_member',
          confirmedArgs: { target: member.id, delete_message_days: deleteDays, reason },
          summary: `Ban permanen **${member.displayName}** (<@${member.id}>)${deleteNote}`,
          context: { ...context, guild, channel, invokerId, triggerMessageId },
        });
      }

      await member.ban({
        deleteMessageSeconds: deleteDays * 24 * 60 * 60,
        reason,
      });

      return {
        ok: true,
        action: 'ban_member',
        target_user_id: member.id,
        target_name: member.displayName,
        delete_message_days: deleteDays,
        reason,
      };
    }

    case 'unban_member': {
      if (!botMember.permissions.has(PermissionFlagsBits.BanMembers)) {
        return { ok: false, error: 'Aisyah belum memiliki izin Ban Members di server ini.' };
      }

      const raw = String(args.target || '').trim();
      if (!raw) {
        return { ok: false, error: 'Target user untuk unban belum disebutkan.' };
      }

      const reason = String(args.reason || `Diminta oleh ${authority.roleLabel} (${invokerId}) lewat Aisyah`).slice(0, 450);
      const snowflakeId = parseSnowflakeId(raw);

      if (snowflakeId) {
        try {
          const user = await guild.bans.remove(snowflakeId, reason);
          return {
            ok: true,
            action: 'unban_member',
            target_user_id: snowflakeId,
            target_username: user?.username || snowflakeId,
            reason,
          };
        } catch {
          return {
            ok: false,
            error: `User ID ${snowflakeId} tidak ditemukan dalam daftar ban server ini.`,
          };
        }
      }

      const query = raw.replace(/^@/, '').trim().toLowerCase();
      const bans = await guild.bans.fetch({ limit: 100 });
      const matched = bans.filter((ban) => {
        const username = ban.user.username?.toLowerCase();
        const globalName = ban.user.globalName?.toLowerCase();
        return username === query || globalName === query;
      });

      if (matched.size === 0) {
        return {
          ok: false,
          error: `User "${raw}" tidak ditemukan di daftar ban (coba gunakan user_id pastinya).`,
        };
      }

      if (matched.size > 1) {
        return {
          ok: false,
          error: `Ada lebih dari 1 akun yang cocok di daftar ban. Gunakan user_id pastinya.`,
          candidates: [...matched.values()].map((b) => ({
            user_id: b.user.id,
            username: b.user.username,
          })),
        };
      }

      const targetBan = matched.first();
      await guild.bans.remove(targetBan.user.id, reason);

      return {
        ok: true,
        action: 'unban_member',
        target_user_id: targetBan.user.id,
        target_username: targetBan.user.username,
        reason,
      };
    }

    case 'purge_messages': {
      if (!channel || typeof channel.bulkDelete !== 'function') {
        return { ok: false, error: 'Channel ini tidak mendukung penghapusan pesan massal.' };
      }

      const permsInChannel = channel.permissionsFor(botMember);
      if (!permsInChannel?.has(PermissionFlagsBits.ManageMessages)) {
        return {
          ok: false,
          error: 'Aisyah belum memiliki izin Manage Messages di channel ini.',
        };
      }

      const count = Number(args.count);
      if (!Number.isInteger(count) || count < 1 || count > 100) {
        return { ok: false, error: 'count harus berupa bilangan bulat antara 1 sampai 100.' };
      }

      let targetUserId = null;
      let targetLabel = null;
      if (args.target) {
        const directId = parseSnowflakeId(args.target);
        if (directId) {
          targetUserId = directId;
          targetLabel = `<@${directId}>`;
        } else {
          const resolved = await resolveGuildMember(guild, args.target);
          if (resolved.error) return { ok: false, ...resolved };
          targetUserId = resolved.member.id;
          targetLabel = `${resolved.member.displayName} (<@${resolved.member.id}>)`;
        }
      }

      if (targetUserId) {
        const superAdminGuard = validateSuperAdminProtection({
          targetId: targetUserId,
          invokerIsSuperAdmin: isSuperAdmin,
          botAdminUserIds,
        });
        if (superAdminGuard) return { ok: false, error: superAdminGuard };
      }

      const excludedIds = new Set([triggerMessageId, confirmationMessageId].filter(Boolean));
      const fetchLimit = targetUserId ? 100 : Math.min(count + excludedIds.size + 5, 100);
      const fetched = await channel.messages.fetch({ limit: fetchLimit });

      let skippedProtectedSuperAdmin = 0;
      const candidates = [...fetched.values()]
        .filter((msg) => !excludedIds.has(msg.id))
        .filter((msg) => (!targetUserId ? true : msg.author?.id === targetUserId))
        .filter((msg) => {
          if (!isSuperAdmin && isBotAdmin(msg.author?.id, botAdminUserIds)) {
            skippedProtectedSuperAdmin += 1;
            return false;
          }
          return true;
        })
        .slice(0, count);

      if (candidates.length === 0) {
        return {
          ok: false,
          error:
            skippedProtectedSuperAdmin > 0
              ? 'Tidak ada pesan yang boleh dihapus karena pesan milik Super Admin tetap aku lindungi.'
              : 'Tidak ada pesan yang cocok untuk dihapus.',
        };
      }

      if (
        confirmed !== true &&
        shouldRequireConfirmation('purge_messages', permissions, authority)
      ) {
        const filterNote = targetLabel ? ` milik ${targetLabel}` : '';
        return queueConfirmation({
          toolName: 'purge_messages',
          confirmedArgs: {
            count,
            ...(targetUserId ? { target: targetUserId } : {}),
          },
          summary: `Hapus **${candidates.length} pesan terakhir**${filterNote} di <#${channel.id}>`,
          context: { ...context, guild, channel, invokerId, triggerMessageId },
        });
      }

      const deleted = await channel.bulkDelete(candidates, true);
      const skippedOld = candidates.length - deleted.size;

      return {
        ok: true,
        action: 'purge_messages',
        deleted_count: deleted.size,
        skipped_older_than_14_days: skippedOld,
        skipped_protected_super_admin: skippedProtectedSuperAdmin,
        filtered_user_id: targetUserId,
      };
    }

    case 'save_member_profile': {
      const store = context.memoryStore;
      if (!store) {
        return { ok: false, error: 'Penyimpanan memori khusus belum dikonfigurasi.' };
      }

      let targetUserId = null;
      let targetMember = null;
      const directId = parseSnowflakeId(args.target_user);
      if (directId) {
        targetUserId = directId;
        targetMember = await guild.members.fetch(directId).catch(() => null);
      } else {
        const resolved = await resolveGuildMember(guild, args.target_user);
        if (resolved.error) return { ok: false, ...resolved };
        targetMember = resolved.member;
        targetUserId = resolved.member.id;
      }

      const actualTargetRole = isBotAdmin(targetUserId, botAdminUserIds)
        ? 'super_admin'
        : targetMember
          ? resolveMemberRoleFromDiscord({
              userId: targetUserId,
              member: targetMember,
              guild,
              botAdminUserIds,
            })
          : null;

      const saved = await store.saveMemberProfile({
        userId: targetUserId,
        role: args.role ?? null,
        callingUser: args.calling_user,
        gender: args.gender,
        characterUserId: args.character_user_id,
        actualTargetRole,
        invokerId,
        invokerRole: authority.roleLabel,
      });

      if (!saved.ok) return saved;

      return {
        ok: true,
        action: 'save_member_profile',
        status: saved.action,
        profile: saved.profile,
        discord_display_name: targetMember?.displayName || null,
      };
    }

    case 'delete_member_profile': {
      const store = context.memoryStore;
      if (!store) {
        return { ok: false, error: 'Penyimpanan memori khusus belum dikonfigurasi.' };
      }

      let targetUserId = null;
      let targetMember = null;
      const directId = parseSnowflakeId(args.target_user);
      if (directId) {
        targetUserId = directId;
        targetMember = await guild.members.fetch(directId).catch(() => null);
      } else {
        const resolved = await resolveGuildMember(guild, args.target_user);
        if (resolved.error) return { ok: false, ...resolved };
        targetMember = resolved.member;
        targetUserId = resolved.member.id;
      }

      const actualTargetRole = isBotAdmin(targetUserId, botAdminUserIds)
        ? 'super_admin'
        : targetMember
          ? resolveMemberRoleFromDiscord({
              userId: targetUserId,
              member: targetMember,
              guild,
              botAdminUserIds,
            })
          : null;

      const deleted = await store.deleteMemberProfile({
        userId: targetUserId,
        actualTargetRole,
        invokerRole: authority.roleLabel,
      });

      if (!deleted.ok) return deleted;

      return {
        ok: true,
        action: 'delete_member_profile',
        deleted_profile: deleted.deleted_profile,
      };
    }

    case 'save_memory': {
      const store = context.memoryStore;
      if (!store) {
        return { ok: false, error: 'Penyimpanan memori khusus belum dikonfigurasi.' };
      }

      const scope = args.scope === 'global' ? 'global' : 'server';
      if (scope === 'global' && !isSuperAdmin) {
        return {
          ok: false,
          error:
            'Akses ditolak. Hanya Super Admin yang boleh menyimpan ingatan global lintas server.',
        };
      }

      let linkedUserId = null;
      let linkedUserDisplay = null;
      let linkedMember = null;
      if (args.target_user) {
        const directId = parseSnowflakeId(args.target_user);
        if (directId) {
          linkedUserId = directId;
          linkedMember = await guild.members.fetch(directId).catch(() => null);
          linkedUserDisplay = linkedMember?.displayName || null;
        } else {
          const resolved = await resolveGuildMember(guild, args.target_user);
          if (resolved.error) return { ok: false, ...resolved };
          linkedMember = resolved.member;
          linkedUserId = resolved.member.id;
          linkedUserDisplay = resolved.member.displayName;
        }
      } else {
        const inlineMatch = String(args.content || '').match(/<@!?(\d{17,20})>/);
        if (inlineMatch) {
          linkedUserId = inlineMatch[1];
          linkedMember = await guild.members.fetch(linkedUserId).catch(() => null);
        }
      }

      const actualTargetRole = linkedUserId
        ? isBotAdmin(linkedUserId, botAdminUserIds)
          ? 'super_admin'
          : linkedMember
            ? resolveMemberRoleFromDiscord({
                userId: linkedUserId,
                member: linkedMember,
                guild,
                botAdminUserIds,
              })
            : null
        : null;

      const invokerName =
        resolvedInvokerMember?.displayName ||
        resolvedInvokerMember?.user?.username ||
        String(invokerId);

      const saved = await store.saveMemory({
        id: args.memory_id || null,
        guildId: scope === 'global' ? 'global' : guild.id,
        category: args.category || (linkedUserId ? 'member' : 'general'),
        userId: linkedUserId,
        content: args.content,
        invokerId,
        invokerName,
        invokerRole: authority.roleLabel,
        isSuperAdmin,
        actualTargetRole,
      });

      if (!saved.ok) return saved;

      return {
        ok: true,
        action: 'save_memory',
        status: saved.action,
        memory: saved.entry,
        linked_user_display: linkedUserDisplay,
      };
    }

    case 'list_memories': {
      const store = context.memoryStore;
      if (!store) {
        return { ok: false, error: 'Penyimpanan memori khusus belum dikonfigurasi.' };
      }

      let filterUserId = null;
      if (args.target_user) {
        const directId = parseSnowflakeId(args.target_user);
        if (directId) {
          filterUserId = directId;
        } else {
          const resolved = await resolveGuildMember(guild, args.target_user);
          if (resolved.error) return { ok: false, ...resolved };
          filterUserId = resolved.member.id;
        }
      }

      const [memberProfiles, list] = await Promise.all([
        store.listMemberProfiles({ userId: filterUserId }),
        store.listMemories({
          guildId: guild.id,
          userId: filterUserId,
          category: args.category || null,
        }),
      ]);

      return {
        ok: true,
        total_profiles: memberProfiles.length,
        member_profiles: memberProfiles,
        total: list.length,
        memories: list.map((item) => ({
          id: item.id,
          scope: item.guildId === 'global' ? 'global' : 'server',
          category: item.category,
          user_id: item.userId,
          lock: item.lock,
          content: item.content,
          created_by: item.createdBy,
        })),
      };
    }

    case 'delete_memory': {
      const store = context.memoryStore;
      if (!store) {
        return { ok: false, error: 'Penyimpanan memori khusus belum dikonfigurasi.' };
      }

      let query = args.query ? String(args.query).trim() : null;
      if (query) {
        const parsedId = parseSnowflakeId(query);
        if (parsedId) query = parsedId;
      }

      const res = await store.deleteMemory({
        id: args.memory_id || null,
        query,
        guildId: guild.id,
        invokerRole: authority.roleLabel,
        isSuperAdmin,
      });
      if (!res.ok) return res;

      return {
        ok: true,
        action: 'delete_memory',
        deleted_memory: res.deleted,
      };
    }

    case 'clear_memories': {
      const store = context.memoryStore;
      if (!store) {
        return { ok: false, error: 'Penyimpanan memori khusus belum dikonfigurasi.' };
      }

      const current = await store.listMemories({ guildId: guild.id });
      const serverEntries = current.filter((e) => e.guildId === guild.id);
      const deletable = serverEntries.filter(
        (e) => isSuperAdmin || e.lock !== 'super_admin'
      );

      if (deletable.length === 0) {
        return {
          ok: false,
          error:
            serverEntries.length > 0
              ? 'Tidak ada catatan yang boleh aku hapus karena seluruh catatan dikunci oleh Super Admin.'
              : 'Ingatanku di server ini masih kosong.',
        };
      }

      if (
        confirmed !== true &&
        shouldRequireConfirmation('clear_memories', permissions, authority)
      ) {
        return queueConfirmation({
          toolName: 'clear_memories',
          confirmedArgs: {},
          summary: `Hapus **${deletable.length} catatan memori** di server ini`,
          context: { ...context, guild, channel, invokerId, triggerMessageId },
        });
      }

      const res = await store.clearMemories({
        guildId: guild.id,
        scope: 'server',
        invokerRole: authority.roleLabel,
        isSuperAdmin,
      });
      if (!res.ok) return res;

      return {
        ok: true,
        action: 'clear_memories',
        deleted_count: res.deleted_count,
        skipped_super_admin_locked: res.skipped_super_admin_locked,
      };
    }

    default:
      return { ok: false, error: `Tool "${toolName}" tidak dikenal.` };
  }
}
