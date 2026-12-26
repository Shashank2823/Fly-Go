import { Inject, Injectable } from '@nestjs/common';
import { HealthIndicatorService } from '@nestjs/terminus';
import type Redis from 'ioredis';
import type { Db } from 'mongodb';
import { connect } from 'node:net';
import { AppConfig } from '../../config/app-config';
import { MONGO_DB } from '../../database/mongo.tokens';
import { PrismaService } from '../../database/prisma.service';
import { REDIS_CLIENT } from '../../infrastructure/redis/redis.module';
import { JOB_DISPATCHER, type JobDispatcher } from '../../jobs/job-dispatcher';
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_STALE_MS } from '../../queues/queue-names';

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : 'unknown error');

/** Readiness probes for every dependency. Failures report a short reason, never credentials. */
@Injectable()
export class HealthIndicators {
  constructor(
    private readonly health: HealthIndicatorService,
    private readonly prisma: PrismaService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(MONGO_DB) private readonly mongo: Db,
    @Inject(JOB_DISPATCHER) private readonly jobs: JobDispatcher,
    private readonly config: AppConfig,
  ) {}

  async postgres() {
    const check = this.health.check('postgres');
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return check.up();
    } catch (err) {
      return check.down(errorMessage(err));
    }
  }

  async redisPing() {
    const check = this.health.check('redis');
    try {
      return (await this.redis.ping()) === 'PONG' ? check.up() : check.down('unexpected reply');
    } catch (err) {
      return check.down(errorMessage(err));
    }
  }

  async mongoPing() {
    const check = this.health.check('mongodb');
    try {
      await this.mongo.command({ ping: 1 });
      return check.up();
    } catch (err) {
      return check.down(errorMessage(err));
    }
  }

  async smtp() {
    const check = this.health.check('smtp');
    const host = this.config.get('SMTP_HOST');
    const port = this.config.get('SMTP_PORT');
    const reachable = await new Promise<boolean>((resolve) => {
      const socket = connect({ host, port, timeout: 2_000 });
      socket.once('connect', () => (socket.end(), resolve(true)));
      socket.once('timeout', () => (socket.destroy(), resolve(false)));
      socket.once('error', () => resolve(false));
    });
    return reachable ? check.up() : check.down('SMTP server unreachable');
  }

  async workerHeartbeat() {
    const check = this.health.check('worker');
    // Inline mode has no worker: the API runs the jobs itself.
    if (this.jobs.mode === 'inline') return check.up({ mode: 'inline' });
    const raw = await this.redis.get(WORKER_HEARTBEAT_KEY);
    if (!raw) return check.down({ message: 'no heartbeat recorded' });
    const ageMs = Date.now() - new Date(raw).getTime();
    return ageMs <= WORKER_HEARTBEAT_STALE_MS
      ? check.up({ lastHeartbeat: raw, ageMs })
      : check.down({ message: 'heartbeat stale', lastHeartbeat: raw, ageMs });
  }

  async queues() {
    const check = this.health.check('queues');
    try {
      const jobs = await this.jobs.stats();
      const outbox = await this.prisma.outboxEvent.groupBy({
        by: ['status'],
        _count: true,
        where: { status: { in: ['PENDING', 'DEAD'] } },
      });
      return check.up({
        ...jobs,
        outbox: Object.fromEntries(outbox.map((o) => [o.status, o._count])),
      });
    } catch (err) {
      return check.down(errorMessage(err));
    }
  }
}
