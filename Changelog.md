# Changelog — Aisyah Discord AI Bot

Seluruh catatan perubahan penting pada proyek **Aisyah Discord AI Chatbot** didokumentasikan di file ini berdasarkan riwayat pembaruan aktual.

---

## [2026-11-28]

### v1.12.1 — Deteksi Reply Langsung & Embed dari Bot Whitelist
**Tanggal:** 28 November 2026
- **Fixed (`src/utils/discord.js`, `src/index.js`, `test/discord.test.js`):**
  - Menambahkan `isDirectReplyToBot()` agar Aisyah tetap merespons ketika bot yang masuk whitelist me-reply pesan Aisyah walaupun bot pengirim menonaktifkan ping `repliedUser` (`allowedMentions.repliedUser: false`) sehingga tidak masuk `message.mentions.users`.
  - Menambahkan fallback `extractEmbedText()` saat bot whitelist membalas hanya dengan Discord Embed tanpa teks pesan biasa.

### v1.12.0 — Whitelist Respons Bot Lain (`allowedBotUserIds`) & Rem Anti-Loop
**Tanggal:** 28 November 2026
- **Added (`src/utils/discord.js`, `src/utils/settings.js`, `src/index.js`, `src/ai.js`, `src/tools/discordTools.js`, `src/config.js`, `.env.example`):**
  - Menambahkan fitur whitelist bot Discord berdasarkan `user_id` (`chat.allowedBotUserIds` di `data/settings.json` + bootstrap opsional `ALLOWED_BOT_USER_IDS` di `.env`) dengan kebijakan *fail-closed* (kosong = seluruh bot diabaikan; webhook dan diri sendiri selalu ditolak).
  - Menambahkan rem anti-loop antar-bot (`createBotLoopGuard()` + `chat.botMaxConsecutiveReplies`, default `3`, rentang `1–10`) yang menghentikan balasan beruntun jika tidak ada pesan member manusia yang menyela, serta mengabaikan tag kosong dari bot lain.
  - Memaksa otoritas pengirim bot selalu terkunci pada kasta `member` di `getCallerAuthority(..., { isBot })` agar bot lain tidak pernah bisa memicu tool admin/moderasi meski memiliki izin Administrator Discord.
- **Added (`src/ipc/botIpcServer.js`, `panel/routes/systemRoutes.js`, `panel/config.js`, `panel/services/envService.js`, `panel/public/js/components/discordPicker.js`, `panel/public/js/views/settingsView.js`):**
  - Menambahkan filter `onlyBots` pada IPC `guildMembers` dan picker **Whitelist Bot Discord** + pengaturan `botMaxConsecutiveReplies` di tab **Setelan -> Pengaturan Bot** pada Web Control Panel.
- **Tests (`test/discord.test.js`, `test/permissionsAndSettings.test.js`, `test/panelApi.test.js`):**
  - Menambahkan unit & integration test untuk whitelist bot, rem anti-loop, paksa kasta `member`, validasi settings/API, dan filter IPC `onlyBots` (total **47 test**).

### v1.11.1 — Perbaikan Entrypoint PM2 & Batas Memori Web Control Panel
**Tanggal:** 28 November 2026
- **Fixed (`panel/server.js`, `ecosystem.config.cjs`, `test/panelApi.test.js`):**
  - Memperbaiki deteksi `isMainModule` di `panel/server.js` agar ikut mengenali `process.env.pm_exec_path` saat dijalankan melalui PM2 fork container (`ProcessContainerFork.js`), serta memuat ulang `.env` saat restart PM2 (`pm_id`).
  - Menaikkan `max_memory_restart` untuk `aisyah-panel` di `ecosystem.config.cjs` dari `90M` menjadi `180M` agar aman terhadap footprint RSS dasar Node.js v22.
  - Menambahkan unit test regresi PM2 `pm_exec_path` di `test/panelApi.test.js` (total **46 test**).

