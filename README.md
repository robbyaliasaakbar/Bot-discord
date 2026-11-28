# Aisyah — Discord AI Chatbot, Assistant & Web Control Panel

Bot Discord berbasis **Node.js (ESM)** yang dipicu lewat `@mention` dan terhubung ke **provider AI OpenAI-compatible**. Aisyah dirancang untuk menjadi teman ngobrol komunitas yang santai sekaligus asisten server dengan dukungan **37 tool calling** dinamis (`data/permissions.json` + 5 Hard Guardrails), pemutar musik voice channel, memori jangka panjang terpisah (`memory.md` <-> `data/memory.json`) dengan profil karakter member terikat `user_id`, pembaca/editor dokumen multimodal, pembuat/pengedit gambar, serta **Web Control Panel** berbasis `node:http` (`panel/`) yang berkomunikasi langsung dengan bot lewat Unix Domain Socket IPC.

---

## Arsitektur Sistem

```text
Discord Gateway (discord.js v14) <══[UDS IPC: data/runtime/bot-ipc.sock]══> Web Control Panel (panel/server.js)
 ├── MessageCreate (@mention / reply / lampiran gambar & file)              ├── Auth scrypt + TOTP + CSRF + Origin Guard
 │     ├── Filter guild & mode channel (data/settings.json)                 ├── Overview: kontrol PM2/lokal, musik live, SSE logs
 │     ├── src/utils/attachments.js ──> Unduh aman + ekstrak + base64       ├── Chat Live: lihat riwayat, edit/hapus/balas sbg Aisyah
 │     ├── src/utils/prompt.js      ──> Muat prompt.md (auto-reload)        ├── Permissions Matrix: 37 tool + 6 kontrol + Guardrails
 │     └── src/ai.js                ──> Chat Completions + Tool Loop (8x)   ├── Prompt Editor + Copywriting Linter + 20 Backup Diff
 │           ├── getToolsForUser()  ──> Evaluasi live data/permissions.json ├── Memory Manager: CRUD profil & catatan (fileLock)
 │           └── src/tools/discordTools.js                                  └── Settings & .env: live settings + masking secret
 │                 ├── Aksi Destruktif ──> src/tools/confirmations.js (Yes / No)
 │                 ├── Memori Khusus   ──> src/utils/memory.js (memory.md <-> data/memory.json)
 │                 ├── Musik Voice     ──> src/music/player.js (yt-dlp + ffmpeg + @discordjs/voice)
 │                 ├── Edit/Buat File  ──> Buffer UTF-8 / .docx (AttachmentBuilder)
 │                 └── Bikin/Edit Img  ──> src/tools/imageCooldown.js (Dinamis + Stopwatch) + src/ai/images.js
 │
 └── InteractionCreate (Tombol Interaktif)
       ├── confirm_yes:<id> / confirm_no:<id> ──> Eksekusi/batal aksi destruktif (pembuat perintah)
       └── music_ctrl:<action>                ──> Pause/Resume, Skip, Stop, Loop, Queue (permissions + VC guard)
```

---

## Struktur Proyek

