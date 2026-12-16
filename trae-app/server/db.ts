/** TRAE 托管数据库（PostgREST）访问层：凭据只留在服务端进程。 */

export interface ManagedDatabase {
  alias: string;
  url: string;
  anonKey: string;
  token: string;
}

function parsePayload(raw: string, alias: string | undefined): ManagedDatabase {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error('TRAE_MANAGED_DATABASES 不是合法 JSON');
  }
  const value = payload as {
    version?: number;
    databases?: Array<{ alias?: string; url?: string; anon_key?: string; token?: string }>;
  };
  if (value.version !== 1 || !Array.isArray(value.databases)) {
    throw new Error('TRAE_MANAGED_DATABASES 版本不受支持');
  }
  const matches =
    alias === undefined
      ? value.databases
      : value.databases.filter((item) => item.alias === alias);
  if (matches.length !== 1) {
    throw new Error(
      alias === undefined ? '存在多个数据库，必须指定别名' : `数据库别名不可用: ${alias}`,
    );
  }
  const database = matches[0];
  for (const field of ['url', 'anon_key', 'token'] as const) {
    const fieldValue = database[field];
    if (typeof fieldValue !== 'string' || !fieldValue) {
      throw new Error(`数据库绑定缺少 ${field}`);
    }
  }
  return {
    alias: database.alias ?? 'primary',
    url: database.url as string,
    anonKey: database.anon_key as string,
    token: database.token as string,
  };
}

/** 未绑定数据库时返回 null，应用退回只读种子数据。 */
export function getDatabase(alias = 'primary'): ManagedDatabase | null {
  const raw = process.env.TRAE_MANAGED_DATABASES;
  if (!raw) {
    return null;
  }
  return parsePayload(raw, alias);
}

async function request(path: string, init: RequestInit, timeoutMs = 20000): Promise<Response> {
  const database = getDatabase();
  if (!database) {
    throw new Error('数据库尚未绑定');
  }
  const target = new URL(path, database.url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(target, {
      ...init,
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        apikey: database.anonKey,
        Authorization: `Bearer ${database.token}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function ensureOk(response: Response, action: string): Promise<Response> {
  if (response.ok) {
    return response;
  }
  await response.body?.cancel();
  throw new Error(`${action}失败: HTTP ${response.status}`);
}

export async function queryRows<T>(path: string): Promise<T[]> {
  const response = await ensureOk(await request(path, { method: 'GET' }), '数据库查询');
  const data = (await response.json()) as T[] | T;
  return Array.isArray(data) ? data : [data];
}

export async function upsertRows(
  table: string,
  rows: Record<string, unknown>[],
  conflictColumn: string,
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const path = `/rest/v1/${table}?on_conflict=${encodeURIComponent(conflictColumn)}`;
  const response = await request(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(rows),
  });
  await ensureOk(response, '数据库写入');
}

export async function insertRows(
  table: string,
  rows: Record<string, unknown>[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  const response = await request(`/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(rows),
  });
  await ensureOk(response, '数据库写入');
}

export async function updateRows(
  table: string,
  filter: string,
  values: Record<string, unknown>,
): Promise<void> {
  const response = await request(`/rest/v1/${table}?${filter}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify(values),
  });
  await ensureOk(response, '数据库更新');
}

/** 带返回值的条件更新：用于跨实例抢占（命中 0 行说明条件不满足）。 */
export async function updateRowsReturning(
  table: string,
  filter: string,
  values: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  const response = await request(`/rest/v1/${table}?${filter}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(values),
  });
  await ensureOk(response, '数据库更新');
  const data = (await response.json()) as unknown;
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
}
