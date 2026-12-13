/**
 * Adaptadores reais de canal (Fase 7): WhatsApp Cloud API oficial (Meta),
 * e-mail SMTP (nodemailer) e Web Push (VAPID, biblioteca web-push).
 *
 * Honestidade operacional: sem credencial o canal é `configured: false` com
 * a lista `missing` do que falta; nada é simulado nem marcado como enviado.
 * `providerMessageId` só volta com confirmação do provedor (WhatsApp:
 * messages[0].id; SMTP: Message-ID aceito pelo servidor; push não tem id —
 * volta null com o status HTTP na resposta).
 *
 * Variáveis:
 * - WhatsApp Meta direto: WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID.
 * - WhatsApp via Gupshup (coexistência, número continua no aplicativo
 *   WhatsApp Business): WHATSAPP_PROVIDER=gupshup, WHATSAPP_TOKEN=API key
 *   da Gupshup, WHATSAPP_SOURCE_NUMBER=numero do salao com 55 e
 *   WHATSAPP_APP_NAME=nome do app na Gupshup. Nesse modo o campo
 *   providerTemplateName do modelo guarda o ID do template na Gupshup.
 * - Opcional: WHATSAPP_API_BASE_URL (teste local) e WHATSAPP_TIMEOUT_MS.
 * - E-mail: SMTP_HOST, SMTP_PORT (587), SMTP_SECURE (true = TLS implícito,
 *   padrão em 465), SMTP_USER + SMTP_PASSWORD (ambos ou nenhum — relay sem
 *   auth é aceito), EMAIL_FROM. Legado aceito: SMTP_PASS / SMTP_FROM.
 *   EMAIL_API_KEY sozinha NÃO configura e-mail: sem provedor definido não
 *   há para onde enviar; ela aparece em `missing` como aviso quando é a
 *   única variável presente.
 * - Push: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT.
 */
import { createTransport, type Transporter } from 'nodemailer';
import { sendNotification as sendWebPushNotification } from 'web-push';
import { normalizePhoneBR } from './validation.js';

export type ChannelName = 'whatsapp' | 'email' | 'push';

export interface ChannelStatus {
  configured: boolean;
  missing: string[];
}

export interface ChannelsStatus {
  whatsapp: ChannelStatus;
  email: ChannelStatus;
  push: ChannelStatus;
}

export interface SendResult {
  ok: boolean;
  providerMessageId: string | null;
  error: string | null;
  /** Falha definitiva (destinatário inválido, inscrição morta): sem retry. */
  permanent: boolean;
  statusCode: number | null;
  response: Record<string, unknown>;
}

function env(name: string): string {
  return process.env[name]?.trim() ?? '';
}

/** Remove segredos conhecidos de mensagens de erro antes de gravar/exibir. */
function sanitize(text: string): string {
  let out = text;
  for (const secret of [
    env('WHATSAPP_TOKEN'),
    process.env.SMTP_PASSWORD ?? '',
    process.env.SMTP_PASS ?? '',
    env('VAPID_PRIVATE_KEY'),
  ]) {
    if (secret && secret.length >= 4) out = out.split(secret).join('[oculto]');
  }
  return out.slice(0, 1000);
}

// ---------------------------------------------------------------------------
// Configuração / status
// ---------------------------------------------------------------------------

interface WhatsappConfig {
  provider: 'meta' | 'gupshup';
  token: string;
  phoneNumberId: string;
  sourceNumber: string;
  appName: string;
  baseUrl: string;
  timeoutMs: number;
}

