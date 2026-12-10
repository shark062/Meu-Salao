import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowDownUp, Package, Pencil, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import {
  createAdminProduct, createProductMovement, deleteAdminProduct, fetchAdminClients,
  fetchAdminProducts, fetchLowStockProducts, fetchProductMovements, patchAdminProduct, sellProduct,
  type ClientRecord, type Product, type StockMovement,
} from '../lib/api';
import { centsToInput, dateTime, errMsg, money, parseMoneyInput } from '../lib/format';
import {
  ConfirmDialog, EmptyState, ErrorBox, GlassCard, Loading, Modal, Notice, PageTitle, PhotoInput,
  SearchInput, SelectField, Tabs, TextField, Toggle, useToast,
} from '../components/ui';

const MOVEMENT_KINDS = [
  { value: 'entrada', label: 'Entrada (compra/reposição)' },
  { value: 'saida', label: 'Saída (uso interno/perda)' },
  { value: 'ajuste', label: 'Ajuste (+/−)' },
  { value: 'inventario', label: 'Inventário (contagem total)' },
];
const movementLabel = (k: string) =>
  ({ entrada: 'Entrada', saida: 'Saída', ajuste: 'Ajuste', inventario: 'Inventário', venda: 'Venda' } as Record<string, string>)[k] ?? k;

const PAYMENT_METHODS = [
  { value: 'pix', label: 'Pix' },
  { value: 'dinheiro', label: 'Dinheiro' },
  { value: 'credito', label: 'Cartão de crédito' },
  { value: 'debito', label: 'Cartão de débito' },
  { value: 'outro', label: 'Outro' },
];

interface ProductForm {
  name: string; description: string; category: string; imageUrl: string | null;
  cost: string; price: string; stockQuantity: string; minStock: string;
  supplier: string; internalCode: string; isActive: boolean;
}
const emptyForm: ProductForm = {
  name: '', description: '', category: '', imageUrl: null, cost: '', price: '',
  stockQuantity: '0', minStock: '0', supplier: '', internalCode: '', isActive: true,
};
const toForm = (p: Product): ProductForm => ({
  name: p.name, description: p.description, category: p.category, imageUrl: p.imageUrl,
  cost: centsToInput(p.costCents), price: centsToInput(p.priceCents),
  stockQuantity: String(p.stockQuantity), minStock: String(p.minStock),
  supplier: p.supplier, internalCode: p.internalCode, isActive: p.isActive,
});

