/**
 * Notificações da agenda (Fase 4) + automações (Fase 7).
 *
 * 1) Notificações INTERNAS reais (`notifications`): novo agendamento avisa
 *    os admins; confirmação/cancelamento/remarcação avisam a cliente (se
 *    tiver conta) e os admins conforme o caso. Aparecem em
 *    GET /api/me/notifications. Respeitam a preferência "internal" da
 *    usuária, exceto eventos críticos de admin (notifyAdmins). Com VAPID
 *    configurado e inscrição ativa, o push é enfileirado junto
 *    (lib/automations.ts); sem VAPID, nada é fingido.
 *
 * 2) Lembretes externos (fila `message_queue`): 24h, no dia (horário
 *    configurado) e 2h antes, com templates editáveis, preferências da
 *    cliente e dedupe estável. A implementação vive em lib/automations.ts
 *    (scheduleAppointmentReminders/cancelAppointmentReminders, reexportadas
 *    aqui p/ as rotas da agenda); o worker de lá processa a fila.
 *
 * Todas as funções aceitam executor (db ou transação) p/ rodarem na mesma
 * transação da reserva/transição: ou grava tudo, ou nada.
 */
import { clientsTable, usersTable, type AppointmentStatus } from '@workspace/db';
import { and, eq } from 'drizzle-orm';
import { SALON_TIMEZONE, type AppointmentRow, type DbExecutor } from './availability.js';
import { createInternalNotifications } from './automations.js';

export {
  cancelAppointmentReminders,
  scheduleAppointmentReminders,
} from './automations.js';

export interface NotificationInput {
  kind: string;
  title: string;
  body?: string | null;
  data?: Record<string, unknown>;
}