function whatsappConfig(): { config: WhatsappConfig | null; missing: string[] } {
  const missing: string[] = [];
  const provider = env('WHATSAPP_PROVIDER').toLowerCase() === 'gupshup'
    ? 'gupshup' as const
    : 'meta' as const;
  const token = env('WHATSAPP_TOKEN');
  const phoneNumberId = env('WHATSAPP_PHONE_NUMBER_ID');
  const sourceNumber = env('WHATSAPP_SOURCE_NUMBER').replace(/\D/g, '');
  const appName = env('WHATSAPP_APP_NAME');
  if (!token) missing.push('WHATSAPP_TOKEN');
  if (provider === 'gupshup') {
    if (!sourceNumber) missing.push('WHATSAPP_SOURCE_NUMBER');
    if (!appName) missing.push('WHATSAPP_APP_NAME');
  } else if (!phoneNumberId) {
    missing.push('WHATSAPP_PHONE_NUMBER_ID');
  }
  if (missing.length > 0) return { config: null, missing };
  const timeout = Number(process.env.WHATSAPP_TIMEOUT_MS ?? 15_000);
  return {
    config: {
      provider,
      token,
      phoneNumberId,
      sourceNumber,
      appName,
      baseUrl: (env('WHATSAPP_API_BASE_URL') ||
        (provider === 'gupshup'
          ? 'https://api.gupshup.io/wa/api/v1'
          : 'https://graph.facebook.com/v21.0')).replace(/\/+$/, ''),
      timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 15_000,
    },
    missing,
  };
}

interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  from: string;
}

function smtpConfig(): { config: SmtpConfig | null; missing: string[] } {
  const missing: string[] = [];
  const host = env('SMTP_HOST');
  const from = env('EMAIL_FROM') || env('SMTP_FROM');
  const user = env('SMTP_USER');
  const password = process.env.SMTP_PASSWORD ?? process.env.SMTP_PASS ?? '';
  if (!host) missing.push('SMTP_HOST');
  if (!from) missing.push('EMAIL_FROM');
  // Usuário e senha andam juntos; nenhum dos dois = relay sem autenticação.
  if (user && !password) missing.push('SMTP_PASSWORD');
  if (!user && password) missing.push('SMTP_USER');
  const port = Number(process.env.SMTP_PORT ?? 587);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) missing.push('SMTP_PORT');
  if (missing.length > 0) {
    // EMAIL_API_KEY sozinha não é provedor: avisa em vez de fingir config.
    if (env('EMAIL_API_KEY') && !host) {
      missing.push(
        'provedor de e-mail (EMAIL_API_KEY sozinha não configura envio; defina SMTP_*)',
      );
    }
    return { config: null, missing };
  }
  return {
    config: {
      host,
      port,
      secure: env('SMTP_SECURE') === 'true' || (env('SMTP_SECURE') !== 'false' && port === 465),
      user,
      password,
      from,
    },
    missing,
  };
}

interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

function vapidConfig(): { config: VapidConfig | null; missing: string[] } {
  const missing: string[] = [];
  const publicKey = env('VAPID_PUBLIC_KEY');
  const privateKey = env('VAPID_PRIVATE_KEY');
  const subject = env('VAPID_SUBJECT');
  if (!publicKey) missing.push('VAPID_PUBLIC_KEY');
  if (!privateKey) missing.push('VAPID_PRIVATE_KEY');
  if (!subject) missing.push('VAPID_SUBJECT');
  if (missing.length > 0) return { config: null, missing };
  return { config: { publicKey, privateKey, subject }, missing };
}

export function getChannelsStatus(): ChannelsStatus {
  const wa = whatsappConfig();
  const mail = smtpConfig();
  const push = vapidConfig();
  return {
    whatsapp: { configured: wa.config != null, missing: wa.missing },
    email: { configured: mail.config != null, missing: mail.missing },
    push: { configured: push.config != null, missing: push.missing },
  };
}

export function isChannelConfigured(channel: ChannelName): boolean {
  return getChannelsStatus()[channel].configured;
}

/** Mensagem clara de "aguardando configuração" (sem vazar segredo). */
export function channelNotConfiguredError(channel: ChannelName): string {
  const status = getChannelsStatus()[channel];
  const label =
    channel === 'whatsapp' ? 'WhatsApp' : channel === 'email' ? 'E-mail' : 'Push';
  return (
    `${label} não configurado no servidor (faltam: ${status.missing.join(', ')}). ` +
    'A mensagem ficou aguardando configuração e NÃO foi enviada.'
  );
}

