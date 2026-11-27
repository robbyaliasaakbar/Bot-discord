# Aisyah — Discord AI Chatbot & Assistant

Bot Discord berbasis **Node.js (ESM)** yang dipicu lewat `@mention` dan terhubung ke **provider AI OpenAI-compatible**. Aisyah dirancang untuk menjadi teman ngobrol komunitas yang santai sekaligus asisten server dengan dukungan **37 tool calling** (13 fitur publik untuk seluruh member dan 24 fitur admin terkunci ketat), pemutar musik voice channel, memori jangka panjang terpisah (`memory.md` <-> `data/memory.json`) dengan profil karakter member terikat `user_id`, pembaca/editor dokumen multimodal, serta sistem pembuatan/edit gambar.

---

## Arsitektur Sistem

```text
Discord Gateway (discord.js v14)
 ├── MessageCreate (@mention / reply / lampiran gambar & file)
 │     ├── Filter guild, ALLOWED_CHANNEL_IDS, mention user/role/channel
 │     ├── src/utils/attachments.js ──> Unduh aman (CDN Discord) + ekstrak teks (PDF/DOCX/DOC/MD/Kode) + base64 gambar
 │     ├── src/utils/prompt.js      ──> Muat prompt.md (auto-reload saat file diedit)
 │     └── src/ai.js                ──> OpenAI-compatible Chat Completions + Tool Calling Loop (maks 8 putaran)
 │           ├── getToolsForUser(isBotAdmin)
 │           │     ├── Member Biasa : 13 Tool Publik (voice, musik, baca/edit file, gambar)
 │           │     └── Bot Admin    : Semua 37 Tool (13 publik + 24 admin/moderasi/memori)
 │           └── src/tools/discordTools.js
 │                 ├── Aksi Destruktif ──> src/tools/confirmations.js (Tombol ✅ Yes / ❌ No, TTL 60d)
 │                 ├── Memori Khusus   ──> src/utils/memory.js (memory.md <-> data/memory.json)
 │                 ├── Musik Voice     ──> src/music/player.js (yt-dlp + ffmpeg + @discordjs/voice + opusscript)
 │                 ├── Edit/Buat File  ──> Buffer UTF-8 / .docx (AttachmentBuilder)
 │                 └── Bikin/Edit Img  ──> src/tools/imageCooldown.js (Jeda 60d + Stopwatch) + src/ai/images.js
 │
 └── InteractionCreate (Tombol Interaktif)
       ├── confirm_yes:<id> / confirm_no:<id> ──> Eksekusi atau batalkan aksi destruktif (khusus pembuat perintah)
       └── music_ctrl:<action>                ──> Pause/Resume, Skip, Stop, Loop, Queue (member di VC yang sama)
```

---

## Struktur Proyek

