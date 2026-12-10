/**
 * Boot da API do Meu Salão:
 * runMigrations -> seedInitialData -> seed admin (via env) -> listen.
 *
 * Seed admin: somente se SEED_ADMIN_EMAIL e SEED_ADMIN_PASSWORD estiverem
 * definidos (senha >= 12 caracteres; senão log de erro e não cria).
 * Sem senha padrão hardcoded.
 */
import { ensureSeedAdmin, pool, runMigrations, seedInitialData } from '@workspace/db';
import { createApp } from './app.js';
import { safeErrorMessage } from './lib/errors.js';
import { hashPassword, isAuthConfigured } from './lib/auth.js';
import { startAutomationWorker, stopAutomationWorker } from './lib/automations.js';

function log(level: 'info' | 'warn' | 'error', event: string, extra: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, event, ...extra });
  if (level === 'error') console.error(line);
  else console.log(line);
}

async function seedAdminFromEnv(): Promise<void> {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!email && !password) return;
  if (!email || !password) {
    log('error', 'seed_admin.incomplete_env', {
      message: 'Defina SEED_ADMIN_EMAIL e SEED_ADMIN_PASSWORD juntos; admin não criado.',
    });
    return;
  }
  if (password.length < 12) {
    log('error', 'seed_admin.weak_password', {
      message: 'SEED_ADMIN_PASSWORD deve ter pelo menos 12 caracteres; admin não criado.',
    });
    return;
  }
  const created = await ensureSeedAdmin({
    name: process.env.SEED_ADMIN_NAME?.trim() || 'Administrador',
    email,
    passwordHash: await hashPassword(password),
  });
  log('info', created ? 'seed_admin.created' : 'seed_admin.skipped', { email });
}

async function main(): Promise<void> {
  await runMigrations();
  await seedInitialData();
  await seedAdminFromEnv();

  if (!isAuthConfigured()) {
    log('warn', 'auth.not_configured', {
      message:
        'AUTH_JWT_SECRET ausente ou com menos de 32 caracteres: rotas de autenticação responderão 503.',
    });
  }

  // Fase 7: worker da fila de mensagens + aniversários (desligável via
  // AUTOMATION_WORKER_ENABLED=false; intervalo AUTOMATION_WORKER_INTERVAL_MS).
  const worker = startAutomationWorker();
  log('info', 'automation_worker.status', { ...worker });

  const port = Number(process.env.PORT ?? 8080);
  const app = createApp();
  const server = app.listen(port, () => {
    log('info', 'server.listening', { port });
  });

  const shutdown = (signal: string) => {
    log('info', 'server.shutdown', { signal });
    stopAutomationWorker();
    server.close(() => {
      pool.end().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  log('error', 'server.boot_failed', {
    error: safeErrorMessage(err),
  });
  process.exit(1);
});