/** Chave pública VAPID p/ o navegador assinar (null sem configuração). */
export function vapidPublicKey(): string | null {
  const { config } = vapidConfig();
  return config?.publicKey ?? null;
}

// ---------------------------------------------------------------------------
// WhatsApp Cloud API (Meta)
// ---------------------------------------------------------------------------

/**
 * Telefone BR -> E.164 sem '+' (ex.: '11999990000' -> '5511999990000').
 * Aceita já com 55. Retorna null se não for celular BR válido.
 */
export function normalizeWhatsappRecipient(value: string): string | null {
  const digits = normalizePhoneBR(value, true);
  return digits ? `55${digits}` : null;
}

export interface WhatsappTemplateSend {
  name: string;
  language: string;
  /** Parâmetros do corpo, na ordem das variáveis do template. */
  parameters: string[];
}

export async function sendWhatsapp(input: {
  recipient: string;
  body: string;
  template?: WhatsappTemplateSend | null;
}): Promise<SendResult> {
  const { config } = whatsappConfig();
  if (!config) {
    return {
      ok: false,
      providerMessageId: null,
      error: channelNotConfiguredError('whatsapp'),
      permanent: false,
      statusCode: null,
      response: { notConfigured: true },
    };
  }
  const to = normalizeWhatsappRecipient(input.recipient);
  if (!to) {
    return {
      ok: false,
      providerMessageId: null,
      error: `Número de WhatsApp inválido para envio: "${input.recipient}". Esperado celular brasileiro com DDD.`,
      permanent: true,
      statusCode: null,
      response: {},
    };
  }
  if (config.provider === 'gupshup') {
    return sendWhatsappGupshup(config, to, input);
  }
  const payload: Record<string, unknown> = input.template
    ? {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'template',
        template: {
          name: input.template.name,
          language: { code: input.template.language || 'pt_BR' },
          ...(input.template.parameters.length > 0
            ? {
                components: [
                  {
                    type: 'body',
                    parameters: input.template.parameters.map((text) => ({
                      type: 'text',
                      text,
                    })),
                  },
                ],
              }
            : {}),
        },
      }
    : {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { preview_url: false, body: input.body },
      };

  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/${config.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (err) {
    return {
      ok: false,
      providerMessageId: null,
      error: sanitize(
        `Falha de rede ao chamar a WhatsApp Cloud API: ${err instanceof Error ? err.message : String(err)}`,
      ),
      permanent: false,
      statusCode: null,
      response: {},
    };
  }

  const text = await response.text().catch(() => '');
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text.slice(0, 500) };
  }

  if (response.ok) {
    const messages = Array.isArray(json.messages) ? json.messages : [];
    const first = messages[0] as { id?: unknown } | undefined;
    const providerMessageId = typeof first?.id === 'string' ? first.id : null;
    return {
      ok: true,
      providerMessageId,
      error: null,
      permanent: false,
      statusCode: response.status,
      response: { status: response.status, messagingProduct: json.messaging_product ?? null },
    };
  }

  const errorObj = (json.error ?? {}) as Record<string, unknown>;
  const parts = [
    typeof errorObj.message === 'string' ? errorObj.message : `HTTP ${response.status}`,
    errorObj.code != null ? `código ${String(errorObj.code)}` : null,
    errorObj.error_subcode != null ? `subcódigo ${String(errorObj.error_subcode)}` : null,
    typeof errorObj.details === 'string' ? errorObj.details : null,
  ].filter(Boolean);
  return {
    ok: false,
    providerMessageId: null,
    error: sanitize(`WhatsApp Cloud API recusou o envio: ${parts.join(' — ')}`),
    // 4xx de validação/template não se resolve com retry cego, exceto 429.
    permanent: response.status >= 400 && response.status < 500 && response.status !== 429,
    statusCode: response.status,
    response: {
      status: response.status,
      code: errorObj.code ?? null,
      subcode: errorObj.error_subcode ?? null,
      type: errorObj.type ?? null,
    },
  };
}

