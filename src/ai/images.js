import net from 'node:net';
import OpenAI, { toFile } from 'openai';

function isAllowedRemoteImageUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  if (net.isIP(host) === 4) {
    const [a, b] = host.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
  }
  if (net.isIP(host) === 6 && (host === '::1' || host === '::' || host.startsWith('fe80:'))) {
    return false;
  }
  return true;
}

function createImageClient({ baseURL, apiKey, timeoutMs = 90_000 }) {
  return new OpenAI({
    apiKey: apiKey || process.env.OPENAI_IMAGE_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim(),
    baseURL: (
      baseURL ||
      process.env.OPENAI_IMAGE_BASE_URL?.trim() ||
      process.env.OPENAI_BASE_URL?.trim() ||
      'https://api.openai.com/v1'
    ).replace(/\/+$/, ''),
    timeout: timeoutMs,
    maxRetries: 0,
  });
}

function extFromMime(mime) {
  switch (String(mime || '').toLowerCase()) {
    case 'image/jpeg':
    case 'image/jpg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    default:
      return 'png';
  }
}

async function resolveImageEntryToBuffer(entry, fetchFn = fetch) {
  if (!entry) return null;

  if (entry.b64_json) {
    return {
      buffer: Buffer.from(entry.b64_json, 'base64'),
      ext: 'png',
      revisedPrompt: entry.revised_prompt || null,
    };
  }

  if (entry.url) {
    const dataMatch = String(entry.url).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
    if (dataMatch) {
      return {
        buffer: Buffer.from(dataMatch[2], 'base64'),
        ext: extFromMime(dataMatch[1]),
        revisedPrompt: entry.revised_prompt || null,
      };
    }

    if (!isAllowedRemoteImageUrl(entry.url)) {
      throw new Error('URL gambar dari provider tidak diizinkan.');
    }

    const res = await fetchFn(entry.url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      throw new Error(`Gagal mengunduh hasil gambar dari provider (HTTP ${res.status}).`);
    }
    const contentType = res.headers?.get?.('content-type') || 'image/png';
    const arr = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arr),
      ext: extFromMime(contentType.split(';')[0].trim()),
      revisedPrompt: entry.revised_prompt || null,
    };
  }

  return null;
}

async function extractImageFromChatResponse(completion, fetchFn = fetch) {
  const msg = completion?.choices?.[0]?.message;
  if (!msg) return null;

  // Beberapa proxy OpenAI-compatible menaruh gambar di message.images atau content array
  if (Array.isArray(msg.images)) {
    for (const img of msg.images) {
      const url = img?.image_url?.url || img?.url;
      if (url) {
        const resolved = await resolveImageEntryToBuffer({ url }, fetchFn);
        if (resolved) return resolved;
      }
    }
  }

  if (Array.isArray(msg.content)) {
    for (const part of msg.content) {
      if (part?.type === 'image_url' && part.image_url?.url) {
        const resolved = await resolveImageEntryToBuffer({ url: part.image_url.url }, fetchFn);
        if (resolved) return resolved;
      }
      if (part?.b64_json) {
        const resolved = await resolveImageEntryToBuffer({ b64_json: part.b64_json }, fetchFn);
        if (resolved) return resolved;
      }
    }
  }

  const text = typeof msg.content === 'string' ? msg.content : '';
  const dataUriMatch = text.match(/data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)/);
  if (dataUriMatch) {
    return {
      buffer: Buffer.from(dataUriMatch[2].replace(/\s+/g, ''), 'base64'),
      ext: extFromMime(dataUriMatch[1]),
      revisedPrompt: null,
    };
  }

  const mdUrlMatch = text.match(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/);
  if (mdUrlMatch) {
    return resolveImageEntryToBuffer({ url: mdUrlMatch[1] }, fetchFn);
  }

  return null;
}

function shouldFallbackToChat(err) {
  const status = err?.status;
  if ([404, 405, 501].includes(status)) return true;
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('not found') ||
    msg.includes('unsupported') ||
    msg.includes('unknown endpoint') ||
    msg.includes('not implemented')
  );
}

export async function generateImageWithProvider({
  prompt,
  size = '1024x1024',
  model,
  baseURL,
  apiKey,
  timeoutMs = 90_000,
  client,
  fetchFn = fetch,
}) {
  const activeClient = client || createImageClient({ baseURL, apiKey, timeoutMs });
  const activeModel =
    model ||
    process.env.OPENAI_IMAGE_MODEL?.trim() ||
    process.env.OPENAI_MODEL?.trim();

  if (!activeModel) {
    throw new Error('Layanan gambarnya belum disetting nih.');
  }

  try {
    const response = await activeClient.images.generate({
      model: activeModel,
      prompt,
      n: 1,
      ...(size && size !== 'auto' ? { size } : {}),
    });

    const resolved = await resolveImageEntryToBuffer(response?.data?.[0], fetchFn);
    if (resolved) return resolved;
    throw new Error('Provider tidak mengembalikan data gambar.');
  } catch (err) {
    if (!shouldFallbackToChat(err)) {
      throw new Error(
        `Provider gagal membuat gambar: ${err?.message || 'endpoint images tidak tersedia'}`
      );
    }

    const chatRes = await activeClient.chat.completions.create({
      model: activeModel,
      messages: [
        {
          role: 'user',
          content: `Generate an image matching this description: ${prompt}`,
        },
      ],
    });

    const extracted = await extractImageFromChatResponse(chatRes, fetchFn);
    if (extracted) return extracted;

    const textNote =
      typeof chatRes?.choices?.[0]?.message?.content === 'string'
        ? chatRes.choices[0].message.content.slice(0, 180)
        : '';
    throw new Error(
      `Provider saat ini belum mengembalikan output gambar${textNote ? ` (${textNote})` : ''}.`
    );
  }
}

export async function editImageWithProvider({
  imageBuffer,
  mimeType = 'image/png',
  filename = 'image.png',
  prompt,
  model,
  baseURL,
  apiKey,
  timeoutMs = 90_000,
  client,
  fetchFn = fetch,
}) {
  const activeClient = client || createImageClient({ baseURL, apiKey, timeoutMs });
  const activeModel =
    model ||
    process.env.OPENAI_IMAGE_MODEL?.trim() ||
    process.env.OPENAI_MODEL?.trim();

  if (!activeModel) {
    throw new Error('Layanan gambarnya belum disetting nih.');
  }

  try {
    const imageFile = await toFile(imageBuffer, filename, { type: mimeType });
    const response = await activeClient.images.edit({
      model: activeModel,
      image: imageFile,
      prompt,
    });

    const resolved = await resolveImageEntryToBuffer(response?.data?.[0], fetchFn);
    if (resolved) return resolved;
    throw new Error('Provider tidak mengembalikan data gambar hasil edit.');
  } catch (err) {
    if (!shouldFallbackToChat(err)) {
      throw new Error(
        `Provider gagal mengedit gambar: ${err?.message || 'endpoint images.edit tidak tersedia'}`
      );
    }

    const dataUrl = `data:${mimeType};base64,${imageBuffer.toString('base64')}`;
    const chatRes = await activeClient.chat.completions.create({
      model: activeModel,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: `Edit this image: ${prompt}` },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        },
      ],
    });

    const extracted = await extractImageFromChatResponse(chatRes, fetchFn);
    if (extracted) return extracted;

    const textNote =
      typeof chatRes?.choices?.[0]?.message?.content === 'string'
        ? chatRes.choices[0].message.content.slice(0, 180)
        : '';
    throw new Error(
      `Provider saat ini belum mendukung edit gambar${textNote ? ` (${textNote})` : ''}.`
    );
  }
}
