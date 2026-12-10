import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  fetchMyConsents, revokeMyConsent, saveMyConsents,
  type PersistentConsentChoices, type ConsentState, type ConsentsResult, type OptionalConsentKind,
} from '../lib/api';
import { dateShort, errMsg } from '../lib/format';
import { ConfirmDialog, ErrorBox, GlassCard, Loading, Notice, Toggle } from './ui';

/**
 * Autorizações persistentes (decisão do Alex): pede uma vez, no agendamento
 * de quem nunca respondeu; depois só gerencia no perfil. Recusar nunca
 * impede agendar/atender. Admin não edita em nome da cliente.
 */

export const CONSENT_INFO: { kind: OptionalConsentKind; label: string; hint: string }[] = [
  {
    kind: 'foto_interna', label: 'Foto interna do atendimento',
    hint: 'Guardar foto do resultado no seu prontuário, só para a equipe acompanhar a evolução.',
  },
  {
    kind: 'divulgacao_foto', label: 'Divulgar fotos do trabalho',
    hint: 'Mostrar fotos do seu atendimento na galeria e nas redes do salão.',
  },
  {
    kind: 'divulgacao_comentario', label: 'Divulgar meu comentário/avaliação',
    hint: 'Publicar sua avaliação e comentário na galeria e nas redes do salão.',
  },
  {
    kind: 'marketing', label: 'Mensagens promocionais',
    hint: 'Receber promoções e novidades por WhatsApp/e-mail. Confirmações e lembretes chegam de qualquer forma.',
  },
];

export interface ConsentDraft {
  foto_interna: boolean;
  divulgacao_foto: boolean;
  divulgacao_comentario: boolean;
  marketing: boolean;
  identity: 'name_photo' | 'anonymous';
}

export const emptyConsentDraft: ConsentDraft = {
  foto_interna: false, divulgacao_foto: false, divulgacao_comentario: false,
  marketing: false, identity: 'anonymous',
};

export function draftToChoices(d: ConsentDraft): PersistentConsentChoices {
  return {
    foto_interna: d.foto_interna,
    divulgacao_foto: d.divulgacao_foto,
    marketing: d.marketing,
    divulgacao_comentario: { granted: d.divulgacao_comentario, identity: d.identity },
  };
}