/**
 * Envio via Gupshup (parceiro oficial, coexistência): mesmo número no
 * aplicativo WhatsApp Business e disparos pelo sistema. Template é
 * identificado pelo ID da Gupshup (guardado em providerTemplateName);
 * texto livre só dentro da janela de 24h, igual à Cloud API.
 */
async function sendWhatsappGupshup(
  config: WhatsappConfig,
  to: string,
  input: { body: string; template?: WhatsappTemplateSend | null },
): Promise<SendResult> {
  const form = new URLSearchParams({
    channel: 'whatsapp',
    source: config.sourceNumber,
    destination: to,
    'src.name': config.appName,
  });
  let path = '/msg';
  if (input.template) {
    path = '/template/msg';
    form.set('template', JSON.stringify({
      id: input.template.name,
      params: input.template.parameters,
    }));
  } else {
    form.set('message', JSON.stringify({ type: 'text', text: input.body }));
  }
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        apikey: config.token,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (err) {
    return {
      ok: false,
      providerMessageId: null,
      error: sanitize(
        `Falha de rede ao chamar a Gupshup: ${err instanceof Error ? err.message : String(err)}`,
      ),
      permanent: false,
      statusCode: null,
      response: {},
    };
  }
  const text = await response.text().catch(() => '');
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  const status = typeof json.status === 'string' ? json.status : '';
  if (response.ok && (status === 'submitted' || status === 'success' || json.messageId)) {
    return {
      ok: true,
      providerMessageId: typeof json.messageId === 'string' ? json.messageId : null,
      error: null,
      permanent: false,
      statusCode: response.status,
      response: { status: response.status, provider: 'gupshup', gupshupStatus: status || null },
    };
  }
  const detail =
    (typeof json.message === 'string' && json.message) ||
    (typeof json.error === 'string' && json.error) ||
    `HTTP ${response.status}`;
  return {
    ok: false,
    providerMessageId: null,
    error: sanitize(`Gupshup recusou o envio: ${detail}`),
    permanent: response.status >= 400 && response.status < 500 && response.status !== 429,
    statusCode: response.status,
    response: { status: response.status, provider: 'gupshup', gupshupStatus: status || null },
  };
}

// ---------------------------------------------------------------------------
// E-mail SMTP (nodemailer)
// ---------------------------------------------------------------------------

let cachedTransporter: { key: string; transporter: Transporter } | null = null;

function getTransporter(config: SmtpConfig): Transporter {
  const key = [config.host, config.port, config.secure, config.user, config.from].join('|');
  if (cachedTransporter?.key === key) return cachedTransporter.transporter;
  const transporter = createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.user ? { auth: { user: config.user, pass: config.password } } : {}),
    // STARTTLS oportunista do nodemailer quando o servidor oferece;
    // SMTP_REQUIRE_TLS=true força (recomendado fora de teste local).
    // TLS obrigatório por padrão (credencial nunca em texto puro);
    // SMTP_REQUIRE_TLS=false só para servidor local de teste.
    requireTLS: env('SMTP_REQUIRE_TLS') !== 'false'
      && config.host !== 'localhost' && config.host !== '127.0.0.1',
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
  cachedTransporter = { key, transporter };
  return transporter;
}

