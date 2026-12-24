// @ts-check
/**
 * Zero-dependency Neon Serverless HTTP SQL Client & JSONB KV Store.
 *
 * Uses Node.js built-in `fetch` against Neon's official HTTPS SQL endpoint
 * (`https://<neon-host>/sql` with `Neon-Connection-String` header), keeping
 * root `package.json` 100% dependency-free for MiniMax Code Mini App compliance.
 */

const TABLE_NAME = 'qf_kv_store';

/**
 * Resolve PostgreSQL / Neon connection string from environment variables.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveDatabaseUrl(env = process.env) {
  return String(
    env.DATABASE_URL || env.POSTGRES_URL || env.NEON_DATABASE_URL || '',
  ).trim();
}

/**
 * Derive Neon Serverless HTTP SQL endpoint (`https://<host>/sql`) from a Postgres URL.
 * @param {string} databaseUrl
 * @returns {string}
 */
export function deriveNeonSqlEndpoint(databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`Unsupported database URL protocol: ${parsed.protocol}`);
  }
  return `https://${parsed.hostname}/sql`;
}

/**
 * Escape LIKE wildcards in a key prefix.
 * @param {string} prefix
 */
function escapeLikePrefix(prefix) {
  return String(prefix).replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * Create a Neon HTTP SQL backed KV store.
 *
 * @param {{
 *   databaseUrl: string,
 *   fetchImpl?: typeof fetch,
 *   endpoint?: string,
 * }} opts
 */
export function createNeonKvStore({ databaseUrl, fetchImpl = fetch, endpoint }) {
  const sqlEndpoint = endpoint || deriveNeonSqlEndpoint(databaseUrl);
  /** @type {Promise<void> | null} */
  let schemaPromise = null;

  /**
   * Execute a parameterized SQL query over Neon's HTTP SQL API.
   * @param {string} query
   * @param {any[]} [params]
   * @returns {Promise<{ rows: any[], rowCount: number }>}
   */
  async function sql(query, params = []) {
    const res = await fetchImpl(sqlEndpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'neon-connection-string': databaseUrl,
        'neon-raw-text-output': 'false',
        'neon-array-mode': 'false',
      },
      body: JSON.stringify({ query, params }),
    });
    const text = await res.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!res.ok) {
      const msg =
        payload?.message || payload?.error || text.slice(0, 240) || `HTTP ${res.status}`;
      const err = new Error(`Neon SQL error (${res.status}): ${msg}`);
      // @ts-ignore
      err.code = 'NEON_SQL_ERROR';
      throw err;
    }
    const rows = Array.isArray(payload?.rows) ? payload.rows : [];
    const rowCount =
      typeof payload?.rowCount === 'number' ? payload.rowCount : rows.length;
    return { rows, rowCount };
  }

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = sql(
        `CREATE TABLE IF NOT EXISTS ${TABLE_NAME} (
          key TEXT PRIMARY KEY,
          value JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`,
      )
        .then(() => undefined)
        .catch((err) => {
          schemaPromise = null;
          throw err;
        });
    }
    return schemaPromise;
  }

  return {
    kind: 'neon',
    endpoint: sqlEndpoint,
    sql,
    ensureSchema,

    /**
     * Check Neon database connectivity and round-trip latency.
     */
    async ping() {
      const t0 = Date.now();
      await sql('SELECT 1 AS ok');
      return { ok: true, latencyMs: Date.now() - t0 };
    },

    /**
     * Read a JSON document by key.
     * @param {string} key
     */
    async get(key) {
      await ensureSchema();
      const { rows } = await sql(`SELECT value FROM ${TABLE_NAME} WHERE key = $1`, [
        String(key),
      ]);
      if (rows.length === 0) return null;
      const val = rows[0]?.value;
      if (typeof val === 'string') {
        try {
          return JSON.parse(val);
        } catch {
          return val;
        }
      }
      return val ?? null;
    },

    /**
     * Upsert a JSON document by key.
     * @param {string} key
     * @param {any} value
     */
    async set(key, value) {
      await ensureSchema();
      await sql(
        `INSERT INTO ${TABLE_NAME} (key, value, updated_at)
         VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE
           SET value = EXCLUDED.value,
               updated_at = NOW()`,
        [String(key), JSON.stringify(value)],
      );
    },

    /**
     * Delete a key.
     * @param {string} key
     */
    async del(key) {
      await ensureSchema();
      await sql(`DELETE FROM ${TABLE_NAME} WHERE key = $1`, [String(key)]);
    },

    /**
     * List all entries whose key starts with `prefix`.
     * @param {string} prefix
     * @returns {Promise<Array<{ key: string, value: any }>>}
     */
    async list(prefix) {
      await ensureSchema();
      const pattern = `${escapeLikePrefix(prefix)}%`;
      const { rows } = await sql(
        `SELECT key, value FROM ${TABLE_NAME} WHERE key LIKE $1 ESCAPE '\\' ORDER BY updated_at DESC`,
        [pattern],
      );
      return rows.map((row) => {
        let val = row.value;
        if (typeof val === 'string') {
          try {
            val = JSON.parse(val);
          } catch {
            // keep raw string
          }
        }
        return { key: String(row.key), value: val };
      });
    },
  };
}

/**
 * In-memory KV store implementing the same contract (for unit tests).
 */
export function createMemoryKvStore() {
  /** @type {Map<string, any>} */
  const map = new Map();
  return {
    kind: 'memory',
    async ping() {
      return { ok: true, latencyMs: 0 };
    },
    async get(key) {
      return map.has(key) ? structuredClone(map.get(key)) : null;
    },
    async set(key, value) {
      map.set(String(key), structuredClone(value));
    },
    async del(key) {
      map.delete(String(key));
    },
    async list(prefix) {
      const out = [];
      for (const [k, v] of map.entries()) {
        if (k.startsWith(prefix)) {
          out.push({ key: k, value: structuredClone(v) });
        }
      }
      return out;
    },
  };
}
