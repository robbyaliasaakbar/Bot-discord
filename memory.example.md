# Memori Khusus Bot (Terpisah dari `prompt.md`)

File ini menyimpan catatan memori jangka panjang bot (seperti nama panggilan member, info komunitas, jadwal, atau fakta penting).  
Kamu bisa mengedit file ini langsung kapan saja — bot otomatis menyinkronkan perubahan ke `data/memory.json`, dan hanya membaca data terstruktur dari `data/memory.json`.

Format baris terstruktur:
`- [id:mem_contoh] (category:member | user_id:123456789012345678 | lock:super_admin) Isi catatan memori`

> Catatan: Baris bullet biasa (`- isi catatan`) yang kamu tulis manual juga otomatis terbaca dan diberi `lock:super_admin`. Jika menyebut `<@user_id>`, otomatis dikaitkan ke `user_id` tersebut agar bot tetap kenal walau member mengganti nickname.

## Global (Semua Server)

## Server (Isi ID Server Discord)
