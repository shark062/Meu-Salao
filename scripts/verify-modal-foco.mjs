// Regressão: digitar num campo de modal (ex.: criar/editar serviço)
// fechava o teclado a cada letra. Causa: o efeito de foco do Modal
// dependia de `onClose`, que as páginas passam inline (função nova a
// cada render); cada tecla reexecutava o efeito e roubava o foco.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ui = readFileSync(join(root, 'artifacts/meu-salao/src/components/ui.tsx'), 'utf8');
const modal = ui.slice(ui.indexOf('export function Modal'), ui.indexOf('export function ConfirmDialog'));

let failures = 0;
function assert(cond, label) {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}`);
  if (!cond) failures++;
}

assert(modal.includes('const onCloseRef = useRef(onClose)'),
  'Modal guarda onClose em ref (inline não reexecuta efeito)');
assert(modal.includes('onCloseRef.current()'),
  'Escape chama a versão mais recente de onClose via ref');
assert(!/\}, \[onClose\]\);/.test(modal),
  'efeito de foco NÃO depende de onClose');
assert(/\}, \[\]\);/.test(modal),
  'efeito de foco roda só na abertura/fechamento do modal');

if (failures) { console.error(`\n${failures} falha(s)`); process.exit(1); }
console.log('\n4/4 PASS');