### v1.11.0 — Web Control Panel Lokal, Live Chat & Edit Balasan Discord, Dynamic Permissions & IPC
**Tanggal:** 28 November 2026
- **Added (`src/utils/fileLock.js`, `src/utils/jsonStore.js`, `src/tools/permissionRegistry.js`, `src/utils/settings.js`, `src/ipc/botIpcServer.js`, `src/bootstrapEnv.js`):**
  - Menambahkan advisory file lock lintas-proses (`O_CREAT | O_EXCL` + pemulihan *stale lock*) serta atomic JSON store dengan *auto-reload* `mtimeMs + size`, optimistic hash check (`expectedHash`), dan fallback snapshot valid terakhir.
  - Menggantikan pemisahan statis `PUBLIC_TOOL_NAMES` dengan `data/permissions.json` untuk mengelola seluruh 37 tool Discord (6 kategori), 6 non-tool controls (tombol musik & bypass cooldown), dan `userOverrides`, lengkap dengan 5 Hard Guardrails anti-eskalasi (`super_admin` selalu penuh, 20 tool `highRisk` terkunci OFF untuk `member`, serta wajib konfirmasi `Yes`/`No` bagi `discord_admin` pada 6 aksi destruktif).
  - Menambahkan `data/settings.json` (bootstrap dari `.env`) untuk mengatur mode channel `all | whitelist | blacklist`, batas riwayat obrolan, timeout & model override AI, durasi cooldown gambar dinamis, TTL konfirmasi, dan batas pemutar musik secara live tanpa restart.
  - Menambahkan server IPC internal via Unix Domain Socket (`data/runtime/bot-ipc.sock`, `0600`) untuk discovery server/channel/role/member Discord, membaca riwayat pesan channel Discord langsung (`channelMessages`), mengedit/mengirim/menghapus pesan khusus milik Aisyah (`editBotMessage`, `sendBotMessage`, `deleteBotMessage`) dengan `allowedMentions: { parse: [] }`, mengelola konteks RAM `channelHistories` (`getRuntimeHistory`, `updateRuntimeHistory`), kontrol musik aktif, dan telemetri live.
  - Menambahkan `src/bootstrapEnv.js` agar `.env` terbaru selalu dimuat ulang sebelum modul `config` dievaluasi saat bot dijalankan ulang.
- **Changed (`src/config.js`, `src/utils/memory.js`, `src/utils/prompt.js`, `src/utils/discord.js`, `src/tools/discordTools.js`, `src/tools/confirmations.js`, `src/tools/imageCooldown.js`, `src/music/player.js`, `src/ai.js`, `src/index.js`):**
  - Mengintegrasikan `withFileLock()` serta pemeriksaan `mdSha256` pada sinkronisasi dua arah `memory.md` <-> `data/memory.json`.
  - Menutup celah bypass pada tombol kontrol musik (`InteractionCreate`) agar ikut mengecek kebijakan `permissions.json`, serta memperbarui pesan cooldown gambar agar dinamis mengikuti durasi yang diatur.
  - Menambahkan helper snapshot & editor konteks percakapan RAM (`getChannelHistoriesSnapshot`, `updateChannelHistoryMessage`) di `src/ai.js`, serta memisahkan `loadConfig()` dari `assertBotConfig()` agar aman diimpor oleh server panel.
- **Added (`panel/`, `panel/public/`, `ecosystem.config.cjs`, `.github/workflows/deploy.yml`, `.env.example`, `.gitignore`, `README.md`, `package.json`):**
  - Membangun Web Control Panel super ringan berbasis `node:http` (`panel/server.js`, CLI `npm run panel:password`, `npm run panel`, serta app PM2 `aisyah-panel`), dilengkapi autentikasi `scrypt`, opsional TOTP RFC 6238, brute-force rate limit (`429`), signed HMAC `HttpOnly` cookie, CSRF token, Origin Guard (`X-Panel-Origin-Secret`), backup & rollback atomik 20 versi, editor `.env` dengan secret masking, redaksi secret pada log SSE & audit log, serta sinkronisasi runtime `.env` saat restart bot lokal maupun PM2.
  - Memperbarui workflow auto-deploy `.github/workflows/deploy.yml` agar me-restart kedua proses PM2 (`discord-ai-bot` dan `aisyah-panel`) dan memperbarui dokumentasi lengkap di `README.md`.
  - Menambahkan endpoint API Live Chat Discord (`GET /api/discord/channels/:channelId/messages`, `POST`, `PATCH`/`PUT`, `DELETE` dengan guardrail `ONLY_SELF_MESSAGE_EDITABLE`/`ONLY_SELF_MESSAGE_DELETABLE`) serta editor konteks RAM (`GET /api/runtime/history`, `PATCH /api/runtime/history/:channelId/:index`).
  - Membangun antarmuka SPA zero-build *Editorial Ivory Atelier* (`#FCFBF9` / `#282827` / `#D62028` + 5 font lokal di `panel/public/assets/fonts/` yang masuk `.gitignore`), responsif untuk desktop & mobile (6 menu bottom navigation), bebas `innerHTML` (anti-DOM-XSS), patuh CSP ketat, mencakup 6 halaman utama (`Login`, `Overview + Live Music + Console Log SSE`, `Chat Discord Live + Konteks RAM AI`, `Permissions Matrix`, `Prompt Editor + Copywriting Linter + Backup Diff`, `Memory Manager`, dan `Settings + .env`).
