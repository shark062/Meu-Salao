/**
 * App Express da API do Meu Salão.
 * Segurança: helmet com CSP restritiva (API JSON), CORS restrito a
 * CORS_ORIGIN (+ localhost em dev), body até 2mb (avatar em data URL),
 * rate limit geral em /api, erros JSON { message } sem vazar internos.
 */
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { ZodError } from 'zod';
import { gzipJson } from './lib/compress.js';
import { ApiError, safeErrorMessage } from './lib/errors.js';
import { adminRouter } from './routes/admin.js';
import { automationsRouter } from './routes/automations.js';
import { campaignsRouter } from './routes/campaigns.js';
import { appointmentsRouter } from './routes/appointments.js';
import { anamnesisRouter } from './routes/anamnesis.js';
import { clientsRouter } from './routes/clients.js';
import { financialRouter } from './routes/financial.js';
import { productsRouter } from './routes/products.js';
import { professionalsRouter } from './routes/professionals.js';
import { servicesAdminRouter } from './routes/services-admin.js';
import { authRouter } from './routes/auth.js';
import { healthRouter } from './routes/health.js';
import { adminAreaGuard, requireAdmin, requireAuth } from './middlewares/auth.js';
import { meRouter } from './routes/me.js';
import { salonRouter } from './routes/salon.js';
import { backupRouter } from './routes/backup.js';
import { privacyRouter } from './routes/privacy.js';
import { reportsRouter } from './routes/reports.js';
import { contactImportRouter } from './routes/contact-import.js';
import { consentsRouter } from './routes/consents.js';
import { galleryRouter } from './routes/gallery.js';
import { reviewsRouter } from './routes/reviews.js';
import { packagesRouter } from './routes/packages.js';
import { modulesRouter } from './routes/modules.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Trust proxy só quando há proxy de verdade na frente (Render/hosting):
  // TRUST_PROXY=1 (ou número de hops). Sem isso, confiar em
  // X-Forwarded-For deixaria qualquer cliente forjar o IP e furar o
  // rate limit de login/auditoria (Fase 8). Em produção o padrão é 1
  // (Render); fora dela, desligado salvo TRUST_PROXY explícito.
  const trustProxyEnv = process.env.TRUST_PROXY?.trim();
  if (trustProxyEnv) {
    const hops = Number(trustProxyEnv);
    app.set('trust proxy', Number.isInteger(hops) && hops > 0 ? hops : trustProxyEnv === 'true');
  } else if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
          formAction: ["'none'"],
        },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
      frameguard: { action: 'deny' },
    }),
  );

  const allowedOrigins = new Set(
    (process.env.CORS_ORIGIN ?? '')
      .split(',')
      .map((origin) => origin.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  );
  const isDev = process.env.NODE_ENV !== 'production';
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true); // curl/apps nativos
        const normalized = origin.replace(/\/+$/, '');
        if (allowedOrigins.has(normalized)) return callback(null, true);
        if (isDev && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized)) {
          return callback(null, true);
        }
        // Sem cabeçalhos CORS para origens não autorizadas (sem erro 500).
        return callback(null, false);
      },
      credentials: false,
    }),
  );

  // (parsers registrados mais abaixo, depois do rate limit)

  // Compressão gzip de JSON/texto (listas e agregados grandes no fio).
  app.use(gzipJson);

  // Respostas da API carregam dado pessoal/financeiro: nunca cachear.
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const generalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 600,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.path === '/healthz' || req.path === '/health',
    message: { message: 'Muitas requisições. Aguarde alguns minutos e tente de novo.' },
  });

  // Health também na raiz (health check do hosting).
  app.use(healthRouter);

  app.use('/api', generalLimiter);
  // Restore de backup (admin): auth ANTES do parser de 64mb, para
  // cliente não autenticado não custar parse/memória (anti-DoS).
  app.use('/api/admin/backup/restore', ...requireAdmin, express.json({ limit: '64mb' }));
  app.use(express.json({ limit: '2mb' }));
  // Trava global da área admin: cliente comum = 403 em qualquer
  // /api/admin/* (mesmo rota futura sem requireAdmin); profissional só
  // na allowlist do escopo dela. Ver middlewares/auth.ts.
  app.use('/api/admin', requireAuth, adminAreaGuard);
  app.use('/api', healthRouter);
  app.use('/api/auth', authRouter);
  // Fase 8 complementar: importação de contatos antes do cadastro de
  // clientes; consentimentos persistentes antes da anamnese (revoke
  // novo substitui o legado); satisfação e galeria.
  app.use('/api', contactImportRouter);
  app.use('/api', consentsRouter);
  app.use('/api', reviewsRouter);
  app.use('/api', galleryRouter);
  app.use('/api', packagesRouter);
  // Fase 4: cadastros e agenda ANTES de salon/admin (substituem handlers
  // legados de mesmo método+path em salon.ts/admin.ts).
  app.use('/api', clientsRouter);
  app.use('/api', professionalsRouter);
  app.use('/api', servicesAdminRouter);
  app.use('/api', productsRouter);
  app.use('/api', appointmentsRouter);
  // Fase 5: anamnese, termos, assinaturas, documentos, prontuário.
  app.use('/api', anamnesisRouter);
  // Fase 6: financeiro (somente admin).
  app.use('/api', financialRouter);
  // Fase 7: automações/fila (admin) + preferências/push da usuária.
  app.use('/api', automationsRouter);
  // Fase 7: campanhas antes de salon (substitui GET /promotions e /raffles legados).
  app.use('/api', campaignsRouter);
  app.use('/api', salonRouter);
  // Fase 8: LGPD (exportação/exclusão da própria conta) + backup admin.
  app.use('/api', privacyRouter);
  app.use('/api', backupRouter);
  // Módulos faturamento/despesas/segurança/vitrine (frente B).
  app.use('/api', modulesRouter);
  app.use('/api', reportsRouter);
  app.use('/api', meRouter);
  app.use('/api', adminRouter);

  app.use((_req, res) => {
    res.status(404).json({ message: 'Rota não encontrada.' });
  });

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof ApiError) {
      return res.status(err.status).json({ message: err.message });
    }
    if (err instanceof ZodError) {
      return res
        .status(400)
        .json({ message: err.issues[0]?.message ?? 'Dados inválidos.' });
    }
    const maybe = err as { type?: string; status?: number } | null;
    if (maybe?.type === 'entity.too.large') {
      return res.status(413).json({ message: 'Conteúdo muito grande.' });
    }
    if (maybe?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
      return res.status(400).json({ message: 'JSON inválido.' });
    }
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'http.unhandled_error',
        error: safeErrorMessage(err),
      }),
    );
    return res
      .status(500)
      .json({ message: 'Erro interno do servidor. Tente novamente em instantes.' });
  });

  return app;
}
