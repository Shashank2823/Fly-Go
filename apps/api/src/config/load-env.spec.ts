import { redisConnectionFrom } from './app-config';
import { loadEnv } from './load-env';

const validEnv = (): NodeJS.ProcessEnv => ({
  NODE_ENV: 'test',
  WEB_ORIGIN: 'http://localhost:5173',
  SESSION_SECRET: 'x'.repeat(32),
  DATABASE_URL: 'postgresql://u:p@localhost:5432/flygo',
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  REDIS_PASSWORD: 'secret',
  MONGODB_URI: 'mongodb://u:p@localhost:27017/flygo',
  MONGODB_DB: 'flygo',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  MAIL_FROM: 'FlyGo <no-reply@flygo.local>',
});

describe('loadEnv', () => {
  it('parses and coerces a valid environment with defaults', () => {
    const env = loadEnv(validEnv());
    expect(env.REDIS_PORT).toBe(6379);
    expect(env.HOLD_TTL_SECONDS).toBe(600);
    expect(env.PAYMENTS_PROVIDER).toBe('mock');
  });

  it('rejects a short session secret without echoing its value', () => {
    const env = { ...validEnv(), SESSION_SECRET: 'tooshort-secret-value' };
    expect(() => loadEnv(env)).toThrow(/SESSION_SECRET/);
    expect(() => loadEnv(env)).not.toThrow(/tooshort-secret-value/);
  });

  it('rejects missing required variables', () => {
    const env = validEnv();
    delete env.DATABASE_URL;
    expect(() => loadEnv(env)).toThrow(/DATABASE_URL/);
  });

  it('refuses the mock payment provider in production unless explicitly allowed', () => {
    expect(() => loadEnv({ ...validEnv(), NODE_ENV: 'production' })).toThrow(/mock/);
    const demo = loadEnv({
      ...validEnv(),
      NODE_ENV: 'production',
      ALLOW_MOCK_PAYMENTS_IN_PRODUCTION: 'true',
    });
    expect(demo.PAYMENTS_PROVIDER).toBe('mock');
  });

  it('accepts hosted-service URLs: Atlas (mongodb+srv), Upstash (rediss), Neon (postgres://)', () => {
    const env = validEnv();
    delete env.REDIS_HOST;
    delete env.REDIS_PORT;
    delete env.REDIS_PASSWORD;
    const parsed = loadEnv({
      ...env,
      MONGODB_URI: 'mongodb+srv://u:p@cluster0.example.mongodb.net/?appName=x',
      REDIS_URL: 'rediss://default:tok%40en@eu1-example.upstash.io:6379',
      DATABASE_URL: 'postgres://u:p@ep-x.neon.tech/flygo?sslmode=require',
    });
    expect(redisConnectionFrom(parsed)).toEqual({
      host: 'eu1-example.upstash.io',
      port: 6379,
      username: 'default',
      password: 'tok@en',
      db: 0,
      tls: {},
    });
  });

  it('needs some Redis location', () => {
    const env = validEnv();
    delete env.REDIS_HOST;
    expect(() => loadEnv(env)).toThrow(/REDIS_URL/);
  });

  describe('Stripe', () => {
    const stripe = {
      PAYMENTS_PROVIDER: 'stripe',
      STRIPE_SECRET_KEY: 'sk_test_abc',
      STRIPE_PUBLISHABLE_KEY: 'pk_test_abc',
      STRIPE_WEBHOOK_SECRET: 'whsec_abc',
    };

    it('accepts test-mode keys', () => {
      expect(loadEnv({ ...validEnv(), ...stripe }).PAYMENTS_PROVIDER).toBe('stripe');
    });

    it('requires all three keys', () => {
      expect(() => loadEnv({ ...validEnv(), ...stripe, STRIPE_WEBHOOK_SECRET: undefined })).toThrow(
        /STRIPE_WEBHOOK_SECRET/,
      );
    });

    it('refuses live keys without echoing them — the demo can never charge a real card', () => {
      const live = { ...validEnv(), ...stripe, STRIPE_SECRET_KEY: 'sk_live_supersecret' };
      expect(() => loadEnv(live)).toThrow(/test-mode key/);
      expect(() => loadEnv(live)).not.toThrow(/supersecret/);
    });
  });

  it('requires a cron secret for inline mode in production', () => {
    const prod = {
      ...validEnv(),
      NODE_ENV: 'production',
      ASYNC_MODE: 'inline',
      PAYMENTS_PROVIDER: 'stripe',
      STRIPE_SECRET_KEY: 'sk_test_abc',
      STRIPE_PUBLISHABLE_KEY: 'pk_test_abc',
      STRIPE_WEBHOOK_SECRET: 'whsec_abc',
    };
    expect(() => loadEnv(prod)).toThrow(/CRON_SECRET/);
    expect(loadEnv({ ...prod, CRON_SECRET: 'c'.repeat(32) }).ASYNC_MODE).toBe('inline');
  });

  it('wants SMTP credentials in pairs', () => {
    expect(() => loadEnv({ ...validEnv(), SMTP_USER: 'me@gmail.com' })).toThrow(/SMTP_PASS/);
  });
});
