// Verificação da importação de contatos em qualquer navegador:
// detecção do Contact Picker, erros do seletor, decodificação de arquivo,
// lotes .vcf, CSV Google/Outlook e parser vCard de cada origem.
// Uso: node scripts/verify-importar-contatos.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('..', import.meta.url).pathname;
const out = join(root, 'scripts/.tmp-import-test');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [
  join(root, 'node_modules/typescript/bin/tsc'),
  join(root, 'artifacts/meu-salao/src/lib/contact-import-client.ts'),
  join(root, 'artifacts/api-server/src/lib/contact-import.ts'),
  '--outDir', out, '--module', 'nodenext', '--target', 'es2022',
  '--moduleResolution', 'nodenext', '--skipLibCheck',
], { stdio: 'inherit' });
// zod vive no node_modules da API (pnpm); liga para o JS compilado achar.
symlinkSync(join(root, 'artifacts/api-server/node_modules'), join(out, 'node_modules'), 'dir');

const client = await import(pathToFileURL(join(out, 'meu-salao/src/lib/contact-import-client.js')));
const server = await import(pathToFileURL(join(out, 'api-server/src/lib/contact-import.js')));

let passed = 0;
function assert(cond, msg) {
  if (!cond) throw new Error(`FALHOU: ${msg}`);
  passed += 1;
  console.log(`PASS ${msg}`);
}

// --- Detecção do Contact Picker por navegador ---
const manager = { select: async () => [{ name: ['Ana'], tel: ['11999990001'] }] };
assert(client.detectContactPicker({ contacts: manager }, true).kind === 'available',
  'Chrome Android: navigator.contacts sem construtor ContactsManager é detectado');
assert(client.detectContactPicker({}, true).kind === 'unsupported',
  'Safari/Firefox/desktop: sem API = unsupported (caminho .vcf)');
assert(client.detectContactPicker({}, false).kind === 'insecure',
  'HTTP sem contexto seguro = insecure com explicação');
assert(client.detectContactPicker({ contacts: {} }, true).kind === 'unsupported',
  'contacts sem select não é tratado como disponível');

// --- Seletor: propriedades suportadas e erros claros ---
const noEmail = {
  getProperties: async () => ['name', 'tel', 'address'],
  select: async (props) => {
    if (props.includes('email')) throw new TypeError('unsupported');
    return [{ name: ['Bia'], tel: ['+55 11 98888-0002'] }];
  },
};
const picked = await client.pickContacts(noEmail, await client.pickerProperties(noEmail));
assert(picked.kind === 'picked' && picked.contacts[0].name === 'Bia',
  'seletor sem suporte a email: pede só name/tel e funciona');
// Sem propriedades pré-consultadas, TypeError não tenta um segundo select
// no mesmo toque (ativação já consumida): devolve retry p/ o próximo toque.
const retry = await client.pickContacts(noEmail);
assert(retry.kind === 'retry' && retry.properties.join(',') === 'name,tel',
  'propriedade não suportada: retry com name/tel no próximo toque');
const pickedRetry = await client.pickContacts(noEmail, retry.properties);
assert(pickedRetry.kind === 'picked', 'segundo toque com name/tel abre a agenda');
// O select precisa ser chamado de forma síncrona, antes de qualquer await,
// para não perder a ativação transitória do toque.
let selectCalled = false;
const syncManager = {
  getProperties: async () => { throw new Error('não pode consultar no toque'); },
  select: async () => { selectCalled = true; return [{ name: ['Cida'], tel: ['11977770003'] }]; },
};
const pending = client.pickContacts(syncManager, ['name', 'tel']);
assert(selectCalled === true, 'select chamado de forma síncrona no toque, sem await antes');
assert((await pending).kind === 'picked', 'seleção síncrona retorna os contatos');
// Seleção direta grande e importação final respeitam o lote de 1000 da API.
const chunks = client.chunkContacts(Array.from({ length: 2501 }, (_, i) => i));
assert(chunks.length === 3 && chunks[0].length === 1000 && chunks[2].length === 501,
  'agenda com 2501 contatos divide em lotes de 1000');
