// @ts-check
/**
 * Zero-dependency Attachment Store & Local Document Text Extractor for QuestionFlow.
 *
 * Supports StepFun & DeepSeek compatible attachment formats:
 *  - Images   : PNG, JPG/JPEG, GIF, WebP (<= 10 MB)
 *  - Text/Code: TXT, MD, CSV, TSV, JSON, YAML, XML, HTML, CSS, JS/TS, PY, JAVA, GO, RS, C/C++, SQL, SH (<= 5 MB)
 *  - Rich Docs: PDF, DOCX, PPTX, XLSX (<= 15 MB; zero-dependency ZIP+XML & basic PDF text fallback)
 */

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_BYTES = 5 * 1024 * 1024;
const MAX_DOC_BYTES = 15 * 1024 * 1024;
const MAX_EXTRACTED_CHARS = 24000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;

export const SUPPORTED_IMAGE_EXTS = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

export const SUPPORTED_DOC_EXTS = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

export const SUPPORTED_TEXT_EXTS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.csv',
  '.tsv',
  '.json',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.sql',
  '.sh',
  '.toml',
  '.ini',
  '.log',
]);

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'text/csv': '.csv',
  'application/json': '.json',
};

const ATT_ID_RE = /^att_[a-zA-Z0-9_-]{6,40}$/;

function makeError(code, message) {
  const err = new Error(message);
  // @ts-ignore
  err.code = code;
  return err;
}

/**
 * Decode common XML entities.
 * @param {string} s
 */
function decodeXmlEntities(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(Number.parseInt(h, 16)));
}

/**
 * Minimal zero-dependency ZIP archive reader for `.docx` / `.pptx` / `.xlsx`.
 * @param {Buffer} buf
 * @returns {Map<string, Buffer>}
 */
export function extractZipEntries(buf) {
  /** @type {Map<string, Buffer>} */
  const entries = new Map();
  if (!Buffer.isBuffer(buf) || buf.length < 22) return entries;

  // Locate End of Central Directory (EOCD signature 0x06054b50)
  const searchStart = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= searchStart; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return entries;

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;
  let totalDecompressed = 0;

  for (let i = 0; i < totalEntries && cursor + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (uncompSize > MAX_ZIP_UNCOMPRESSED_BYTES || totalDecompressed + uncompSize > MAX_ZIP_UNCOMPRESSED_BYTES) {
      continue;
    }
    if (localHeaderOffset + 30 > buf.length) continue;
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) continue;

    const rawSlice = buf.subarray(dataStart, dataEnd);
    try {
      if (method === 0) {
        entries.set(name, rawSlice);
        totalDecompressed += rawSlice.length;
      } else if (method === 8) {
        const inflated = inflateRawSync(rawSlice);
        if (totalDecompressed + inflated.length <= MAX_ZIP_UNCOMPRESSED_BYTES) {
          entries.set(name, inflated);
          totalDecompressed += inflated.length;
        }
      }
    } catch {
      // Skip malformed zip entry
    }
  }
  return entries;
}

/**
 * Extract plain text from Office Open XML (`.docx`, `.pptx`, `.xlsx`).
 * @param {Buffer} buf
 * @param {'.docx' | '.pptx' | '.xlsx'} ext
 */
