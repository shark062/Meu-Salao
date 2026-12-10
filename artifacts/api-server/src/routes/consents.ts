/**
 * Consentimentos persistentes da própria cliente (decisão do Alex:
 * pedir uma vez, no agendamento — não reperguntar toda hora).
 *
 * - GET /api/me/consents
 *   { clientId, needsConsentPrompt, consents:[{kind,status,granted,
 *     answered,identity,termVersion,activeTermVersion,grantedAt,
 *     revokedAt,source,updatedAt}] } — status: granted|declined|
 *     revoked|never_answered. needsConsentPrompt=true enquanto algum
 *     kind opcional (foto_interna, divulgacao_foto,
 *     divulgacao_comentario, marketing) nunca foi respondido.
 * - PUT /api/me/consents { consents:{ foto_interna?:boolean,
 *     divulgacao_foto?:boolean, marketing?:boolean,
 *     divulgacao_comentario?:boolean|{granted,identity} } }
 *   Registra só os kinds enviados (perfil ou ato da reserva — a
 *   reserva também aceita o mesmo objeto em POST /me/appointments).
 *   identity: 'name_photo'|'anonymous' (aceita 'nome_foto'|'anonimo').
 * - PUT /api/me/consents/:kind { granted, identity? }
 * - POST /api/me/consents/:kind/grant { identity? }
 * - POST /api/me/consents/:kind/revoke — revoga com data e efeitos
 *   (marketing cancela promocional; divulgacao_foto oculta fotos
 *   aprovadas; divulgacao_comentario despublica avaliações).
 *   Reautorizar não republica sozinho: admin remodera/republica.
 *
 * Só a própria cliente (sem clientId no corpo/URL): outra cliente não
 * consulta nem altera consentimento alheio. Admin/profissional não
 * têm endpoint p/ registrar em nome dela.
 */
import { Router } from 'express';
import { z } from 'zod';
import { clientsTable, db, type ConsentKind } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { logAudit } from '../lib/audit.js';
import {
  OPTIONAL_CONSENT_KINDS,
  consentChoicesBodySchema,
  getConsentState,
  normalizeIdentity,
  recordConsentChoices,
  revokeConsent,
} from '../lib/consent.js';
import { asyncHandler, notFound } from '../lib/errors.js';
import { clientIp } from '../lib/session.js';
import { parseBody } from '../lib/validation.js';
import { authUser, requireAuth } from '../middlewares/auth.js';

export const consentsRouter = Router();

async function ownClientOr404(userId: number) {
  const [client] = await db
    .select()
    .from(clientsTable)
    .where(eq(clientsTable.userId, userId))
    .limit(1);
  if (!client) throw notFound('Cadastro de cliente não encontrado.');
  return client;
}

function parseKindParam(raw: unknown): ConsentKind {
  const kind = Array.isArray(raw) ? raw[0] : raw;
  if (
    typeof kind !== 'string' ||
    !(OPTIONAL_CONSENT_KINDS as string[]).includes(kind)
  ) {
    throw notFound('Consentimento não encontrado.');
  }
  return kind as ConsentKind;
}

consentsRouter.get(
  '/me/consents',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const client = await ownClientOr404(me.id);
    res.json(await getConsentState(db, client.id));
  }),
);

consentsRouter.put(
  '/me/consents',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const choices = parseBody(consentChoicesBodySchema, req);
    const client = await ownClientOr404(me.id);
    const recorded = await db.transaction(async (tx) =>
      recordConsentChoices(tx, {
        clientId: client.id,
        choices,
        source: 'perfil',
        ip: clientIp(req),
        userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
      }),
    );
    await logAudit({
      userId: me.id,
      action: 'consent.update',
      entity: 'consents',
      entityId: client.id,
      metadata: { clientId: client.id, kinds: recorded, source: 'perfil' },
      ip: clientIp(req),
    });
    res.json(await getConsentState(db, client.id));
  }),
);

const singleChoiceSchema = z.object({
  granted: z.boolean({ message: 'Informe granted (true ou false).' }),
  identity: z.string().trim().max(20).optional().nullable(),
});

consentsRouter.put(
  '/me/consents/:kind',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const kind = parseKindParam(req.params.kind);
    const body = parseBody(singleChoiceSchema, req);
    const client = await ownClientOr404(me.id);
    if (!body.granted) {
      // Recusar/revogar pelo perfil: se estava autorizado, revoga com
      // efeitos; se nunca respondeu, registra a recusa (não repergunta).
      const state = await getConsentState(db, client.id);
      const item = state.consents.find((c) => c.kind === kind);
      if (item?.granted) {
        await db.transaction(async (tx) => {
          await revokeConsent(tx, client.id, kind);
        });
      } else {
        await db.transaction(async (tx) =>
          recordConsentChoices(tx, {
            clientId: client.id,
            choices: { [kind]: false },
            source: 'perfil',
            ip: clientIp(req),
            userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
          }),
        );
      }
    } else {
      await db.transaction(async (tx) =>
        recordConsentChoices(tx, {
          clientId: client.id,
          choices: {
            [kind]: { granted: true, identity: normalizeIdentity(body.identity) },
          },
          source: 'perfil',
          ip: clientIp(req),
          userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
        }),
      );
    }
    await logAudit({
      userId: me.id,
      action: body.granted ? 'consent.grant' : 'consent.revoke',
      entity: 'consents',
      entityId: client.id,
      metadata: { clientId: client.id, kind, source: 'perfil' },
      ip: clientIp(req),
    });
    res.json(await getConsentState(db, client.id));
  }),
);

consentsRouter.post(
  '/me/consents/:kind/grant',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const kind = parseKindParam(req.params.kind);
    const body = parseBody(
      z.object({ identity: z.string().trim().max(20).optional().nullable() }),
      req,
    );
    const client = await ownClientOr404(me.id);
    await db.transaction(async (tx) =>
      recordConsentChoices(tx, {
        clientId: client.id,
        choices: {
          [kind]: { granted: true, identity: normalizeIdentity(body.identity) },
        },
        source: 'perfil',
        ip: clientIp(req),
        userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
      }),
    );
    await logAudit({
      userId: me.id,
      action: 'consent.grant',
      entity: 'consents',
      entityId: client.id,
      metadata: { clientId: client.id, kind, source: 'perfil' },
      ip: clientIp(req),
    });
    res.json(await getConsentState(db, client.id));
  }),
);

consentsRouter.post(
  '/me/consents/:kind/revoke',
  requireAuth,
  asyncHandler(async (req, res) => {
    const me = authUser(req);
    const kind = parseKindParam(req.params.kind);
    const client = await ownClientOr404(me.id);
    const { revoked, effects } = await db.transaction(async (tx) =>
      revokeConsent(tx, client.id, kind),
    );
    await logAudit({
      userId: me.id,
      action: 'consent.revoke',
      entity: 'consents',
      entityId: client.id,
      metadata: { clientId: client.id, kind, revoked, ...effects },
      ip: clientIp(req),
    });
    const state = await getConsentState(db, client.id);
    const item = state.consents.find((c) => c.kind === kind);
    // Compatível com a resposta antiga (campos do consentimento na
    // raiz) + estado completo p/ a UI nova.
    res.json({
      ...item,
      cancelledPromotional: effects.cancelledPromotional,
      hiddenPhotos: effects.hiddenPhotos,
      unpublishedReviews: effects.unpublishedReviews,
      needsConsentPrompt: state.needsConsentPrompt,
      consents: state.consents,
    });
  }),
);
