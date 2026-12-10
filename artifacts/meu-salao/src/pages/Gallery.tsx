import { useEffect, useState } from 'react';
import { CalendarPlus, Camera, Check, EyeOff, Heart, ImagePlus, Trash2 } from 'lucide-react';
import {
  createGalleryItem, fetchAdminClients, fetchAdminGallery, fetchGallery,
  fetchProfessionals, fetchServices, moderateGalleryItem, setGalleryLike,
  type GalleryItem, type Id,
} from '../lib/api';
import { useAuth } from '../lib/auth';
import { errMsg, resizeImage } from '../lib/format';
import {
  Avatar, EmptyState, ErrorBox, GlassCard, Loading, Notice, PageTitle, SelectField,
  Tabs, TextField, Toggle, useFetch, useToast,
} from '../components/ui';
import type { Navigate } from './Home';
import { Stars } from './Reviews';

/**
 * Galeria de trabalhos estilo rede social (Fase 8).
 * Cliente vê só aprovadas e curte; admin/profissional publica (nasce
 * pendente) e admin modera. Foto de cliente só com consentimento de
 * divulgação vigente — o servidor recusa sem ele.
 */

export function GalleryPage({ navigate }: { navigate: Navigate }) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const canPublish = user?.role === 'admin' || user?.role === 'professional';
  const [serviceId, setServiceId] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [sort, setSort] = useState<'recent' | 'likes'>('recent');
  const [modStatus, setModStatus] = useState<'pending' | 'approved' | 'hidden'>('pending');
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const { toast, show } = useToast();

  const catalog = useFetch(async () => {
    const [services, professionals] = await Promise.all([fetchServices(), fetchProfessionals()]);
    return { services: services.filter((s) => s.isActive), professionals: professionals.filter((p) => p.isActive) };
  });
  // Paginação do feed (foto é base64: 30 por página + "ver mais").
  // Em "mais curtidas" mantém a janela ampla do servidor p/ ordenar direito.
  const PAGE = 30;
  const feed = useFetch(
    () => fetchGallery({
      serviceId: serviceId || undefined,
      professionalId: professionalId || undefined,
      sort,
      ...(sort === 'recent' ? { limit: PAGE } : {}),
    }),
    [serviceId, professionalId, sort],
  );
  const [extra, setExtra] = useState<GalleryItem[]>([]);
  const [mayHaveMore, setMayHaveMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => { setExtra([]); setMayHaveMore(false); }, [serviceId, professionalId, sort]);
  useEffect(() => {
    setMayHaveMore(sort === 'recent' && (feed.data?.length ?? 0) >= PAGE);
  }, [feed.data, sort]);
  const feedItems = [...(feed.data ?? []), ...extra];
  async function loadMore() {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const next = await fetchGallery({
        serviceId: serviceId || undefined,
        professionalId: professionalId || undefined,
        sort, limit: PAGE, offset: feedItems.length,
      });
      const known = new Set(feedItems.map((i) => String(i.id)));
      setExtra((prev) => [...prev, ...next.filter((i) => !known.has(String(i.id)))]);
      setMayHaveMore(next.length >= PAGE);
    } catch (e) { setError(errMsg(e)); } finally { setLoadingMore(false); }
  }
  const moderation = useFetch(
    async () => (isAdmin ? fetchAdminGallery(modStatus) : [] as GalleryItem[]),
    [isAdmin, modStatus],
  );

  async function toggleLike(item: GalleryItem) {
    setBusyId(`like-${String(item.id)}`); setError('');
    try {
      await setGalleryLike(item.id, !item.likedByMe);
      feed.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusyId(''); }
  }

  async function moderate(item: GalleryItem, status: 'approved' | 'hidden' | 'removed') {
    setBusyId(`mod-${String(item.id)}`); setError('');
    try {
      await moderateGalleryItem(item.id, status);
      show(status === 'approved' ? 'Trabalho aprovado e visível na galeria.'
        : status === 'hidden' ? 'Trabalho ocultado.' : 'Trabalho removido.');
      moderation.reload(); feed.reload();
    } catch (e) { setError(errMsg(e)); } finally { setBusyId(''); }
  }

  function bookService(item: GalleryItem) {
    if (item.serviceId) {
      try { sessionStorage.setItem('meu-salao-agendar-servico', String(item.serviceId)); } catch { /* segue sem pré-seleção */ }
    }
    navigate('agendar');
  }

  const card = (item: GalleryItem, moderationMode = false) => (
    <GlassCard key={String(item.id)} className="!p-0 overflow-hidden">
      <img src={item.imageUrl} alt={item.caption || `Trabalho de ${item.serviceName || 'beleza'}`}
        className="w-full aspect-square object-cover" loading="lazy" />
      <div className="p-4">
        <div className="flex items-center gap-3">
          <Avatar name={item.professionalName} src={item.professionalPhotoUrl} size={40} />
          <div className="flex-1 min-w-0">
            <p className="font-semibold truncate">{item.professionalName || 'Equipe do salão'}</p>
            <p className="text-muted text-sm truncate">{item.serviceName}</p>
            {item.professionalRating && (
              <p className="flex items-center gap-1.5 mt-0.5 text-sm">
                <Stars value={Math.round(item.professionalRating.average)} size={14} />
                <span className="font-bold text-gold">
                  {item.professionalRating.average.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
                </span>
                <span className="text-muted">
                  ({item.professionalRating.count} avaliação{item.professionalRating.count > 1 ? 'ões' : ''} da profissional)
                </span>
              </p>
            )}
          </div>
          {!moderationMode && (
            <button type="button" aria-pressed={item.likedByMe}
              aria-label={item.likedByMe ? 'Descurtir este trabalho' : 'Curtir este trabalho'}
              className="btn-ghost !min-h-11 !px-3 shrink-0" disabled={busyId === `like-${String(item.id)}`}
              onClick={() => void toggleLike(item)}>
              <Heart size={18} aria-hidden className={item.likedByMe ? 'text-gold' : ''}
                fill={item.likedByMe ? 'currentColor' : 'none'} />
              <span className="font-bold">{item.likesCount}</span>
            </button>
          )}
        </div>
        {item.caption && <p className="mt-3 whitespace-pre-wrap">{item.caption}</p>}
        {item.review && (
          <figure className="glass !rounded-2xl p-3.5 mt-3">
            <div className="flex items-center gap-2.5">
              <Avatar name={item.review.clientDisplayName} src={item.review.clientPhotoUrl} size={32} />
              <figcaption className="font-semibold text-sm flex-1 min-w-0 truncate">
                {item.review.clientDisplayName}
              </figcaption>
              <Stars value={item.review.rating} size={14} />
            </div>
            {item.review.comment && (
              <blockquote className="text-muted text-sm mt-2 whitespace-pre-wrap">
                “{item.review.comment}”
              </blockquote>
            )}
          </figure>
        )}
        {(item.shape || item.color || item.technique) && (
          <p className="text-muted text-sm mt-2">
            {[item.shape && `Formato: ${item.shape}`, item.color && `Cor: ${item.color}`,
              item.technique && `Técnica: ${item.technique}`].filter(Boolean).join(' • ')}
          </p>
        )}
        {moderationMode ? (
          <div className="flex flex-wrap gap-2 mt-4">
            {item.status !== 'approved' && (
              <button type="button" className="btn-gold !min-h-11 text-sm"
                disabled={busyId === `mod-${String(item.id)}`}
                onClick={() => void moderate(item, 'approved')}>
                <Check size={16} aria-hidden /> Aprovar
              </button>
            )}
            {item.status !== 'hidden' && (
              <button type="button" className="btn-ghost !min-h-11 text-sm"
                disabled={busyId === `mod-${String(item.id)}`}
                onClick={() => void moderate(item, 'hidden')}>
                <EyeOff size={16} aria-hidden /> Ocultar
              </button>
            )}
            <button type="button" className="btn-ghost !min-h-11 text-sm"
              style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
              disabled={busyId === `mod-${String(item.id)}`}
              onClick={() => void moderate(item, 'removed')}>
              <Trash2 size={16} aria-hidden /> Remover
            </button>
          </div>
        ) : (
          <button type="button" className="btn-gold w-full mt-4" onClick={() => bookService(item)}>
            <CalendarPlus size={17} aria-hidden /> Agendar este serviço
          </button>
        )}
      </div>
    </GlassCard>
  );

  return (
    <div className="anim-rise flex flex-col gap-5">
      {toast}
      <PageTitle title="Galeria de trabalhos"
        subtitle="Inspire-se com trabalhos reais da equipe e agende o seu." />
      {error && <ErrorBox message={error} />}

      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField label="Serviço" value={serviceId} onChange={setServiceId} options={[
          { value: '', label: 'Todos os serviços' },
          ...(catalog.data?.services ?? []).map((s) => ({ value: String(s.id), label: s.name })),
        ]} />
        <SelectField label="Profissional" value={professionalId} onChange={setProfessionalId} options={[
          { value: '', label: 'Todas as profissionais' },
          ...(catalog.data?.professionals ?? []).map((p) => ({ value: String(p.id), label: p.name })),
        ]} />
        <div>
          <span className="field-label">Ordenar por</span>
          <Tabs label="Ordenar galeria" value={sort} onChange={setSort} options={[
            { value: 'recent', label: 'Recentes' },
            { value: 'likes', label: 'Mais curtidas' },
          ]} />
        </div>
      </div>

      {feed.loading ? <Loading label="Carregando galeria…" />
        : feed.error ? <ErrorBox message={feed.error} onRetry={feed.reload} />
        : feedItems.length ? (
          <>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {feedItems.map((item) => card(item))}
            </div>
            {mayHaveMore && (
              <button type="button" className="btn-ghost mx-auto" disabled={loadingMore}
                onClick={() => void loadMore()}>
                {loadingMore ? 'Carregando…' : 'Ver mais trabalhos'}
              </button>
            )}
          </>
        ) : (
          <EmptyState title="Galeria ainda vazia"
            text="Os trabalhos aprovados da equipe aparecerão aqui. Volte em breve para se inspirar!" />
        )}

      {canPublish && (
        <PublishWork
          services={catalog.data?.services ?? []}
          professionals={catalog.data?.professionals ?? []}
          onPublished={() => { moderation.reload(); show('Trabalho enviado para moderação.'); }}
        />
      )}

      {isAdmin && (
        <section aria-label="Moderação da galeria" className="flex flex-col gap-4">
          <h3 className="text-xl font-bold">Moderação</h3>
          <Tabs label="Status para moderar" value={modStatus} onChange={setModStatus} options={[
            { value: 'pending', label: 'Pendentes' },
            { value: 'approved', label: 'Aprovados' },
            { value: 'hidden', label: 'Ocultos' },
          ]} />
          {moderation.loading ? <Loading label="Carregando moderação…" />
            : moderation.error ? <ErrorBox message={moderation.error} onRetry={moderation.reload} />
            : moderation.data && moderation.data.length ? (
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {moderation.data.map((item) => card(item, true))}
              </div>
            ) : (
              <EmptyState title="Nada para moderar aqui"
                text={modStatus === 'pending'
                  ? 'Nenhum trabalho aguardando aprovação.'
                  : 'Nenhum trabalho neste status.'} />
            )}
        </section>
      )}
    </div>
  );
}