export function extractOfficeXmlText(buf, ext) {
  const entries = extractZipEntries(buf);
  if (entries.size === 0) return '';

  if (ext === '.docx') {
    const docXml = entries.get('word/document.xml')?.toString('utf8') || '';
    if (!docXml) return '';
    return decodeXmlEntities(
      docXml
        .replace(/<w:tab\b[^>]*\/>/g, '\t')
        .replace(/<w:br\b[^>]*\/>/g, '\n')
        .replace(/<\/w:p>/g, '\n')
        .replace(/<\/w:tr>/g, '\n')
        .replace(/<\/w:tc>/g, '\t')
        .replace(/<[^>]+>/g, ''),
    )
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, MAX_EXTRACTED_CHARS);
  }

  if (ext === '.pptx') {
    const slideNames = Array.from(entries.keys())
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)/i)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)/i)?.[1] || 0);
        return na - nb;
      });
    const parts = slideNames
      .map((name, idx) => {
        const xml = entries.get(name)?.toString('utf8') || '';
        const text = decodeXmlEntities(
          xml
            .replace(/<\/a:p>/g, '\n')
            .replace(/<a:br\b[^>]*\/>/g, '\n')
            .replace(/<[^>]+>/g, ''),
        )
          .replace(/\n{3,}/g, '\n\n')
          .trim();
        return text ? `[第 ${idx + 1} 页]\n${text}` : '';
      })
      .filter(Boolean);
    return parts.join('\n\n').slice(0, MAX_EXTRACTED_CHARS);
  }

  if (ext === '.xlsx') {
    const sharedXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
    /** @type {string[]} */
    const sharedStrings = [];
    for (const m of sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
      const text = decodeXmlEntities(m[1].replace(/<[^>]+>/g, ''));
      sharedStrings.push(text);
    }
    const sheets = Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    const out = [];
    for (let sIdx = 0; sIdx < sheets.length; sIdx++) {
      const sheetXml = entries.get(sheets[sIdx])?.toString('utf8') || '';
      const rowTexts = [];
      for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const cm of rm[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
          const attrs = cm[1] || '';
          const inner = cm[2] || '';
          const isShared = /\bt="s"/.test(attrs);
          const isInline = /\bt="inlineStr"/.test(attrs);
          if (isInline) {
            cells.push(decodeXmlEntities(inner.replace(/<[^>]+>/g, '')).trim());
          } else {
            const vMatch = inner.match(/<v>([\s\S]*?)<\/v>/);
            if (!vMatch) continue;
            const rawV = vMatch[1].trim();
            if (isShared) {
              cells.push(sharedStrings[Number(rawV)] ?? rawV);
            } else {
              cells.push(decodeXmlEntities(rawV));
            }
          }
        }
        if (cells.some(Boolean)) rowTexts.push(cells.join('\t'));
      }
      if (rowTexts.length > 0) {
        out.push(`[工作表 ${sIdx + 1}]\n${rowTexts.join('\n')}`);
      }
    }
    return out.join('\n\n').slice(0, MAX_EXTRACTED_CHARS);
  }

  return '';
}

/**
 * Unescape PDF literal string `(...)`.
 * @param {string} raw
 */
