import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, BadgeCheck, Check, ChevronDown, ClipboardList,
  Download, FolderOpen, HeartHandshake, PenLine, RefreshCw, ShieldCheck, Sparkles,
} from 'lucide-react';
import {
  downloadMyDocumentPdf, fetchMyAnamnesis, fetchTerms, revokeConsent, saveAnamnesisDraft,
  submitAnamnesis, type AnamnesisAnswers, type AnswerValue, type ConsentChoices, type ConsentKind,
  type Id, type MyAnamnesis, type NailCondition, type NailConditions, type SalonDocument, type Term,
} from '../lib/api';
import { dateOnly, errMsg, firstName, maskCep, maskCpf, maskPhone } from '../lib/format';
import {
  ConfirmDialog, ErrorBox, GlassCard, Loading, Notice, PageTitle, StepProgress, TextField,
  Toggle, useFetch, useToast,
} from '../components/ui';
import { SignaturePad, type SignaturePadHandle } from '../components/SignaturePad';
import {
  AnswersSummary, CONSENT_DEFS, NAIL_LABELS, QUESTIONS, RiskFlags, type QuestionDef,
} from '../components/records';

type Navigate = (view: string) => void;

const STEPS = ['Seus dados', 'Sobre você', 'Autorizações', 'Revisar e assinar'];
/** Telas do questionário: poucas perguntas por vez, sem cara de formulário médico. */
const QUESTION_SCREENS: { title: string; subtitle: string; keys: (keyof AnamnesisAnswers)[] }[] = [
  { title: 'Para cuidar de você com segurança', subtitle: 'Responda com calma — não existe resposta errada.', keys: ['gestacao', 'diabetes', 'alergia'] },
  { title: 'Mais um pouquinho sobre sua saúde', subtitle: 'Isso ajuda a profissional a escolher os produtos certos.', keys: ['micose', 'medicamento', 'roeUnhas', 'unhaEncravada'] },
  { title: 'Seu dia a dia', subtitle: 'Para a técnica durar do jeitinho que você merece.', keys: ['retiraCuticula', 'atividadeFisica', 'piscinaPraia'] },
];

const EMPTY_CONSENTS: ConsentChoices = {
  procedimento: false, foto_interna: false, divulgacao_foto: false, marketing: false,
};

/** View cliente `anamnese`. `appointmentId` opcional vincula a ficha a um agendamento. */
export function AnamnesisPage({ navigate, appointmentId }: { navigate: Navigate; appointmentId?: Id }) {
  const state = useFetch(fetchMyAnamnesis);
  const [updating, setUpdating] = useState(false);
  const [signed, setSigned] = useState<{ document: SalonDocument | null } | null>(null);

  if (state.loading) return <Loading label="Buscando sua ficha de anamnese…" />;
  if (state.error || !state.data) {
    return (
      <div className="anim-rise max-w-3xl mx-auto">
        <PageTitle title="Minha anamnese" />
        <ErrorBox message={state.error || 'Não foi possível carregar sua anamnese.'} onRetry={state.reload} />
      </div>
    );
  }
  const data = state.data;

  if (signed) {
    return (
      <SuccessScreen document={signed.document} navigate={navigate}
        onSeeSummary={() => { setSigned(null); setUpdating(false); state.reload(); }} />
    );
  }

  if (data.status.hasValid && data.form && !updating) {
    return (
      <ValidSummary data={data} navigate={navigate} reload={state.reload}
        onUpdate={() => setUpdating(true)} />
    );
  }

  return (
    <AnamnesisForm data={data} navigate={navigate} appointmentId={appointmentId}
      isUpdate={updating}
      onCancelUpdate={updating ? () => setUpdating(false) : undefined}
      onSigned={(document) => setSigned({ document })} />
  );
}

/* ================= ficha vigente: resumo ================= */