export function ConsentToggles({ draft, onChange }: {
  draft: ConsentDraft; onChange: (d: ConsentDraft) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {CONSENT_INFO.map((info) => (
        <div key={info.kind}>
          <Toggle label={info.label} checked={draft[info.kind]}
            onChange={(v) => onChange({ ...draft, [info.kind]: v })} />
          <p className="text-muted text-sm ml-1">{info.hint}</p>
          {info.kind === 'divulgacao_comentario' && draft.divulgacao_comentario && (
            <div role="radiogroup" aria-label="Como divulgar meu comentário"
              className="flex flex-col gap-1 mt-1 ml-1">
              {([
                ['name_photo', 'Com meu nome e foto'],
                ['anonymous', 'Como anônima, sem nome nem foto'],
              ] as const).map(([value, label]) => (
                <label key={value} className="flex items-center gap-2 min-h-11 cursor-pointer">
                  <input type="radio" name="consent-identity" value={value}
                    className="accent-[#C5A15B] w-5 h-5" checked={draft.identity === value}
                    onChange={() => onChange({ ...draft, identity: value })} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * Etapa de autorizações no agendamento: só aparece para quem nunca
 * respondeu. Quem já respondeu vê no máximo um resumo discreto.
 */
export function BookingAuthorizations({ draft, onChange, navigate, onNeedsPrompt }: {
  draft: ConsentDraft;
  onChange: (d: ConsentDraft) => void;
  navigate: (view: string) => void;
  /** true só quando nunca respondeu — só então a reserva registra as escolhas. */
  onNeedsPrompt?: (needs: boolean) => void;
}) {
  const [state, setState] = useState<ConsentsResult | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetchMyConsents()
      .then((r) => { if (!cancelled) { setState(r); onNeedsPrompt?.(r.needsConsentPrompt); } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (failed || !state) return null; // nunca trava o agendamento
  if (!state.needsConsentPrompt) {
    return (
      <p className="text-muted text-sm">
        Suas autorizações já estão registradas.{' '}
        <button type="button" className="text-gold underline underline-offset-4 cursor-pointer min-h-11 inline-flex items-center px-1"
          onClick={() => navigate('perfil')}>
          Gerenciar no perfil
        </button>
      </p>
    );
  }
  return (
    <div className="glass-strong !rounded-2xl p-4 sm:p-5" style={{ borderColor: 'var(--accent)' }}>
      <p className="font-bold flex items-center gap-2 text-base">
        <ShieldCheck size={20} aria-hidden className="text-gold shrink-0" />
        Suas autorizações (só desta vez)
      </p>
      <p className="text-muted text-sm mt-1.5 mb-4">
        Escolha o que você autoriza. <strong>Recusar não impede agendar nem ser atendida</strong> —
        e você pode mudar tudo depois, quando quiser, em Meu perfil. Não vamos ficar perguntando.
      </p>
      <ConsentToggles draft={draft} onChange={onChange} />
    </div>
  );
}

/** Estado vigente em texto curto (avaliação/galeria não reperguntam). */
export function useConsentState(): ConsentsResult | null {
  const [state, setState] = useState<ConsentsResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchMyConsents().then((r) => { if (!cancelled) setState(r); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  return state;
}

export function commentConsentNote(state: ConsentsResult | null): string {
  const c = state?.consents.find((x) => x.kind === 'divulgacao_comentario');
  if (!c || !c.answered) {
    return 'Seu comentário não será divulgado sem a sua autorização (registrada no agendamento ou no perfil).';
  }
  if (!c.granted) {
    return 'Comentário não será divulgado porque a autorização está desligada. Gerencie no perfil.';
  }
  return c.identity === 'anonymous'
    ? 'Você autorizou divulgar comentários como anônima; gerencie no perfil.'
    : 'Você autorizou divulgar comentários com nome e foto; gerencie no perfil.';
}

const STATUS_TEXT: Record<ConsentState['status'], string> = {
  granted: 'Autorizado',
  declined: 'Não autorizado',
  revoked: 'Revogado',
  never_answered: 'Ainda não respondido',
};

/** Perfil da cliente: estado atual/data de cada autorização, revogar com confirmação. */
export function MyAuthorizationsSection() {
  const [state, setState] = useState<ConsentsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyKind, setBusyKind] = useState('');
  const [revoking, setRevoking] = useState<OptionalConsentKind | null>(null);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    fetchMyConsents()
      .then(setState)
      .catch((e) => setError(errMsg(e)))
      .finally(() => setLoading(false));
  }, []);

  async function apply(kind: OptionalConsentKind, granted: boolean, identity?: 'name_photo' | 'anonymous') {
    setBusyKind(kind); setError(''); setMsg('');
    try {
      const choices: PersistentConsentChoices = kind === 'divulgacao_comentario'
        ? { divulgacao_comentario: { granted, identity: identity ?? 'anonymous' } }
        : { [kind]: granted };
      setState(await saveMyConsents(choices));
      setMsg(granted ? 'Autorização registrada.' : 'Autorização desligada.');
    } catch (e) { setError(errMsg(e)); } finally { setBusyKind(''); }
  }

  async function revoke(kind: OptionalConsentKind) {
    setBusyKind(kind); setError(''); setMsg('');
    try {
      setState(await revokeMyConsent(kind));
      setMsg('Autorização revogada. Publicações dependentes foram ocultadas.');
    } catch (e) { setError(errMsg(e)); } finally { setBusyKind(''); setRevoking(null); }
  }

  return (
    <GlassCard className="mt-6">
      <h3 className="text-lg font-bold flex items-center gap-2">
        <ShieldCheck className="text-gold" size={20} aria-hidden /> Minhas autorizações
      </h3>
      <p className="text-muted text-sm mt-1">
        Você decide uma vez e muda quando quiser. Recusar ou revogar não afeta seus
        agendamentos nem atendimentos.
      </p>
      {msg && <div className="mt-3"><Notice kind="success">{msg}</Notice></div>}
      {error && <div className="mt-3"><ErrorBox message={error} /></div>}
      {loading ? <div className="mt-4"><Loading label="Carregando autorizações…" /></div>
        : state && (
          <div className="flex flex-col gap-4 mt-4">
            {CONSENT_INFO.map((info) => {
              const c = state.consents.find((x) => x.kind === info.kind);
              const granted = c?.granted ?? false;
              const when = c?.grantedAt || c?.revokedAt || c?.updatedAt;
              return (
                <div key={info.kind}>
                  <Toggle label={info.label} checked={granted}
                    onChange={(v) => {
                      if (!v && granted) setRevoking(info.kind);
                      else void apply(info.kind, v, c?.identity ?? 'anonymous');
                    }} />
                  <p className="text-muted text-sm ml-1">
                    {info.hint}
                  </p>
                  <p className="text-muted text-xs ml-1 mt-0.5">
                    {c ? STATUS_TEXT[c.status] : 'Ainda não respondido'}
                    {when ? ` • ${dateShort(when.slice(0, 10))}` : ''}
                    {info.kind === 'divulgacao_comentario' && granted
                      ? c?.identity === 'anonymous' ? ' • como anônima' : ' • com nome e foto' : ''}
                    {busyKind === info.kind ? ' • salvando…' : ''}
                  </p>
                  {info.kind === 'divulgacao_comentario' && granted && (
                    <div role="radiogroup" aria-label="Como divulgar meu comentário"
                      className="flex flex-col gap-1 mt-1 ml-1">
                      {([
                        ['name_photo', 'Com meu nome e foto'],
                        ['anonymous', 'Como anônima, sem nome nem foto'],
                      ] as const).map(([value, label]) => (
                        <label key={value} className="flex items-center gap-2 min-h-11 cursor-pointer">
                          <input type="radio" name="profile-consent-identity" value={value}
                            className="accent-[#C5A15B] w-5 h-5"
                            checked={(c?.identity ?? 'anonymous') === value}
                            onChange={() => void apply(info.kind, true, value)} />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      {revoking && (
        <ConfirmDialog title="Revogar esta autorização?" danger busy={busyKind === revoking}
          text="Publicações que dependem dela (fotos da galeria, avaliações divulgadas) serão ocultadas e mensagens promocionais param. Seus agendamentos e atendimentos não são afetados, e você pode autorizar de novo quando quiser."
          confirmLabel="Sim, revogar"
          onClose={() => setRevoking(null)}
          onConfirm={() => void revoke(revoking)} />
      )}
    </GlassCard>
  );
}