function unescapePdfLiteral(raw) {
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

/**
 * Basic zero-dependency PDF text stream extractor (fallback when provider does not support `/files`).
 * @param {Buffer} buf
 */
export function extractBasicPdfText(buf) {
  const latin = buf.toString('latin1');
  /** @type {string[]} */
  const chunks = [];

  const scanContent = (content) => {
    for (const bt of content.matchAll(/BT([\s\S]*?)ET/g)) {
      const seg = bt[1];
      for (const m of seg.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
        chunks.push(unescapePdfLiteral(m[1]));
      }
      for (const arr of seg.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
        const parts = [];
        for (const lit of arr[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
          parts.push(unescapePdfLiteral(lit[1]));
        }
        if (parts.length) chunks.push(parts.join(''));
      }
    }
  };

  // Scan uncompressed streams & inflate FlateDecode streams
  const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match;
  while ((match = streamRe.exec(latin)) !== null) {
    const startIdx = match.index + match[0].indexOf('\n') + 1;
    const bodyLen = match[1].length;
    const rawSlice = buf.subarray(startIdx, startIdx + bodyLen);
    const headerBefore = latin.slice(Math.max(0, match.index - 220), match.index);
    if (/\/FlateDecode\b/.test(headerBefore)) {
      try {
        const inflated = inflateSync(rawSlice).toString('latin1');
        scanContent(inflated);
      } catch {
        // Ignore non-standard compressed streams
      }
    } else {
      scanContent(match[1]);
    }
    if (chunks.join('\n').length >= MAX_EXTRACTED_CHARS) break;
  }

  // Fallback scan directly if PDF uses inline text blocks without streams
  if (chunks.length === 0) {
    scanContent(latin);
  }

  return chunks
    .join('\n')
    .replace(/[^\x09\x0a\x0d\x20-\x7e\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_EXTRACTED_CHARS);
}

/**
 * Inspect filename & MIME to classify attachment into `image`, `text`, or `document`.
 * @param {string} rawName
 * @param {string} rawMime
 */
export function classifyAttachment(rawName, rawMime) {
  const cleanName = String(rawName || 'attachment')
    .replace(/[\\/\r\n\0]/g, '_')
    .trim()
    .slice(0, 120) || 'attachment';
  let ext = extname(cleanName).toLowerCase();
  const mimeLower = String(rawMime || '').split(';')[0].trim().toLowerCase();
  if (!ext && MIME_TO_EXT[mimeLower]) {
    ext = MIME_TO_EXT[mimeLower];
  }

  if (ext in SUPPORTED_IMAGE_EXTS) {
    return {
      name: cleanName,
      ext,
      kind: /** @type {'image'} */ ('image'),
      mimeType: SUPPORTED_IMAGE_EXTS[ext],
      maxBytes: MAX_IMAGE_BYTES,
    };
  }
  if (ext in SUPPORTED_DOC_EXTS) {
    return {
      name: cleanName,
      ext,
      kind: /** @type {'document'} */ ('document'),
      mimeType: SUPPORTED_DOC_EXTS[ext],
      maxBytes: MAX_DOC_BYTES,
    };
  }
  if (SUPPORTED_TEXT_EXTS.has(ext) || mimeLower.startsWith('text/')) {
    return {
      name: cleanName,
      ext: ext || '.txt',
      kind: /** @type {'text'} */ ('text'),
      mimeType: mimeLower || 'text/plain; charset=utf-8',
      maxBytes: MAX_TEXT_BYTES,
    };
  }

  throw makeError(
    'INVALID_ARGUMENTS',
    `暂不支持该附件类型（${ext || mimeLower || '未知'}）。支持图片（PNG/JPG/GIF/WebP）、文档（PDF/DOCX/PPTX/XLSX）及常见文本与代码文件。`,
  );
}

/**
 * Format extracted attachment text into a clean `<attached_files>` block for prompt compilation.
 * @param {Array<{ meta: any, filePath?: string }>} items
 * @param {{ includeImageHint?: boolean }} [opts]
 */
export function formatAttachmentsTextBlock(items, opts = {}) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const sections = [];
  for (const item of items) {
    const meta = item.meta;
    if (!meta) continue;
    if (meta.kind === 'image') {
      if (opts.includeImageHint) {
        const pathNote = item.filePath ? `（本地路径：${item.filePath}）` : '';
        sections.push(`[图片附件：${meta.name}，类型 ${meta.mimeType}${pathNote}]`);
      }
      continue;
    }
    const text = String(meta.extractedText || '').trim();
    if (text) {
      sections.push(
        `<attached_file name="${meta.name}" kind="${meta.kind}">\n${text}\n</attached_file>`,
      );
    } else {
      sections.push(
        `<attached_file name="${meta.name}" kind="${meta.kind}">（二进制文档，如当前模型未启用原生文件解析，请结合用户说明回答或建议切换 DeepSeek / StepFun / 图片截图）</attached_file>`,
      );
    }
  }
  if (sections.length === 0) return '';
  return `<attached_files>\n${sections.join('\n\n')}\n</attached_files>`;
}

/**
 * Create an actor-scoped Attachment Store under `<dataDir>/uploads`.
 * @param {string} dataDir
 */
export function createAttachmentStore(dataDir) {
  const uploadsDir = join(dataDir, 'uploads');

  async function ensureDir() {
    await mkdir(uploadsDir, { recursive: true });
  }

  /** @param {string} attId */
  function assertAttId(attId) {
    if (typeof attId !== 'string' || !ATT_ID_RE.test(attId)) {
      throw makeError('INVALID_ARGUMENTS', '无效的附件 ID');
    }
  }

  /**
   * Persist an uploaded base64 attachment and extract local text when applicable.
   * @param {{ name: string, mimeType?: string, dataBase64: string }} input
   */
  async function saveBase64(input) {
    const info = classifyAttachment(input?.name || 'file', input?.mimeType || '');
    const rawB64 = String(input?.dataBase64 || '')
      .replace(/^data:[^;]+;base64,/i, '')
      .replace(/\s+/g, '');
    if (!rawB64) {
      throw makeError('INVALID_ARGUMENTS', '附件内容不能为空');
    }
    const buf = Buffer.from(rawB64, 'base64');
    if (buf.length === 0) {
      throw makeError('INVALID_ARGUMENTS', '附件内容解码为空');
    }
    if (buf.length > info.maxBytes) {
      const mb = Math.round(info.maxBytes / (1024 * 1024));
      throw makeError('PAYLOAD_TOO_LARGE', `附件「${info.name}」超过 ${mb} MB 上限`);
    }

    let extractedText = '';
    if (info.kind === 'text') {
      extractedText = buf.toString('utf8').replace(/\0/g, '').trim().slice(0, MAX_EXTRACTED_CHARS);
    } else if (info.kind === 'document') {
      if (info.ext === '.docx' || info.ext === '.pptx' || info.ext === '.xlsx') {
        extractedText = extractOfficeXmlText(buf, info.ext);
      } else if (info.ext === '.pdf') {
        extractedText = extractBasicPdfText(buf);
      }
    }

    await ensureDir();
    const id = `att_${randomBytes(8).toString('hex')}`;
    const binPath = join(uploadsDir, `${id}.bin`);
    const metaPath = join(uploadsDir, `${id}.json`);
    const meta = {
      id,
      name: info.name,
      ext: info.ext,
      kind: info.kind,
      mimeType: info.mimeType,
      sizeBytes: buf.length,
      extractedText,
      hasExtractedText: Boolean(extractedText),
      createdAtMs: Date.now(),
    };

    const tmpBin = `${binPath}.${Date.now()}.tmp`;
    const tmpMeta = `${metaPath}.${Date.now()}.tmp`;
    await writeFile(tmpBin, buf);
    await rename(tmpBin, binPath);
    await writeFile(tmpMeta, JSON.stringify(meta, null, 2), 'utf8');
    await rename(tmpMeta, metaPath);

    return toPublicSummary(meta);
  }

  /** @param {any} meta */
  function toPublicSummary(meta) {
    return {
      id: meta.id,
      name: meta.name,
      kind: meta.kind,
      mimeType: meta.mimeType,
      sizeBytes: meta.sizeBytes,
      hasExtractedText: Boolean(meta.hasExtractedText || meta.extractedText),
      previewUrl: `/api/attachments/${meta.id}`,
      createdAtMs: meta.createdAtMs,
    };
  }

  /**
   * Read stored attachment metadata + binary path.
   * @param {string} attId
   */
  async function getAttachment(attId) {
    assertAttId(attId);
    const metaPath = join(uploadsDir, `${attId}.json`);
    const binPath = join(uploadsDir, `${attId}.bin`);
    try {
      const meta = JSON.parse(await readFile(metaPath, 'utf8'));
      if (!meta || meta.id !== attId) return null;
      return {
        meta,
        summary: toPublicSummary(meta),
        filePath: binPath,
        readBuffer: () => readFile(binPath),
      };
    } catch {
      return null;
    }
  }

  /**
   * Resolve up to 4 attachments by ID.
   * @param {readonly string[] | undefined | null} ids
   */
  async function resolveAttachments(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return [];
    const unique = Array.from(new Set(ids.filter((id) => typeof id === 'string' && ATT_ID_RE.test(id)))).slice(
      0,
      4,
    );
    const results = [];
    for (const id of unique) {
      const item = await getAttachment(id);
      if (item) results.push(item);
    }
    return results;
  }

  return {
    saveBase64,
    getAttachment,
    resolveAttachments,
  };
}