| Path | Fungsi |
| :--- | :--- |
| `src/index.js` | Entry point Discord client (`Guilds`, `GuildMessages`, `GuildVoiceStates`, `MessageContent`), penanganan `@mention`, unduh lampiran pesan & reply, pengiriman pesan panjang (<2.000 karakter), tombol interaktif, stopwatch cooldown, dan *graceful shutdown*. |
| `src/config.js` | Validasi variabel wajib `.env`, parsing daftar ID (`BOT_ADMIN_USER_IDS`, `ALLOWED_CHANNEL_IDS`), path `prompt.md`, path `yt-dlp`/`ffmpeg`, serta konfigurasi opsional model/endpoint gambar & durasi cooldown. |
| `src/ai.js` | Klien OpenAI-compatible, format metadata pengirim/mention/reply/lampiran, payload multimodal (`image_url`), cache riwayat percakapan per channel di RAM (LRU maks 100 channel), loop eksekusi tool, dan short-circuit respons hardcoded cooldown. |
| `src/ai/images.js` | Pembuat & pengedit gambar via `images.generate` / `images.edit` dengan fallback otomatis ke `chat.completions` multimodal jika gateway memakai endpoint chat untuk output gambar. |
| `src/tools/discordTools.js` | Definisi 37 schema tool dan eksekutornya, pembagian `PUBLIC_TOOL_NAMES` vs tool admin, hierarki kasta `super_admin` > `discord_admin`, validasi izin & hierarki role Discord, dan guard target moderasi. |
| `src/tools/confirmations.js` | Penyimpanan sementara (*single-use*, TTL 60 detik) dan builder tombol `✅ Yes` / `❌ No` untuk aksi destruktif. |
| `src/tools/imageCooldown.js` | Pengelola kunci proses paralel dan cooldown hardcoded **60 detik** per user setelah generate/edit gambar selesai, lengkap dengan pesan stopwatch `<t:UNIX:R>`. |
| `src/music/player.js` | Mesin pemutar musik per server (`@discordjs/voice` + `yt-dlp` + `ffmpeg` + `opusscript`), validasi anti-SSRF URL, antrean hingga 50 lagu, kontrol pause/resume/skip/stop/volume/loop, tombol kontrol, dan cleanup child process. |
| `src/utils/attachments.js` | Pengunduh lampiran aman dari CDN Discord, encoder gambar base64, ekstraktor teks `.pdf` (`unpdf`), `.docx` (`mammoth`), `.doc`, serta semua file teks/kode UTF-8, plus pembuat file `.docx` (`docx`) dan sanitasi nama file output. |
| `src/utils/discord.js` | Pembersih teks prompt dari mention bot, ekstraktor mention user/role/channel, filter channel, dan pemecah pesan 2.000 karakter dengan penutup code block otomatis. |
| `src/utils/prompt.js` | Loader `prompt.md` dengan deteksi perubahan file (*auto-reload* tanpa restart bot) serta fallback ke `BOT_SYSTEM_PROMPT`. |
| `src/utils/memory.js` | Pengelola memori khusus jangka panjang yang menyinkronkan `memory.md` (editable manual) <-> `data/memory.json` (dibaca AI), dengan pengikatan `user_id` dan proteksi kasta `super_admin`. |
| `prompt.example.md` | Template contoh system prompt untuk di-commit ke repository (salin menjadi `prompt.md` saat setup). |
| `prompt.md` | File Markdown eksternal berisi kepribadian & aturan AI aktif (diabaikan oleh `.gitignore` agar kustomisasi lokal tidak ikut ter-commit). |
| `memory.example.md` | Template contoh memori khusus jangka panjang untuk di-commit ke repository (salin menjadi `memory.md` saat setup). |
| `memory.md` / `data/memory.json` | Memori khusus jangka panjang aktif terpisah dari `prompt.md` (`memory.md` untuk diedit manual, `data/memory.json` yang dibaca Aisyah; keduanya diabaikan `.gitignore`). |
| `ecosystem.config.cjs` | Konfigurasi PM2 untuk menjalankan bot secara persisten (`max_memory_restart: 250M`). |
| `test/discord.test.js` | Suite unit test (`node --test`) untuk utilitas Discord, keamanan tool, konfirmasi, voice, musik, lampiran, dan cooldown gambar. |

---

## Fitur Lengkap & Hak Akses

### 1. Fitur Publik (Seluruh Member Server)
Dapat digunakan oleh semua member di channel yang diizinkan (`ALLOWED_CHANNEL_IDS`):
- **Obrolan & Multimodal:**
  - Mengobrol natural di channel saat `@Aisyah` di-mention (mendukung konteks pesan yang di-reply).
  - **Lihat Gambar (*Vision*):** membaca dan menjelaskan gambar `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` (hingga 4 gambar, maks 8 MB/gambar).
  - **Baca Dokumen & File:** mengekstrak dan menjelaskan isi `.pdf`, `.docx`, `.doc`, `.md`, `.txt`, `.json`, `.csv`, `.svg`, dan berbagai file kode/teks lainnya (maks 5 MB, hingga 15.000 karakter per file).