- **Tests (`test/fileLockAndMemoryConcurrency.test.js`, `test/permissionsAndSettings.test.js`, `test/panelApi.test.js`):**
  - Memperluas suite pengujian menjadi 45 unit & integration test (konkurensi file lock multi-proses, guardrails 37 tool + bypass tombol musik, UDS IPC end-to-end termasuk live chat & edit balasan bot, keamanan auth/CSRF/Origin Guard, backup/restore, MIME static font + CSP, masking `.env`, dan regresi reload `.env`).

### v1.10.0 — Profil Karakter Member Terstruktur (`# Data Character Member`) dan Hierarki Memori Berbasis Role
**Tanggal:** 28 November 2026
- **Added (`src/utils/memory.js`, `memory.example.md`):**
  - Menambahkan dukungan bagian `# Data Character Member` di `memory.md` yang disinkronkan dua arah dengan array `memberProfiles` pada `data/memory.json` berisi field terstruktur `user_id`, `role`, `calling_user`, `gender`, dan `character_user_id`.
  - Menambahkan fungsi `normalizeMemberRole()` yang memetakan role ke tiga kategori resmi (`super_admin`, `discord_admin`, serta mengubah `Community Bot` maupun seluruh role lain menjadi `member`).
- **Added (`src/tools/discordTools.js`, `src/ai.js`, `src/index.js`):**
  - Menambahkan tool admin `save_member_profile` dan `delete_member_profile` (total kini 37 tool: 13 publik dan 24 admin) serta memperbarui `list_memories` agar menampilkan profil member dan catatan umum.
  - Menerapkan hierarki kontrol memori yang ketat: `super_admin` bebas mengakses, mengedit, dan menghapus semua data termasuk profil `discord_admin` dan `member`; `discord_admin` hanya boleh menambah, mengubah, dan menghapus profil `member` serta memperbarui profil `discord_admin` miliknya sendiri (tidak bisa menghapus profil `discord_admin`, mengubah `role`, atau menyentuh data `super_admin`/admin lain); `member` diblokir total dari seluruh operasi memori.
  - Menginjeksikan `calling_user`, `role`, `gender`, dan `character_user_id` langsung pada metadata pengirim, pesan yang dibalas, dan daftar member yang dimention di `src/ai.js` sehingga Aisyah tetap memanggil dan mengenali member secara konsisten meski nickname Discord berubah.

### v1.9.2 — Penyelarasan Copywriting Elegan Tanpa Emoji dan Tanpa Kata Bot atau AI
**Tanggal:** 28 November 2026
- **Changed (`src/index.js`, `src/ai.js`, `src/utils/discord.js`, `src/utils/prompt.js`, `src/config.js`, `src/tools/confirmations.js`):**
  - Mengubah seluruh balasan hardcoded Discord (sapaan mention kosong, pesan kendala, tombol konfirmasi Yes atau No, kedaluwarsa, penolakan selain admin pada tombol, dan fallback lampiran) ke gaya penulisan elegan tanpa emoji, tanpa em dash, tanpa tanda hubung selain kata ulang, tanpa titik koma, tanpa tanda tambah, serta tanpa menyebut kata bot atau AI.
- **Changed (`src/tools/discordTools.js`, `src/tools/imageCooldown.js`, `src/music/player.js`, `src/utils/memory.js`, `src/utils/attachments.js`, `src/ai/images.js`, `test/discord.test.js`):**
  - Menyelaraskan seluruh pesan error, status antrean musik, tombol kontrol musik, stopwatch cooldown gambar 60 detik, serta pesan penolakan kasta internal tool agar konsisten dengan gaya elegan tanpa emoji sambil menjaga seluruh mekanisme keamanan dan izin Discord.