function PublishWork({ services, professionals, onPublished }: {
  services: { id: Id; name: string }[];
  professionals: { id: Id; name: string }[];
  onPublished: () => void;
}) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [serviceId, setServiceId] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [clientId, setClientId] = useState('');
  const [caption, setCaption] = useState('');
  const [shape, setShape] = useState('');
  const [color, setColor] = useState('');
  const [technique, setTechnique] = useState('');
  const [noIdentifiable, setNoIdentifiable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const clients = useFetch(async () => {
    try {
      const r = await fetchAdminClients('', 1);
      return r.items;
    } catch { return []; }
  });

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError('');
    if (!file.type.startsWith('image/')) {
      setError('Esse arquivo não é uma imagem. Escolha uma foto JPG, PNG ou WebP.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError('Foto muito grande (máximo 15 MB). Escolha outra imagem.');
      return;
    }
    try { setImageUrl(await resizeImage(file, 1024, 0.82)); }
    catch (e) { setError(errMsg(e)); }
  }

  async function submit() {
    if (!imageUrl) { setError('Escolha a foto do trabalho.'); return; }
    if (!serviceId || !professionalId) { setError('Escolha o serviço e a profissional.'); return; }
    if (!clientId && !noIdentifiable) {
      setError('Vincule a cliente do atendimento ou declare que a foto não identifica nenhuma cliente.');
      return;
    }
    setBusy(true); setError('');
    try {
      await createGalleryItem({
        serviceId, professionalId,
        clientId: clientId || null,
        imageUrl,
        caption: caption.trim() || undefined,
        shape: shape.trim() || undefined,
        color: color.trim() || undefined,
        technique: technique.trim() || undefined,
        noIdentifiableClient: clientId ? undefined : noIdentifiable,
      });
      setImageUrl(null); setCaption(''); setShape(''); setColor(''); setTechnique('');
      setClientId(''); setNoIdentifiable(false);
      onPublished();
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  }

  return (
    <GlassCard>
      <h3 className="text-lg font-bold flex items-center gap-2">
        <Camera className="text-gold" size={20} aria-hidden /> Publicar trabalho
      </h3>
      <p className="text-muted text-sm mt-1">
        A foto nasce pendente e só aparece na galeria após a moderação. Foto de cliente
        identificável só com o consentimento de divulgação vigente dela — sem ele, o
        servidor recusa.
      </p>
      {error && <div className="mt-3"><Notice kind="error">{error}</Notice></div>}
      <div className="flex items-center gap-4 flex-wrap mt-4">
        {imageUrl
          ? <img src={imageUrl} alt="Pré-visualização do trabalho" className="w-28 h-28 object-cover rounded-2xl gold-ring" />
          : <span className="w-28 h-28 rounded-2xl flex items-center justify-center glass" aria-hidden>
              <ImagePlus className="text-gold" size={32} />
            </span>}
        <div className="flex flex-wrap gap-2">
          <label htmlFor="gallery-camera" className="btn-ghost cursor-pointer !min-h-11 text-sm">
            <Camera size={16} aria-hidden /> Tirar foto
          </label>
          <label htmlFor="gallery-file" className="btn-ghost cursor-pointer !min-h-11 text-sm">
            <ImagePlus size={16} aria-hidden /> Escolher da galeria
          </label>
        </div>
        <input id="gallery-camera" type="file" accept="image/*" capture="environment" className="sr-only"
          aria-label="Tirar foto do trabalho" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
        <input id="gallery-file" type="file" accept="image/*" className="sr-only"
          aria-label="Escolher foto do trabalho" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 mt-4">
        <SelectField label="Serviço" value={serviceId} onChange={setServiceId} options={[
          { value: '', label: 'Escolha o serviço' },
          ...services.map((s) => ({ value: String(s.id), label: s.name })),
        ]} />
        <SelectField label="Profissional" value={professionalId} onChange={setProfessionalId} options={[
          { value: '', label: 'Escolha a profissional' },
          ...professionals.map((p) => ({ value: String(p.id), label: p.name })),
        ]} />
        <SelectField label="Cliente do atendimento (opcional)" value={clientId} onChange={setClientId} options={[
          { value: '', label: 'Sem cliente vinculada' },
          ...(clients.data ?? []).map((c) => ({ value: String(c.id), label: c.name })),
        ]} />
        <TextField label="Legenda" value={caption} onChange={setCaption}
          placeholder="Ex.: Fibra com francesinha delicada" />
        <TextField label="Formato" value={shape} onChange={setShape} placeholder="Ex.: Almond" />
        <TextField label="Cor" value={color} onChange={setColor} placeholder="Ex.: Nude rosado" />
        <TextField label="Técnica" value={technique} onChange={setTechnique} placeholder="Ex.: Alongamento em fibra" />
      </div>
      {!clientId && (
        <div className="mt-4">
          <Toggle label="Declaro que a foto não identifica nenhuma cliente"
            checked={noIdentifiable} onChange={setNoIdentifiable} />
        </div>
      )}
      <button type="button" className="btn-gold mt-4" disabled={busy} onClick={() => void submit()}>
        {busy ? 'Enviando…' : 'Enviar para moderação'}
      </button>
    </GlassCard>
  );
}
