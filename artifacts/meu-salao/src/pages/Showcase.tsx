import { useEffect, useState } from 'react';
import { MessageCircle, PackageCheck, PackageX, ShoppingBag } from 'lucide-react';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { money } from '../lib/format';
import {
  EmptyState, ErrorBox, GlassCard, Loading, PageTitle, SearchInput, SelectField, useFetch,
} from '../components/ui';

/** View cliente `produtos`: vitrine real do estoque do salão. */

interface ShowcaseProduct {
  id: number;
  name: string;
  imageUrl: string | null;
  description: string | null;
  category: string | null;
  priceCents: number | null;
  available: boolean;
  stockQuantity: number;
}

export function ProductsShowcasePage() {
  const { salon } = useAuth();
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [category, setCategory] = useState('');

  useEffect(() => {
    const id = window.setTimeout(() => setAppliedSearch(search), 400);
    return () => window.clearTimeout(id);
  }, [search]);

  const all = useFetch(() => api<ShowcaseProduct[]>('/api/products'));
  const list = useFetch(
    () => api<ShowcaseProduct[]>(`/api/products${qs({
      q: appliedSearch.trim() || undefined,
      category: category || undefined,
    })}`),
    [appliedSearch, category],
  );

  const categories = [...new Set((all.data ?? [])
    .map((p) => p.category).filter((c): c is string => Boolean(c)))].sort();
  const whatsapp = (salon.whatsapp || salon.phone || '').replace(/\D/g, '');
  const whatsappHref = (product: ShowcaseProduct) => {
    const number = whatsapp.length >= 10
      ? (whatsapp.startsWith('55') ? whatsapp : `55${whatsapp}`) : '';
    if (!number) return null;
    const text = encodeURIComponent(
      `Olá! Vi o produto "${product.name}" no aplicativo e quero saber mais.`,
    );
    return `https://wa.me/${number}?text=${text}`;
  };

  return (
    <div className="flex flex-col gap-6 anim-rise">
      <PageTitle title="Produtos"
        subtitle="Cuide da beleza também em casa: produtos reais do salão, com preço e disponibilidade atualizados." />

      <GlassCard className="flex flex-col gap-4">
        <SearchInput label="Buscar produto" value={search} onChange={setSearch} />
        {categories.length > 0 && (
          <div className="sm:w-72">
            <SelectField label="Categoria" value={category} onChange={setCategory}
              options={[{ value: '', label: 'Todas as categorias' },
                ...categories.map((c) => ({ value: c, label: c }))]} />
          </div>
        )}
      </GlassCard>

      {list.loading ? <Loading label="Carregando produtos…" />
        : list.error || !list.data
          ? <ErrorBox message={list.error || 'Não foi possível carregar os produtos agora.'} onRetry={list.reload} />
          : list.data.length === 0
            ? <EmptyState title={appliedSearch || category ? 'Nenhum produto encontrado' : 'Vitrine em preparação'}
                text={appliedSearch || category
                  ? 'Tente outro nome ou limpe a busca para ver todos os produtos.'
                  : 'O salão ainda não cadastrou produtos na vitrine. Assim que houver, eles aparecem aqui com preço e disponibilidade.'} />
            : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {list.data.map((p) => {
                  const href = whatsappHref(p);
                  return (
                    <GlassCard key={p.id} className="glass-hover flex flex-col">
                      {p.imageUrl
                        ? <img src={p.imageUrl} alt={`Foto de ${p.name}`}
                            className="w-full h-40 object-cover rounded-2xl mb-4" loading="lazy" />
                        : (
                          <div className="w-full h-40 rounded-2xl mb-4 flex items-center justify-center"
                            style={{ background: 'rgba(197,161,91,.12)' }} aria-hidden>
                            <ShoppingBag className="text-gold" size={44} />
                          </div>
                        )}
                      <h3 className="font-semibold text-lg">{p.name}</h3>
                      {p.category && <p className="text-muted text-sm">{p.category}</p>}
                      {p.description && <p className="text-muted text-sm mt-1">{p.description}</p>}
                      <p className="font-bold text-xl mt-3">
                        {p.priceCents !== null && p.priceCents > 0
                          ? money(p.priceCents)
                          : 'Preço a consultar no salão'}
                      </p>
                      <p className="text-sm mt-1 flex items-center gap-1.5 font-semibold"
                        style={{ color: p.available ? 'var(--success)' : 'var(--danger)' }}>
                        {p.available
                          ? <><PackageCheck size={16} aria-hidden /> Disponível ({p.stockQuantity} em estoque)</>
                          : <><PackageX size={16} aria-hidden /> Esgotado no momento</>}
                      </p>
                      {href && (
                        <a className="btn-gold w-full mt-4" href={href} target="_blank" rel="noreferrer">
                          <MessageCircle size={18} aria-hidden /> Perguntar no WhatsApp
                        </a>
                      )}
                    </GlassCard>
                  );
                })}
              </div>
            )}
      <p className="text-muted text-sm">
        A compra é feita diretamente no salão — a vitrine mostra o estoque real, sem reserva online.
      </p>
    </div>
  );
}
