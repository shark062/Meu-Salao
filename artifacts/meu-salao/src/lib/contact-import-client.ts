/**
 * Importação de contatos — lógica de navegador (pura e testável).
 *
 * Realidade por navegador:
 * - Chrome/Edge/Samsung Internet no Android: Contact Picker API
 *   (`navigator.contacts.select`) com multi-select.
 * - Chrome desktop, Firefox, Safari/iPhone: NÃO existe seletor nativo.
 *   O caminho é o arquivo .vcf (ou .csv) exportado da agenda.
 *
 * Armadilhas corrigidas aqui:
 * - Exigir `window.ContactsManager` escondia o seletor em navegadores
 *   que expõem só `navigator.contacts`.
 * - Pedir propriedade não suportada (ex.: 'email') faz o `select`
 *   rejeitar com TypeError — consultamos `getProperties()` antes,
 *   na abertura da tela (nunca entre o toque e o `select`: a API
 *   exige ativação transitória do usuário e qualquer `await` nesse
 *   caminho pode fazê-la expirar, gerando NotAllowedError).
 * - Input de arquivo SEM `accept` abre a galeria de fotos/vídeos em
 *   vários Android (Samsung Internet, navegador embutido): restringimos
 *   a vCard/CSV por MIME+extensão. Só no iPhone o input fica sem
 *   `accept`, porque lá o `.vcf` fica cinza/inescolhível com ele.
 * - .vcf em ISO-8859-1/Windows-1252 (Samsung/Outlook) ou UTF-16
 *   (Outlook) lido como UTF-8 virava nome quebrado.
 * - Agenda com fotos embutidas estourava o limite da API: as linhas
 *   PHOTO/LOGO são removidas no navegador antes de enviar.
 * - Agenda com mais de 1000 contatos era recusada inteira: o arquivo
 *   é dividido em lotes e as pré-visualizações são mescladas. O mesmo
 *   vale para a seleção direta na agenda e para a importação final,
 *   que também respeitam o limite de 1000 itens por requisição da API.
 */

export interface ContactsManagerLike {
  select: (
    props: string[],
    opts: { multiple: boolean },
  ) => Promise<{ name?: string[]; tel?: string[]; email?: string[] }[]>;
  getProperties?: () => Promise<string[]>;
}

export type PickerSupport =
  | { kind: 'available'; manager: ContactsManagerLike }
  | { kind: 'insecure' }
  | { kind: 'unsupported' };

/** Detecta o Contact Picker sem exigir o construtor ContactsManager. */
export function detectContactPicker(
  nav: { contacts?: unknown } | undefined,
  isSecureContext: boolean,
): PickerSupport {
  const manager = nav?.contacts as ContactsManagerLike | undefined;
  if (manager && typeof manager.select === 'function') {
    return { kind: 'available', manager };
  }
  if (!isSecureContext) return { kind: 'insecure' };
  return { kind: 'unsupported' };
}

export type ImportRoute = 'native' | 'file';

/**
 * Rota automática do botão único "Importar contatos": com seletor
 * nativo, o botão SEMPRE tenta abrir a agenda — mesmo se uma tentativa
 * anterior falhou/bloqueou. Cair para o arquivo no toque seguinte é o
 * que abria fotos/vídeos no Android. Arquivo é só link explícito.
 */
export function resolveImportRoute(
  support: PickerSupport,
  _pickerGone = false,
): ImportRoute {
  return support.kind === 'available' ? 'native' : 'file';
}

/** Propriedades pedidas ao seletor, filtradas pelo que ele suporta. */
export async function pickerProperties(
  manager: ContactsManagerLike,
): Promise<string[]> {
  const wanted = ['name', 'tel', 'email'];
  try {
    const supported = await manager.getProperties?.();
    if (Array.isArray(supported) && supported.length > 0) {
      const filtered = wanted.filter((p) => supported.includes(p));
      if (filtered.includes('name') || filtered.includes('tel')) return filtered;
    }
  } catch {
    /* getProperties falhou: tenta o conjunto padrão e o select decide */
  }
  return wanted;
}