const abort = { select: async () => { const e = new Error('x'); e.name = 'AbortError'; throw e; } };
assert((await client.pickContacts(abort)).kind === 'cancelled', 'cancelar não vira erro');
const denied = { select: async () => { const e = new Error('x'); e.name = 'NotAllowedError'; throw e; } };
const deniedOut = await client.pickContacts(denied);
assert(deniedOut.kind === 'blocked' && deniedOut.message.includes('Importar contatos'),
  'permissão negada: mensagem curta com código, próximo toque tenta a agenda de novo');
const empty = { select: async () => [] };
assert((await client.pickContacts(empty)).kind === 'empty', 'seleção vazia avisa, não é botão morto');

// --- Rota automática do botão único (usuário não escolhe nada) ---
assert(client.resolveImportRoute(client.detectContactPicker({ contacts: manager }, true)) === 'native',
  'com seletor nativo: botão abre a agenda direto');
assert(client.resolveImportRoute(client.detectContactPicker({}, true)) === 'file',
  'sem seletor nativo (iPhone/Firefox/computador): botão abre o arquivo direto');
assert(client.resolveImportRoute(client.detectContactPicker({}, false)) === 'file',
  'sem contexto seguro: botão abre o arquivo direto');
assert(client.resolveImportRoute(client.detectContactPicker({ contacts: manager }, true), true) === 'native',
  'seletor bloqueado numa tentativa: próximo toque tenta a agenda de novo, nunca fotos/vídeos');

// --- Interface: um botão só, sem abas nem passo a passo exposto ---
const page = readFileSync(join(root, 'artifacts/meu-salao/src/pages/ContactImport.tsx'), 'utf8');
assert((page.match(/Importar contatos/g) ?? []).length >= 1 && page.includes('onClick={handleImportClick}'),
  'tela tem o botão único "Importar contatos" ligado à rota automática');
assert(!page.includes('role="tablist"') && !page.includes('Importar da agenda')
  && !page.includes('Escolher arquivo da agenda') && !page.includes('Ir para o arquivo'),
  'sem abas Computador/iPhone/Android e sem botões concorrentes');
assert(page.includes('ou usar arquivo exportado (.vcf/.csv)'),
  'arquivo só pelo link explícito abaixo do botão');
assert(page.includes('Diagnóstico: agenda='),
  'tela mostra diagnóstico do seletor/navegador para suporte');
assert(page.includes('como exportar?') && page.includes('showHelp &&'),
  'ajuda de exportação só atrás do link discreto, escondida por padrão');
assert(page.includes('Neste aparelho, escolha o arquivo de contatos exportado da agenda.'),
  'frase curta sob o botão no caminho de arquivo');

// --- Plataforma (só para a ajuda escondida) ---
assert(client.detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)') === 'iphone', 'UA iPhone');
assert(client.detectPlatform('Mozilla/5.0 (Linux; Android 14; SM-A175F)') === 'android', 'UA Android');
assert(client.detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64)') === 'desktop', 'UA desktop');
assert(client.detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X)', 5) === 'iphone', 'iPad como Mac com toque');
// Sem accept o Android abre fotos/vídeos; com accept vCard/CSV abre documentos.
assert(client.contactsFileAccept('android') === '.vcf,.csv'
  && !client.contactsFileAccept('android').includes('image'),
  'Android: accept só extensões .vcf/.csv, sem fotos/vídeos');
assert(client.chromeIntentUrl('meu-salao.onrender.com').startsWith(
  'intent://meu-salao.onrender.com/#Intent;scheme=https;package=com.android.chrome;'),
  'botão abre o site no Chrome via intent do Android');
assert(page.includes('chromeIntentUrl(window.location.host)'),
  'Android sem seletor nativo: botão principal abre no Chrome, não fotos/vídeos');