---

## [2026-11-27]

### v1.9.1 — Sinkronisasi Jam Sistem Server (`natvps`) pada Konteks AI
**Tanggal:** 27 November 2026
- **Added (`src/utils/discord.js`, `src/ai.js`, `test/discord.test.js`):**
  - Menambahkan helper `formatSystemTime()` yang membaca jam dan zona waktu sistem server (`Asia/Jakarta` / WIB pada `natvps`).
  - Menyertakan informasi waktu server aktual pada konteks setiap pesan user dan ringkasan riwayat percakapan agar bot selalu mengetahui hari, tanggal, dan jam sekarang secara akurat.

### v1.9.0 — Sistem Memori Khusus Jangka Panjang Terpisah (`memory.md` <-> `data/memory.json`)
**Tanggal:** 27 November 2026
- **Added (`src/utils/memory.js`, `memory.example.md`, `src/config.js`):**
  - Menambahkan sistem memori khusus jangka panjang yang terpisah sepenuhnya dari `prompt.md` dan `channelHistories`.
  - Mendukung sinkronisasi dua arah: pemilik bot dapat mengedit teks mentah langsung di `memory.md` (otomatis dikompilasi ke `data/memory.json`), dan Aisyah membaca data terstruktur dari `data/memory.json`.
  - Pengikatan otomatis profil member ke `user_id` saat mencatat lewat `@mention` atau `reply` sehingga bot tetap mengenali member meski mengganti nickname/display name.
- **Added (4 Tool Memori Khusus Admin — `src/tools/discordTools.js`, `src/tools/confirmations.js`, `src/ai.js`, `src/index.js`):**
  - Menambahkan `save_memory`, `list_memories`, `delete_memory`, dan `clear_memories` *(dengan konfirmasi tombol Yes/No)* khusus untuk Super Admin dan Administrator Discord (member biasa ditolak keras).
  - Catatan berstatus `lock:super_admin` (termasuk baris yang ditulis manual di `memory.md`) tidak dapat diubah atau dihapus oleh Administrator Discord.
- **Updated (`.gitignore`, `.env.example`, `prompt.md`, `prompt.example.md`, `README.md`, `test/discord.test.js`):**
  - Memasukkan `memory.md` dan `data/` ke `.gitignore` agar catatan komunitas tetap privat di lokal/VPS.
  - Menambah unit test parser/sinkronisasi dua arah, proteksi kasta memori, dan pengenalan `user_id` lintas perubahan nickname.

### v1.8.0 — Kasta Otoritas: Super Admin (`BOT_ADMIN_USER_IDS`) > Administrator Discord
**Tanggal:** 27 November 2026
- **Added (`src/tools/discordTools.js`, `src/ai.js`, `src/index.js`):**
  - Member yang memiliki permission **`Administrator`** di server Discord (atau Server Owner) sekarang otomatis mendapat akses penuh ke seluruh 18 tool admin dan tombol konfirmasi `Yes / No`.
  - Menambahkan helper `isDiscordAdministrator`, `getCallerAuthority` (`super_admin` > `discord_admin` > `member`), dan `validateSuperAdminProtection`.
- **Security (Proteksi Kasta Tertinggi):**
  - **Super Admin (`BOT_ADMIN_USER_IDS`) kebal mutlak** terhadap semua aksi dari Administrator Discord (`kick_member`, `ban_member`, `timeout_member`, `update_member_roles`, `set_nickname`, `move_member_voice`, `voice_moderate_member`, maupun `purge_messages` baik langsung maupun massal).
  - Sebaliknya, Super Admin tetap dapat menjalankan seluruh aksi tersebut terhadap member berizin `Administrator` Discord (mengikuti batas hierarki role & kepemilikan server Discord).
- **Updated (`prompt.md`, `prompt.example.md`, `README.md`, `test/discord.test.js`):**
  - Mendokumentasikan hierarki 3 kasta (`super_admin` > `discord_admin` > `member`) dan menambah unit test proteksi kasta.