/** Limite de itens por requisição da API de importação. */
export const CONTACT_IMPORT_BATCH_SIZE = 1000;

/** Divide uma lista em lotes dentro do limite da API. */
export function chunkContacts<T>(
  items: T[],
  size: number = CONTACT_IMPORT_BATCH_SIZE,
): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export type PickerOutcome =
  | { kind: 'picked'; contacts: { name: string; phones: string[]; emails: string[] }[] }
  | { kind: 'empty' }
  | { kind: 'cancelled' }
  | { kind: 'blocked'; message: string }
  | { kind: 'unsupported'; message: string }
  | { kind: 'retry'; message: string; properties: string[] };

const VCF_HINT =
  'Toque de novo em "Importar contatos" para tentar abrir a agenda, ou use o link de arquivo exportado abaixo do botão.';

/** Traduz a rejeição do seletor nativo em resultado claro para a tela. */
export function pickerErrorOutcome(error: unknown): PickerOutcome {
  const name =
    error && typeof error === 'object' && 'name' in error
      ? String((error as { name: unknown }).name)
      : '';
  if (name === 'AbortError') return { kind: 'cancelled' };
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return {
      kind: 'blocked',
      message:
        'O navegador bloqueou o acesso à agenda (permissão negada ou página fora de contexto seguro). ' +
        VCF_HINT + (name ? ` [${name}]` : ''),
    };
  }
  if (name === 'NotSupportedError' || name === 'TypeError') {
    return {
      kind: 'unsupported',
      message: 'Este navegador não oferece o seletor de contatos. ' + VCF_HINT + (name ? ` [${name}]` : ''),
    };
  }
  return {
    kind: 'blocked',
    message: 'Não foi possível abrir a agenda neste navegador. ' + VCF_HINT + (name ? ` [${name}]` : ''),
  };
}

/**
 * Abre o seletor nativo; nunca rejeita — o resultado diz o que houve.
 *
 * `manager.select` é chamado de forma SÍNCRONA, antes de qualquer
 * `await`: o Contact Picker exige ativação transitória do usuário
 * (o toque no botão) e consultar `getProperties()` entre o toque e o
 * `select` pode fazer essa ativação expirar em aparelhos lentos,
 * resultando em NotAllowedError sem a agenda abrir. As propriedades
 * suportadas devem ser consultadas antes (abertura da tela) e
 * passadas em `knownProperties`; sem elas, usa o conjunto padrão.
 */
export async function pickContacts(
  manager: ContactsManagerLike,
  knownProperties?: string[],
): Promise<PickerOutcome> {
  const props = knownProperties && knownProperties.length > 0
    ? knownProperties
    : ['name', 'tel', 'email'];
  try {
    const picked = await manager.select(props, { multiple: true });
    if (!picked || picked.length === 0) return { kind: 'empty' };
    return {
      kind: 'picked',
      contacts: picked.map((c) => ({
        name: (c.name ?? [])[0] ?? '',
        phones: c.tel ?? [],
        emails: c.email ?? [],
      })),
    };
  } catch (error) {
    const name =
      error && typeof error === 'object' && 'name' in error
        ? String((error as { name: unknown }).name)
        : '';
    // Propriedade não suportada (ex.: 'email'): a ativação do toque já
    // foi consumida, então um segundo select aqui falharia também.
    // Devolve o conjunto mínimo para o próximo toque abrir a agenda.
    if (name === 'TypeError' && props.length > 2) {
      return {
        kind: 'retry',
        properties: ['name', 'tel'],
        message: 'Toque de novo em "Importar contatos" para abrir a agenda.',
      };
    }
    return pickerErrorOutcome(error);
  }
}

// ---------------------------------------------------------------------------
// Leitura do arquivo (.vcf / .csv) em qualquer codificação
// ---------------------------------------------------------------------------

