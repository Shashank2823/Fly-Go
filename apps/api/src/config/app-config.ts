import type { Env } from './env.schema';

export interface RedisConnection {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db: number;
  tls?: Record<string, never>;
}

export function redisConnectionFrom(
  env: Pick<Env, 'REDIS_URL' | 'REDIS_HOST' | 'REDIS_PORT' | 'REDIS_PASSWORD' | 'REDIS_DB'>,
): RedisConnection {
  if (env.REDIS_URL) {
    const url = new URL(env.REDIS_URL);
    const db = url.pathname.length > 1 ? Number(url.pathname.slice(1)) : env.REDIS_DB;
    return {
      host: url.hostname,
      port: url.port ? Number(url.port) : 6379,
      username: url.username ? decodeURIComponent(url.username) : undefined,
      password: url.password ? decodeURIComponent(url.password) : undefined,
      db,
      tls: url.protocol === 'rediss:' ? {} : undefined,
    };
  }
  return {
    host: env.REDIS_HOST!,
    port: env.REDIS_PORT!,
    password: env.REDIS_PASSWORD,
    db: env.REDIS_DB,
  };
}

/** Typed, read-only configuration injected wherever settings are needed. */
export class AppConfig {
  constructor(private readonly env: Env) {}

  get<K extends keyof Env>(key: K): Env[K] {
    return this.env[key];
  }

  get isProduction(): boolean {
    return this.env.NODE_ENV === 'production';
  }

  get isInline(): boolean {
    return this.env.ASYNC_MODE === 'inline';
  }

  /** ioredis options, from REDIS_URL (rediss:// enables TLS) or the separate REDIS_* variables. */
  get redisConnection(): RedisConnection {
    return redisConnectionFrom(this.env);
  }
}