assert(client.contactsFileAccept('desktop') === '.vcf,.csv', 'desktop: accept .vcf/.csv');
assert(client.contactsFileAccept('iphone') === undefined,
  'iPhone: sem accept para o .vcf não ficar inescolhível');
assert(page.includes('accept={contactsFileAccept(platform)}'),
  'input de arquivo usa o accept de contatos da plataforma');

// --- Decodificação de arquivo ---
const latin1 = new Uint8Array([...'BEGIN:VCARD\r\nFN:Jo'].map((c) => c.charCodeAt(0)).concat([0xe3], [...'o\r\nEND:VCARD'].map((c) => c.charCodeAt(0))));
assert(client.decodeContactsFile(latin1.buffer).includes('João'), 'arquivo ISO-8859-1 (Samsung/Outlook) decodifica');
const utf16 = new Uint8Array([0xff, 0xfe, ...[...'FN:Ana'].flatMap((c) => [c.charCodeAt(0), 0])]);
assert(client.decodeContactsFile(utf16.buffer).includes('FN:Ana'), 'arquivo UTF-16 (Outlook) decodifica');

// --- Lotes .vcf: foto removida, >1000 dividido ---
const withPhoto = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ana\r\nTEL;TYPE=CELL:11999990001\r\nPHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQ\r\n aGVsbG8=\r\nEND:VCARD';
const preparedPhoto = client.prepareVcfBatches(withPhoto);
assert(preparedPhoto.strippedPhotos === 1 && !preparedPhoto.batches[0].includes('aGVsbG8'),
  'PHOTO base64 removida antes de enviar');
const many = Array.from({ length: 1001 }, (_, i) =>
  `BEGIN:VCARD\r\nFN:Cliente ${i}\r\nTEL:1199999${String(i).padStart(4, '0')}\r\nEND:VCARD`).join('\r\n');
const preparedMany = client.prepareVcfBatches(many);
assert(preparedMany.totalCards === 1001 && preparedMany.batches.length === 2,
  'agenda com 1001 contatos divide em lotes em vez de recusar');

// --- CSV Google / Outlook ---
const googleCsv = 'Name,Given Name,Family Name,Phone 1 - Value,E-mail 1 - Value\n"Ana Souza",Ana,Souza,+55 11 99999-0001,ana@exemplo.com';
const fromGoogle = client.parseContactsCsv(googleCsv);
assert(fromGoogle?.[0]?.name === 'Ana Souza' && fromGoogle[0].phones[0].includes('99999'),
  'CSV do Google Contatos');
const outlookCsv = 'Nome;Sobrenome;Celular;Endereço de email\nBia;Lima;11 98888-0002;bia@exemplo.com';
const fromOutlook = client.parseContactsCsv(outlookCsv);
assert(fromOutlook?.[0]?.name === 'Bia Lima' && fromOutlook[0].emails[0] === 'bia@exemplo.com',
  'CSV do Outlook (ponto e vírgula, português)');
assert(client.parseContactsCsv('foo,bar\n1,2') === null, 'CSV que não é agenda é recusado');