/** Decodifica os bytes do arquivo: UTF-16 (BOM), UTF-8 ou Windows-1252. */
export function decodeContactsFile(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  if (view.length >= 2 && view[0] === 0xff && view[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (view.length >= 2 && view[0] === 0xfe && view[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Samsung/Outlook antigos exportam ISO-8859-1/Windows-1252.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export interface PreparedVcf {
  /** Lotes de texto .vcf prontos para a API (≤1000 cartões e ≤1,4M chars). */
  batches: string[];
  totalCards: number;
  strippedPhotos: number;
}

const MAX_CARDS_PER_BATCH = 1000;
const MAX_CHARS_PER_BATCH = 1_400_000;

/**
 * Prepara o texto .vcf: remove PHOTO/LOGO embutidas (base64 pesado que
 * a importação ignora) e divide em lotes dentro dos limites da API.
 */
export function prepareVcfBatches(text: string): PreparedVcf {
  const cards = text.match(/BEGIN:VCARD[\s\S]*?END:VCARD/gi) ?? [];
  let strippedPhotos = 0;
  const cleaned = cards.map((card) =>
    card
      .split(/\r\n|\r|\n/)
      .filter((line, index, lines) => {
        if (/^(item\d+\.)?(PHOTO|LOGO)[;:]/i.test(line)) {
          strippedPhotos += 1;
          return false;
        }
        // Continuação (folding) da foto removida também sai.
        if (/^[ \t]/.test(line)) {
          let prev = index - 1;
          while (prev >= 0 && /^[ \t]/.test(lines[prev]!)) prev -= 1;
          if (prev >= 0 && /^(item\d+\.)?(PHOTO|LOGO)[;:]/i.test(lines[prev]!)) {
            return false;
          }
        }
        return true;
      })
      .join('\r\n'),
  );
  const batches: string[] = [];
  let current: string[] = [];
  let currentChars = 0;
  for (const card of cleaned) {
    if (
      current.length > 0 &&
      (current.length >= MAX_CARDS_PER_BATCH ||
        currentChars + card.length > MAX_CHARS_PER_BATCH)
    ) {
      batches.push(current.join('\r\n'));
      current = [];
      currentChars = 0;
    }
    current.push(card);
    currentChars += card.length + 2;
  }
  if (current.length > 0) batches.push(current.join('\r\n'));
  return { batches, totalCards: cards.length, strippedPhotos };
}

// ---------------------------------------------------------------------------
// CSV (Google Contatos / Outlook no computador)
// ---------------------------------------------------------------------------

function parseCsvRows(text: string): string[][] {
  const delimiter = (text.split(/\r?\n/)[0]?.match(/;/g)?.length ?? 0) >
    (text.split(/\r?\n/)[0]?.match(/,/g)?.length ?? 0)
    ? ';'
    : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

const NAME_HEADERS = ['name', 'nome', 'full name', 'nome completo', 'first name', 'given name'];
const PHONE_HEADERS = ['phone', 'telefone', 'celular', 'whatsapp', 'mobile', 'tel'];
const EMAIL_HEADERS = ['e-mail', 'email', 'e mail'];

/** Converte CSV de contatos (Google/Outlook) em contatos crus, ou null. */
export function parseContactsCsv(
  text: string,
): { name: string; phones: string[]; emails: string[] }[] | null {
  const rows = parseCsvRows(text.replace(/^\uFEFF/, ''));
  if (rows.length < 2) return null;
  const headers = rows[0]!.map((h) =>
    h.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''),
  );
  const find = (options: string[], exclude: number[] = []) =>
    headers.findIndex(
      (h, i) => !exclude.includes(i) && options.some((o) => h === o || h.startsWith(o)),
    );
  const nameIdx = find(NAME_HEADERS);
  if (nameIdx < 0) return null;
  // Só junta sobrenome quando a coluna de nome é só o primeiro nome
  // (Google CSV traz "Name" completo E Given/Family separados).
  const nameIsFirstOnly = /first|given|primeiro/.test(headers[nameIdx]!);
  const familyIdx = nameIsFirstOnly
    ? find(['last name', 'family name', 'sobrenome'], [nameIdx])
    : find(['sobrenome'], [nameIdx]);
  const phoneIdxs = headers
    .map((h, i) => (PHONE_HEADERS.some((o) => h.includes(o)) ? i : -1))
    .filter((i) => i >= 0);
  const emailIdxs = headers
    .map((h, i) => (EMAIL_HEADERS.some((o) => h.includes(o)) ? i : -1))
    .filter((i) => i >= 0);
  if (phoneIdxs.length === 0 && emailIdxs.length === 0) return null;
  return rows.slice(1).map((row) => ({
    name: [row[nameIdx], familyIdx >= 0 ? row[familyIdx] : '']
      .map((v) => (v ?? '').trim())
      .filter(Boolean)
      .join(' '),
    phones: phoneIdxs.map((i) => (row[i] ?? '').trim()).filter(Boolean),
    emails: emailIdxs.map((i) => (row[i] ?? '').trim()).filter(Boolean),
  }));
}

// ---------------------------------------------------------------------------
// Plataforma para o passo a passo
// ---------------------------------------------------------------------------

export type Platform = 'iphone' | 'android' | 'desktop';

export function detectPlatform(userAgent: string, maxTouchPoints = 0): Platform {
  if (/iPhone|iPad|iPod/i.test(userAgent)) return 'iphone';
  // iPad moderno se apresenta como Mac com toque.
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return 'iphone';
  if (/Android/i.test(userAgent)) return 'android';
  return 'desktop';
}

/**
 * `accept` do input de arquivo da agenda. Sem ele, o Android abre a
 * galeria de fotos/vídeos em vez dos documentos. MIME é o que o
 * seletor de documentos do Android honra; extensão ajuda no desktop.
 * No iPhone fica undefined: lá o `.vcf` fica inescolhível com accept.
 */
export function contactsFileAccept(platform: Platform): string | undefined {
  if (platform === 'iphone') return undefined;
  // Só extensões: MIME vCard desconhecido faz alguns seletores do
  // Android/Samsung caírem para câmera/galeria.
  return '.vcf,.csv';
}

/**
 * URL intent do Android para abrir o site no Chrome (único navegador
 * que abre a agenda direto de forma confiável). Usada quando o
 * navegador atual (ex.: Samsung Internet) não expõe o Contact Picker.
 */
export function chromeIntentUrl(host: string): string {
  const fallback = encodeURIComponent(`https://${host}/`);
  return `intent://${host}/#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${fallback};end`;
}

export const EXPORT_STEPS: Record<Platform, { title: string; steps: string[] }> = {
  iphone: {
    title: 'Exportar a agenda no iPhone',
    steps: [
      'Abra o app Contatos e toque em Listas (canto superior esquerdo).',
      'Pressione e segure a lista que quer exportar e toque em Exportar.',
      'Marque os campos (nome, telefone e e-mail) e toque em OK.',
      'Salve o arquivo .vcf em Arquivos e depois escolha ele aqui embaixo.',
      'Alternativa no computador: icloud.com/contatos → engrenagem → Exportar vCard.',
    ],
  },
  android: {
    title: 'Exportar a agenda no Android',
    steps: [
      'Abra o app Contatos (Google) e toque no menu ☰.',
      'Toque em Configurações → Exportar.',
      'Escolha a conta e confirme: um arquivo .vcf é salvo no aparelho.',
      'Volte aqui e escolha esse arquivo embaixo.',
      'Samsung: Contatos → ☰ → Gerenciar contatos → Exportar → Memória interna.',
    ],
  },
  desktop: {
    title: 'Exportar a agenda no computador',
    steps: [
      'Google Contatos (contacts.google.com): menu Exportar → vCard (para iOS Contatos) ou Google CSV.',
      'iCloud: icloud.com/contatos → engrenagem → Exportar vCard.',
      'Outlook: Pessoas → Gerenciar → Exportar contatos (CSV).',
      'Depois escolha o arquivo baixado aqui embaixo — .vcf e .csv funcionam.',
    ],
  },
};
