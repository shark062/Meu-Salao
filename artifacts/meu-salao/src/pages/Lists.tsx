import { useState } from 'react';
import { Search } from 'lucide-react';
import { api, asList, type Professional, type Service } from '../lib/api';
import { EmptyState, ErrorBox, Loading, PageTitle, useFetch } from '../components/ui';
import { ProfessionalCard, ServiceCard } from './Home';

function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="relative mb-5">
      <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-gold" aria-hidden />
      <input className="input-glass !pl-10" type="search" aria-label={label} placeholder={label}
        value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export function ServicesPage() {
  const [q, setQ] = useState('');
  const { data, error, loading, reload } = useFetch(async () => asList<Service>(await api('/api/services')));
  const filtered = (data ?? []).filter((s) => s.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="anim-rise">
      <PageTitle title="Serviços" subtitle="Tudo o que preparamos para realçar sua beleza." />
      <SearchBox value={q} onChange={setQ} label="Buscar serviço" />
      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} />
        : filtered.length
          ? <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{filtered.map((s) => <ServiceCard key={s.id} s={s} />)}</div>
          : <EmptyState title={q ? 'Nenhum serviço encontrado' : 'Serviços em breve'}
              text={q ? 'Tente outro nome ou limpe a busca para ver todos os serviços.'
                : 'O salão ainda não cadastrou os serviços. Volte em breve para conferir as novidades.'} />}
    </div>
  );
}

export function ProfessionalsPage() {
  const [q, setQ] = useState('');
  const { data, error, loading, reload } = useFetch(async () => asList<Professional>(await api('/api/professionals')));
  const filtered = (data ?? []).filter((p) => p.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="anim-rise">
      <PageTitle title="Profissionais" subtitle="Conheça quem vai cuidar de você." />
      <SearchBox value={q} onChange={setQ} label="Buscar profissional" />
      {loading ? <Loading /> : error ? <ErrorBox message={error} onRetry={reload} />
        : filtered.length
          ? <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">{filtered.map((p) => <ProfessionalCard key={p.id} p={p} />)}</div>
          : <EmptyState title={q ? 'Nenhum profissional encontrado' : 'Equipe em breve'}
              text={q ? 'Tente outro nome ou limpe a busca.' : 'Os profissionais do salão aparecerão aqui assim que forem cadastrados.'} />}
    </div>
  );
}
