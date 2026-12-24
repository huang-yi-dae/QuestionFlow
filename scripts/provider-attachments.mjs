// @ts-check
/**
 * Multimodal & Document Attachment Adapter for OpenAI-Compatible Web Providers
 * (StepFun, DeepSeek, TokenDance, Gemini, OpenAI, Custom OpenAI-Compatible APIs).
 *
 * - Images (`PNG`/`JPG`/`GIF`/`WebP`): encoded as standard OpenAI `image_url` base64 data URLs.
 * - Rich Docs (`PDF`/`DOCX`/`PPTX`/`XLSX`):
 *     1) DeepSeek -> attempts native `POST {baseUrl}/files` (`rich_layout_recognition` / `user_data`)
 *        and passes `{ type: 'file', file: { file_id } }`; falls back to local extracted text on error.
 *     2) StepFun  -> attempts native `POST {baseUrl}/files` (`purpose=file-extract`) +
 *        `GET {baseUrl}/files/{id}/content`; falls back to local extracted text on error.
 *     3) Other providers -> embeds locally extracted text seamlessly.
 * - Plain text / code files -> embedded as `<attached_file>` text blocks (100% universal).
 */

/**
 * Upload a rich document to DeepSeek's Files API (`POST /files`).
 * @param {{ baseUrl: string, apiKey: string, name: string, mimeType: string, ext: string, buffer: Buffer, fetchImpl: typeof fetch }} params
 * @returns {Promise<string | null>}
 */
async function uploadToDeepSeekFiles({ baseUrl, apiKey, name, mimeType, ext, buffer, fetchImpl }) {
  try {
    const form = new FormData();
    const purpose = ext === '.xlsx' ? 'user_data' : 'rich_layout_recognition';
    form.append('purpose', purpose);
    form.append('file', new Blob([buffer], { type: mimeType || 'application/octet-stream' }), name);

    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/files`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) return null;
    const json = await res.json().catch(() => ({}));
    return typeof json?.id === 'string' && json.id ? json.id : null;
  } catch {
    return null;
  }
}

/**
 * Upload a rich document to StepFun's Files API (`purpose=file-extract`) and fetch extracted text.
 * @param {{ baseUrl: string, apiKey: string, name: string, mimeType: string, buffer: Buffer, fetchImpl: typeof fetch }} params
 * @returns {Promise<string | null>}
 */
async function extractViaStepFunFiles({ baseUrl, apiKey, name, mimeType, buffer, fetchImpl }) {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  try {
    const form = new FormData();
    form.append('purpose', 'file-extract');
    form.append('file', new Blob([buffer], { type: mimeType || 'application/octet-stream' }), name);

    const uploadRes = await fetchImpl(`${cleanBase}/files`, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(20000),
    });
    if (!uploadRes.ok) return null;
    const uploaded = await uploadRes.json().catch(() => ({}));
    const fileId = typeof uploaded?.id === 'string' ? uploaded.id : '';
    if (!fileId) return null;

    const contentRes = await fetchImpl(`${cleanBase}/files/${encodeURIComponent(fileId)}/content`, {
      method: 'GET',
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!contentRes.ok) return null;
    const text = (await contentRes.text()).trim();
    if (!text) return null;
    // StepFun sometimes wraps extracted text in JSON `{ content: "..." }`
    if (text.startsWith('{')) {
      try {
        const parsed = JSON.parse(text);
        if (typeof parsed?.content === 'string' && parsed.content.trim()) {
          return parsed.content.trim().slice(0, 24000);
        }
      } catch {}
    }
    return text.slice(0, 24000);
  } catch {
    return null;
  }
}

/**
 * Compile user prompt text + uploaded attachments into OpenAI-compatible `content`
 * (either plain string when text-only, or multimodal content array with `image_url` / `file`).
 *
 * @param {{
 *   text: string,
 *   attachments?: Array<{ meta: any, readBuffer: () => Promise<Buffer> }>,
 *   target: { providerId: string, baseUrl: string, apiKey: string, modelId: string, demo?: boolean },
 *   fetchImpl?: typeof fetch,
 * }} params
 * @returns {Promise<string | Array<any>>}
 */
export async function buildProviderUserMessageContent({
  text,
  attachments = [],
  target,
  fetchImpl = fetch,
}) {
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return text;
  }

  const baseLower = String(target.baseUrl || '').toLowerCase();
  const isDeepSeek =
    !target.demo && (target.providerId === 'deepseek' || baseLower.includes('deepseek.com'));
  const isStepFun =
    !target.demo && (target.providerId === 'stepfun' || baseLower.includes('stepfun.com'));

  /** @type {Array<any>} */
  const extraParts = [];
  /** @type {string[]} */
  const extraTextBlocks = [];

  for (const att of attachments) {
    const meta = att?.meta;
    if (!meta) continue;

    if (meta.kind === 'image') {
      if (target.demo) {
        extraTextBlocks.push(`[已附带图片：${meta.name}（演示模式）]`);
        continue;
      }
      const buf = await att.readBuffer();
      const dataUrl = `data:${meta.mimeType};base64,${buf.toString('base64')}`;
      extraParts.push({
        type: 'image_url',
        image_url: { url: dataUrl },
      });
      continue;
    }

    if (meta.kind === 'document' && !target.demo && target.baseUrl && target.apiKey) {
      const buf = await att.readBuffer();
      if (isDeepSeek) {
        const fileId = await uploadToDeepSeekFiles({
          baseUrl: target.baseUrl,
          apiKey: target.apiKey,
          name: meta.name,
          mimeType: meta.mimeType,
          ext: meta.ext,
          buffer: buf,
          fetchImpl,
        });
        if (fileId) {
          extraParts.push({
            type: 'file',
            file: { file_id: fileId },
          });
          continue;
        }
      } else if (isStepFun) {
        const extracted = await extractViaStepFunFiles({
          baseUrl: target.baseUrl,
          apiKey: target.apiKey,
          name: meta.name,
          mimeType: meta.mimeType,
          buffer: buf,
          fetchImpl,
        });
        if (extracted) {
          extraTextBlocks.push(
            `<attached_file name="${meta.name}" source="stepfun-file-extract">\n${extracted}\n</attached_file>`,
          );
          continue;
        }
      }
    }

    // Plain text / code OR local fallback for rich docs when provider doesn't support `/files`
    const fallbackText = String(meta.extractedText || '').trim();
    if (fallbackText) {
      extraTextBlocks.push(
        `<attached_file name="${meta.name}" kind="${meta.kind}">\n${fallbackText}\n</attached_file>`,
      );
    } else if (meta.kind === 'document') {
      extraTextBlocks.push(
        `<attached_file name="${meta.name}" kind="document">（未能从该文档提取纯文本，若为扫描版 PDF 建议截图上传图片或切换支持原生文件解析的 DeepSeek / StepFun 模型）</attached_file>`,
      );
    }
  }

  const finalText =
    extraTextBlocks.length > 0
      ? `<attached_files>\n${extraTextBlocks.join('\n\n')}\n</attached_files>\n\n${text}`
      : text;

  if (extraParts.length === 0) {
    return finalText;
  }

  return [{ type: 'text', text: finalText }, ...extraParts];
}