/** 'segunda-feira, 15/12/2026 às 09:00' no fuso do salão. */
export function formatAppointmentWhen(date: Date): string {
  const formatted = new Intl.DateTimeFormat('pt-BR', {
    timeZone: SALON_TIMEZONE,
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
  // pt-BR devolve "segunda-feira, 15/12/2026, 09:00" — troca a última vírgula.
  return formatted.replace(/, (\d{2}:\d{2})$/, ' às $1');
}

export async function notifyUsers(
  executor: DbExecutor,
  userIds: Array<number | null | undefined>,
  input: NotificationInput,
  options: { critical?: boolean; category?: 'transacional' | 'promocional' } = {},
): Promise<void> {
  await createInternalNotifications(executor, userIds, input, options);
}

/**
 * Todos os admins ativos. Evento operacional crítico por padrão: continua
 * chegando mesmo se o admin desligou notificações internas comuns.
 */
export async function notifyAdmins(
  executor: DbExecutor,
  input: NotificationInput,
  options: { excludeUserId?: number; critical?: boolean } = {},
): Promise<void> {
  const admins = await executor
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(and(eq(usersTable.role, 'admin'), eq(usersTable.isActive, true)));
  await notifyUsers(
    executor,
    admins.map((a) => a.id).filter((id) => id !== options.excludeUserId),
    input,
    { critical: options.critical ?? true },
  );
}

/** Cliente do agendamento, se ela tiver conta vinculada. */
export async function notifyClient(
  executor: DbExecutor,
  clientId: number,
  input: NotificationInput,
): Promise<void> {
  const [client] = await executor
    .select({ userId: clientsTable.userId })
    .from(clientsTable)
    .where(eq(clientsTable.id, clientId))
    .limit(1);
  await notifyUsers(executor, [client?.userId], input);
}

function appointmentData(appointment: AppointmentRow): Record<string, unknown> {
  return {
    appointmentId: appointment.id,
    clientId: appointment.clientId,
    professionalId: appointment.professionalId,
    serviceId: appointment.serviceId,
    startsAt: appointment.startsAt.toISOString(),
    status: appointment.status,
  };
}

export interface AppointmentNoticeContext {
  clientName: string;
  professionalName: string;
  serviceName: string;
}

/** Novo agendamento: admins sempre; cliente recebe o retorno da própria ação. */
export async function notifyAppointmentCreated(
  executor: DbExecutor,
  appointment: AppointmentRow,
  context: AppointmentNoticeContext,
  options: { byAdminUserId?: number } = {},
): Promise<void> {
  const when = formatAppointmentWhen(appointment.startsAt);
  const statusText =
    appointment.status === 'confirmado' ? 'já confirmado' : 'aguardando confirmação';
  await notifyAdmins(
    executor,
    {
      kind: 'appointment.created',
      title: 'Novo agendamento',
      body: `${context.clientName} agendou ${context.serviceName} com ${context.professionalName} para ${when} (${statusText}).`,
      data: appointmentData(appointment),
    },
    { excludeUserId: options.byAdminUserId },
  );
  if (options.byAdminUserId == null) {
    // Reserva online: confirma p/ a cliente o que foi registrado.
    await notifyClient(executor, appointment.clientId, {
      kind: 'appointment.created',
      title:
        appointment.status === 'confirmado'
          ? 'Agendamento confirmado'
          : 'Agendamento recebido',
      body:
        appointment.status === 'confirmado'
          ? `Seu horário de ${context.serviceName} com ${context.professionalName} está confirmado para ${when}.`
          : `Recebemos seu pedido de ${context.serviceName} com ${context.professionalName} para ${when}. Avisaremos assim que o salão confirmar.`,
      data: appointmentData(appointment),
    });
  } else {
    await notifyClient(executor, appointment.clientId, {
      kind: 'appointment.created',
      title: 'Horário agendado pelo salão',
      body: `O salão agendou ${context.serviceName} com ${context.professionalName} para ${when}.`,
      data: appointmentData(appointment),
    });
  }
}

export async function notifyAppointmentStatusChanged(
  executor: DbExecutor,
  appointment: AppointmentRow,
  context: AppointmentNoticeContext,
  fromStatus: AppointmentStatus,
): Promise<void> {
  const when = formatAppointmentWhen(appointment.startsAt);
  const data = { ...appointmentData(appointment), fromStatus };
  switch (appointment.status) {
    case 'confirmado':
      await notifyClient(executor, appointment.clientId, {
        kind: 'appointment.confirmed',
        title: 'Agendamento confirmado',
        body: `Seu horário de ${context.serviceName} com ${context.professionalName} foi confirmado para ${when}. Te esperamos!`,
        data,
      });
      break;
    case 'cancelado':
      await notifyClient(executor, appointment.clientId, {
        kind: 'appointment.cancelled',
        title: 'Agendamento cancelado',
        body: `Seu horário de ${context.serviceName} com ${context.professionalName} (${when}) foi cancelado pelo salão. Fale com a gente para remarcar.`,
        data,
      });
      break;
    case 'concluido':
      await notifyClient(executor, appointment.clientId, {
        kind: 'appointment.completed',
        title: 'Atendimento concluído',
        body: `Obrigada pela visita! Seu atendimento de ${context.serviceName} com ${context.professionalName} foi concluído.`,
        data,
      });
      break;
    case 'nao_compareceu':
      await notifyAdmins(executor, {
        kind: 'appointment.no_show',
        title: 'Cliente não compareceu',
        body: `${context.clientName} não compareceu ao horário de ${context.serviceName} com ${context.professionalName} (${when}).`,
        data,
      });
      break;
    default:
      break;
  }
}

/** Cancelamento/remarcação feitos pela cliente: admins são avisados. */
export async function notifyAppointmentCancelledByClient(
  executor: DbExecutor,
  appointment: AppointmentRow,
  context: AppointmentNoticeContext,
): Promise<void> {
  const when = formatAppointmentWhen(appointment.startsAt);
  await notifyAdmins(executor, {
    kind: 'appointment.cancelled',
    title: 'Agendamento cancelado pela cliente',
    body: `${context.clientName} cancelou ${context.serviceName} com ${context.professionalName} (${when}).`,
    data: appointmentData(appointment),
  });
  await notifyClient(executor, appointment.clientId, {
    kind: 'appointment.cancelled',
    title: 'Agendamento cancelado',
    body: `Seu horário de ${context.serviceName} com ${context.professionalName} (${when}) foi cancelado.`,
    data: appointmentData(appointment),
  });
}

export async function notifyAppointmentRescheduled(
  executor: DbExecutor,
  appointment: AppointmentRow,
  context: AppointmentNoticeContext,
  previousStartsAt: Date,
  options: { byAdmin?: boolean } = {},
): Promise<void> {
  const when = formatAppointmentWhen(appointment.startsAt);
  const before = formatAppointmentWhen(previousStartsAt);
  const data = { ...appointmentData(appointment), previousStartsAt: previousStartsAt.toISOString() };
  if (options.byAdmin) {
    await notifyClient(executor, appointment.clientId, {
      kind: 'appointment.rescheduled',
      title: 'Horário remarcado pelo salão',
      body: `Seu horário de ${context.serviceName} com ${context.professionalName} mudou de ${before} para ${when}.`,
      data,
    });
  } else {
    await notifyAdmins(executor, {
      kind: 'appointment.rescheduled',
      title: 'Agendamento remarcado pela cliente',
      body: `${context.clientName} remarcou ${context.serviceName} com ${context.professionalName} de ${before} para ${when}.`,
      data,
    });
    await notifyClient(executor, appointment.clientId, {
      kind: 'appointment.rescheduled',
      title: 'Horário remarcado',
      body: `Seu horário de ${context.serviceName} com ${context.professionalName} agora é ${when}.`,
      data,
    });
  }
}
