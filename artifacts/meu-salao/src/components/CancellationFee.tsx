import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  fetchAdminCancellationPolicy, fetchCancellationNotice, saveAdminCancellationPolicy,
  waiveCancellationFee, type Appointment, type CancellationPolicy,
  type CancellationPolicyNotice,
} from '../lib/api';
import { centsToInput, errMsg, money, parseMoneyInput } from '../lib/format';
import {
  ConfirmDialog, ErrorBox, GlassCard, Loading, Notice, SelectField, TextField, Toggle,
} from './ui';

/**
 * Taxa de falta/cancelamento tardio: valores sempre da API/snapshot —
 * o front nunca calcula a taxa. Sem política, nenhum aviso de cobrança.
 */

/** Aviso na revisão do agendamento, antes de confirmar. */
export function CancellationFeeNotice({ servicePriceCents }: { servicePriceCents?: number | null }) {
  const [notice, setNotice] = useState<CancellationPolicyNotice | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchCancellationNotice(servicePriceCents)
      .then((n) => { if (!cancelled) setNotice(n); })
      .catch(() => undefined); // sem contrato/sem taxa: não inventa cobrança
    return () => { cancelled = true; };
  }, [servicePriceCents]);

  if (!notice) return null;
  const fee = notice.feeLabel || (notice.feeCents ? money(notice.feeCents) : '');
  const text = notice.text || (
    `Cancelamento com menos de ${notice.minNoticeHours ?? ''}h de antecedência ou falta ` +
    `sem aviso gera taxa de ${fee}, paga presencialmente no salão.`);
  return (
    <div role="note" className="glass-strong !rounded-2xl p-4 flex items-start gap-3"
      style={{ borderColor: 'var(--accent)' }}>
      <AlertTriangle size={20} aria-hidden className="text-gold shrink-0 mt-0.5" />
      <p className="text-sm">
        <strong>Política de cancelamento:</strong> {text}{' '}
        Ao confirmar, você declara estar ciente. Imprevistos acontecem — fale com o salão
        o quanto antes para remarcar.
      </p>
    </div>
  );
}

/** Taxa lançada/isenta no agendamento da cliente (sem tom punitivo). */
export function CancellationFeeBadge({ appointment }: { appointment: Appointment }) {
  const fee = appointment.cancellationFee;
  if (!fee) return null;
  if (fee.status === 'isenta' || fee.status === 'waived') {
    return (
      <p className="text-muted text-sm mt-1.5">
        Taxa de cancelamento de {money(fee.feeCents)} foi isentada pelo salão. 💛
      </p>
    );
  }
  return (
    <p className="text-sm mt-1.5">
      Taxa de cancelamento/falta de <strong className="text-gold">{money(fee.feeCents)}</strong>{' '}
      lançada para pagamento presencial no salão. Se foi um imprevisto, converse com a equipe.
    </p>
  );
}

/** Admin: isentar taxa com motivo obrigatório (auditado no backend). */
export function WaiveFeeButton({ appointment, onDone }: {
  appointment: Appointment; onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!appointment.cancellationFee || appointment.cancellationFee.status === 'isenta') return null;
  return (
    <>
      <button type="button" className="btn-ghost" onClick={() => setOpen(true)}>
        Isentar taxa de {money(appointment.cancellationFee.feeCents)}
      </button>
      {open && (
        <ConfirmDialog title="Isentar taxa de cancelamento?" busy={busy}
          text="A isenção fica registrada com o motivo (auditoria) e a cliente é avisada."
          confirmLabel="Sim, isentar" onClose={() => setOpen(false)}
          onConfirm={() => {
            if (reason.trim().length < 3) { setError('Informe o motivo da isenção.'); return; }
            setBusy(true); setError('');
            waiveCancellationFee(appointment.id, reason.trim())
              .then(() => { setOpen(false); onDone?.(); })
              .catch((e) => setError(errMsg(e)))
              .finally(() => setBusy(false));
          }}>
          {error && <div className="mb-3"><Notice kind="error">{error}</Notice></div>}
          <TextField label="Motivo da isenção (obrigatório)" required rows={2}
            value={reason} onChange={setReason} placeholder="Ex.: emergência comprovada" />
        </ConfirmDialog>
      )}
    </>
  );
}

