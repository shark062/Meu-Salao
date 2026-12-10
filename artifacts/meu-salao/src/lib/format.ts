// Formatação pt-BR e saudação por horário de America/Sao_Paulo.
export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return 'valor a definir';
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function firstName(name: string | null | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? '';
}

export function greeting(now = new Date()): string {
  const hour = Number(
    new Intl.DateTimeFormat('pt-BR', { hour: 'numeric', hourCycle: 'h23', timeZone: 'America/Sao_Paulo' }).format(now),
  );
  if (hour >= 5 && hour < 12) return 'Bom dia';
  if (hour >= 12 && hour < 18) return 'Boa tarde';
  return 'Boa noite';
}

export function welcomeMessage(now = new Date()): string {
  const g = greeting(now);
  if (g === 'Bom dia') return 'Que seu dia comece lindo — estamos prontos para cuidar de você.';
  if (g === 'Boa tarde') return 'Uma pausa para você ficar ainda mais radiante.';
  return 'Relaxe, você merece esse momento de cuidado.';
}

export function dateTime(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
    timeZone: 'America/Sao_Paulo',
  }).format(d);
}

export function dateOnly(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const d = new Date(value.length === 10 ? `${value}T12:00:00` : value);
  if (Number.isNaN(d.getTime())) return value;
  return new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}

export function duration(minutes: number | null | undefined): string {
  if (!minutes) return '';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
}

export function initials(name: string | null | undefined): string {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'MS';
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

/** Redimensiona imagem (foto de perfil / papel de parede) para data URL leve. */
/** Foto de perfil: recorte quadrado central + compressão no aparelho.
 * Erro claro para arquivo inválido/grande; resultado jpeg <= ~280 KB. */
export function cropSquareImage(file: File, size = 512): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Esse arquivo não é uma imagem. Escolha uma foto JPG, PNG ou WebP.'));
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      reject(new Error('Foto muito grande (máximo 15 MB). Escolha outra imagem.'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const side = Math.min(img.width, img.height);
      if (!side) { reject(new Error('Não foi possível ler essa imagem. Tente outra foto.')); return; }
      const canvas = document.createElement('canvas');
      canvas.width = size; canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('Não foi possível processar a imagem neste aparelho.')); return; }
      ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      let quality = 0.85;
      let dataUrl = canvas.toDataURL('image/jpeg', quality);
      while (dataUrl.length > 280_000 && quality > 0.4) {
        quality -= 0.12;
        dataUrl = canvas.toDataURL('image/jpeg', quality);
      }
      if (dataUrl.length > 400_000) {
        reject(new Error('A foto ficou grande demais mesmo comprimida. Tente outra imagem.'));
        return;
      }
      resolve(dataUrl);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Arquivo de imagem inválido ou corrompido. Escolha outra foto.')); };
    img.src = url;
  });
}

export function resizeImage(file: File, maxSize: number, quality = 0.85): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('Não foi possível processar a imagem.')); return; }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Arquivo de imagem inválido.')); };
    img.src = url;
  });
}

/* ---------------- Fase 4: datas (America/Sao_Paulo), máscaras, validação ---------------- */

export const TZ = 'America/Sao_Paulo';

/** Data de hoje (YYYY-MM-DD) no fuso do salão. */
export function todayISO(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** YYYY-MM-DD do instante ISO, no fuso do salão. */
export function isoToDateISO(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : todayISO(d);
}

/** Soma dias a uma data YYYY-MM-DD (aritmética de calendário, sem fuso). */
export function addDaysISO(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1 + 0));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Segunda-feira da semana da data (YYYY-MM-DD). */
export function mondayISO(dateISO: string): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const dt = new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1));
  const shift = (dt.getUTCDay() + 6) % 7; // 0 = segunda
  return addDaysISO(dateISO, -shift);
}

