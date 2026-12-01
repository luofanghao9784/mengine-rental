import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  createRuntimePrismaClient,
  listUserCompaniesViaRlsHelper,
  PrismaClient,
  runInTenantTx,
  Prisma,
  type TenantTxClient,
} from '@mengine/database';

@Injectable()
export class TenantPrismaService implements OnModuleInit, OnModuleDestroy {
  readonly runtime: PrismaClient;
  private snapshotReader?: PrismaClient;

  constructor() {
    this.runtime = createRuntimePrismaClient(process.env.DATABASE_URL);
  }

  async onModuleInit(): Promise<void> {
    await this.runtime.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([this.runtime.$disconnect(), this.snapshotReader?.$disconnect()]);
  }

  async withTenant<T>(
    companyId: string,
    fn: (tx: TenantTxClient) => Promise<T>,
    options?: { isolationLevel: Prisma.TransactionIsolationLevel },
  ): Promise<T> {
    return runInTenantTx(this.runtime, companyId, fn, options);
  }

  /** 在业务事务持锁时另起只读快照。独立连接池避免所有业务连接都在等锁或等快照连接。 */
  withTenantSnapshot<T>(companyId: string, read: (tx: TenantTxClient) => Promise<T>): Promise<T> {
    this.snapshotReader ??= createRuntimePrismaClient(process.env.DATABASE_URL);
    return runInTenantTx(this.snapshotReader, companyId, read, {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
    });
  }

  async listUserCompanies(userId: string) {
    return listUserCompaniesViaRlsHelper(this.runtime, userId);
  }
}