/** Configurações do admin: política da taxa. */
export function CancellationPolicySection() {
  const [policy, setPolicy] = useState<CancellationPolicy | null>(null);
  const [feeInput, setFeeInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  useEffect(() => {
    fetchAdminCancellationPolicy()
      .then((p) => { setPolicy(p); setFeeInput(centsToInput(p.feeCents)); })
      .catch((e) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, []);

  async function save() {
    if (!policy) return;
    const feeCents = policy.kind === 'fixed' ? parseMoneyInput(feeInput) : null;
    if (policy.enabled && policy.kind === 'fixed' && !feeCents) {
      setError('Informe o valor fixo da taxa em reais.'); return;
    }
    if (policy.enabled && policy.kind === 'percent' && !(policy.percent && policy.percent > 0)) {
      setError('Informe o percentual da taxa.'); return;
    }
    setBusy(true); setError(''); setMsg('');
    try {
      const saved = await saveAdminCancellationPolicy({ ...policy, feeCents });
      setPolicy(saved);
      setMsg('Política de taxa salva. Clientes veem o aviso antes de confirmar o agendamento.');
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }

  return (
    <GlassCard className="mt-6">
      <h3 className="text-lg font-bold flex items-center gap-2">
        <AlertTriangle className="text-gold" size={20} aria-hidden />
        Taxa de falta / cancelamento tardio
      </h3>
      <p className="text-muted text-sm mt-1">
        Quando ligada, a cliente vê o aviso com o valor antes de confirmar. A taxa vira
        conta a receber para pagamento presencial no salão, e você pode isentar com motivo.
        Com pacote, a falta com taxa não debita sessão.
      </p>
      {msg && <div className="mt-3"><Notice kind="success">{msg}</Notice></div>}
      {error && <div className="mt-3"><ErrorBox message={error} /></div>}
      {loading ? <div className="mt-4"><Loading label="Carregando política…" /></div>
        : policy && (
          <div className="flex flex-col gap-4 mt-4">
            <Toggle label="Cobrar taxa de falta/cancelamento tardio" checked={policy.enabled}
              onChange={(enabled) => setPolicy({ ...policy, enabled })} />
            {policy.enabled && (
              <>
                <SelectField label="Tipo de taxa" value={policy.kind}
                  onChange={(v) => setPolicy({ ...policy, kind: v as CancellationPolicy['kind'] })}
                  options={[
                    { value: 'fixed', label: 'Valor fixo (R$)' },
                    { value: 'percent', label: 'Percentual do serviço (%)' },
                  ]} />
                {policy.kind === 'fixed' ? (
                  <TextField label="Valor da taxa (R$)" required inputMode="decimal"
                    value={feeInput} onChange={setFeeInput} placeholder="Ex.: 30,00" />
                ) : (
                  <TextField label="Percentual do serviço (%)" required inputMode="decimal"
                    value={policy.percent !== null ? String(policy.percent) : ''}
                    onChange={(v) => setPolicy({ ...policy, percent: Number(v.replace(',', '.')) || null })}
                    placeholder="Ex.: 50" />
                )}
                <TextField label="Antecedência mínima para cancelar sem taxa (horas)"
                  type="number" inputMode="numeric" value={String(policy.minNoticeHours)}
                  onChange={(v) => setPolicy({ ...policy, minNoticeHours: Number(v) || 0 })} />
                <Toggle label="Vale para falta sem aviso" checked={policy.appliesToNoShow}
                  onChange={(appliesToNoShow) => setPolicy({ ...policy, appliesToNoShow })} />
                <Toggle label="Vale para cancelamento tardio" checked={policy.appliesToLateCancel}
                  onChange={(appliesToLateCancel) => setPolicy({ ...policy, appliesToLateCancel })} />
              </>
            )}
            <button type="button" className="btn-gold w-full sm:w-auto" disabled={busy}
              onClick={() => void save()}>
              {busy ? 'Salvando…' : 'Salvar política de taxa'}
            </button>
          </div>
        )}
    </GlassCard>
  );
}