| Path | Fungsi |
| :--- | :--- |
| `src/index.js` | Entry point Discord client (`Guilds`, `GuildMessages`, `GuildVoiceStates`, `MessageContent`), muat ulang `.env` via `bootstrapEnv.js`, penanganan `@mention`, unduh lampiran, tombol interaktif, dan server IPC. |
| `src/bootstrapEnv.js` | Memuat ulang variabel `.env` terbaru ke `process.env` sebelum evaluasi konfigurasi saat proses bot direstart. |
| `src/config.js` | Parser konfigurasi `.env` (`loadConfig()` & `assertBotConfig()`), daftar ID admin/channel, path `prompt.md`/`memory.md`, dan pengaturan default panel. |
| `src/ai.js` | Klien OpenAI-compatible, format metadata pengirim/mention/reply/lampiran, payload multimodal (`image_url`), cache riwayat percakapan per channel di RAM (LRU maks 100 channel + editor snapshot), loop tool calling, dan filter permission live. |
| `src/ai/images.js` | Pembuat & pengedit gambar via `images.generate` / `images.edit` dengan fallback otomatis ke `chat.completions` multimodal. |
| `src/ipc/botIpcServer.js` | Server IPC internal via Unix Domain Socket (`0600`) untuk discovery server/channel/role/member Discord, baca pesan channel live, edit/kirim/hapus pesan Aisyah, edit konteks RAM, kontrol musik live, dan telemetri. |
| `src/tools/permissionRegistry.js` | Katalog 37 tool Discord (6 kategori) + 6 non-tool controls, pengelola `data/permissions.json` (`auto-reload`), `userOverrides`, serta penegak **5 Hard Guardrails**. |
| `src/tools/discordTools.js` | Definisi 37 schema tool dan eksekutornya, hierarki kasta `super_admin` > `discord_admin` > `member`, validasi izin & hierarki role Discord, dan guard target moderasi. |
| `src/tools/confirmations.js` | Penyimpanan sementara (*single-use*, TTL dinamis dari `settings.json`) dan builder tombol `✅ Yes` / `❌ No` sesuai kebijakan konfirmasi tier. |
| `src/tools/imageCooldown.js` | Pengelola kunci proses paralel dan cooldown gambar dinamis per user (`settings.json` / `IMAGE_COOLDOWN_SECONDS`), lengkap dengan pesan stopwatch `<t:UNIX:R>`. |
| `src/music/player.js` | Mesin pemutar musik per server (`@discordjs/voice` + `yt-dlp` + `ffmpeg` + `opusscript`), validasi anti-SSRF URL, antrean hingga 50 lagu, kontrol pause/resume/skip/stop/volume/loop, dan cleanup child process. |
| `src/utils/attachments.js` | Pengunduh lampiran aman dari CDN Discord, encoder gambar base64, ekstraktor teks `.pdf`, `.docx`, `.doc`, serta file teks/kode UTF-8, plus pembuat file `.docx` dan sanitasi nama file output. |
| `src/utils/discord.js` | Pembersih teks prompt dari mention bot, ekstraktor mention user/role/channel, filter mode channel (`all`/`whitelist`/`blacklist`), dan pemecah pesan 2.000 karakter. |
| `src/utils/prompt.js` | Loader `prompt.md` dengan deteksi perubahan file (*auto-reload* tanpa restart bot) serta fallback ke `BOT_SYSTEM_PROMPT`. |
| `src/utils/memory.js` | Pengelola memori khusus jangka panjang yang menyinkronkan `memory.md` <-> `data/memory.json` secara aman memakai `withFileLock()` dan pemeriksaan `mdSha256`. |
| `src/utils/fileLock.js` | Advisory file lock lintas-proses (`O_CREAT | O_EXCL` + pemulihan *stale lock*) untuk mencegah race condition antara proses bot dan server panel. |
| `src/utils/jsonStore.js` | Atomic JSON store (`writeFile` temp + `rename`) dengan auto-reload `mtimeMs + size`, *optimistic concurrency* (`expectedHash`), dan fallback snapshot valid terakhir. |
| `src/utils/settings.js` | Pengelola `data/settings.json` untuk mode channel, batas riwayat, timeout & model override AI, durasi cooldown gambar, TTL konfirmasi, dan batas musik secara live. |
| `panel/server.js` & `panel/config.js` | Web Control Panel ringan berbasis `node:http` (tanpa framework/bundler) + static server CSP ketat dan proteksi path traversal/symlink. |
| `panel/middleware/` & `panel/routes/` | Autentikasi `scrypt`, opsional TOTP RFC 6238, rate limiter (`429`), signed HMAC `HttpOnly` cookie, CSRF, Origin Guard (`X-Panel-Origin-Secret`), serta API auth, system, chat, dan config. |
| `panel/services/` | Audit log (`data/panel-audit.log`), backup & rollback atomik 20 versi (`data/backups/`), editor `.env` dengan secret masking, IPC client, dan manager proses PM2/`local_child` + SSE log streamer. |
| `panel/cli/setPassword.js` | CLI interaktif tersembunyi untuk menyetel `PANEL_PASSWORD_HASH` dan `PANEL_SESSION_SECRET` di `.env`. |
| `panel/public/` | Antarmuka SPA zero-build (*Editorial Ivory Atelier*, bebas `innerHTML`) mencakup halaman Login, Overview, Chat Live & RAM AI, Permissions, Prompt, Memory, dan Settings. *(Font lokal opsional di `panel/public/assets/fonts/` diabaikan `.gitignore`.)* |
| `prompt.example.md` / `prompt.md` | Template & file Markdown eksternal kepribadian/aturan AI aktif (`prompt.md` diabaikan `.gitignore`). |
| `memory.example.md` / `memory.md` | Template & file memori khusus jangka panjang (`memory.md` dan `data/` diabaikan `.gitignore`). |
| `ecosystem.config.cjs` | Konfigurasi PM2 untuk menjalankan `discord-ai-bot` (`250M`) dan `aisyah-panel` (`90M`) secara persisten. |
| `test/` | Suite unit & integration test (`discord.test.js`, `fileLockAndMemoryConcurrency.test.js`, `permissionsAndSettings.test.js`, `panelApi.test.js`). |

