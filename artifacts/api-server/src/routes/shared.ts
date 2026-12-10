/** Helpers compartilhados entre rotas (catálogo público, settings, agenda). */
import {
  appointmentsTable,
  clientPackagesTable,
  clientsTable,
  db,
  packageUsagesTable,
  professionalsTable,
  promotionsTable,
  rafflesTable,
  salonSettingsTable,
  servicesTable,
} from '@workspace/db';
import { asc, eq, inArray } from 'drizzle-orm';
import { noticeFromSnapshot } from '../lib/fees.js';

export type ServiceRow = typeof servicesTable.$inferSelect;
export type AppointmentRow = typeof appointmentsTable.$inferSelect;
export type SettingsRow = typeof salonSettingsTable.$inferSelect;

export function publicService(service: ServiceRow) {
  return {
    id: service.id,
    name: service.name,
    description: service.description,
    photoUrl: service.photoUrl,
    priceCents: service.priceCents,
    durationMinutes: service.durationMinutes,
    bufferMinutes: service.bufferMinutes,
  };
}

export async function activeServices(): Promise<ServiceRow[]> {
  return db
    .select()
    .from(servicesTable)
    .where(eq(servicesTable.isActive, true))
    .orderBy(asc(servicesTable.sortOrder), asc(servicesTable.name));
}

function inWindow(startsAt: Date | null, endsAt: Date | null, now: Date): boolean {
  if (startsAt && startsAt.getTime() > now.getTime()) return false;
  if (endsAt && endsAt.getTime() < now.getTime()) return false;
  return true;
}

/** Promoções ativas e vigentes agora (limit opcional p/ vitrines resumidas). */
export async function activePromotions(limit?: number) {
  const now = new Date();
  const rows = await db
    .select()
    .from(promotionsTable)
    .where(eq(promotionsTable.isActive, true))
    .orderBy(asc(promotionsTable.startsAt), asc(promotionsTable.id));
  return rows
    .filter((row) => inWindow(row.startsAt, row.endsAt, now))
    .slice(0, limit ?? rows.length)
    .map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      imageUrl: row.imageUrl,
      discountKind: row.discountKind,
      discountValue: row.discountValue,
      serviceIds: row.serviceIds,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      maxUses: row.maxUses,
      maxUsesPerClient: row.maxUsesPerClient,
    }));
}

/** Sorteios ativos (status 'ativa') e vigentes agora. */
export async function activeRaffles() {
  const now = new Date();
  const rows = await db
    .select()
    .from(rafflesTable)
    .where(eq(rafflesTable.status, 'ativa'))
    .orderBy(asc(rafflesTable.startsAt), asc(rafflesTable.id));
  return rows
    .filter((row) => inWindow(row.startsAt, row.endsAt, now))
    .map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      prize: row.prize,
      imageUrl: row.imageUrl,
      rules: row.rules,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      drawAt: row.drawAt,
      status: row.status,
    }));
}

export async function getSettingsRow(): Promise<SettingsRow | null> {
  const [row] = await db
    .select()
    .from(salonSettingsTable)
    .where(eq(salonSettingsTable.id, 1))
    .limit(1);
  return row ?? null;
}

export function publicSettings(row: SettingsRow | null) {
  return {
    salonName: row?.salonName ?? 'Erides Souza Estúdio',
    logoUrl: row?.logoUrl ?? null,
    address: row?.address ?? null,
    phone: row?.phone ?? null,
    whatsapp: row?.whatsapp ?? null,
    email: row?.email ?? null,
    openingHours: row?.openingHours ?? {},
    cancellationPolicy: row?.cancellationPolicy ?? null,
    latePolicy: row?.latePolicy ?? null,
    toleranceMinutes: row?.toleranceMinutes ?? 15,
    paymentMethods: row?.paymentMethods ?? [],
  };
}

export function fullSettings(row: SettingsRow) {
  return { ...publicSettings(row), id: row.id, officialTheme: row.officialTheme, createdAt: row.createdAt, updatedAt: row.updatedAt };
}

/** Acrescenta nomes de serviço/profissional/cliente aos agendamentos. */
export async function enrichAppointments(rows: AppointmentRow[]) {
  if (rows.length === 0) return [];
  const serviceIds = [...new Set(rows.map((r) => r.serviceId))];
  const professionalIds = [...new Set(rows.map((r) => r.professionalId))];
  const clientIds = [...new Set(rows.map((r) => r.clientId))];
  const [services, professionals, clients] = await Promise.all([
    db
      .select({ id: servicesTable.id, name: servicesTable.name })
      .from(servicesTable)
      .where(inArray(servicesTable.id, serviceIds)),
    db
      .select({ id: professionalsTable.id, name: professionalsTable.name })
      .from(professionalsTable)
      .where(inArray(professionalsTable.id, professionalIds)),
    db
      .select({ id: clientsTable.id, name: clientsTable.name })
      .from(clientsTable)
      .where(inArray(clientsTable.id, clientIds)),
  ]);
  const serviceName = new Map(services.map((s) => [s.id, s.name]));
  const professionalName = new Map(professionals.map((p) => [p.id, p.name]));
  const clientName = new Map(clients.map((c) => [c.id, c.name]));
  // Vínculo de pacote (reserva lógica/debitado) em lote.
  const usages = await db
    .select()
    .from(packageUsagesTable)
    .where(
      inArray(
        packageUsagesTable.appointmentId,
        rows.map((r) => r.id),
      ),
    );
  const activeUsages = usages.filter(
    (u) => u.status === 'reservada' || u.status === 'consumida',
  );
  const clientPackages = activeUsages.length
    ? await db
        .select()
        .from(clientPackagesTable)
        .where(
          inArray(
            clientPackagesTable.id,
            [...new Set(activeUsages.map((u) => u.clientPackageId))],
          ),
        )
    : [];
  const packageById = new Map(clientPackages.map((cp) => [cp.id, cp]));
  const usageByAppointment = new Map(
    activeUsages.map((u) => [u.appointmentId, u]),
  );
  return rows.map((row) => {
    const usage = usageByAppointment.get(row.id);
    return {
      ...row,
      serviceName: serviceName.get(row.serviceId) ?? null,
      professionalName: professionalName.get(row.professionalId) ?? null,
      clientName: clientName.get(row.clientId) ?? null,
      cancellationPolicyNotice: noticeFromSnapshot(
        row.cancellationPolicySnapshot,
      ),
      packageLinked: usage
        ? {
            clientPackageId: usage.clientPackageId,
            packageName:
              packageById.get(usage.clientPackageId)?.packageName ?? null,
            usageId: usage.id,
            usageStatus: usage.status,
            allocatedCents: usage.allocatedCents,
            periodKey: usage.periodKey,
          }
        : null,
    };
  });
}