- **Edit / Buat File (`send_file`):** mengedit file teks/kode/dokumen yang dikirim member lalu mengirim balik hasilnya sebagai file lampiran Discord (termasuk format `.docx`).
- **Bikin & Edit Gambar (`generate_image`, `edit_image`):** membuat gambar baru dari prompt atau mengedit gambar lampiran/reply (terkena jeda cooldown wajib 60 detik per user setelah selesai).
- **Voice Channel (`join_voice_channel`, `leave_voice_channel`):** memanggil Aisyah masuk ke voice channel (*"masuk voice sini"*) atau menyuruh keluar dari voice (dibatasi hanya untuk channel yang bisa diakses member tersebut).
- **Pemutar Musik Lengkap (`play_music`, `pause_music`, `resume_music`, `skip_music`, `stop_music`, `get_music_queue`, `set_music_volume`, `set_music_loop`):**
  - Mendukung pencarian judul YouTube maupun URL langsung/playlist (maks 10 lagu per import playlist, 50 antrean).
  - Tombol kontrol interaktif di chat (`⏸️ Pause/Resume`, `⏭️ Skip`, `⏹️ Stop`, `🔁 Loop`, `📜 Queue`).
  - Kontrol playback hanya diizinkan bagi member yang berada di voice channel yang sama dengan bot.

### 2. Fitur Admin & Moderasi (`BOT_ADMIN_USER_IDS` & `Administrator` Discord)
24 tool admin terkunci ketat dan tidak dikirim ke AI untuk member biasa (`is_bot_admin=false`), dengan **hierarki kasta kekuasaan**:
1. **Super Admin (`BOT_ADMIN_USER_IDS`):** kasta tertinggi, memiliki kuasa penuh terhadap semua member termasuk pemegang izin `Administrator` Discord serta akses penuh seluruh data memori.
2. **Administrator Discord (`PermissionFlagsBits.Administrator` / Server Owner):** otomatis mendapat kontrol penuh atas tool admin terhadap member server, namun berada di bawah kasta Super Admin dan **tidak bisa menyentuh/memoderasi akun Super Admin**, hanya bisa menambah/mengubah/menghapus profil `member` serta memperbarui profil miliknya sendiri (tidak bisa menghapus profil `discord_admin` atau mengubah field `role`).

Daftar 24 tool admin:
- **Informasi:** `get_server_info`, `get_member_info`, `list_roles`, `list_channels`
- **Role:** `update_member_roles`, `create_role`, `delete_role` *(konfirmasi Yes/No)*
- **Channel & Voice Admin:** `create_channel`, `edit_channel`, `delete_channel` *(konfirmasi Yes/No)*, `move_member_voice`, `voice_moderate_member`
- **Identitas & Moderasi:** `set_nickname`, `timeout_member`, `unban_member`, `kick_member` *(konfirmasi Yes/No)*, `ban_member` *(konfirmasi Yes/No)*, `purge_messages` *(konfirmasi Yes/No)*
- **Memori Khusus Jangka Panjang (`memory.md` <-> `data/memory.json`):** `save_member_profile`, `delete_member_profile`, `save_memory`, `list_memories`, `delete_memory`, `clear_memories` *(konfirmasi Yes/No)* — mengikat profil karakter member (`user_id`, `role`, `calling_user`, `gender`, `character_user_id`) serta catatan komunitas sehingga tetap akurat walau ganti nickname.

---

## Mekanisme Keamanan

