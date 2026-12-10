/**
 * Estrutura de envio de e-mail via SMTP (somente node:net / node:tls,
 * sem dependência externa).
 *
 * Configuração por variáveis de ambiente:
 *   SMTP_HOST, SMTP_PORT (padrão 587), SMTP_USER, SMTP_PASSWORD,
 *   EMAIL_FROM (padrão: SMTP_USER), SMTP_SECURE=true para TLS implícito (465).
 *   Legado aceito: SMTP_PASS / SMTP_FROM. A fila da Fase 7 usa nodemailer
 *   (lib/channels.ts) com as mesmas variáveis; este módulo atende o fluxo
 *   síncrono de recuperação de senha.
 *
 * Honestidade: se o SMTP não estiver configurado, NADA é simulado —
 * retorna { configured: false } e registra log estruturado. A UI avisa
 * a usuária de que o e-mail não está configurado.
 */
import { connect as netConnect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { safeErrorMessage } from './errors.js';

export interface MailResult {
  configured: boolean;
  sent: boolean;
  error?: string;
}

interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  secure: boolean;
}

function getSmtpConfig(): SmtpConfig | null {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASSWORD ?? process.env.SMTP_PASS;
  if (!host || !user || !pass) return null;
  const port = Number(process.env.SMTP_PORT ?? 587);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return {
    host,
    port,
    user,
    pass,
    from: process.env.EMAIL_FROM?.trim() || process.env.SMTP_FROM?.trim() || user,
    secure: process.env.SMTP_SECURE === 'true' || port === 465,
  };
}

export function isEmailConfigured(): boolean {
  return getSmtpConfig() !== null;
}

function logStructured(event: string, fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ level: 'info', event, ...fields }));
}

/** Lê uma resposta SMTP completa (trata linhas de continuação "250-..."). */
function readResponse(socket: Socket, timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Tempo esgotado aguardando resposta do servidor SMTP.'));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\r\n').filter((line) => line.length > 0);
      const last = lines[lines.length - 1];
      if (last && /^\d{3} /.test(last)) {
        cleanup();
        resolve(buffer);
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
    };
    socket.on('data', onData);
    socket.on('error', onError);
  });
}

async function command(socket: Socket, line: string, expected: number[]): Promise<string> {
  socket.write(`${line}\r\n`);
  const response = await readResponse(socket);
  const code = Number(response.slice(0, 3));
  if (!expected.includes(code)) {
    throw new Error(`SMTP respondeu ${code} para comando inesperado.`);
  }
  return response;
}

function encodeHeader(value: string): string {
  // Assunto em UTF-8 (RFC 2047) para acentos não quebrarem.
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

async function sendViaSmtp(
  config: SmtpConfig,
  to: string,
  subject: string,
  text: string,
): Promise<void> {
  let socket: Socket = config.secure
    ? tlsConnect({ host: config.host, port: config.port, servername: config.host })
    : netConnect({ host: config.host, port: config.port });
  socket.setTimeout(20_000, () => socket.destroy(new Error('Timeout SMTP.')));

  try {
    const greeting = await readResponse(socket);
    if (!greeting.startsWith('220')) throw new Error('Servidor SMTP não respondeu à saudação.');

    let ehlo = await command(socket, 'EHLO meu-salao', [250]);

    if (!config.secure && !/STARTTLS/i.test(ehlo)
        && config.host !== 'localhost' && config.host !== '127.0.0.1') {
      // Sem STARTTLS a credencial iria em texto puro: falha fechada.
      throw new Error('Servidor SMTP sem STARTTLS: envio recusado por segurança.');
    }
    if (!config.secure && /STARTTLS/i.test(ehlo)) {
      await command(socket, 'STARTTLS', [220]);
      socket = tlsConnect({ socket, servername: config.host });
      await new Promise<void>((resolve, reject) => {
        socket.once('secureConnect', resolve);
        socket.once('error', reject);
      });
      ehlo = await command(socket, 'EHLO meu-salao', [250]);
    }
    void ehlo;

    await command(socket, 'AUTH LOGIN', [334]);
    await command(socket, Buffer.from(config.user).toString('base64'), [334]);
    await command(socket, Buffer.from(config.pass).toString('base64'), [235]);

    await command(socket, `MAIL FROM:<${config.from}>`, [250]);
    await command(socket, `RCPT TO:<${to}>`, [250, 251]);
    await command(socket, 'DATA', [354]);

    const body = text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    const message = [
      `From: ${config.from}`,
      `To: ${to}`,
      `Subject: ${encodeHeader(subject)}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: 8bit',
      '',
      body,
      '.',
      '',
    ].join('\r\n');
    await command(socket, message.replace(/\r\n$/, ''), [250]);
    await command(socket, 'QUIT', [221]).catch(() => undefined);
  } finally {
    socket.destroy();
  }
}

/**
 * Envia um e-mail de texto simples.
 * Sem SMTP configurado: { configured: false, sent: false } + log (sem simular).
 * Com SMTP e falha real: { configured: true, sent: false, error } + log.
 */
export async function sendEmail(to: string, subject: string, text: string): Promise<MailResult> {
  const config = getSmtpConfig();
  if (!config) {
    logStructured('email.not_configured', {});
    return { configured: false, sent: false };
  }
  try {
    await sendViaSmtp(config, to, subject, text);
    logStructured('email.sent', {});
    return { configured: true, sent: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha desconhecida no SMTP.';
    console.error(JSON.stringify({ level: 'error', event: 'email.failed', error: safeErrorMessage(message) }));
    return { configured: true, sent: false, error: message };
  }
}

/** URL pública do app para links em e-mails (APP_URL ou FRONTEND_URL). */
export function appBaseUrl(): string | null {
  const raw = process.env.APP_URL?.trim() || process.env.FRONTEND_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}