### v1.7.1 — Panduan Kontribusi, PR CI Check, & Lisensi Apache 2.0
**Tanggal:** 27 November 2026
- **Added (`CONTRIBUTING.md`, `LICENSE`, `.github/workflows/ci.yml`):**
  - Menambahkan `CONTRIBUTING.md` berisi aturan Conventional Commits, keamanan file rahasia, dan kewajiban alur Pull Request (PR) + merge manual oleh pemilik repo sebelum memicu auto-deploy di `main`.
  - Menambahkan `LICENSE` resmi **Apache License 2.0** dan field `"license": "Apache-2.0"` di `package.json`.
  - Menambahkan workflow `.github/workflows/ci.yml` untuk validasi otomatis (`npm run check` & `npm test`) pada setiap Pull Request ke `main` tanpa akses ke secret deploy.
- **Updated (`README.md`):**
  - Menambahkan bagian tautan kontribusi dan lisensi proyek.

### v1.7.0 — Auto-Deploy GitHub Actions ke NAT VPS + PM2
**Tanggal:** 27 November 2026
- **Added (`.github/workflows/deploy.yml`, `README.md`):**
  - Menambahkan workflow GitHub Actions otomatis pada setiap `push` ke branch `main` (serta trigger manual `workflow_dispatch`).
  - Pipeline berjalan 2 tahap: `test` (`npm ci`, `npm run check`, `npm test`) diikuti `deploy` via SSH (`StrictHostKeyChecking=yes`) untuk `git pull --ff-only`, `npm ci --omit=dev`, dan `pm2 restart ecosystem.config.cjs --update-env`.
  - Menggunakan `concurrency: deploy-natvps` dan `pm2 restart` (bukan `reload`) agar tidak terjadi dua instance bot Discord aktif bersamaan saat update.

### v1.6.1 — Template `prompt.example.md` & Dokumentasi Proyek
**Tanggal:** 27 November 2026
- **Added (`prompt.example.md`, `README.md`, `Changelog.md`):**
  - Menambahkan `prompt.example.md` sebagai template contoh system prompt yang aman di-commit ke repository.
  - Menambahkan `README.md` (arsitektur, struktur file, hak akses, keamanan, konfigurasi) dan `Changelog.md` (riwayat perubahan).
- **Changed (`.gitignore`):**
  - Memasukkan `prompt.md` ke `.gitignore` agar kustomisasi prompt lokal tidak ikut ter-commit ke repository.

### v1.6.0 — Kemampuan Multimodal, Pembaca/Editor File, & Siap Generate/Edit Gambar + Cooldown Stopwatch
**Tanggal:** 27 November 2026
- **Added (Multimodal & Dokumen — `src/utils/attachments.js`, `src/ai.js`, `src/index.js`):**
  - Dukungan membaca lampiran gambar (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, maks 4 gambar / 8 MB per gambar) langsung maupun dari pesan yang di-reply, dikirim dalam format base64 `image_url` ke model multimodal.
  - Dukungan membaca berbagai jenis file dokumen dan kode (maks 4 file / 5 MB, teks diekstrak hingga 15.000 karakter): `.pdf` (`unpdf`), `.docx` (`mammoth`), `.doc` (fallback ekstraksi string), serta `.md`, `.txt`, `.json`, `.csv`, `.svg`, dan file kode/teks ekstensi apa pun.
  - Tool publik **`send_file`** untuk mengedit atau membuat file baru (teks/kode maupun `.docx` via `docx`) lalu mengirimkannya kembali ke Discord sebagai lampiran.
  - Deteksi otomatis saat user men-tag bot hanya dengan lampiran gambar/file tanpa teks.
- **Added (Pembuatan & Edit Gambar — `src/ai/images.js`, `src/tools/imageCooldown.js`, `src/config.js`):**
  - Tool publik **`generate_image`** dan **`edit_image`** dengan dukungan `/v1/images/generations`, `/v1/images/edits`, serta fallback otomatis ke `/v1/chat/completions` multimodal.
  - Variabel `.env` opsional `OPENAI_IMAGE_BASE_URL`, `OPENAI_IMAGE_API_KEY`, `OPENAI_IMAGE_MODEL`, dan `IMAGE_COOLDOWN_SECONDS`.
