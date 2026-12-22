// @ts-check
/**
 * Standalone Local Preview Launcher for QuestionFlow.
 *
 * Delegates to `web-server.mjs` bound to `127.0.0.1` so local preview shares the
 * exact same `<PREFIX>_API_KEY` env auto-discovery (StepFun / DeepSeek / GLM / etc.)
 * and `/admin` management console as production web deployments.
 */

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWebServer } from './web-server.mjs';

const port = Number(process.env.PORT || 4320);
const dataDir =
  process.env.QUESTIONFLOW_DATA_DIR || join(tmpdir(), 'questionflow-preview-data');

const running = await startWebServer({
  host: '127.0.0.1',
  port,
  dataDir,
});

const catalog = await running.registry.getModelCatalog();
console.log(`\nQuestionFlow standalone workspace ready:`);
console.log(`  Board : http://127.0.0.1:${running.port}/board`);
console.log(`  Admin : http://127.0.0.1:${running.port}/admin`);
console.log(
  `  Model : ${catalog.default.providerId}/${catalog.default.modelId} (${catalog.live ? 'LIVE' : 'DEMO'})\n`,
);

process.on('SIGINT', async () => {
  await running.dispose();
  process.exit(0);
});