1. **Hierarki Kasta & Fail-Closed Admin Gate:** Tool admin hanya dibuka untuk Super Admin (`BOT_ADMIN_USER_IDS`) dan Discord Server `Administrator`. Target berstatus Super Admin selalu ditolak keras jika pengirim hanya `Administrator` server (termasuk perlindungan pesan saat `purge_messages`). Tool admin tidak disertakan dalam payload AI untuk member biasa sekaligus ditolak di `executeDiscordTool`.
2. **Konfirmasi Tombol Interaktif (`Yes` / `No`):** Aksi destruktif (`purge_messages`, `kick_member`, `ban_member`, `delete_role`, `delete_channel`) selalu membuat token sekali pakai (*single-use*, TTL 60 detik) dan hanya dapat ditekan oleh pengirim perintah asli yang merupakan admin bot.
3. **Hardcoded Cooldown Gambar + Stopwatch:** Setelah `generate_image` atau `edit_image` sukses, user harus menunggu **60 detik** sebelum boleh meminta lagi. Permintaan di masa jeda langsung dijawab dengan pesan hardcoded + stopwatch mundur (tanpa diparafrase AI). Kegagalan provider tidak menghanguskan cooldown.
4. **Anti-SSRF & Sanitasi File:** URL musik menolak alamat lokal/privat (`127.0.0.1`, `localhost`, IP privat RFC1918, `file://`, dll.). Lampiran hanya diunduh dari CDN Discord HTTPS, dan nama file output disanitasi dari path traversal serta ekstensi eksekusi berbahaya.
5. **Anti-Ping Massal:** Semua balasan menggunakan `allowedMentions: { parse: [] }` sehingga bot tidak pernah memicu `@everyone`, `@here`, atau role tanpa sengaja.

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
| `BOT_ADMIN_USER_IDS` | Disarankan | Daftar Discord User ID admin bot (pisahkan koma). Kosong = semua tool admin nonaktif. |
| `ALLOWED_CHANNEL_IDS` | Opsional | Daftar ID channel tempat bot aktif (pisahkan koma). Kosong = semua channel. |
| `SYSTEM_PROMPT_FILE` | Opsional | Path file prompt kustom (default: `./prompt.md`). |
| `BOT_SYSTEM_PROMPT` | Opsional | Fallback prompt jika `prompt.md` tidak ada atau kosong. |
| `MEMORY_MD_FILE` | Opsional | Path file Markdown memori khusus yang dapat diedit manual (default: `./memory.md`). |
| `MEMORY_JSON_FILE` | Opsional | Path file JSON tersinkron yang dibaca AI (default: `./data/memory.json`). |
| `MAX_MEMORY_ENTRIES` | Opsional | Batas maksimal catatan memori tersimpan (default: `100`). |
| `MAX_HISTORY_MESSAGES` | Opsional | Jumlah pesan riwayat per channel di RAM (default: `10`, `0` = mati). |
| `AI_TIMEOUT_MS` | Opsional | Batas timeout request AI dalam milidetik (default: `60000`). |
| `OPENAI_IMAGE_BASE_URL` | Opsional | Endpoint khusus image generation/edit jika berbeda dari `OPENAI_BASE_URL`. |
| `OPENAI_IMAGE_API_KEY` | Opsional | API key khusus image provider jika berbeda dari `OPENAI_API_KEY`. |
| `OPENAI_IMAGE_MODEL` | Opsional | Nama model khusus gambar jika berbeda dari `OPENAI_MODEL`. |
| `IMAGE_COOLDOWN_SECONDS` | Opsional | Durasi jeda pembuatan gambar per user dalam detik (default: `60`). |
| `YTDLP_PATH` / `FFMPEG_PATH` | Opsional | Path manual binary `yt-dlp` / `ffmpeg`. |

---

## Perintah Penting

```bash
# Install dependensi
npm install

# Siapkan konfigurasi dan prompt lokal (sekali di awal)
cp .env.example .env
cp prompt.example.md prompt.md
cp memory.example.md memory.md

# Cek syntax seluruh modul
npm run check

# Jalankan seluruh unit test
npm test

# Jalankan bot (mode normal / auto-watch development)
npm start
npm run dev
```

Untuk mengubah kepribadian atau aturan perilaku bot, cukup edit **`prompt.md`** lalu simpan — bot otomatis memuat perubahannya pada chat berikutnya tanpa perlu restart. (`prompt.md` sudah masuk `.gitignore`, jadi tidak akan ikut ter-commit ke repository.)

---

## Auto-Deploy ke VPS (GitHub Actions + PM2)

Workflow `.github/workflows/deploy.yml` berjalan otomatis setiap ada `push` ke branch `main` (atau manual lewat **Actions -> Run workflow**):

1. **Job `test`:** menjalankan `npm ci`, `npm run check`, dan `npm test` di runner GitHub. Jika gagal, proses deploy otomatis dibatalkan.
2. **Job `deploy`:** masuk lewat SSH menggunakan key khusus deploy (`VPS_SSH_KEY`), menjalankan `git pull --ff-only origin main`, `npm ci --omit=dev`, `npm run check`, lalu merestart proses PM2 `discord-ai-bot` secara berurutan (mencegah dua sesi Discord login bersamaan) dan menyimpan state PM2 (`pm2 save`).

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