---

## Fitur Lengkap & Hak Akses

### 1. Fitur Publik (Seluruh Member Server)
Secara default dapat digunakan oleh semua member di channel yang diizinkan (dan kini dapat disesuaikan per server/user melalui `data/permissions.json` di tab **Akses** Web Control Panel):
- **Obrolan & Multimodal:**
  - Mengobrol natural di channel saat `@Aisyah` di-mention (mendukung konteks pesan yang di-reply).
  - **Lihat Gambar (*Vision*):** membaca dan menjelaskan gambar `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` (hingga 4 gambar, maks 8 MB/gambar).
  - **Baca Dokumen & File:** mengekstrak dan menjelaskan isi `.pdf`, `.docx`, `.doc`, `.md`, `.txt`, `.json`, `.csv`, `.svg`, dan berbagai file kode/teks lainnya (maks 5 MB, hingga 15.000 karakter per file).
- **Edit / Buat File (`send_file`):** mengedit file teks/kode/dokumen yang dikirim member lalu mengirim balik hasilnya sebagai file lampiran Discord (termasuk format `.docx`).
- **Bikin & Edit Gambar (`generate_image`, `edit_image`):** membuat gambar baru dari prompt atau mengedit gambar lampiran/reply (terkena jeda cooldown dinamis per user, default 60 detik).
- **Voice Channel (`join_voice_channel`, `leave_voice_channel`):** memanggil Aisyah masuk ke voice channel (*"masuk voice sini"*) atau menyuruh keluar dari voice (dibatasi hanya untuk channel yang bisa diakses member tersebut).
- **Pemutar Musik Lengkap (`play_music`, `pause_music`, `resume_music`, `skip_music`, `stop_music`, `get_music_queue`, `set_music_volume`, `set_music_loop`):**
  - Mendukung pencarian judul YouTube maupun URL langsung/playlist (batas antrean & durasi per lagu dapat disesuaikan di `data/settings.json`).
  - Tombol kontrol interaktif di chat (`Pause/Resume`, `Skip`, `Stop`, `Loop`, `Queue`) yang juga divalidasi oleh policy `permissions.json` + voice channel yang sama.

### 2. Fitur Admin & Moderasi (`BOT_ADMIN_USER_IDS` & `Administrator` Discord)
Secara default 24 tool admin terkunci ketat dan tidak dikirim ke AI untuk member biasa, dengan **hierarki kasta kekuasaan**:
1. **Super Admin (`BOT_ADMIN_USER_IDS`):** kasta tertinggi, selalu memiliki kuasa penuh terhadap seluruh 37 tool, 6 non-tool controls, serta seluruh data memori.
2. **Administrator Discord (`PermissionFlagsBits.Administrator` / Server Owner):** mendapat akses tool admin terhadap member server sesuai `data/permissions.json`, berada di bawah kasta Super Admin, **tidak bisa menyentuh/memoderasi akun Super Admin**, hanya bisa mengelola profil `member` serta memperbarui profil miliknya sendiri, dan **wajib melewati konfirmasi `Yes`/`No`** untuk aksi destruktif.