function ValidSummary({ data, navigate, reload, onUpdate }: {
  data: MyAnamnesis; navigate: Navigate; reload: () => void; onUpdate: () => void;
}) {
  const { toast, show } = useToast();
  const [revoking, setRevoking] = useState<ConsentKind | null>(null);
  const [busy, setBusy] = useState(false);
  const form = data.form!;
  const signedAt = data.status.signedAt || form.signedAt;
  const validUntil = data.status.validUntil || form.validUntil;

  async function doRevoke() {
    if (!revoking) return;
    setBusy(true);
    try {
      await revokeConsent(revoking);
      show('Autorização revogada. Vale a partir de agora.');
      setRevoking(null);
      reload();
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setBusy(false); }
  }

  return (
    <div className="anim-rise max-w-3xl mx-auto">
      <PageTitle title="Minha anamnese" subtitle="Sua ficha está em dia — obrigada por cuidar disso com a gente." />
      {toast}
      <GlassCard className="glass-strong">
        <div className="flex items-start gap-3.5 flex-wrap">
          <span aria-hidden className="gold-ring rounded-2xl w-12 h-12 shrink-0 flex items-center justify-center"
            style={{ background: 'linear-gradient(135deg,#292929,#171717)' }}>
            <BadgeCheck className="text-gold" size={26} aria-hidden />
          </span>
          <div className="flex-1 min-w-56">
            <h3 className="text-xl font-bold">Ficha assinada e vigente</h3>
            <p className="text-muted text-sm mt-1">
              {signedAt ? `Assinada em ${dateOnly(signedAt)}` : 'Assinatura registrada'}
              {validUntil ? ` • válida até ${dateOnly(validUntil)}` : ''}
            </p>
          </div>
          <span className="rounded-full px-3.5 py-1.5 text-xs font-bold uppercase tracking-wide"
            style={{ background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608' }}>
            Em dia
          </span>
        </div>
        {data.riskFlags.length > 0 && (
          <div className="mt-5">
            <RiskFlags flags={data.riskFlags} title="Pontos que a profissional vai observar" />
          </div>
        )}
        <div className="mt-6">
          <h4 className="font-bold mb-3">Suas respostas</h4>
          <AnswersSummary answers={form.answers} nailConditions={form.nailConditions} />
        </div>
      </GlassCard>

      <GlassCard className="mt-4">
        <h3 className="text-xl font-bold mb-1">Suas autorizações</h3>
        <p className="text-muted text-sm mb-4">
          As opcionais podem ser revogadas quando você quiser — sem burocracia e sem afetar seu atendimento.
        </p>
        <ul className="flex flex-col gap-3">
          {CONSENT_DEFS.map((def) => {
            const consent = data.consents.find((c) => c.kind === def.kind);
            const granted = consent?.granted === true && !consent.revokedAt;
            return (
              <li key={def.kind} className="glass !rounded-2xl px-4 py-3.5">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-52 flex-1">
                    <p className="font-semibold">{def.short}</p>
                    <p className="text-muted text-sm mt-0.5">
                      {granted
                        ? `Autorizado${consent?.grantedAt ? ` em ${dateOnly(consent.grantedAt)}` : ''}${consent?.termVersion ? ` • termo v${consent.termVersion}` : ''}`
                        : consent?.revokedAt
                          ? `Revogado em ${dateOnly(consent.revokedAt)}`
                          : 'Não autorizado'}
                    </p>
                  </div>
                  {granted && def.optional ? (
                    <button type="button" className="btn-ghost !min-h-11" onClick={() => setRevoking(def.kind)}>
                      Revogar
                    </button>
                  ) : granted ? (
                    <span className="text-gold text-sm font-semibold inline-flex items-center gap-1.5 pt-2">
                      <ShieldCheck size={17} aria-hidden /> Necessária ao atendimento
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      </GlassCard>

      <div className="flex flex-col sm:flex-row gap-3 mt-5">
        <button type="button" className="btn-gold flex-1" onClick={onUpdate}>
          <RefreshCw size={19} aria-hidden /> Atualizar minha anamnese
        </button>
        <button type="button" className="btn-ghost flex-1" onClick={() => navigate('documentos')}>
          <FolderOpen size={19} aria-hidden /> Documentos e prontuário
        </button>
      </div>
      <p className="text-muted text-sm text-center mt-3">
        Mudou algo na sua saúde ou nos seus hábitos? Atualizar leva 2–3 minutos e gera uma nova versão assinada.
      </p>

      {revoking && (
        <ConfirmDialog
          title="Revogar autorização?"
          text={`Você está revogando “${CONSENT_DEFS.find((d) => d.kind === revoking)?.short}”. Isso vale daqui para frente e não apaga o que já foi feito com a sua autorização anterior. Seu atendimento continua normalmente.`}
          confirmLabel="Sim, revogar" busy={busy}
          onConfirm={() => void doRevoke()} onClose={() => setRevoking(null)} />
      )}
    </div>
  );
}

/* ================= formulário guiado ================= */

function AnamnesisForm({ data, navigate, appointmentId, isUpdate, onCancelUpdate, onSigned }: {
  data: MyAnamnesis;
  navigate: Navigate;
  appointmentId?: Id;
  isUpdate: boolean;
  onCancelUpdate?: () => void;
  onSigned: (document: SalonDocument | null) => void;
}) {
  const { toast, show } = useToast();
  const initialAnswers = data.draft?.answers ?? (isUpdate ? data.form?.answers : undefined) ?? {};
  const initialNails = data.draft?.nailConditions
    ?? (isUpdate ? data.form?.nailConditions : undefined) ?? { condicoes: [] };
  const [answers, setAnswers] = useState<AnamnesisAnswers>(initialAnswers);
  const [nails, setNails] = useState<NailConditions>(initialNails);
  const [consents, setConsents] = useState<ConsentChoices>(() => {
    const base = { ...EMPTY_CONSENTS };
    if (isUpdate) {
      for (const c of data.consents) {
        if ((c.kind in base) && c.granted && !c.revokedAt) base[c.kind as ConsentKind] = true;
      }
    }
    return base;
  });
  const [step, setStep] = useState(0);
  const [screen, setScreen] = useState(0); // tela dentro do questionário (0..3, 3 = lâmina)
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasSignature, setHasSignature] = useState(false);
  const [draftState, setDraftState] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    data.draft ? 'saved' : 'idle');
  const padRef = useRef<SignaturePadHandle>(null);
  const dirtyRef = useRef(false);
  const topRef = useRef<HTMLDivElement>(null);
  const terms = useFetch(fetchTerms);

  const name = firstName(data.prefill.name);

  /* Rascunho automático no servidor (debounce a cada mudança). */
  useEffect(() => {
    if (!dirtyRef.current) return;
    setDraftState('saving');
    const timer = window.setTimeout(() => {
      saveAnamnesisDraft({ answers, nailConditions: nails, ...(appointmentId ? { appointmentId } : {}) })
        .then(() => setDraftState('saved'))
        .catch(() => setDraftState('error'));
    }, 900);
    return () => window.clearTimeout(timer);
  }, [answers, nails, appointmentId]);

  const go = (nextStep: number, nextScreen = 0) => {
    setError('');
    setStep(nextStep);
    setScreen(nextScreen);
    topRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const setAnswer = (key: keyof AnamnesisAnswers, value: AnswerValue) => {
    dirtyRef.current = true;
    setAnswers((a) => ({ ...a, [key]: value }));
  };
  const setDetail = (key: 'alergiaDetalhe' | 'medicamentoDetalhe' | 'observacoes', value: string) => {
    dirtyRef.current = true;
    setAnswers((a) => ({ ...a, [key]: value }));
  };
  const toggleNail = (cond: NailCondition) => {
    dirtyRef.current = true;
    setNails((n) => {
      if (cond === 'nenhuma') return { condicoes: ['nenhuma'] };
      const without = n.condicoes.filter((c) => c !== 'nenhuma');
      const next = without.includes(cond) ? without.filter((c) => c !== cond) : [...without, cond];
      return { ...n, condicoes: next };
    });
  };

  function validateScreen(): string {
    if (screen < QUESTION_SCREENS.length) {
      for (const key of QUESTION_SCREENS[screen]!.keys) {
        if (!answers[key]) {
          const q = QUESTIONS.find((x) => x.key === key);
          return `Falta responder: “${q?.label ?? key}” Toque em Sim, Não${q?.allowUnknown ? ' ou Não sei informar' : ''} para continuar.`;
        }
      }
      if (answers.alergia === 'sim' && !answers.alergiaDetalhe?.trim()) {
        return 'Você marcou alergia — conte pra gente qual produto causa a alergia, para a profissional evitar.';
      }
      return '';
    }
    if (!nails.condicoes.length) return 'Marque como estão suas unhas hoje (pode ser “Nenhuma”).';
    if (nails.condicoes.includes('outros') && !nails.outrosDescricao?.trim()) {
      return 'Você marcou “Outra condição” — descreva rapidinho o que você percebe nas unhas.';
    }
    return '';
  }

  function next() {
    if (step === 1) {
      const problem = validateScreen();
      if (problem) { setError(problem); return; }
      if (screen < 3) { go(1, screen + 1); return; }
      go(2); return;
    }
    if (step === 2) {
      if (!consents.procedimento) {
        setError('Para assinar, precisamos da autorização do procedimento. As outras três são opcionais — você decide.');
        return;
      }
      go(3); return;
    }
    go(Math.min(step + 1, 3));
  }

  function back() {
    if (step === 1 && screen > 0) { go(1, screen - 1); return; }
    if (step === 2) { go(1, 3); return; }
    if (step > 0) go(step - 1);
  }

  async function submit() {
    if (!consents.procedimento) {
      setError('Falta autorizar o procedimento na etapa de autorizações.');
      go(2); return;
    }
    const signatureImage = padRef.current?.getDataUrl();
    if (!signatureImage) {
      setError('Falta sua assinatura: desenhe no quadro acima para concluir.');
      return;
    }
    setBusy(true); setError('');
    try {
      const result = await submitAnamnesis({
        answers, nailConditions: nails, consents, signatureImage,
        ...(appointmentId ? { appointmentId } : {}),
      });
      onSigned(result.document);
    } catch (e) {
      setError(errMsg(e));
      show('Não conseguimos enviar sua ficha. Confira e tente de novo.', 'error');
    } finally { setBusy(false); }
  }

  return (
    <div className="anim-rise max-w-3xl mx-auto" ref={topRef}>
      <PageTitle
        title={isUpdate ? 'Atualizar minha anamnese' : 'Minha anamnese'}
        subtitle={data.status.expired && !isUpdate
          ? 'Sua ficha venceu — vamos renovar rapidinho para seu próximo atendimento ser ainda mais seguro.'
          : 'Uma ficha curtinha para a profissional cuidar de você com segurança. Leva 2–3 minutos.'} />
      {toast}

      <GlassCard className="glass-strong mb-5 !p-4 sm:!p-5">
        <p className="flex items-start gap-2.5">
          <HeartHandshake className="text-gold shrink-0 mt-0.5" size={22} aria-hidden />
          <span>
            {name ? <><strong>{name}</strong>, </> : ''}
            suas respostas ficam guardadas com sigilo no seu prontuário e só a equipe do salão acessa.
            {data.draft && !isUpdate ? ' Retomamos o rascunho que você tinha começado — continue de onde parou.' : ''}
          </span>
        </p>
        <p className="text-muted text-xs mt-2.5" role="status" aria-live="polite">
          {draftState === 'saving' && 'Salvando rascunho…'}
          {draftState === 'saved' && '✓ Rascunho salvo automaticamente'}
          {draftState === 'error' && 'Não conseguimos salvar o rascunho agora — suas respostas continuam nesta tela.'}
          {draftState === 'idle' && 'Suas respostas são salvas automaticamente enquanto você preenche.'}
        </p>
      </GlassCard>

      <StepProgress steps={STEPS} current={step} />
      {error && <div className="mb-4"><Notice kind="error">{error}</Notice></div>}

      {step === 0 && (
        <GlassCard>
          <h3 className="text-xl font-bold mb-1">Confira seus dados</h3>
          <p className="text-muted text-sm mb-5">
            Já temos essas informações do seu cadastro — você não precisa digitar de novo.
            Se algo estiver errado, corrija em Meu perfil quando puder; isso não bloqueia sua ficha.
          </p>
          <PrefillGrid data={data} />
          <button type="button" className="btn-ghost mt-5" onClick={() => navigate('perfil')}>
            Corrigir no meu perfil
          </button>
        </GlassCard>
      )}

      {step === 1 && screen < QUESTION_SCREENS.length && (
        <div className="flex flex-col gap-4">
          <div>
            <h3 className="text-xl font-bold">{QUESTION_SCREENS[screen]!.title}</h3>
            <p className="text-muted text-sm mt-0.5">{QUESTION_SCREENS[screen]!.subtitle}</p>
            <p className="text-gold text-xs font-bold uppercase tracking-wide mt-2">
              Parte {screen + 1} de 4 do questionário
            </p>
          </div>
          {QUESTION_SCREENS[screen]!.keys.map((key) => {
            const q = QUESTIONS.find((x) => x.key === key)!;
            return (
              <QuestionCard key={key} question={q}
                value={answers[key] as AnswerValue | undefined}
                onChange={(v) => setAnswer(key, v)}>
                {key === 'alergia' && answers.alergia === 'sim' && (
                  <div className="mt-4 anim-rise">
                    <TextField label="Qual produto causa a alergia?" required
                      placeholder="Ex.: gel, esmalte, acetona…"
                      value={answers.alergiaDetalhe ?? ''}
                      onChange={(v) => setDetail('alergiaDetalhe', v)} />
                  </div>
                )}
                {key === 'medicamento' && answers.medicamento === 'sim' && (
                  <div className="mt-4 anim-rise">
                    <TextField label="Qual medicamento? (opcional)"
                      placeholder="Só se você se sentir confortável em contar"
                      value={answers.medicamentoDetalhe ?? ''}
                      onChange={(v) => setDetail('medicamentoDetalhe', v)} />
                  </div>
                )}
              </QuestionCard>
            );
          })}
        </div>
      )}

      {step === 1 && screen === 3 && (
        <div className="flex flex-col gap-4">
          <div>
            <h3 className="text-xl font-bold">Como estão suas unhas hoje?</h3>
            <p className="text-muted text-sm mt-0.5">Marque tudo o que você percebe na lâmina da unha. Pode marcar mais de uma.</p>
            <p className="text-gold text-xs font-bold uppercase tracking-wide mt-2">Parte 4 de 4 do questionário</p>
          </div>
          <GlassCard>
            <div className="flex flex-col gap-2.5" role="group" aria-label="Condições da lâmina ungueal">
              {(Object.keys(NAIL_LABELS) as NailCondition[]).map((cond) => {
                const selected = nails.condicoes.includes(cond);
                return (
                  <button key={cond} type="button" aria-pressed={selected}
                    className="min-h-14 rounded-2xl border px-4 py-3 text-left font-medium cursor-pointer transition-all flex items-center justify-between gap-3"
                    style={selected
                      ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b' }
                      : { background: 'var(--glass-bg)', borderColor: 'var(--glass-border)', color: 'var(--text)' }}
                    onClick={() => toggleNail(cond)}>
                    <span>{NAIL_LABELS[cond]}</span>
                    {selected && <Check size={20} aria-hidden className="shrink-0" />}
                  </button>
                );
              })}
            </div>
            {nails.condicoes.includes('outros') && (
              <div className="mt-4 anim-rise">
                <TextField label="Descreva a condição" required
                  placeholder="Ex.: unha fraca que quebra nas pontas…"
                  value={nails.outrosDescricao ?? ''}
                  onChange={(v) => { dirtyRef.current = true; setNails((n) => ({ ...n, outrosDescricao: v })); }} />
              </div>
            )}
            <div className="mt-5">
              <TextField label="Quer contar mais alguma coisa? (opcional)" rows={3}
                placeholder="Qualquer detalhe que ajude a profissional a cuidar de você…"
                value={answers.observacoes ?? ''}
                onChange={(v) => setDetail('observacoes', v)} />
            </div>
          </GlassCard>
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-4">
          <div>
            <h3 className="text-xl font-bold">Termos e autorizações</h3>
            <p className="text-muted text-sm mt-0.5">
              São quatro autorizações <strong className="text-gold">independentes</strong>: você liga só as que quiser.
              Toque em “Ler o texto completo” para ver cada termo antes de decidir.
            </p>
          </div>
          <Notice kind="info">
            A divulgação de fotos é totalmente opcional e <strong>nunca</strong> é condição para o atendimento.
            Só a autorização do procedimento é necessária para assinar a ficha.
          </Notice>
          {terms.loading && <Loading label="Carregando os textos dos termos…" />}
          {terms.error && (
            <ErrorBox message={`Não conseguimos carregar os textos completos dos termos (${terms.error}). Para autorizar com consciência, tente carregar de novo — suas respostas já estão salvas no rascunho.`}
              onRetry={terms.reload} />
          )}
          {!terms.loading && !terms.error && CONSENT_DEFS.map((def) => (
            <ConsentCard key={def.kind} def={def}
              term={terms.data?.find((t) => t.kind === def.kind)}
              checked={consents[def.kind]}
              onChange={(v) => setConsents((c) => ({ ...c, [def.kind]: v }))} />
          ))}
        </div>
      )}

      {step === 3 && (
        <div className="flex flex-col gap-4">
          <GlassCard>
            <h3 className="text-xl font-bold mb-1">Confira antes de assinar</h3>
            <p className="text-muted text-sm mb-4">Se algo não estiver certo, volte e corrija — sem pressa.</p>
            <AnswersSummary answers={answers} nailConditions={nails} />
            <div className="mt-5 border-t pt-4" style={{ borderColor: 'var(--glass-border)' }}>
              <p className="font-bold mb-2">Autorizações escolhidas</p>
              <ul className="flex flex-col gap-1.5 text-sm">
                {CONSENT_DEFS.map((def) => (
                  <li key={def.kind} className="flex justify-between gap-4">
                    <span className="text-muted">{def.short}</span>
                    <span className="font-semibold" style={{ color: consents[def.kind] ? 'var(--success)' : undefined }}>
                      {consents[def.kind] ? 'Autorizado' : 'Não autorizado'}
                    </span>
                  </li>
                ))}
              </ul>
              <button type="button" className="btn-ghost mt-4 !min-h-11" onClick={() => go(2)}>
                Revisar autorizações
              </button>
              <button type="button" className="btn-ghost mt-4 ml-2.5 !min-h-11" onClick={() => go(1, 0)}>
                Corrigir respostas
              </button>
            </div>
          </GlassCard>
          <GlassCard className="glass-strong">
            <h3 className="text-xl font-bold mb-1 flex items-center gap-2">
              <PenLine className="text-gold" aria-hidden /> Assine para concluir
            </h3>
            <p className="text-muted text-sm mb-4">
              Ao assinar, você confirma que as respostas são verdadeiras e que leu as autorizações escolhidas.
              Uma cópia assinada fica nos seus documentos.
            </p>
            <SignaturePad ref={padRef} onChange={setHasSignature} label="Assinatura da cliente" />
            {!consents.procedimento && (
              <div className="mt-4">
                <Notice kind="error">
                  Falta autorizar o procedimento. Volte à etapa de autorizações para ligar essa opção.
                </Notice>
              </div>
            )}
            {consents.procedimento && !hasSignature && (
              <p className="text-muted text-sm mt-3">Desenhe sua assinatura no quadro para liberar o botão de assinar.</p>
            )}
          </GlassCard>
        </div>
      )}

      <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6">
        {(step > 0 || onCancelUpdate) && (
          <button type="button" className="btn-ghost sm:min-w-36" disabled={busy}
            onClick={() => { if (step === 0 && onCancelUpdate) onCancelUpdate(); else back(); }}>
            <ArrowLeft size={18} aria-hidden /> {step === 0 ? 'Cancelar atualização' : 'Voltar'}
          </button>
        )}
        {step < 3 ? (
          <button type="button" className="btn-gold flex-1 text-base" onClick={next}>
            {step === 0 ? 'Estão corretos, continuar' : 'Continuar'} <ArrowRight size={19} aria-hidden />
          </button>
        ) : (
          <button type="button" className="btn-gold flex-1 text-base"
            disabled={busy || !hasSignature || !consents.procedimento}
            onClick={() => void submit()}>
            <PenLine size={20} aria-hidden />
            {busy ? 'Assinando e gerando seu documento…' : 'Assinar minha anamnese'}
          </button>
        )}
      </div>
    </div>
  );
}

function PrefillGrid({ data }: { data: MyAnamnesis }) {
  const p = data.prefill;
  const address = [p.address, p.city && p.state ? `${p.city}/${p.state}` : p.city || p.state]
    .filter(Boolean).join(' • ');
  const rows: [string, string][] = [
    ['Nome', p.name],
    ['E-mail', p.email],
    ['WhatsApp', p.whatsapp ? maskPhone(p.whatsapp) : ''],
    ['Telefone', p.phone ? maskPhone(p.phone) : ''],
    ['Nascimento', p.birthDate ? dateOnly(p.birthDate) : ''],
    ['CPF', p.cpf ? maskCpf(p.cpf) : ''],
    ['Endereço', address],
    ['CEP', p.cep ? maskCep(p.cep) : ''],
  ];
  const shown = rows.filter(([, v]) => v);
  if (!shown.length) {
    return (
      <Notice kind="info">
        Ainda não temos seus dados de cadastro aqui. Você pode completar em Meu perfil quando quiser —
        isso não impede o preenchimento da ficha.
      </Notice>
    );
  }
  return (
    <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {shown.map(([k, v]) => (
        <div key={k} className="border-b pb-2.5" style={{ borderColor: 'var(--glass-border)' }}>
          <dt className="text-muted text-xs uppercase tracking-wide font-semibold">{k}</dt>
          <dd className="font-semibold mt-0.5 break-words">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function QuestionCard({ question, value, onChange, children }: {
  question: QuestionDef;
  value: AnswerValue | undefined;
  onChange: (v: AnswerValue) => void;
  children?: React.ReactNode;
}) {
  const options: { value: AnswerValue; label: string }[] = [
    { value: 'sim', label: 'Sim' },
    { value: 'nao', label: 'Não' },
    ...(question.allowUnknown ? [{ value: 'nao_sei' as AnswerValue, label: 'Não sei informar' }] : []),
  ];
  return (
    <GlassCard>
      <h4 className="font-bold text-lg leading-snug">{question.label}</h4>
      {question.hint && <p className="text-muted text-sm mt-1">{question.hint}</p>}
      <div className={`grid gap-2.5 mt-4 ${options.length === 3 ? 'grid-cols-3' : 'grid-cols-2'}`}
        role="group" aria-label={question.label}>
        {options.map((o) => {
          const selected = value === o.value;
          return (
            <button key={o.value} type="button" aria-pressed={selected}
              className="min-h-14 rounded-2xl border px-2 py-2.5 font-bold cursor-pointer transition-all text-base"
              style={selected
                ? { background: 'linear-gradient(135deg,#d8b66b,#c5a15b)', color: '#1c1608', borderColor: '#d8b66b', boxShadow: '0 8px 20px rgba(197,161,91,.4)' }
                : { background: 'var(--glass-bg)', borderColor: 'var(--glass-border)', color: 'var(--text)' }}
              onClick={() => onChange(o.value)}>
              {o.label}
            </button>
          );
        })}
      </div>
      {children}
    </GlassCard>
  );
}

function ConsentCard({ def, term, checked, onChange }: {
  def: (typeof CONSENT_DEFS)[number];
  term: Term | undefined;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <GlassCard className={checked ? 'glass-strong' : ''}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="flex-1 min-w-56">
          <h4 className="font-bold text-lg leading-snug">{term?.title || def.label}</h4>
          <p className="text-muted text-sm mt-1">{def.description}</p>
          <p className="mt-2">
            <span className="rounded-full px-3 py-1 text-xs font-bold uppercase tracking-wide border"
              style={def.optional
                ? { color: 'var(--text-muted)', borderColor: 'var(--glass-border)' }
                : { color: 'var(--accent-ink)', borderColor: 'var(--accent)', background: 'rgba(197,161,91,.14)' }}>
              {def.optional ? 'Opcional' : 'Necessária para assinar'}
            </span>
            {term?.version && <span className="text-muted text-xs ml-2">termo v{term.version}</span>}
          </p>
        </div>
        <Toggle checked={checked} onChange={onChange} label={checked ? 'Autorizado' : 'Autorizar'} />
      </div>
      {term?.body ? (
        <div className="mt-3">
          <button type="button" aria-expanded={open}
            className="text-gold font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer min-h-11"
            onClick={() => setOpen((o) => !o)}>
            {open ? 'Fechar texto completo' : 'Ler o texto completo'}
            <ChevronDown size={17} aria-hidden className={`transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          {open && (
            <div className="anim-rise rounded-2xl border p-4 text-sm whitespace-pre-wrap max-h-72 overflow-y-auto"
              style={{ borderColor: 'var(--glass-border)', background: 'var(--input-bg)' }}>
              {term.body}
            </div>
          )}
        </div>
      ) : (
        <p className="text-muted text-xs mt-3">Texto completo do termo indisponível no momento — peça ao salão antes de autorizar, se preferir.</p>
      )}
    </GlassCard>
  );
}

/* ================= sucesso ================= */

function SuccessScreen({ document, navigate, onSeeSummary }: {
  document: SalonDocument | null; navigate: Navigate; onSeeSummary: () => void;
}) {
  const { toast, show } = useToast();
  const [busy, setBusy] = useState(false);
  const finalized = document
    ? ['finalizado', 'finalizada', 'concluido', 'completed', 'finalized'].includes(document.status.toLowerCase())
      || Boolean(document.finalizedAt)
    : false;

  async function download() {
    if (!document) return;
    setBusy(true);
    try { await downloadMyDocumentPdf(document.id); }
    catch (e) { show(errMsg(e), 'error'); }
    finally { setBusy(false); }
  }

  return (
    <div className="anim-rise max-w-2xl mx-auto text-center">
      {toast}
      <GlassCard className="glass-strong !p-8">
        <Sparkles className="mx-auto mb-4 text-gold" size={52} aria-hidden />
        <p className="font-script text-3xl gold-text">tudo certo!</p>
        <h2 className="text-2xl sm:text-3xl font-bold mt-1">Anamnese assinada</h2>
        <p className="text-muted mt-3 max-w-md mx-auto">
          Obrigada pela confiança. Sua ficha foi registrada e a profissional já consegue cuidar de você
          com todas as informações de segurança.
          {document && !finalized
            ? ' O documento final fica pronto assim que a profissional assinar também — você acompanha em Meus documentos.'
            : ''}
        </p>
        <div className="flex flex-col sm:flex-row gap-3 mt-7">
          <button type="button" className="btn-gold flex-1" onClick={() => navigate('documentos')}>
            <FolderOpen size={19} aria-hidden /> Meus documentos
          </button>
          {document && finalized && (
            <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => void download()}>
              <Download size={19} aria-hidden /> Baixar PDF assinado
            </button>
          )}
          <button type="button" className="btn-ghost flex-1" onClick={onSeeSummary}>
            <ClipboardList size={19} aria-hidden /> Ver minha ficha
          </button>
        </div>
      </GlassCard>
    </div>
  );
}