- **Security (Cooldown Hardcoded & Pengaman Lampiran):**
  - Cooldown wajib **60 detik (1 menit)** per user yang baru mulai berjalan setelah generate/edit gambar selesai sukses (kegagalan API tidak menghanguskan cooldown).
  - Respons penolakan saat cooldown bersifat **hardcoded** (memotong loop LLM agar teks tidak diubah AI) disertai **stopwatch mundur** (`<t:UNIX:R>` + pembaruan sisa detik berkala hingga otomatis berubah menjadi status siap).
  - Validasi URL lampiran hanya dari domain CDN Discord (`https://`) serta sanitasi nama file output dan pemblokiran ekstensi eksekusi berbahaya.
- **Updated (`prompt.md`, `package.json`, `test/discord.test.js`):**
  - Menambahkan panduan membaca/mengedit file dan gambar ke `prompt.md`.
  - Menambah 4 unit test baru (total **20/20** test lulus).

---

### v1.5.0 — Pemutar Musik Voice Channel Lengkap (`yt-dlp` + `ffmpeg`) & Akses Publik Voice
**Tanggal:** 27 November 2026
- **Added (Sistem Musik — `src/music/player.js`, `./bin/yt-dlp`):**
  - Menambahkan 8 tool musik publik untuk seluruh member: `play_music`, `pause_music`, `resume_music`, `skip_music`, `stop_music`, `get_music_queue`, `set_music_volume` (`0–150%`), dan `set_music_loop` (`off` / `track` / `queue`).
  - Integrasi streaming `yt-dlp` (`2026.11.23`) ke `ffmpeg` (`s16le` 48kHz stereo) + `opusscript` untuk kontrol volume *live*, antrean hingga 50 lagu, dan dukungan import playlist (maks 10 lagu).
  - Tombol kontrol musik interaktif langsung di bawah pesan Discord (`⏸️ Pause/Resume`, `⏭️ Skip`, `⏹️ Stop`, `🔁 Loop`, `📜 Queue`).
  - Pembersihan otomatis child process `yt-dlp` dan `ffmpeg` saat skip, stop, keluar voice, atau shutdown.
- **Changed (Hak Akses Voice Publik — `src/tools/discordTools.js`, `src/ai.js`, `prompt.md`):**
  - Membuka akses `join_voice_channel` dan `leave_voice_channel` untuk seluruh member server (sebelumnya hanya admin bot).
- **Security:**
  - Member biasa tidak bisa memanggil bot ke atau mengeluarkan bot dari voice channel privat yang tidak memiliki izin `View Channel` + `Connect`.
  - Kontrol musik (pause, skip, stop, volume, loop) mewajibkan member berada di voice channel yang sama dengan bot (kecuali `BOT_ADMIN_USER_IDS`).
  - Validasi anti-SSRF pada input URL musik (menolak `file://`, `localhost`, `127.0.0.1`, dan rentang IP privat) serta prefix `ytsearch1:` untuk query teks.
- **Updated (`test/discord.test.js`):**
  - Menambah unit test akses voice publik/privat, SSRF musik, kontrol tombol, dan alur lengkap queue/volume/loop/skip/stop (**16/16** test lulus).

---

### v1.4.0 — Koneksi Voice Bot (`@discordjs/voice`) & External Live-Reload `prompt.md`
**Tanggal:** 27 November 2026
- **Added (`src/tools/discordTools.js`, `src/index.js`):**
  - Integrasi `@discordjs/voice` (`0.19.2`) + `@snazzah/davey` untuk enkripsi voice DAVE Discord.
  - Tool `join_voice_channel` (otomatis mengikuti voice channel pengirim jika berkata `"masuk voice sini"`) dan `leave_voice_channel`.
  - Pemutusan koneksi voice bersih saat sinyal `SIGINT` / `SIGTERM`.
- **Added (`prompt.md`, `src/utils/prompt.js`, `src/config.js`):**
  - Memindahkan seluruh system prompt (identitas, gaya bahasa, dan aturan operasional tool) dari kode `src/ai.js` ke file terpisah **`prompt.md`** agar mudah diedit langsung oleh pemilik bot.
  - Loader prompt otomatis mendeteksi perubahan `prompt.md` (*auto-reload* tanpa restart proses bot) dengan fallback ke `BOT_SYSTEM_PROMPT`.
- **Updated (`test/discord.test.js`):**
  - Menambah unit test `join_voice_channel`, `leave_voice_channel`, dan `createPromptLoader` (**13/13** test lulus).