Daftar 24 tool admin bawaan:
- **Informasi:** `get_server_info`, `get_member_info`, `list_roles`, `list_channels`
- **Role:** `update_member_roles`, `create_role`, `delete_role` *(konfirmasi Yes/No)*
- **Channel & Voice Admin:** `create_channel`, `edit_channel`, `delete_channel` *(konfirmasi Yes/No)*, `move_member_voice`, `voice_moderate_member`
- **Identitas & Moderasi:** `set_nickname`, `timeout_member`, `unban_member`, `kick_member` *(konfirmasi Yes/No)*, `ban_member` *(konfirmasi Yes/No)*, `purge_messages` *(konfirmasi Yes/No)*
- **Memori Khusus Jangka Panjang (`memory.md` <-> `data/memory.json`):** `save_member_profile`, `delete_member_profile`, `save_memory`, `list_memories`, `delete_memory`, `clear_memories` *(konfirmasi Yes/No)* — mengikat profil karakter member (`user_id`, `role`, `calling_user`, `gender`, `character_user_id`) serta catatan komunitas sehingga tetap akurat walau ganti nickname.

### 3. Web Control Panel (`panel/`)
Antarmuka manajemen terpisah di `http://127.0.0.1:3100` (`npm run panel` atau PM2 `aisyah-panel`) dengan 6 halaman utama:
1. **`01 Overview` (`#/overview`):** Start/Restart/Stop proses bot, telemetri guild/latency/uptime/RAM, kontrol pemutar musik live, quick clear riwayat RAM & cooldown gambar, live console log stream (SSE dengan penyensoran secret otomatis), dan tabel audit.
2. **`02 Chat` (`#/chat`):** Melihat riwayat obrolan channel Discord secara langsung, mengedit atau menghapus balasan milik Aisyah di Discord (`allowedMentions: { parse: [] }`), mengirim/membalas pesan sebagai Aisyah, serta melihat/mengedit/membersihkan konteks RAM `channelHistories` per channel.
3. **`03 Akses` (`#/permissions`):** Mengatur izin 37 tool & 6 kontrol non-tool untuk tier `member` dan `discord_admin` serta `userOverrides`, dilindungi 5 Hard Guardrails (20 tool `highRisk` terkunci OFF untuk `member`).
4. **`04 Prompt` (`#/prompt`):** Editor `prompt.md` lengkap dengan preview statistik, linter aturan copywriting Aisyah, serta backup & rollback atomik hingga 20 versi dengan tampilan diff baris.
5. **`05 Memori` (`#/memory`):** CRUD visual untuk `# Data Character Member` dan catatan `# Memori Khusus Aisyah`, plus editor mentah `memory.md` dengan sinkronisasi terkunci ke `data/memory.json`.
6. **`06 Setelan` (`#/settings`):** Pengaturan runtime `data/settings.json` (mode channel all/whitelist/blacklist, cooldown gambar, TTL konfirmasi, batas musik, override model/timeout AI) dan editor `.env` aman dengan penyembunyian kredensial serta sinkronisasi saat restart.

---

## Mekanisme Keamanan

1. **Hierarki Kasta & 5 Hard Guardrails (`data/permissions.json`):**
   - `super_admin` (`BOT_ADMIN_USER_IDS`) tidak pernah dapat dikunci keluar.
   - 20 tool `highRisk` (moderasi, manajemen role/channel, hapus memori/profil) dikunci permanen OFF untuk `member` (ditolak `403 GUARDRAIL_VIOLATION`).
   - `discord_admin` tetap wajib konfirmasi tombol `Yes`/`No` pada 6 aksi destruktif.
   - Tombol kontrol musik di chat (`music_ctrl:*`) juga memeriksa izin `permissions.json` sebelum mengeksekusi aksi.
