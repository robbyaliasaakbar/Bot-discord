import path from 'node:path';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import mammoth from 'mammoth';
import { extractText as extractPdfText } from 'unpdf';

export const MAX_IMAGES_PER_MESSAGE = 4;
export const MAX_FILES_PER_MESSAGE = 4;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_EXTRACTED_TEXT_CHARS = 15_000;
export const MAX_OUTPUT_FILE_BYTES = 2 * 1024 * 1024; // 2 MB

const SUPPORTED_RASTER_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const SUPPORTED_RASTER_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const BLOCKED_OUTPUT_EXTS = new Set([
  '.exe',
  '.msi',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.pif',
  '.vbs',
  '.dll',
]);

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function isAllowedDiscordAttachmentUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === 'cdn.discordapp.com' ||
    host === 'media.discordapp.net' ||
    host.endsWith('.discordapp.com') ||
    host.endsWith('.discordapp.net')
  );
}

export function normalizeImageMimeType(name, contentType) {
  const mime = String(contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (mime === 'image/jpg') return 'image/jpeg';
  if (SUPPORTED_RASTER_IMAGE_MIMES.has(mime)) return mime;

  const ext = path.extname(String(name || '')).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return null;
  }
}

export function isRasterImageAttachment({ name, contentType }) {
  const ext = path.extname(String(name || '')).toLowerCase();
  const mime = String(contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  // SVG dikirim sebagai file teks/XML agar bisa dibaca & diedit isinya
  if (ext === '.svg' || mime === 'image/svg+xml') return false;

  return SUPPORTED_RASTER_IMAGE_EXTS.has(ext) || SUPPORTED_RASTER_IMAGE_MIMES.has(mime);
}

export function isMostlyTextBuffer(buffer) {
  if (!buffer || buffer.length === 0) return true;
  const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
  let suspicious = 0;

  for (const byte of sample) {
    if (byte === 0) return false;
    if (byte < 7 || (byte > 13 && byte < 32) || byte === 127) {
      suspicious += 1;
    }
  }

  return suspicious / sample.length < 0.1;
}

function extractReadableStringsFromLegacyDoc(buffer) {
  // Ekstraksi fallback sederhana untuk file .doc (OLE2 biner lama)
  const latin = buffer.toString('latin1');
  const asciiMatches = latin.match(/[\x20-\x7E\r\n\t]{6,}/g) || [];
  const utf16Text = buffer.toString('utf16le');
  const utf16Matches = utf16Text.match(/[\p{L}\p{N}\p{P}\p{Zs}\r\n]{8,}/gu) || [];

  const combined = [...utf16Matches, ...asciiMatches]
    .map((s) => s.trim())
    .filter((s) => s.length >= 6 && !/^Root Entry|WordDocument|SummaryInformation$/i.test(s));

  const deduped = [...new Set(combined)].join('\n').trim();
  return deduped;
}

function truncateExtractedText(text) {
  const cleaned = String(text || '').replace(/\r\n/g, '\n').trim();
  if (cleaned.length <= MAX_EXTRACTED_TEXT_CHARS) {
    return { text: cleaned, truncated: false };
  }
  return {
    text: `${cleaned.slice(0, MAX_EXTRACTED_TEXT_CHARS)}\n\n[...isi file dipotong di ${MAX_EXTRACTED_TEXT_CHARS.toLocaleString('id-ID')} karakter...]`,
    truncated: true,
  };
}

export async function extractTextFromBuffer(buffer, { name = 'file.txt', contentType = '' } = {}) {
  const ext = path.extname(name).toLowerCase();
  const mime = String(contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  // 1. PDF
  if (ext === '.pdf' || mime === 'application/pdf') {
    const result = await extractPdfText(new Uint8Array(buffer), { mergePages: true });
    const rawText = Array.isArray(result.text) ? result.text.join('\n') : String(result.text || '');
    const trimmed = rawText.trim();
    if (!trimmed) {
      return {
        kind: 'pdf',
        pages: result.totalPages || 0,
        text: '(PDF berhasil dibuka, tetapi tidak ada teks yang bisa diekstrak karena kemungkinan berisi gambar hasil scan.)',
        truncated: false,
      };
    }
    const { text, truncated } = truncateExtractedText(trimmed);
    return {
      kind: 'pdf',
      pages: result.totalPages || 0,
      text,
      truncated,
    };
  }

  // 2. DOCX (Office Open XML)
  if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const result = await mammoth.extractRawText({ buffer });
    const trimmed = String(result?.value || '').trim();
    if (!trimmed) {
      return {
        kind: 'docx',
        text: '(Dokumen .docx kosong atau hanya berisi media tanpa teks.)',
        truncated: false,
      };
    }
    const { text, truncated } = truncateExtractedText(trimmed);
    return { kind: 'docx', text, truncated };
  }

  // 3. DOC (bisa berupa .doc lama atau file .docx yang dinamai .doc)
  if (ext === '.doc' || mime === 'application/msword') {
    const isZipDocx = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;
    if (isZipDocx) {
      const result = await mammoth.extractRawText({ buffer });
      const { text, truncated } = truncateExtractedText(result?.value || '');
      return { kind: 'docx', text: text || '(Dokumen kosong.)', truncated };
    }
    const legacyText = extractReadableStringsFromLegacyDoc(buffer);
    if (!legacyText) {
      return {
        kind: 'doc',
        text: '(File .doc biner lama tidak memiliki teks yang bisa diekstrak dengan bersih. Jika memungkinkan, simpan ulang sebagai .docx atau .pdf.)',
        truncated: false,
      };
    }
    const { text, truncated } = truncateExtractedText(legacyText);
    return { kind: 'doc', text, truncated };
  }

  // 4. File teks / kode / markdown / json / csv / xml / svg / ekstensi lain apa pun yang berbasis teks
  if (!isMostlyTextBuffer(buffer)) {
    return {
      kind: 'binary',
      text: `(File biner "${name}", ukuran ${formatBytes(buffer.length)}, bukan file teks yang bisa dibaca langsung.)`,
      truncated: false,
    };
  }

  const { text, truncated } = truncateExtractedText(buffer.toString('utf8'));
  return {
    kind: 'text',
    text: text || '(File kosong, 0 karakter.)',
    truncated,
  };
}

async function fetchBufferWithLimit(url, maxBytes, fetchFn = fetch) {
  const response = await fetchFn(url, {
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }

  const declaredLength = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error(`Ukuran file (${formatBytes(declaredLength)}) melebihi batas ${formatBytes(maxBytes)}.`);
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Ukuran file melebihi batas ${formatBytes(maxBytes)}.`);
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }

  const arr = await response.arrayBuffer();
  const buf = Buffer.from(arr);
  if (buf.length > maxBytes) {
    throw new Error(`Ukuran file (${formatBytes(buf.length)}) melebihi batas ${formatBytes(maxBytes)}.`);
  }
  return buf;
}

export async function downloadAndProcessAttachments(rawAttachments, { fetchFn = fetch } = {}) {
  const items = Array.isArray(rawAttachments)
    ? rawAttachments
    : rawAttachments
      ? [...rawAttachments.values()]
      : [];

  const images = [];
  const files = [];
  const warnings = [];

  for (const att of items) {
    if (!att?.url) continue;

    const name = String(att.name || 'lampiran');
    const contentType = att.contentType || '';
    const sourceLabel = att.sourceLabel || 'lampiran pesan';
    const isImage = isRasterImageAttachment({ name, contentType });

    if (isImage) {
      if (images.length >= MAX_IMAGES_PER_MESSAGE) {
        warnings.push(`Gambar "${name}" dilewati (maksimal ${MAX_IMAGES_PER_MESSAGE} gambar per pesan).`);
        continue;
      }
      if (typeof att.size === 'number' && att.size > MAX_IMAGE_BYTES) {
        warnings.push(`Gambar "${name}" terlalu besar (${formatBytes(att.size)}, maks ${formatBytes(MAX_IMAGE_BYTES)}).`);
        continue;
      }
    } else {
      if (files.length >= MAX_FILES_PER_MESSAGE) {
        warnings.push(`File "${name}" dilewati (maksimal ${MAX_FILES_PER_MESSAGE} file per pesan).`);
        continue;
      }
      if (typeof att.size === 'number' && att.size > MAX_FILE_BYTES) {
        warnings.push(`File "${name}" terlalu besar (${formatBytes(att.size)}, maks ${formatBytes(MAX_FILE_BYTES)}).`);
        continue;
      }
    }

    if (!isAllowedDiscordAttachmentUrl(att.url)) {
      warnings.push(`Lampiran "${name}" dilewati karena URL tidak berasal dari CDN Discord.`);
      continue;
    }

    try {
      const limit = isImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
      const buffer = await fetchBufferWithLimit(att.url, limit, fetchFn);

      if (isImage) {
        const mimeType = normalizeImageMimeType(name, contentType) || 'image/png';
        images.push({
          name,
          mimeType,
          size: buffer.length,
          buffer,
          dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
          sourceLabel,
        });
      } else {
        const extracted = await extractTextFromBuffer(buffer, { name, contentType });
        files.push({
          name,
          contentType,
          size: buffer.length,
          sourceLabel,
          ...extracted,
        });
      }
    } catch (err) {
      warnings.push(`Gagal membaca lampiran "${name}": ${err?.message || 'error tidak diketahui'}.`);
    }
  }

  return { images, files, warnings };
}

export function sanitizeOutputFilename(rawName) {
  const base = path.basename(String(rawName || '').trim())
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '-')
    .replace(/^\.+/, '')
    .trim();

  let safe = base || 'hasil-edit.txt';
  if (safe.length > 100) {
    const ext = path.extname(safe);
    safe = `${safe.slice(0, 100 - ext.length)}${ext}`;
  }

  const ext = path.extname(safe).toLowerCase();
  if (!ext) {
    safe = `${safe}.txt`;
  } else if (BLOCKED_OUTPUT_EXTS.has(ext)) {
    safe = `${safe}.txt`;
  }

  return safe;
}

export async function buildDocxBufferFromText(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const children = [];

  for (const line of lines) {
    if (line.startsWith('### ')) {
      children.push(
        new Paragraph({
          text: line.slice(4).trim(),
          heading: HeadingLevel.HEADING_3,
        })
      );
    } else if (line.startsWith('## ')) {
      children.push(
        new Paragraph({
          text: line.slice(3).trim(),
          heading: HeadingLevel.HEADING_2,
        })
      );
    } else if (line.startsWith('# ')) {
      children.push(
        new Paragraph({
          text: line.slice(2).trim(),
          heading: HeadingLevel.HEADING_1,
        })
      );
    } else if (line.trim() === '') {
      children.push(new Paragraph({ text: '' }));
    } else {
      children.push(
        new Paragraph({
          children: [new TextRun(line)],
        })
      );
    }
  }

  const doc = new Document({
    sections: [{ children: children.length > 0 ? children : [new Paragraph('')] }],
  });
  return Packer.toBuffer(doc);
}
