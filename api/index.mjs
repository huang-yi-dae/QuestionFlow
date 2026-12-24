// @ts-check
/**
 * Vercel Serverless Function unified entrypoint for QuestionFlow.
 *
 * Reuses a warm module-level `createWebHandler()` instance across invocations
 * and persists state to Neon PostgreSQL when `DATABASE_URL` is configured.
 */

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWebHandler } from '../scripts/web-server.mjs';

/** @type {Promise<Awaited<ReturnType<typeof createWebHandler>>> | null} */
let handlerPromise = null;

function getHandler() {
  if (!handlerPromise) {
    handlerPromise = createWebHandler({
      dataDir: process.env.QUESTIONFLOW_DATA_DIR || join(tmpdir(), 'questionflow-vercel-data'),
      env: process.env,
      loadEnvFiles: false,
    }).catch((err) => {
      handlerPromise = null;
      throw err;
    });
  }
  return handlerPromise;
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export default async function vercelHandler(req, res) {
  const web = await getHandler();
  await web.handleRequest(req, res);
}