2. **Konfirmasi Tombol Interaktif (`Yes` / `No`):** Aksi destruktif (`purge_messages`, `kick_member`, `ban_member`, `delete_role`, `delete_channel`, `clear_memories`) membuat token sekali pakai (*single-use*, TTL dapat diatur) khusus untuk pembuat perintah.
3. **Cooldown Gambar Dinamis + Stopwatch:** Setelah `generate_image` atau `edit_image` sukses, user menunggu sesuai durasi cooldown (`IMAGE_COOLDOWN_SECONDS` / `data/settings.json`). Permintaan di masa jeda langsung dijawab pesan dengan stopwatch mundur `<t:UNIX:R>`. Kegagalan provider tidak menghanguskan cooldown.
4. **Anti-SSRF & Sanitasi File:** URL musik menolak alamat lokal/privat (`127.0.0.1`, `localhost`, IP privat RFC1918, `file://`, dll.). Lampiran hanya diunduh dari CDN Discord HTTPS, dan nama file output disanitasi dari path traversal serta ekstensi berbahaya.
5. **Anti-Ping Massal:** Semua balasan (baik dari AI maupun dari Composer/Edit Live Chat di panel) menggunakan `allowedMentions: { parse: [] }` agar tidak memicu `@everyone`, `@here`, atau role tanpa sengaja.
6. **Keamanan Web Control Panel:** Password di-hash dengan `scrypt`, mendukung 2FA TOTP RFC 6238, rate-limit brute force (`429`), session cookie `HttpOnly` bertanda tangan HMAC, token CSRF untuk seluruh mutasi, Origin Guard (`X-Panel-Origin-Secret`), CSP ketat bebas `innerHTML`, serta penyensoran secret di endpoint `.env`, backup snapshot, audit log, dan stream SSE.

---

## Persyaratan & Konfigurasi

### Prasyarat
- **Node.js `>= 22.0.0`** (disarankan v22 LTS)
- **`ffmpeg`** (dengan dukungan `libopus`) untuk streaming audio musik
- **`yt-dlp`** (otomatis memakai `./bin/yt-dlp` jika tersedia, atau binary `yt-dlp` sistem / path di `YTDLP_PATH`)

### Variabel `.env`
| Variabel | Wajib | Keterangan |
| :--- | :---: | :--- |
| `DISCORD_TOKEN` | Ya | Token bot dari Discord Developer Portal (aktifkan **Message Content Intent**). |
| `OPENAI_BASE_URL` | Ya | URL base API OpenAI-compatible (akhiri dengan `/v1`). |
| `OPENAI_API_KEY` | Ya | API key provider AI. |
| `OPENAI_MODEL` | Ya | Nama/alias model chat & multimodal yang mendukung tool calling. |
| `BOT_ADMIN_USER_IDS` | Disarankan | Daftar Discord User ID Super Admin bot (pisahkan koma). Kosong = semua tool admin nonaktif. |
| `ALLOWED_CHANNEL_IDS` | Opsional | Daftar ID channel awal untuk bootstrap `data/settings.json` (pisahkan koma). Kosong = semua channel. |
| `ALLOWED_BOT_USER_IDS` | Opsional | Daftar User ID bot lain yang diizinkan mendapat respons saat men-tag Aisyah (pisahkan koma). Kosong = semua bot diabaikan. |
| `SYSTEM_PROMPT_FILE` | Opsional | Path file prompt kustom (default: `./prompt.md`). |
| `BOT_SYSTEM_PROMPT` | Opsional | Fallback prompt jika `prompt.md` tidak ada atau kosong. |
| `MEMORY_MD_FILE` | Opsional | Path file Markdown memori khusus yang dapat diedit manual (default: `./memory.md`). |
| `MEMORY_JSON_FILE` | Opsional | Path file JSON tersinkron yang dibaca AI (default: `./data/memory.json`). |
| `MAX_MEMORY_ENTRIES` | Opsional | Batas maksimal catatan memori tersimpan (default: `100`). |
| `MAX_HISTORY_MESSAGES` | Opsional | Jumlah pesan riwayat percakapan per channel di RAM (default: `10`, `0` = mati). |
| `AI_TIMEOUT_MS` | Opsional | Batas timeout request AI dalam milidetik (default: `60000`). |
| `OPENAI_IMAGE_BASE_URL` | Opsional | Endpoint khusus image generation/edit jika berbeda dari `OPENAI_BASE_URL`. |
| `OPENAI_IMAGE_API_KEY` | Opsional | API key khusus image provider jika berbeda dari `OPENAI_API_KEY`. |
| `OPENAI_IMAGE_MODEL` | Opsional | Nama model khusus gambar jika berbeda dari `OPENAI_MODEL`. |
| `IMAGE_COOLDOWN_SECONDS` | Opsional | Durasi awal jeda pembuatan gambar per user dalam detik (default: `60`). |
| `YTDLP_PATH` / `FFMPEG_PATH` | Opsional | Path manual binary `yt-dlp` / `ffmpeg`. |
| `BOT_IPC_PATH` | Opsional | Path Unix Domain Socket IPC bot <-> panel (default: `data/runtime/bot-ipc.sock`). |
| `PANEL_HOST` / `PANEL_PORT` | Opsional | Host & port server panel (default: `127.0.0.1` dan `3100`). |
| `PANEL_PASSWORD_HASH` / `PANEL_SESSION_SECRET` | Untuk Panel | Hash password `scrypt` & secret HMAC sesi panel (dibuat otomatis oleh `npm run panel:password`). |
| `PANEL_TOTP_SECRET` | Opsional | Secret Base32 untuk verifikasi 2FA TOTP RFC 6238 saat login panel. |
| `PANEL_REQUIRE_ORIGIN_SECRET` / `PANEL_ORIGIN_SECRET` | Opsional | Mengunci request panel agar wajib menyertakan header `X-Panel-Origin-Secret` (untuk arsitektur reverse proxy/Worker). |
| `PANEL_TRUST_PROXY` / `PANEL_COOKIE_SECURE` | Opsional | Pengaturan trust header proxy (`CF-Connecting-IP` / `X-Forwarded-*`) & flag `Secure` pada cookie saat berjalan di balik HTTPS tunnel/proxy. |
| `PANEL_SESSION_TTL_HOURS` / `PANEL_BACKUP_RETENTION` | Opsional | Masa berlaku sesi login (default `12` jam) & jumlah snapshot backup tersimpan (default `20`). |

