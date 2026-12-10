import { useState } from 'react';
import { Download, Eye, EyeOff, Star } from 'lucide-react';
import {
  fetchAdminReviews, fetchAdminProfessionals, fetchAdminServices, fetchMyReviews,
  fetchPendingReviews, fetchReviewExportText, saveMyReview, setReviewPublication,
  type Id, type PendingReview, type Review,
} from '../lib/api';
import { dateShort, dateTime, errMsg } from '../lib/format';
import { PeriodSelector, periodKey, periodParams, usePeriodState } from '../components/PeriodSelector';
import {
  Avatar, EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle, SelectField,
  TextField, useFetch, useToast,
} from '../components/ui';
import { commentConsentNote, useConsentState } from '../components/Consents';

/** Pesquisa de satisfação (Fase 8): cliente avalia, admin acompanha/publica. */

export function Stars({ value, size = 18 }: { value: number; size?: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" role="img"
      aria-label={`${value} de 5 estrelas`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} size={size} aria-hidden
          className={n <= value ? 'text-gold' : 'text-muted'}
          fill={n <= value ? 'currentColor' : 'none'} />
      ))}
    </span>
  );
}

function StarPicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div role="radiogroup" aria-label="Sua nota, de 1 a 5 estrelas" className="flex gap-1">
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" role="radio" aria-checked={value === n}
          aria-label={`${n} estrela${n > 1 ? 's' : ''}`}
          className="min-w-12 min-h-12 flex items-center justify-center rounded-full cursor-pointer"
          onClick={() => onChange(n)}>
          <Star size={34} aria-hidden className={n <= value ? 'text-gold' : 'text-muted'}
            fill={n <= value ? 'currentColor' : 'none'} />
        </button>
      ))}
    </div>
  );
}

