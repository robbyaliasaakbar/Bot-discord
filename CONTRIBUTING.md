# Panduan Kontribusi (`CONTRIBUTING.md`)

Terima kasih sudah tertarik ikut mengembangkan **Aisyah Discord AI Bot**!  
Karena branch `main` pada repository ini terhubung langsung ke pipeline **auto-deploy ke server produksi (NAT VPS)** lewat GitHub Actions, setiap kontribusi **wajib mengikuti alur Pull Request (PR)** di bawah ini.

---

## 1. Aturan Utama Branch & Pull Request (Wajib)

1. **Dilarang keras `git push` atau commit langsung ke branch `main`.**
   - Setiap push yang masuk ke `main` akan langsung memicu `.github/workflows/deploy.yml` untuk memperbarui dan merestart bot yang sedang aktif di server.
2. **Semua perubahan wajib melewati Pull Request (PR):**
   - Fork repository ini (atau buat branch baru jika memiliki akses kolaborator).
   - Kerjakan perubahan di branch terpisah dari `main`.
   - Buka **Pull Request** mengarah ke branch `main`.
3. **Merge hanya dilakukan secara manual oleh pemilik repository (`@robbyaliasaakbar`):**
   - PR akan dicek terlebih dahulu oleh pemilik repository (review kode + hasil check CI) sebelum di-merge secara manual ke `main`.

---

## 2. Alur Kerja Git (Step-by-Step)

```bash
# 1. Pastikan berada di branch main terbaru
git checkout main
git pull origin main

# 2. Buat branch baru sesuai jenis perubahan
git checkout -b feat/nama-fitur-singkat
# Contoh lain: fix/bug-audio, docs/update-readme, test/tambah-unit-test

# 3. Lakukan perubahan kode, lalu wajib lolos pengecekan lokal
npm run check
npm test

# 4. Stage & commit dengan format yang jelas (lihat bagian Aturan Commit)
git add <file-yang-diubah>
git commit -m "feat: deskripsi singkat perubahan"

# 5. Push ke branch fitur (BUKAN main)
git push -u origin feat/nama-fitur-singkat
```

Setelah di-push, buka halaman repository di GitHub dan buat **Pull Request** dari branch kamu ke `main`.

---

## 3. Aturan Pesan Commit

Gunakan format **Conventional Commits** yang singkat, jelas, dan konsisten:

| Prefix | Kapan Dipakai | Contoh |
| :--- | :--- | :--- |
| `feat:` | Menambah fitur atau tool baru | `feat: tambah dukungan playlist spotify` |
| `fix:` | Memperbaiki bug atau error | `fix: cegah double-skip saat player idle` |
| `docs:` | Mengubah dokumentasi (`README.md`, `Changelog.md`, dll.) | `docs: perbarui panduan setup env` |
| `test:` | Menambah atau memperbaiki unit test | `test: tambah uji cooldown gambar` |
| `refactor:` | Merapikan kode tanpa mengubah perilaku fitur | `refactor: pisah helper validasi url` |
| `ci:` | Mengubah workflow GitHub Actions | `ci: tambah validasi PR pada workflow` |
| `chore:` | Update dependensi atau housekeeping lainnya | `chore: update versi dependency` |

**Aturan tambahan commit:**
- Usahakan **1 commit = 1 fokus perubahan** yang rapi dan mudah di-review.
- Jangan membuat commit dengan pesan generik seperti `"update"`, `"fix"`, atau `"wip"` saat membuka PR.

---

## 4. Aturan Keamanan & Hal yang Dilarang di Commit

- **JANGAN PERNAH** meng-commit file rahasia atau konfigurasi lokal:
  - `.env`, `.env.local`, `prompt.md`, token Discord, API key AI, SSH key, maupun User ID pribadi.
  - Gunakan hanya `.env.example` dan `prompt.example.md` jika menambah variabel atau contoh prompt baru.
- **JANGAN PERNAH** meng-commit folder `node_modules/`, `bin/`, atau file log (`logs/`, `*.log`).
- **Jaga pagar keamanan kode:**
  - Tool admin/moderasi wajib tetap terkunci *fail-closed* oleh `BOT_ADMIN_USER_IDS`.
  - Aksi destruktif wajib tetap memakai konfirmasi tombol interaktif `Yes / No`.
  - Input URL dari member wajib melewati validasi anti-SSRF.

---

## 5. Checklist Sebelum Membuka Pull Request

Pastikan semua poin ini sudah terpenuhi sebelum mengajukan PR:

- [ ] Perubahan dikerjakan di branch terpisah (bukan langsung di `main`).
- [ ] `npm run check` lolos tanpa error syntax.
- [ ] `npm test` seluruh test lulus (dan menambah test baru jika menambah fitur/memperbaiki bug).
- [ ] Tidak ada token, API key, file `.env`, atau `prompt.md` yang ikut ter-stage.
- [ ] Jika ada perubahan fitur penting atau variabel `.env` baru, dokumentasi di `README.md`, `.env.example`, dan `Changelog.md` ikut diperbarui.
- [ ] Deskripsi PR menjelaskan **apa yang diubah**, **kenapa diubah**, dan **bagaimana cara mengetesnya**.

---

## 6. Lisensi Kontribusi

Dengan mengajukan Pull Request ke repository ini, kamu menyetujui bahwa kontribusimu akan dilisensikan di bawah **Apache License 2.0** sesuai berkas [`LICENSE`](./LICENSE).