/** Views admin `produtos` (initialTab="produtos") e `estoque` ("estoque"). */
export function ProductsAdminPage({ initialTab = 'produtos' }: { initialTab?: 'produtos' | 'estoque' }) {
  const { toast, show } = useToast();
  const [tab, setTab] = useState<'produtos' | 'estoque'>(initialTab);
  const [search, setSearch] = useState('');
  const [onlyLow, setOnlyLow] = useState(initialTab === 'estoque');
  const [products, setProducts] = useState<Product[] | null>(null);
  const [lowStockIds, setLowStockIds] = useState<Set<string> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [editing, setEditing] = useState<Product | 'new' | null>(null);
  const [form, setForm] = useState<ProductForm>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleting, setDeleting] = useState<Product | null>(null);

  const [movementsFor, setMovementsFor] = useState<Product | null>(null);
  const [movements, setMovements] = useState<StockMovement[] | null>(null);
  const [movementsError, setMovementsError] = useState('');
  const [movementForm, setMovementForm] = useState({ kind: 'entrada', quantity: '', reason: '' });

  const [selling, setSelling] = useState<Product | null>(null);
  const [sellForm, setSellForm] = useState({ quantity: '1', paymentMethod: 'pix', clientId: '' });
  const [clients, setClients] = useState<ClientRecord[]>([]);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const [list, low] = await Promise.all([
        fetchAdminProducts(),
        fetchLowStockProducts().catch(() => null),
      ]);
      setProducts(list);
      setLowStockIds(low ? new Set(low.map((p) => String(p.id))) : null);
    } catch (e) {
      setError(errMsg(e));
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const isLow = (p: Product) => p.lowStock || (lowStockIds?.has(String(p.id)) ?? false);
  const all = products ?? [];
  const lowCount = all.filter(isLow).length;
  const filtered = all.filter((p) =>
    `${p.name} ${p.category} ${p.internalCode}`.toLowerCase().includes(search.trim().toLowerCase())
    && (!onlyLow || isLow(p)));

  function open(p: Product | 'new') {
    setEditing(p);
    setForm(p === 'new' ? emptyForm : toForm(p));
    setErrors({}); setFormError('');
  }

  async function save() {
    const errs: Record<string, string> = {};
    if (form.name.trim().length < 2) errs['name'] = 'Informe o nome do produto.';
    const costCents = form.cost.trim() ? parseMoneyInput(form.cost) : null;
    if (form.cost.trim() && costCents === null) errs['cost'] = 'Custo inválido (ex.: 25,90).';
    const priceCents = form.price.trim() ? parseMoneyInput(form.price) : null;
    if (form.price.trim() && priceCents === null) errs['price'] = 'Preço inválido (ex.: 49,90).';
    const stock = Number(form.stockQuantity);
    if (!Number.isInteger(stock) || stock < 0) errs['stockQuantity'] = 'Estoque inicial: número inteiro, 0 ou mais.';
    const min = Number(form.minStock || 0);
    if (!Number.isInteger(min) || min < 0) errs['minStock'] = 'Estoque mínimo: número inteiro, 0 ou mais.';
    setErrors(errs);
    if (Object.keys(errs).length) { setFormError('Confira os campos destacados e tente de novo.'); return; }

    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      description: form.description.trim() || null,
      category: form.category.trim() || null,
      imageUrl: form.imageUrl,
      costCents, priceCents,
      minStock: min,
      supplier: form.supplier.trim() || null,
      internalCode: form.internalCode.trim() || null,
      isActive: form.isActive,
      // Estoque só na criação; depois, muda por movimentação (com histórico).
      ...(editing === 'new' ? { stockQuantity: stock } : {}),
    };
    setBusy(true); setFormError('');
    try {
      if (editing === 'new') {
        await createAdminProduct(payload);
        show('Produto cadastrado.');
      } else if (editing) {
        await patchAdminProduct(editing.id, payload);
        show('Produto atualizado.');
      }
      setEditing(null);
      await load();
    } catch (e) {
      setFormError(errMsg(e));
    } finally { setBusy(false); }
  }

  async function openMovements(p: Product) {
    setMovementsFor(p); setMovements(null); setMovementsError(''); setFormError('');
    setMovementForm({ kind: 'entrada', quantity: '', reason: '' });
    try {
      setMovements(await fetchProductMovements(p.id));
    } catch (e) {
      setMovementsError(errMsg(e));
    }
  }

  async function addMovement() {
    if (!movementsFor) return;
    const qty = Number(movementForm.quantity);
    if (!Number.isInteger(qty) || qty === 0) {
      setFormError('Informe a quantidade (número inteiro diferente de zero).');
      return;
    }
    if ((movementForm.kind === 'entrada' || movementForm.kind === 'saida' || movementForm.kind === 'inventario') && qty < 0) {
      setFormError('Para entrada, saída e inventário a quantidade é positiva. Use Ajuste para corrigir para baixo.');
      return;
    }
    setBusy(true); setFormError('');
    try {
      await createProductMovement(movementsFor.id, {
        kind: movementForm.kind, quantity: qty,
        reason: movementForm.reason.trim() || undefined,
      });
      show('Movimentação registrada.');
      setMovementForm({ kind: 'entrada', quantity: '', reason: '' });
      await load();
      setMovements(await fetchProductMovements(movementsFor.id).catch(() => movements));
    } catch (e) {
      setFormError(errMsg(e));
    } finally { setBusy(false); }
  }

  async function openSell(p: Product) {
    setSelling(p); setFormError('');
    setSellForm({ quantity: '1', paymentMethod: 'pix', clientId: '' });
    if (!clients.length) {
      try {
        const r = await fetchAdminClients('', 1);
        setClients(r.items);
      } catch { /* cliente é opcional na venda */ }
    }
  }

  async function doSell() {
    if (!selling) return;
    const qty = Number(sellForm.quantity);
    if (!Number.isInteger(qty) || qty <= 0) { setFormError('Quantidade da venda: número inteiro maior que zero.'); return; }
    if (selling.priceCents === null) {
      setFormError('Este produto está sem preço de venda. Defina o preço no cadastro antes de vender.');
      return;
    }
    if (qty > selling.stockQuantity) {
      setFormError(`Estoque insuficiente: restam ${selling.stockQuantity} unidade(s).`);
      return;
    }
    setBusy(true); setFormError('');
    try {
      await sellProduct(selling.id, {
        quantity: qty,
        paymentMethod: sellForm.paymentMethod,
        ...(sellForm.clientId ? { clientId: sellForm.clientId } : {}),
      });
      show(`Venda registrada: ${qty} × ${selling.name} = ${money(selling.priceCents * qty)}.`);
      setSelling(null);
      await load();
    } catch (e) {
      setFormError(errMsg(e));
    } finally { setBusy(false); }
  }

  const set = (patch: Partial<ProductForm>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <div className="anim-rise">
      <PageTitle title={tab === 'estoque' ? 'Estoque' : 'Produtos'}
        subtitle="Catálogo, estoque e vendas de produtos do salão." />
      <div className="mb-5">
        <Tabs label="Produtos ou estoque" value={tab}
          onChange={(t) => { setTab(t); setOnlyLow(t === 'estoque'); }}
          options={[
            { value: 'produtos', label: 'Produtos' },
            { value: 'estoque', label: `Estoque${lowCount ? ` (${lowCount} baixo)` : ''}` },
          ]} />
      </div>

      {lowCount > 0 && (
        <button type="button" onClick={() => { setTab('estoque'); setOnlyLow(true); }}
          className="glass w-full !p-4 mb-5 flex items-center gap-3 text-left cursor-pointer"
          style={{ borderColor: 'var(--danger)' }}>
          <AlertTriangle size={22} style={{ color: 'var(--danger)' }} aria-hidden />
          <span>
            <strong>{lowCount} produto{lowCount === 1 ? '' : 's'} com estoque baixo.</strong>{' '}
            <span className="text-muted">Toque para ver e repor.</span>
          </span>
        </button>
      )}

      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <div className="flex-1"><SearchInput value={search} onChange={setSearch} label="Buscar produto" /></div>
        <button type="button" className="btn-gold shrink-0" onClick={() => open('new')}>
          <Plus size={19} aria-hidden /> Novo produto
        </button>
      </div>
      <div className="mb-5">
        <Toggle label="Mostrar só estoque baixo" checked={onlyLow} onChange={setOnlyLow} />
      </div>

      {loading ? <Loading label="Carregando produtos…" />
        : error ? <ErrorBox message={error} onRetry={() => void load()} />
        : filtered.length ? (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((p) => {
              const low = isLow(p);
              return (
                <GlassCard key={String(p.id)} className={`!p-0 overflow-hidden ${p.isActive ? '' : 'opacity-60'}`}
                  >
                  <div style={low ? { boxShadow: 'inset 0 0 0 2px var(--danger)', borderRadius: 'var(--radius)' } : undefined}>
                    {p.imageUrl && <img src={p.imageUrl} alt="" className="w-full h-32 object-cover" loading="lazy" />}
                    <div className="p-4">
                      <h3 className="font-semibold text-lg leading-snug flex items-center gap-2">
                        <Package size={18} className="text-gold shrink-0" aria-hidden /> {p.name}
                      </h3>
                      {(p.category || p.internalCode) && (
                        <p className="text-muted text-sm mt-0.5">{[p.category, p.internalCode && `cód. ${p.internalCode}`].filter(Boolean).join(' • ')}</p>
                      )}
                      <div className="flex items-center justify-between mt-3 flex-wrap gap-2">
                        <span className="text-gold font-bold text-lg">
                          {p.priceCents === null ? 'sem preço' : money(p.priceCents)}
                        </span>
                        <span className="font-semibold" style={low ? { color: 'var(--danger)' } : undefined}>
                          {low && <AlertTriangle size={15} className="inline mr-1 -mt-0.5" aria-hidden />}
                          {p.stockQuantity} em estoque
                          {p.minStock > 0 && <span className="text-muted font-normal text-sm"> (mín. {p.minStock})</span>}
                        </span>
                      </div>
                      {p.costCents !== null && <p className="text-muted text-sm mt-0.5">Custo {money(p.costCents)}</p>}
                      {!p.isActive && <p className="font-bold uppercase text-sm mt-1" style={{ color: 'var(--danger)' }}>inativo</p>}
                      <div className="flex gap-2 mt-4 flex-wrap">
                        <button type="button" className="btn-gold !min-h-11 flex-1" onClick={() => void openSell(p)}>
                          <ShoppingBag size={16} aria-hidden /> Vender
                        </button>
                        <button type="button" className="btn-ghost !min-h-11 flex-1" onClick={() => void openMovements(p)}>
                          <ArrowDownUp size={16} aria-hidden /> Estoque
                        </button>
                        <button type="button" className="btn-ghost !min-h-11 !px-3" aria-label={`Editar ${p.name}`}
                          onClick={() => open(p)}>
                          <Pencil size={16} aria-hidden />
                        </button>
                        <button type="button" className="btn-ghost !min-h-11 !px-3" aria-label={`Remover ${p.name}`}
                          onClick={() => setDeleting(p)}>
                          <Trash2 size={16} aria-hidden />
                        </button>
                      </div>
                    </div>
                  </div>
                </GlassCard>
              );
            })}
          </div>
        ) : (
          <EmptyState title={onlyLow ? 'Nenhum produto com estoque baixo' : search ? 'Nenhum produto encontrado' : 'Nenhum produto cadastrado'}
            text={onlyLow ? 'O estoque está em dia. Desmarque o filtro para ver todos os produtos.'
              : search ? 'Tente outro nome ou limpe a busca.'
              : 'Cadastre o primeiro produto para controlar o estoque e vender no salão.'} />
        )}

      {editing && (
        <Modal wide onClose={() => setEditing(null)}
          title={editing === 'new' ? 'Novo produto' : `Editar ${editing.name}`}>
          <form noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-4">
            {formError && <Notice kind="error">{formError}</Notice>}
            <PhotoInput name={form.name} src={form.imageUrl} label="Foto do produto" size={72} maxSize={1024}
              onChange={(imageUrl) => set({ imageUrl })} />
            <div className="grid sm:grid-cols-2 gap-4">
              <TextField label="Nome do produto" required value={form.name} error={errors['name']}
                onChange={(name) => set({ name })} />
              <TextField label="Categoria" value={form.category} onChange={(category) => set({ category })}
                placeholder="Ex.: Esmaltes, Tratamento, Home care" />
            </div>
            <TextField label="Descrição" rows={2} value={form.description}
              onChange={(description) => set({ description })} />
            <div className="grid sm:grid-cols-2 gap-4">
              <TextField label="Preço de venda (R$)" inputMode="decimal" value={form.price} error={errors['price']}
                onChange={(price) => set({ price })} placeholder="49,90" hint="Sem preço, o produto não pode ser vendido." />
              <TextField label="Custo (R$)" inputMode="decimal" value={form.cost} error={errors['cost']}
                onChange={(cost) => set({ cost })} placeholder="25,90" />
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              {editing === 'new'
                ? <TextField label="Estoque inicial" type="number" inputMode="numeric" value={form.stockQuantity}
                    error={errors['stockQuantity']} onChange={(stockQuantity) => set({ stockQuantity })} />
                : (
                  <div>
                    <span className="field-label">Estoque atual</span>
                    <p className="input-glass flex items-center text-muted">
                      {editing.stockQuantity} unidade(s) — altere em Estoque, com histórico.
                    </p>
                  </div>
                )}
              <TextField label="Estoque mínimo (alerta)" type="number" inputMode="numeric" value={form.minStock}
                error={errors['minStock']} onChange={(minStock) => set({ minStock })}
                hint="Abaixo disso o produto entra no alerta de estoque baixo." />
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              <TextField label="Fornecedor" value={form.supplier} onChange={(supplier) => set({ supplier })} />
              <TextField label="Código interno" value={form.internalCode}
                onChange={(internalCode) => set({ internalCode })} />
            </div>
            <Toggle label={form.isActive ? 'Produto ativo' : 'Produto inativo'} checked={form.isActive}
              onChange={(isActive) => set({ isActive })} />
            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setEditing(null)}>Cancelar</button>
              <button type="submit" className="btn-gold flex-1" disabled={busy}>
                {busy ? 'Salvando…' : editing === 'new' ? 'Cadastrar produto' : 'Salvar produto'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {movementsFor && (
        <Modal wide onClose={() => setMovementsFor(null)} title={`Estoque — ${movementsFor.name}`}>
          <p className="text-muted mb-4">
            Saldo atual: <strong className="text-gold">{movementsFor.stockQuantity} unidade(s)</strong>
            {movementsFor.minStock > 0 ? ` • mínimo ${movementsFor.minStock}` : ''}
          </p>
          <form noValidate onSubmit={(e) => { e.preventDefault(); void addMovement(); }}
            className="glass !p-4 flex flex-col gap-3 mb-5">
            <h4 className="font-bold">Nova movimentação</h4>
            {formError && <Notice kind="error">{formError}</Notice>}
            <div className="grid sm:grid-cols-2 gap-3">
              <SelectField label="Tipo" value={movementForm.kind} options={MOVEMENT_KINDS}
                onChange={(kind) => setMovementForm({ ...movementForm, kind })} />
              <TextField label={movementForm.kind === 'inventario' ? 'Quantidade contada (total)' : 'Quantidade'}
                type="number" inputMode="numeric" required value={movementForm.quantity}
                onChange={(quantity) => setMovementForm({ ...movementForm, quantity })}
                hint={movementForm.kind === 'ajuste' ? 'Use número negativo para reduzir.' : undefined} />
            </div>
            <TextField label="Motivo (opcional)" value={movementForm.reason}
              onChange={(reason) => setMovementForm({ ...movementForm, reason })}
              placeholder="Ex.: compra do fornecedor, uso interno, quebra" />
            <button type="submit" className="btn-gold" disabled={busy}>
              {busy ? 'Registrando…' : 'Registrar movimentação'}
            </button>
          </form>

          <h4 className="font-bold mb-3">Histórico</h4>
          {movementsError ? <ErrorBox message={movementsError} onRetry={() => void openMovements(movementsFor)} />
            : movements === null ? <Loading label="Carregando movimentações…" />
            : movements.length ? (
              <ol className="flex flex-col gap-2.5">
                {movements.map((m) => (
                  <li key={String(m.id)} className="glass !p-3.5 flex items-center gap-3">
                    <span className="font-bold text-lg w-14 text-center shrink-0"
                      style={{ color: m.quantity >= 0 ? 'var(--success)' : 'var(--danger)' }}>
                      {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                    </span>
                    <div className="min-w-0">
                      <p className="font-semibold">{movementLabel(m.kind)}
                        {m.reason && <span className="text-muted font-normal"> — {m.reason}</span>}
                      </p>
                      <p className="text-muted text-xs">
                        {[dateTime(m.createdAt), m.createdByName && `por ${m.createdByName}`].filter(Boolean).join(' • ')}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            ) : (
              <EmptyState title="Sem movimentações"
                text="Entradas, saídas, ajustes e vendas deste produto aparecerão aqui." />
            )}
        </Modal>
      )}

      {selling && (
        <Modal onClose={() => setSelling(null)} title={`Vender — ${selling.name}`}>
          <form noValidate onSubmit={(e) => { e.preventDefault(); void doSell(); }} className="flex flex-col gap-4">
            {formError && <Notice kind="error">{formError}</Notice>}
            <p className="text-muted">
              {selling.priceCents === null
                ? 'Este produto está sem preço de venda.'
                : <>Preço unitário <strong className="text-gold">{money(selling.priceCents)}</strong> • {selling.stockQuantity} em estoque</>}
            </p>
            <div className="grid sm:grid-cols-2 gap-3">
              <TextField label="Quantidade" type="number" inputMode="numeric" required
                value={sellForm.quantity} onChange={(quantity) => setSellForm({ ...sellForm, quantity })} />
              <SelectField label="Forma de pagamento" value={sellForm.paymentMethod} options={PAYMENT_METHODS}
                onChange={(paymentMethod) => setSellForm({ ...sellForm, paymentMethod })} />
            </div>
            <SelectField label="Cliente (opcional)" value={sellForm.clientId}
              onChange={(clientId) => setSellForm({ ...sellForm, clientId })}
              options={[
                { value: '', label: 'Venda avulsa (sem cliente)' },
                ...clients.filter((c) => c.id !== null).map((c) => ({ value: String(c.id), label: c.name })),
              ]} />
            {selling.priceCents !== null && Number(sellForm.quantity) > 0 && (
              <p className="text-lg">Total: <strong className="text-gold">
                {money(selling.priceCents * (Number(sellForm.quantity) || 0))}</strong></p>
            )}
            <div className="flex flex-col-reverse sm:flex-row gap-3">
              <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setSelling(null)}>Cancelar</button>
              <button type="submit" className="btn-gold flex-1" disabled={busy}>
                <ShoppingBag size={18} aria-hidden /> {busy ? 'Registrando venda…' : 'Confirmar venda'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deleting && (
        <ConfirmDialog title="Remover produto?" danger busy={busy}
          text={`"${deleting.name}" sai do catálogo e das vendas. O histórico de estoque e vendas é preservado.`}
          confirmLabel="Sim, remover"
          onClose={() => setDeleting(null)}
          onConfirm={() => void (async () => {
            setBusy(true);
            try {
              await deleteAdminProduct(deleting.id);
              show('Produto removido.');
              setDeleting(null);
              await load();
            } catch (e) { show(errMsg(e), 'error'); } finally { setBusy(false); }
          })()} />
      )}
      {toast}
    </div>
  );
}