export function monthRangeISO(year: number, month0: number): { from: string; to: string } {
  const from = `${year}-${String(month0 + 1).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  return { from, to: `${year}-${String(month0 + 1).padStart(2, '0')}-${String(last).padStart(2, '0')}` };
}

export const WEEKDAYS_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export const WEEKDAYS_LONG = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
export const MONTHS_LONG = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Dia da semana 0=domingo de uma data YYYY-MM-DD. */
export function weekdayOf(dateISO: string): number {
  const [y, m, d] = dateISO.split('-').map(Number);
  return new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1)).getUTCDay();
}

/** "segunda-feira, 15 de dezembro" a partir de YYYY-MM-DD. */
export function dateLong(dateISO: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateISO)) return dateOnly(dateISO);
  const [y, m, d] = dateISO.split('-').map(Number);
  return `${WEEKDAYS_LONG[weekdayOf(dateISO)]}, ${d} de ${MONTHS_LONG[(m ?? 1) - 1]} de ${y}`;
}

/** "15/12" curto. */
export function dateShort(dateISO: string): string {
  const [, m, d] = dateISO.split('-');
  return d && m ? `${d}/${m}` : dateISO;
}

/** Hora HH:MM de um instante ISO, no fuso do salão. */
export function timeOf(value: unknown): string {
  if (typeof value !== 'string' || !value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(d);
}

/** Converte "YYYY-MM-DDTHH:MM" (input datetime-local, horário do salão) para ISO com offset -03:00. */
export function localInputToISO(value: string): string {
  if (!value) return '';
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  return `${withSeconds}-03:00`;
}

/** Converte instante ISO para valor de input datetime-local no fuso do salão. */
export function isoToLocalInput(value: unknown): string {
  const date = isoToDateISO(value);
  const time = timeOf(value);
  return date && time ? `${date}T${time}` : '';
}

/* ---- dinheiro: entrada em reais (texto) <-> centavos ---- */

/** "1.234,56" | "1234.56" | "80" | "80,5" -> centavos; null se inválido/vazio. */
export function parseMoneyInput(text: string): number | null {
  const t = text.trim().replace(/^R\$\s?/, '').replace(/\s/g, '');
  if (!t) return null;
  let normalized: string;
  if (t.includes(',')) normalized = t.replace(/\./g, '').replace(',', '.');
  else normalized = t;
  const n = Number(normalized);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

/** Centavos -> texto para input ("1234,56"); null -> "". */
export function centsToInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

/* ---- máscaras e validações amigáveis (espelham o backend) ---- */

export function onlyDigits(text: string): string { return text.replace(/\D/g, ''); }

export function maskPhone(text: string): string {
  const d = onlyDigits(text).slice(0, 11);
  if (d.length <= 2) return d;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export function maskCpf(text: string): string {
  const d = onlyDigits(text).slice(0, 11);
  return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
}

export function maskCep(text: string): string {
  const d = onlyDigits(text).slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

export function isValidPhone(text: string): boolean {
  const d = onlyDigits(text);
  return d.length === 10 || d.length === 11;
}

export function isValidCep(text: string): boolean { return onlyDigits(text).length === 8; }

export function isValidEmail(text: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text.trim());
}

/** CPF com dígitos verificadores (aceita com ou sem máscara). */
export function isValidCpf(text: string): boolean {
  const d = onlyDigits(text);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const check = (len: number): boolean => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const rest = (sum * 10) % 11;
    return (rest === 10 ? 0 : rest) === Number(d[len]);
  };
  return check(9) && check(10);
}

export const UF_LIST = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];

/** Rótulos dos status de agendamento (enum do backend em português). */
export const APPOINTMENT_STATUS_LABEL: Record<string, string> = {
  aguardando_confirmacao: 'Aguardando confirmação',
  confirmado: 'Confirmado',
  em_andamento: 'Em andamento',
  concluido: 'Concluído',
  cancelado: 'Cancelado',
  nao_compareceu: 'Não compareceu',
};

export function statusLabel(status: string | null | undefined): string {
  if (!status) return '';
  return APPOINTMENT_STATUS_LABEL[status] ?? status.replace(/_/g, ' ');
}

export function errMsg(e: unknown): string {
  return e instanceof Error && e.message ? e.message : 'Algo não saiu como esperado. Tente novamente.';
}

/* ---------------- Fase 7: rótulos de automações/campanhas ---------------- */

/** Desconto: percentual (value = %) ou fixo (value = centavos). */
export function discountLabel(kind: string, value: number): string {
  if (!value) return 'desconto a definir';
  return kind === 'percent' ? `${value}% de desconto` : `${money(value)} de desconto`;
}

/** Estimativa do desconto sobre um preço em centavos (null se não dá para estimar). */
export function discountCentsFor(kind: string, value: number, priceCents: number | null): number | null {
  if (priceCents === null || !value) return null;
  const raw = kind === 'percent' ? Math.round((priceCents * value) / 100) : value;
  return Math.min(raw, priceCents);
}

export const CHANNEL_LABEL: Record<string, string> = {
  internal: 'Interno (no app)', in_app: 'Interno (no app)', app: 'Interno (no app)',
  whatsapp: 'WhatsApp', email: 'E-mail', push: 'Push (celular)',
  sms: 'SMS',
};
export function channelLabel(channel: string): string {
  return CHANNEL_LABEL[channel.toLowerCase()] ?? (channel || '—');
}

export const MESSAGE_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente', queued: 'Na fila', scheduled: 'Agendada', sending: 'Enviando',
  sent: 'Enviada', delivered: 'Entregue', read: 'Lida', failed: 'Falhou',
  error: 'Falhou', cancelled: 'Cancelada', canceled: 'Cancelada', skipped: 'Ignorada',
  pendente: 'Pendente', agendada: 'Agendada', enviada: 'Enviada', falhou: 'Falhou', cancelada: 'Cancelada',
};
export function messageStatusLabel(status: string): string {
  return MESSAGE_STATUS_LABEL[status.toLowerCase()] ?? (status ? status.replace(/_/g, ' ') : '—');
}

export const MESSAGE_CATEGORY_LABEL: Record<string, string> = {
  reminder: 'Lembrete', appointment_reminder: 'Lembrete de agendamento',
  confirmation: 'Confirmação', appointment_confirmation: 'Confirmação de agendamento',
  cancellation: 'Cancelamento', reschedule: 'Remarcação',
  birthday: 'Aniversário', promotional: 'Promocional', promotion: 'Promoção',
  transactional: 'Transacional', raffle: 'Sorteio', discount: 'Desconto',
};
const NOTIFICATION_KIND_LABEL: Record<string, string> = {
  'appointment.created': 'Agendamento', 'appointment.confirmed': 'Agendamento',
  'appointment.cancelled': 'Agendamento', 'appointment.rescheduled': 'Agendamento',
  'appointment.completed': 'Atendimento', 'appointment.no_show': 'Agendamento',
  'promotion.published': 'Promoção', 'birthday.today': 'Aniversário',
  'anamnesis.signed': 'Anamnese', 'document.finalized': 'Documento',
  'discount_approval.approved': 'Desconto', 'discount_approval.rejected': 'Desconto',
  'raffle.drawn': 'Sorteio', 'raffle.won': 'Sorteio',
};
export function messageCategoryLabel(category: string): string {
  const key = category.toLowerCase();
  return NOTIFICATION_KIND_LABEL[key] ?? MESSAGE_CATEGORY_LABEL[key]
    ?? (category ? category.replace(/_/g, ' ') : '—');
}

export const APPROVAL_STATUS_LABEL: Record<string, string> = {
  pending: 'Pendente', approved: 'Aprovado', rejected: 'Recusado',
  pendente: 'Pendente', aprovado: 'Aprovado', recusado: 'Recusado',
};
export function approvalStatusLabel(status: string): string {
  return APPROVAL_STATUS_LABEL[status.toLowerCase()] ?? (status ? status.replace(/_/g, ' ') : '—');
}