function ReviewForm({ appointmentId, title, initial, onSaved }: {
  appointmentId: Id;
  title: string;
  initial?: Review;
  onSaved: () => void;
}) {
  const [rating, setRating] = useState(initial?.rating ?? 0);
  const [comment, setComment] = useState(initial?.comment ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const consentState = useConsentState();
  const commentConsent = consentState?.consents.find((c) => c.kind === 'divulgacao_comentario');
  async function submit() {
    if (!rating) { setError('Escolha de 1 a 5 estrelas para enviar.'); return; }
    setBusy(true); setError(''); setOk('');
    try {
      await saveMyReview(appointmentId, {
        rating,
        comment: comment.trim() || undefined,
        // Autorização persistente registrada no agendamento/perfil — não repergunta.
        publishConsent: commentConsent?.granted ?? false,
        publishIdentity: commentConsent?.granted ? (commentConsent.identity ?? 'anonymous') : null,
      });
      setOk(initial ? 'Avaliação atualizada. Obrigado!' : 'Avaliação enviada. Obrigado pelo carinho!');
      onSaved();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }

  return (
    <GlassCard>
      <h3 className="font-bold text-lg">{title}</h3>
      {error && <div className="mt-3"><Notice kind="error">{error}</Notice></div>}
      {ok && <div className="mt-3"><Notice kind="success">{ok}</Notice></div>}
      <div className="mt-3"><StarPicker value={rating} onChange={setRating} /></div>
      <div className="mt-3">
        <TextField label="Comentário (opcional)" rows={3} value={comment} onChange={setComment}
          placeholder="Conte como foi seu atendimento…" />
      </div>
      <p className="text-muted text-sm mt-4">{commentConsentNote(consentState)}</p>
      <button type="button" className="btn-gold mt-4" disabled={busy || !rating} onClick={() => void submit()}>
        {busy ? 'Enviando…' : initial ? 'Atualizar avaliação' : 'Enviar avaliação'}
      </button>
    </GlassCard>
  );
}

/** Cliente: atendimentos aguardando avaliação + avaliações enviadas. */
export function MyReviewsPage() {
  const data = useFetch(async () => {
    const [pending, mine] = await Promise.all([
      fetchPendingReviews().catch(() => [] as PendingReview[]),
      fetchMyReviews(),
    ]);
    return { pending, mine };
  });
  const pending = data.data?.pending ?? [];
  const mine = data.data?.mine ?? [];
  const mineByAppointment = new Map(mine.map((r) => [String(r.appointmentId), r]));

  return (
    <div className="anim-rise max-w-2xl">
      <PageTitle title="Avaliar atendimento"
        subtitle="Sua opinião ajuda o salão a cuidar ainda melhor de você." />
      {data.loading ? <Loading label="Carregando avaliações…" />
        : data.error ? <ErrorBox message={data.error} onRetry={data.reload} />
        : (
          <div className="flex flex-col gap-5">
            {pending.map((p) => (
              <ReviewForm key={String(p.appointmentId)} appointmentId={p.appointmentId}
                title={`${p.serviceName || 'Atendimento'}${p.professionalName ? ` com ${p.professionalName}` : ''}${p.startsAt ? ` • ${dateShort(p.startsAt.slice(0, 10))}` : ''}`}
                initial={mineByAppointment.get(String(p.appointmentId))}
                onSaved={data.reload} />
            ))}
            {mine.filter((r) => !pending.some((p) => String(p.appointmentId) === String(r.appointmentId)))
              .map((r) => (
                <GlassCard key={String(r.id)}>
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <h3 className="font-bold">{r.serviceName || 'Atendimento'}
                      {r.professionalName ? ` com ${r.professionalName}` : ''}</h3>
                    <Stars value={r.rating} />
                  </div>
                  {r.comment && <p className="text-muted mt-2 whitespace-pre-wrap">{r.comment}</p>}
                  <p className="text-muted text-xs mt-2">
                    Enviada em {dateTime(r.createdAt)}
                    {r.publishConsent
                      ? r.published ? ' • publicada com a sua autorização' : ' • autorizada para publicação'
                      : ' • não autorizada para publicação'}
                  </p>
                </GlassCard>
              ))}
            {!pending.length && !mine.length && (
              <EmptyState title="Nenhuma avaliação por aqui"
                text="Depois do seu próximo atendimento concluído, o convite para avaliar aparece aqui e nas notificações." />
            )}
          </div>
        )}
    </div>
  );
}

/* ---------------- Admin: painel de satisfação ---------------- */

function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Imagem Black & Gold da avaliação (canvas PNG), conforme a autorização. */
function downloadReviewImage(review: Review, salonName: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080; canvas.height = 1080;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const draw = (logo: HTMLImageElement | null) => {
  const bg = ctx.createLinearGradient(0, 0, 1080, 1080);
  bg.addColorStop(0, '#171717'); bg.addColorStop(1, '#241d12');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, 1080, 1080);
  ctx.strokeStyle = '#c5a15b'; ctx.lineWidth = 6;
  ctx.strokeRect(48, 48, 984, 984);
  ctx.textAlign = 'center';
  // Logo oficial do salão no topo da arte.
  if (logo) ctx.drawImage(logo, 540 - 115, 64, 230, 230);
  ctx.fillStyle = '#d8b66b';
  ctx.font = 'bold 46px Georgia, serif';
  ctx.fillText(salonName.toUpperCase(), 540, logo ? 356 : 190);
  ctx.font = '84px Georgia, serif';
  ctx.fillText('★★★★★'.slice(0, review.rating) + '☆☆☆☆☆'.slice(0, 5 - review.rating), 540, logo ? 466 : 340);
  ctx.fillStyle = '#f4eee5';
  ctx.font = 'italic 44px Georgia, serif';
  const words = `“${review.comment || 'Atendimento avaliado com carinho.'}”`.split(' ');
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > 34) { lines.push(line.trim()); line = w; }
    else line += ' ' + w;
  }
  if (line.trim()) lines.push(line.trim());
  lines.slice(0, 5).forEach((l, i) => ctx.fillText(l, 540, (logo ? 566 : 480) + i * 60));
  ctx.fillStyle = '#d8b66b';
  ctx.font = 'bold 42px Georgia, serif';
  const author = review.publishIdentity === 'anonymous' || !review.publishConsent
    ? 'Cliente do salão' : review.clientName || 'Cliente do salão';
  ctx.fillText(author, 540, 920);
  if (review.serviceName) {
    ctx.fillStyle = '#f4eee5'; ctx.font = '34px Georgia, serif';
    ctx.fillText(review.serviceName, 540, 980);
  }
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `avaliacao-${review.id}.png`; a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, 'image/png');
  };
  const logo = new Image();
  logo.onload = () => draw(logo);
  logo.onerror = () => draw(null);
  logo.src = '/logo.png';
}