// --- Parser vCard por origem + normalização ---
const samples = {
  google: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ana Souza\r\nN:Souza;Ana;;;\r\nTEL;TYPE=CELL:+55 11 99999-0001\r\nEMAIL;TYPE=INTERNET:ana@exemplo.com\r\nEND:VCARD',
  icloud: 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Lima;Bia;;;\r\nFN:Bia Lima\r\nitem1.TEL;type=pref:011 98888-0002\r\nitem1.X-ABLabel:celular\r\nEND:VCARD',
  samsung21: 'BEGIN:VCARD\r\nVERSION:2.1\r\nN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;Jo=C3=A3o;;;\r\nTEL;CELL;VOICE:0 21 11 97777-0003\r\nEND:VCARD',
  whatsapp: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Cida\r\nTEL;type=CELL;type=VOICE;waid=5511966660004:+55 11 96666-0004\r\nEND:VCARD',
  vcard4: 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Duda\r\nTEL;VALUE=uri;TYPE=cell:tel:+55-11-95555-0005;ext=9\r\nEND:VCARD',
  antigo: 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Eva\r\nTEL;TYPE=CELL:11 8444-0006\r\nEND:VCARD',
};
const parsed = Object.fromEntries(
  Object.entries(samples).map(([k, v]) => [k, server.normalizeContact(server.parseVCardText(v).contacts[0])]),
);
assert(parsed.google.whatsapp === '11999990001' && parsed.google.email === 'ana@exemplo.com', 'vCard Google +55');
assert(parsed.icloud.whatsapp === '11988880002', 'vCard iCloud item1.TEL com tronco 0');
assert(parsed.samsung21.name === 'João' && parsed.samsung21.whatsapp === '11977770003',
  'vCard Samsung 2.1 quoted-printable + código de operadora');
assert(parsed.whatsapp.whatsapp === '11966660004', 'vCard compartilhado do WhatsApp (waid)');
assert(parsed.vcard4.whatsapp === '11955550005', 'vCard 4.0 TEL VALUE=uri com ext');
assert(parsed.antigo.whatsapp === '11984440006', 'celular antigo de 8 dígitos ganha o 9');

// --- Dedupe continua ---
const dup = server.classifyContacts(
  [parsed.google, parsed.google],
  [{ id: 1, name: 'Ana Souza', phone: null, whatsapp: '11999990001', email: null }],
);
assert(dup[0].status === 'duplicate' && dup[1].status === 'duplicate',
  'dedupe contra existente e dentro do lote');

// --- Agenda real do salão: número sem DDD e celular antigo com +55 ---
const loteAgenda = [
  { name: 'Cliente Um', phones: [{ value: '(62) 99194-6419', types: ['cell'] }], emails: [], errors: [] },
  { name: 'Cliente Dois', phones: [{ value: '(62) 98473-9665', types: ['cell'] }], emails: [], errors: [] },
  { name: 'Sem DDD Celular', phones: [{ value: '98140-1032', types: ['cell'] }], emails: [], errors: [] },
  { name: 'Sem DDD Fixo', phones: [{ value: '32954553', types: [] }], emails: [], errors: [] },
  { name: 'Antigo Mais55', phones: [{ value: '+556281939867', types: ['cell'] }, { value: '+556281939867', types: ['cell'] }], emails: [], errors: [] },
  { name: 'Duplicado Local', phones: [{ value: '(62) 99529-4601', types: ['cell'] }, { value: '99529-4601', types: ['cell'] }], emails: [], errors: [] },
];
const dddLote = server.inferDefaultDdd(loteAgenda, []);
assert(dddLote === '62', 'DDD predominante do lote inferido (62)');
const normAgenda = loteAgenda.map((raw) => server.normalizeContact(raw, dddLote));
assert(normAgenda[2].valid && normAgenda[2].whatsapp === '62981401032',
  'celular sem DDD ganha o DDD do lote e fica válido');
assert(normAgenda[3].valid && normAgenda[3].phone === '6232954553',
  'fixo sem DDD ganha o DDD do lote e fica válido');
assert(normAgenda[4].valid && normAgenda[4].whatsapp === '62981939867',
  'celular antigo +55 DDD 8 dígitos ganha o 9');
assert(normAgenda[4].errors.length === 0,
  'mesmo número repetido não gera erro duplicado');
assert(normAgenda[5].valid && normAgenda[5].errors.length === 0,
  'número local duplicado do válido com DDD não gera erro');
assert(server.normalizeImportedPhone('98140-1032') === null,
  'sem DDD inferido, número local continua inválido (não chuta DDD)');

rmSync(out, { recursive: true, force: true });
console.log(`\n${passed}/${passed} PASS`);