---

## Perintah Penting

```bash
# Install dependensi
npm install

# Siapkan konfigurasi dan prompt lokal (sekali di awal)
cp .env.example .env
cp prompt.example.md prompt.md
cp memory.example.md memory.md

# Setel password login Web Control Panel (input tersembunyi)
npm run panel:password

# Cek syntax seluruh modul
npm run check

# Jalankan seluruh unit & integration test
npm test

# Jalankan bot (mode normal / auto-watch development)
npm start
npm run dev

# Jalankan Web Control Panel (http://127.0.0.1:3100)
npm run panel
```

Untuk mengubah kepribadian atau aturan perilaku bot, cukup edit **`prompt.md`** (langsung dari editor atau lewat tab **Prompt** di Web Control Panel) lalu simpan — bot otomatis memuat perubahannya pada chat berikutnya tanpa perlu restart. (`prompt.md`, `memory.md`, `data/`, `.env`, dan `panel/public/assets/fonts/` sudah masuk `.gitignore`.)

---

## Auto-Deploy ke VPS (GitHub Actions + PM2)

Workflow `.github/workflows/deploy.yml` berjalan otomatis setiap ada `push` ke branch `main` (atau manual lewat **Actions -> Run workflow**):

1. **Job `test`:** menjalankan `npm ci`, `npm run check`, dan `npm test` di runner GitHub. Jika gagal, proses deploy otomatis dibatalkan.
2. **Job `deploy`:** masuk lewat SSH menggunakan key khusus deploy (`VPS_SSH_KEY`), menjalankan `git pull --ff-only origin main`, `npm ci --omit=dev`, `npm run check`, lalu me-restart kedua proses PM2 di `ecosystem.config.cjs` (`discord-ai-bot` dan `aisyah-panel`) secara bersih dan menyimpan state PM2 (`pm2 save`).

### GitHub Repository Secrets yang Diperlukan
- `VPS_HOST` — IP/host VPS target
- `VPS_PORT` — Port SSH VPS
- `VPS_USER` — User SSH target
- `VPS_APP_DIR` — Direktori clone repo di VPS (misal `/root/Bot-discord`)
- `VPS_SSH_KEY` — Private key SSH khusus deploy (public key-nya terdaftar di `~/.ssh/authorized_keys` VPS)
- `VPS_KNOWN_HOSTS` — Fingerprint host SSH VPS (`ssh-keyscan`) untuk `StrictHostKeyChecking=yes`

---

## Kontribusi & Lisensi

- **Kontribusi:** Semua perubahan wajib melewati branch terpisah dan **Pull Request** ke `main` (tidak boleh push langsung ke `main`). Baca aturan lengkap di [`CONTRIBUTING.md`](./CONTRIBUTING.md).
- **Lisensi:** Proyek ini dirilis di bawah lisensi **Apache License 2.0** — lihat berkas [`LICENSE`](./LICENSE).