export function AdminReviewsPage({ salonName }: { salonName: string }) {
  const [period, setPeriod] = usePeriodState('mes');
  const [stars, setStars] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const { toast, show } = useToast();
  const params = periodParams(period);
  const catalog = useFetch(async () => {
    const [services, professionals] = await Promise.all([
      fetchAdminServices().catch(() => ({ items: [], fromPublicList: false })),
      fetchAdminProfessionals().catch(() => ({ items: [], fromPublicList: false })),
    ]);
    return { services: services.items, professionals: professionals.items };
  });
  const data = useFetch(async () => {
    if (!params) return null;
    return fetchAdminReviews({
      ...params,
      stars: stars || undefined,
      serviceId: serviceId || undefined,
      professionalId: professionalId || undefined,
    });
  }, [periodKey(period), stars, serviceId, professionalId]);
  const report = data.data;
  const maxDist = Math.max(1, ...(report?.summary.distribution.map((d) => d.count) ?? [1]));

  async function togglePublication(r: Review) {
    setBusyId(String(r.id)); setError('');
    try {
      await setReviewPublication(r.id, !r.published);
      show(r.published ? 'Avaliação ocultada.' : 'Avaliação publicada.');
      data.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusyId(''); }
  }

  async function exportText(r: Review) {
    setBusyId(`export-${String(r.id)}`); setError('');
    try {
      const text = await fetchReviewExportText(r.id);
      if (!text) throw new Error('O servidor não devolveu o texto da avaliação.');
      downloadText(`avaliacao-${r.id}.txt`, text);
      show('Texto da avaliação baixado.');
    } catch (e) { setError(errMsg(e)); } finally { setBusyId(''); }
  }

  return (
    <div className="anim-rise flex flex-col gap-5">
      {toast}
      <PageTitle title="Satisfação das clientes"
        subtitle="Avaliações reais dos atendimentos concluídos, com publicação só quando autorizada." />
      <PeriodSelector value={period} onChange={setPeriod} />
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField label="Estrelas" value={stars} onChange={setStars} options={[
          { value: '', label: 'Todas as notas' },
          ...[5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: `${n} estrela${n > 1 ? 's' : ''}` })),
        ]} />
        <SelectField label="Serviço" value={serviceId} onChange={setServiceId} options={[
          { value: '', label: 'Todos os serviços' },
          ...(catalog.data?.services ?? []).map((s) => ({ value: String(s.id), label: s.name })),
        ]} />
        <SelectField label="Profissional" value={professionalId} onChange={setProfessionalId} options={[
          { value: '', label: 'Todas as profissionais' },
          ...(catalog.data?.professionals ?? []).map((p) => ({ value: String(p.id), label: p.name })),
        ]} />
      </div>
      {error && <ErrorBox message={error} />}
      {!params ? (
        <GlassCard><p className="text-muted">Escolha as datas do período personalizado.</p></GlassCard>
      ) : data.loading ? <Loading label="Carregando avaliações…" />
      : data.error || !report ? (
        <ErrorBox message={data.error || 'Não foi possível carregar as avaliações.'} onRetry={data.reload} />
      ) : (
        <>
          <section aria-label="Resumo de satisfação" className="grid gap-4 md:grid-cols-2">
            <GlassCard className="text-center">
              <p className="text-5xl font-bold text-gold">
                {report.summary.average.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
              </p>
              <div className="flex justify-center mt-2"><Stars value={Math.round(report.summary.average)} size={22} /></div>
              <p className="text-muted mt-2">{report.summary.total} avaliação(ões) no período</p>
            </GlassCard>
            <GlassCard>
              <h3 className="font-bold mb-3">Distribuição das notas</h3>
              <div className="flex flex-col gap-2">
                {[5, 4, 3, 2, 1].map((n) => {
                  const count = report.summary.distribution.find((d) => d.stars === n)?.count ?? 0;
                  return (
                    <div key={n} className="flex items-center gap-3 text-sm">
                      <span className="w-14 shrink-0">{n} estrela{n > 1 ? 's' : ''}</span>
                      <span className="flex-1 h-3 rounded-full overflow-hidden" style={{ background: 'var(--glass-bg)' }}
                        role="img" aria-label={`${count} avaliação(ões) com ${n} estrela(s)`}>
                        <span className="gold-bar block h-full" style={{ width: `${(count / maxDist) * 100}%` }} />
                      </span>
                      <span className="w-8 text-right font-bold">{count}</span>
                    </div>
                  );
                })}
              </div>
              {(report.summary.byService.length > 0 || report.summary.byProfessional.length > 0) && (
                <div className="grid sm:grid-cols-2 gap-4 mt-4 text-sm">
                  <div>
                    <h4 className="font-bold mb-1">Por serviço</h4>
                    {report.summary.byService.map((g) => (
                      <p key={String(g.serviceId)} className="text-muted">
                        {g.serviceName}: <strong className="text-gold">{g.average.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}</strong> ({g.count})
                      </p>
                    ))}
                  </div>
                  <div>
                    <h4 className="font-bold mb-1">Por profissional</h4>
                    {report.summary.byProfessional.map((g) => (
                      <p key={String(g.professionalId)} className="text-muted">
                        {g.professionalName}: <strong className="text-gold">{g.average.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}</strong> ({g.count})
                      </p>
                    ))}
                  </div>
                </div>
              )}
            </GlassCard>
          </section>

          {report.items.length === 0 ? (
            <EmptyState title="Nenhuma avaliação no período"
              text="Quando as clientes avaliarem os atendimentos concluídos, as notas aparecem aqui." />
          ) : (
            <div className="flex flex-col gap-3">
              {report.items.map((r) => {
                const low = r.rating <= 2;
                return (
                  <GlassCard key={String(r.id)} className="!p-5"
                    >
                    <div style={low ? { borderLeft: '4px solid var(--danger)', paddingLeft: 12 } : undefined}>
                      <div className="flex items-start gap-3 flex-wrap">
                        <Avatar name={r.publishIdentity === 'anonymous' ? 'Cliente' : r.clientName}
                          src={r.publishIdentity === 'name_photo' ? r.clientPhotoUrl : null} size={44} />
                        <div className="flex-1 min-w-0">
                          <p className="font-semibold">
                            {r.publishIdentity === 'anonymous' ? 'Cliente (anônima)' : r.clientName || 'Cliente'}
                            {low && <span className="ml-2 text-xs font-bold uppercase" style={{ color: 'var(--danger)' }}>nota baixa — atenção</span>}
                          </p>
                          <p className="text-muted text-sm">
                            {[r.serviceName, r.professionalName].filter(Boolean).join(' • ')}
                            {r.createdAt ? ` • ${dateTime(r.createdAt)}` : ''}
                          </p>
                        </div>
                        <Stars value={r.rating} />
                      </div>
                      {r.comment && <p className="mt-3 whitespace-pre-wrap">{r.comment}</p>}
                      <p className="text-muted text-sm mt-2">
                        {r.publishConsent
                          ? r.published ? 'Publicada com autorização da cliente.'
                            : 'Autorizada para publicação, ainda não publicada.'
                          : 'Sem autorização de publicação — fica só no painel interno.'}
                      </p>
                      <div className="flex flex-wrap gap-2 mt-3">
                        <button type="button" className="btn-ghost !min-h-11 text-sm"
                          disabled={!r.publishConsent || busyId === String(r.id)}
                          title={!r.publishConsent ? 'A cliente não autorizou publicar esta avaliação' : undefined}
                          onClick={() => void togglePublication(r)}>
                          {r.published ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                          {r.published ? 'Ocultar' : 'Publicar'}
                        </button>
                        <button type="button" className="btn-ghost !min-h-11 text-sm"
                          disabled={!r.publishConsent || busyId === `export-${String(r.id)}`}
                          title={!r.publishConsent ? 'Exportação só com autorização da cliente' : undefined}
                          onClick={() => void exportText(r)}>
                          <Download size={16} aria-hidden /> Exportar texto
                        </button>
                        <button type="button" className="btn-ghost !min-h-11 text-sm"
                          disabled={!r.publishConsent}
                          title={!r.publishConsent ? 'Imagem só com autorização da cliente' : undefined}
                          onClick={() => downloadReviewImage(r, salonName)}>
                          <Download size={16} aria-hidden /> Gerar imagem
                        </button>
                      </div>
                    </div>
                  </GlassCard>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