---

### v1.3.0 — Konfirmasi Tombol Interaktif `Yes / No` untuk Aksi Destruktif
**Tanggal:** 27 November 2026
- **Added (`src/tools/confirmations.js`, `src/index.js`, `src/tools/discordTools.js`):**
  - Mengunci 5 aksi destruktif/permanen (`purge_messages`, `kick_member`, `ban_member`, `delete_role`, `delete_channel`) agar selalu meminta konfirmasi tombol **`✅ Yes`** / **`❌ No`** sebelum dieksekusi.
  - Validasi *pre-flight* (izin bot, target valid, hierarki role) tetap dijalankan sebelum tombol dikirim.
  - Pengaman tombol: hanya pengirim perintah asli yang terdaftar di `BOT_ADMIN_USER_IDS` yang bisa menekan tombol, sekali pakai (*single-use*), dan otomatis kedaluwarsa setelah 60 detik.
  - `purge_messages` otomatis mengecualikan pesan perintah dan pesan tombol konfirmasi agar laporan hasil hapus tetap utuh.
- **Updated (`test/discord.test.js`):**
  - Menambah unit test token konfirmasi (hak akses, single-use, expiry) dan uji `purge_messages` tidak mengeksekusi sebelum `confirmed: true` (**11/11** test lulus).

---

### v1.2.0 — Perluasan Tool Administrasi Server Lengkap (18 Tool) & Deteksi Mention Role/Channel
**Tanggal:** 27 November 2026
- **Added (`src/tools/discordTools.js`):**
  - Menambah 11 tool administrasi baru: `list_roles`, `list_channels`, `update_member_roles`, `create_role`, `delete_role`, `move_member_voice`, `voice_moderate_member`, `create_channel`, `edit_channel`, `delete_channel`, dan `set_nickname`.
- **Changed (`src/index.js`, `src/utils/discord.js`, `src/ai.js`):**
  - Menambahkan intent `GatewayIntentBits.GuildVoiceStates`.
  - Menambahkan ekstraksi mention role (`<@&id>`) dan mention channel (`<#id>`) ke konteks prompt AI.
  - Menambahkan log diagnostik di terminal saat mention diabaikan karena filter `ALLOWED_CHANNEL_IDS` atau ketika user salah men-tag Role bot alih-alih akun App bot.
- **Updated (`test/discord.test.js`):**
  - Menambah unit test parser ID role/channel, validasi warna hex role, hierarki `update_member_roles`, dan `move_member_voice` (**9/9** test lulus).

---

### v1.1.0 — Dukungan Tool Calling Awal & Pengaman `BOT_ADMIN_USER_IDS`
**Tanggal:** 27 November 2026
- **Added (`src/tools/discordTools.js`, `src/ai.js`, `src/config.js`):**
  - Menambahkan 7 tool awal Discord: `get_server_info`, `get_member_info`, `kick_member`, `timeout_member`, `ban_member`, `unban_member`, dan `purge_messages`.
  - Menerapkan sistem keamanan *fail-closed* berbasis `BOT_ADMIN_USER_IDS` dan guard target moderasi (mencegah aksi ke diri sendiri, bot sendiri, atau Owner server).
  - Menambahkan dukungan konteks pesan yang di-reply (`fetchReference`) serta daftar mention user di `src/index.js`.
- **Added (`test/discord.test.js`):**
  - Menambahkan unit test awal untuk utilitas Discord, `isBotAdmin`, `validateModerationTarget`, dan penolakan tool non-admin (**7/7** test lulus).

---

### v1.0.0 — Inisialisasi Bot Discord AI Dasar
**Tanggal:** 27 November 2026
- **Added:**
  - Struktur proyek Node.js ESM (`package.json`, `src/index.js`, `src/config.js`, `src/ai.js`, `src/utils/discord.js`, `.env.example`, `.gitignore`, `ecosystem.config.cjs`).
  - Koneksi Discord Gateway (`Guilds`, `GuildMessages`, `MessageContent`) yang merespons `@mention` dengan indikator mengetik dan pemecah pesan 2.000 karakter (menjaga code block tetap tertutup).
  - Integrasi API OpenAI-compatible dengan riwayat obrolan per channel berbasis LRU di RAM (`MAX_HISTORY_MESSAGES`).
