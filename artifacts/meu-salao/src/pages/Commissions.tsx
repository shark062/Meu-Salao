import { useEffect, useMemo, useState } from 'react';
import { CheckCheck, HandCoins } from 'lucide-react';
import { fetchAdminProfessionals, type Id, type ProfessionalFull } from '../lib/api';
import { dateTime, errMsg, money } from '../lib/format';
import {
  EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle,
  SelectField, useFetch, useToast,
} from '../components/ui';
import {
  PeriodSelector, periodKey, periodParams, usePeriodState,
} from '../components/PeriodSelector';
import {
  ChartCard, FinancialStatusBadge, IndicatorCard, PAYMENT_METHODS,
  fetchCommissions, isOpenStatus, payCommissions,
} from './financialShared';

/** View admin `comissoes`: totais, resumo por profissional, seleção e pagamento. */
export function CommissionsPage() {
  const { toast, show } = useToast();
  const [period, setPeriod] = usePeriodState('mes');
  const [status, setStatus] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [paymentMethod, setPaymentMethod] = useState('pix');
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState('');

  const validPeriod = periodParams(period) !== null;
  const data = useFetch(async () => {
    if (!validPeriod) return null;
    return fetchCommissions({ period, professionalId, status });
  }, [periodKey(period), professionalId, status]);

  const professionals = useFetch<ProfessionalFull[]>(
    () => fetchAdminProfessionals().then((r) => r.items).catch(() => []));

  // Trocar filtro limpa a seleção para não pagar comissão fora da tela.
  useEffect(() => { setSelected(new Set()); }, [periodKey(period), professionalId, status]); // eslint-disable-line react-hooks/exhaustive-deps

  const pending = useMemo(
    () => (data.data?.items ?? []).filter((c) => isOpenStatus(c.status)),
    [data.data],
  );
  const selectedItems = pending.filter((c) => selected.has(String(c.id)));
  const selectedTotal = selectedItems.reduce((acc, c) => acc + c.amountCents, 0);

  function toggle(id: Id) {
    setSelected((prev) => {
      const next = new Set(prev);
      const key = String(id);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  async function pay() {
    if (!selectedItems.length) { setPayError('Selecione ao menos uma comissão pendente.'); return; }
    setPaying(true); setPayError('');
    try {
      const result = await payCommissions(selectedItems.map((c) => c.id), paymentMethod);
      const ignored = result.ignoredIds.length;
      show(
        `Comissões pagas: ${money(result.totalCents)} (${result.paidIds.length} item${result.paidIds.length === 1 ? '' : 's'})`
        + (ignored ? `. ${ignored} ignorada${ignored === 1 ? '' : 's'} (já pagas ou inválidas).` : '.'),
      );
      setSelected(new Set());
      data.reload();
    } catch (e) {
      setPayError(errMsg(e));
    } finally {
      setPaying(false);
    }
  }

  const d = data.data;

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <PageTitle title="Comissões"
        subtitle="Comissões geradas a cada atendimento, com pagamento em lote para a equipe." />

      <PeriodSelector value={period} onChange={setPeriod} />

      <GlassCard className="grid grid-cols-2 gap-3">
        <SelectField label="Profissional" value={professionalId} onChange={setProfessionalId}
          options={[{ value: '', label: 'Todas as profissionais' },
            ...(professionals.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))]} />
        <SelectField label="Situação" value={status} onChange={setStatus} options={[
          { value: '', label: 'Todas as situações' },
          { value: 'pendente', label: 'Pendentes' },
          { value: 'pago', label: 'Pagas (histórico)' },
        ]} />
      </GlassCard>

      {!validPeriod
        ? <GlassCard><p className="text-muted">Escolha as datas do período personalizado para ver as comissões.</p></GlassCard>
        : data.loading ? <Loading label="Carregando comissões…" />
        : data.error || !d
          ? <ErrorBox message={data.error || 'Não foi possível carregar as comissões agora.'} onRetry={data.reload} />
          : (
            <>
              <section aria-label="Totais de comissões" className="grid gap-4 grid-cols-3">
                <IndicatorCard label="Gerado no período" valueCents={d.totals.geradoCents} />
                <IndicatorCard label="Já pago" valueCents={d.totals.pagoCents} />
                <IndicatorCard highlight label="Pendente" valueCents={d.totals.pendenteCents} />
              </section>

              <div className="grid gap-6 lg:grid-cols-2 items-start">
                <ChartCard title="Comissões por profissional" subtitle="Total gerado no período"
                  centerLabel="Gerado"
                  slices={d.porProfissional.map((p) => ({
                    label: p.professionalName || 'Profissional',
                    valueCents: p.geradoCents,
                  }))} />
                <GlassCard>
                  <h3 className="text-lg font-bold mb-3">Resumo por profissional</h3>
                  {d.porProfissional.length === 0
                    ? <p className="text-muted text-sm">Sem dados no período. As comissões aparecem conforme os atendimentos são finalizados.</p>
                    : (
                      <ul className="flex flex-col gap-3">
                        {d.porProfissional.map((p) => (
                          <li key={String(p.professionalId)} className="rounded-2xl border p-3.5"
                            style={{ borderColor: 'var(--glass-border)', background: 'var(--glass-bg)' }}>
                            <p className="font-semibold">{p.professionalName || 'Profissional'}</p>
                            <p className="text-muted text-sm mt-0.5">
                              Gerado <strong>{money(p.geradoCents)}</strong> • Pago {money(p.pagoCents)} •{' '}
                              Pendente <strong className="text-gold">{money(p.pendenteCents)}</strong>
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                </GlassCard>
              </div>

              {pending.length > 0 && (
                <GlassCard className="glass-strong">
                  <h3 className="text-lg font-bold flex items-center gap-2">
                    <HandCoins className="text-gold" aria-hidden /> Pagar comissões pendentes
                  </h3>
                  <p className="text-muted text-sm mt-1">
                    Marque as comissões na lista abaixo. Selecionadas:{' '}
                    <strong className="text-gold">{selectedItems.length}</strong> • total{' '}
                    <strong className="text-gold">{money(selectedTotal)}</strong>
                  </p>
                  {payError && <div className="mt-3"><Notice kind="error">{payError}</Notice></div>}
                  <div className="grid sm:grid-cols-3 gap-3 mt-4 items-end">
                    <button type="button" className="btn-ghost" disabled={paying}
                      onClick={() => setSelected(new Set(pending.map((c) => String(c.id))))}>
                      <CheckCheck size={17} className="text-gold" aria-hidden /> Selecionar todas ({pending.length})
                    </button>
                    <SelectField label="Forma de pagamento" value={paymentMethod} onChange={setPaymentMethod}
                      options={PAYMENT_METHODS} />
                    <button type="button" className="btn-gold" disabled={paying || selectedItems.length === 0}
                      onClick={() => void pay()}>
                      {paying ? 'Pagando…' : `Pagar ${money(selectedTotal)}`}
                    </button>
                  </div>
                </GlassCard>
              )}

              {d.items.length === 0
                ? <EmptyState title="Nenhuma comissão no período"
                    text="Quando atendimentos com comissão forem finalizados, eles aparecem aqui para pagamento." />
                : (
                  <ul className="flex flex-col gap-3" aria-label="Comissões">
                    {d.items.map((c) => {
                      const open = isOpenStatus(c.status);
                      const checked = selected.has(String(c.id));
                      return (
                        <li key={String(c.id)} className="glass glass-hover p-4 sm:p-5">
                          <div className="flex items-start gap-3">
                            {open ? (
                              <input type="checkbox" checked={checked} onChange={() => toggle(c.id)}
                                className="mt-1.5 w-5 h-5 shrink-0 cursor-pointer"
                                style={{ accentColor: 'var(--accent)' }}
                                aria-label={`Selecionar comissão de ${c.professionalName || 'profissional'}, ${money(c.amountCents)}`} />
                            ) : <span className="w-5 shrink-0" aria-hidden />}
                            <div className="flex-1 min-w-0">
                              <p className="font-semibold break-words">
                                {c.professionalName || 'Profissional'}
                                {c.serviceName ? ` — ${c.serviceName}` : ''}
                              </p>
                              <p className="text-muted text-sm">
                                Base {money(c.baseCents)}
                                {c.percent !== null
                                  ? ` • ${c.percent.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`
                                  : ''}
                                {c.createdAt ? ` • gerada em ${dateTime(c.createdAt)}` : ''}
                                {c.paidAt ? ` • paga em ${dateTime(c.paidAt)}` : ''}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="font-bold text-lg whitespace-nowrap">{money(c.amountCents)}</p>
                              <div className="mt-1.5"><FinancialStatusBadge status={c.status} /></div>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
            </>
          )}
      {toast}
    </div>
  );
}