export async function sendEmailMessage(input: {
  recipient: string;
  subject: string;
  body: string;
}): Promise<SendResult> {
  const { config } = smtpConfig();
  if (!config) {
    return {
      ok: false,
      providerMessageId: null,
      error: channelNotConfiguredError('email'),
      permanent: false,
      statusCode: null,
      response: { notConfigured: true },
    };
  }
  const recipient = input.recipient.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return {
      ok: false,
      providerMessageId: null,
      error: `E-mail de destino inválido: "${input.recipient}".`,
      permanent: true,
      statusCode: null,
      response: {},
    };
  }
  try {
    const info = await getTransporter(config).sendMail({
      from: config.from,
      to: recipient,
      subject: input.subject,
      text: input.body,
    });
    const accepted = Array.isArray(info.accepted) ? info.accepted.map(String) : [];
    const rejected = Array.isArray(info.rejected) ? info.rejected.map(String) : [];
    if (accepted.length === 0) {
      return {
        ok: false,
        providerMessageId: null,
        error: `Servidor SMTP não aceitou o destinatário ${recipient}.`,
        permanent: true,
        statusCode: null,
        response: { accepted, rejected },
      };
    }
    return {
      ok: true,
      providerMessageId:
        typeof info.messageId === 'string' ? info.messageId.replace(/^<|>$/g, '') : null,
      error: null,
      permanent: false,
      statusCode: null,
      response: {
        accepted,
        rejected,
        smtpResponse: typeof info.response === 'string' ? info.response.slice(0, 300) : null,
      },
    };
  } catch (err) {
    const e = err as { message?: string; responseCode?: number; code?: string };
    const responseCode = typeof e.responseCode === 'number' ? e.responseCode : null;
    return {
      ok: false,
      providerMessageId: null,
      error: sanitize(
        `Falha no envio SMTP: ${e.message ?? (err instanceof Error ? err.message : String(err))}`,
      ),
      // 5xx do servidor (caixa inexistente etc.) é definitivo; 4xx tenta de novo.
      permanent: responseCode != null && responseCode >= 500 && responseCode < 600,
      statusCode: responseCode,
      response: { code: e.code ?? null, responseCode },
    };
  }
}

// ---------------------------------------------------------------------------
// Web Push (VAPID)
// ---------------------------------------------------------------------------

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function sendPushMessage(input: {
  subscription: PushSubscriptionKeys;
  title: string;
  body: string;
  data?: Record<string, unknown>;
}): Promise<SendResult> {
  const { config } = vapidConfig();
  if (!config) {
    return {
      ok: false,
      providerMessageId: null,
      error: channelNotConfiguredError('push'),
      permanent: false,
      statusCode: null,
      response: { notConfigured: true },
    };
  }
  try {
    const result = await sendWebPushNotification(
      {
        endpoint: input.subscription.endpoint,
        keys: { p256dh: input.subscription.p256dh, auth: input.subscription.auth },
      },
      JSON.stringify({ title: input.title, body: input.body, data: input.data ?? {} }),
      {
        vapidDetails: {
          subject: config.subject,
          publicKey: config.publicKey,
          privateKey: config.privateKey,
        },
        TTL: 24 * 60 * 60,
        urgency: 'normal',
        timeout: 15_000,
      },
    );
    return {
      ok: true,
      // Push não devolve id de mensagem: confirmação é o status HTTP.
      providerMessageId: null,
      error: null,
      permanent: false,
      statusCode: result.statusCode,
      response: { status: result.statusCode },
    };
  } catch (err) {
    const e = err as { statusCode?: number; body?: string; message?: string };
    const statusCode = typeof e.statusCode === 'number' ? e.statusCode : null;
    const gone = statusCode === 404 || statusCode === 410;
    return {
      ok: false,
      providerMessageId: null,
      error: sanitize(
        gone
          ? `Inscrição push expirada/removida (HTTP ${statusCode}); inscrição desativada.`
          : `Falha no Web Push${statusCode ? ` (HTTP ${statusCode})` : ''}: ${e.body?.slice(0, 300) || e.message || String(err)}`,
      ),
      permanent: gone || (statusCode != null && statusCode >= 400 && statusCode < 500 && statusCode !== 429),
      statusCode,
      response: { status: statusCode },
    };
  }
}
