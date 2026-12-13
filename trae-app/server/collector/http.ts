import type { CollectorSettings } from './settings.js';

export class FetchError extends Error {
  retryable = true;

  constructor(message: string, retryable = true) {
    super(message);
    this.name = 'FetchError';
    this.retryable = retryable;
  }
}

export interface HttpResponse {
  url: string;
  status: number;
  text: string;
  contentType: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface RobotsRules {
  disallow: string[];
  allow: string[];
}

/** 官方来源抓取：UA、超时、重试、限速与 robots.txt 遵守。 */
export class HttpClient {
  private lastByHost = new Map<string, number>();

  private robotsByHost = new Map<string, RobotsRules | null>();

  constructor(private readonly settings: CollectorSettings) {}

  private async robotsFor(url: URL): Promise<RobotsRules | null> {
    const host = url.host.toLowerCase();
    if (this.robotsByHost.has(host)) {
      return this.robotsByHost.get(host) ?? null;
    }
    let rules: RobotsRules | null = null;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(8000, this.settings.timeout * 1000));
      const response = await fetch(`${url.protocol}//${host}/robots.txt`, {
        headers: { 'User-Agent': this.settings.userAgent },
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.ok) {
        const body = (await response.text()).slice(0, 200_000);
        rules = this.parseRobots(body);
      }
    } catch {
      rules = null;
    }
    this.robotsByHost.set(host, rules);
    return rules;
  }

  private parseRobots(body: string): RobotsRules {
    const groups: Array<{ agents: string[]; rules: RobotsRules }> = [];
    let current: { agents: string[]; rules: RobotsRules } | null = null;
    let lastKey = '';
    for (const raw of body.split(/\r?\n/)) {
      const line = raw.split('#')[0].trim();
      if (!line) {
        continue;
      }
      const index = line.indexOf(':');
      if (index === -1) {
        continue;
      }
      const key = line.slice(0, index).trim().toLowerCase();
      const value = line.slice(index + 1).trim();
      if (key === 'user-agent') {
        // 连续 User-agent 行属于同一组；规则之后再出现 User-agent 表示新组开始。
        if (!current || lastKey !== 'user-agent') {
          current = { agents: [], rules: { disallow: [], allow: [] } };
          groups.push(current);
        }
        current.agents.push(value.toLowerCase());
      } else if (key === 'disallow' || key === 'allow') {
        if (!current) {
          current = { agents: ['*'], rules: { disallow: [], allow: [] } };
          groups.push(current);
        }
        if (value) {
          current.rules[key].push(value);
        }
      }
      lastKey = key;
    }
    const token = this.settings.userAgent.toLowerCase();
    const specific = groups.filter((group) =>
      group.agents.some((agent) => agent !== '*' && token.includes(agent)),
    );
    const chosen = specific.length > 0 ? specific : groups.filter((group) => group.agents.includes('*'));
    if (chosen.length === 0) {
      return { disallow: [], allow: [] };
    }
    return chosen.reduce<RobotsRules>(
      (acc, group) => ({
        disallow: [...acc.disallow, ...group.rules.disallow],
        allow: [...acc.allow, ...group.rules.allow],
      }),
      { disallow: [], allow: [] },
    );
  }

  async allowed(url: string): Promise<boolean> {
    if (!this.settings.respectRobots) {
      return true;
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    const rules = await this.robotsFor(parsed);
    if (!rules) {
      return true;
    }
    const path = `${parsed.pathname}${parsed.search}`;
    const match = (patterns: string[]): number =>
      patterns.reduce((best, pattern) => {
        const cleaned = pattern.replace(/\*$/, '');
        return path.startsWith(cleaned) ? Math.max(best, cleaned.length) : best;
      }, -1);
    const disallow = match(rules.disallow);
    if (disallow < 0) {
      return true;
    }
    return match(rules.allow) > disallow;
  }

  private async throttle(url: string): Promise<void> {
    const host = new URL(url).host.toLowerCase();
    const last = this.lastByHost.get(host);
    if (last !== undefined) {
      const wait = this.settings.hostDelay * 1000 - (Date.now() - last);
      if (wait > 0) {
        await sleep(wait);
      }
    }
    this.lastByHost.set(host, Date.now());
  }

  async get(url: string, accept = '*/*', extraHeaders?: Record<string, string>): Promise<HttpResponse> {
    if (!(await this.allowed(url))) {
      throw new FetchError(`robots.txt 禁止抓取: ${url}`, false);
    }
    let lastError: FetchError | null = null;
    for (let attempt = 1; attempt <= this.settings.maxRetries; attempt += 1) {
      await this.throttle(url);
      try {
        return await this.fetchOnce(url, accept, extraHeaders);
      } catch (error) {
        const failure = error instanceof FetchError ? error : new FetchError(String(error));
        lastError = failure;
        if (!failure.retryable || attempt === this.settings.maxRetries) {
          break;
        }
        await sleep(Math.min(30_000, 2 ** attempt * 1000));
      }
    }
    throw lastError ?? new FetchError(`抓取失败: ${url}`);
  }

  private async fetchOnce(
    url: string,
    accept: string,
    extraHeaders?: Record<string, string>,
  ): Promise<HttpResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.settings.timeout * 1000);
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': this.settings.userAgent,
          Accept: accept,
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          ...extraHeaders,
        },
      });
      if (!response.ok) {
        const retryable = [408, 425, 429, 500, 502, 503, 504].includes(response.status);
        await response.body?.cancel();
        throw new FetchError(`HTTP ${response.status}: ${url}`, retryable);
      }
      const buffer = await response.arrayBuffer();
      const limited = buffer.byteLength > this.settings.maxResponseBytes
        ? buffer.slice(0, this.settings.maxResponseBytes)
        : buffer;
      return {
        url: response.url || url,
        status: response.status,
        text: new TextDecoder('utf-8', { fatal: false }).decode(limited),
        contentType: response.headers.get('content-type') ?? '',
      };
    } catch (error) {
      if (error instanceof FetchError) {
        throw error;
      }
      throw new FetchError(`${(error as Error).name}: ${(error as Error).message} (${url})`);
    } finally {
      clearTimeout(timer);
    }
  }

  async getJson<T>(url: string, extraHeaders?: Record<string, string>): Promise<T> {
    const response = await this.get(url, 'application/json', extraHeaders);
    try {
      return JSON.parse(response.text) as T;
    } catch {
      throw new FetchError(`JSON 解析失败: ${url}`);
    }
  }
}
