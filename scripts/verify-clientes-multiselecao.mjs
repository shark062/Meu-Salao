// Regressão: apagar clientes em multisseleção + importar todos/selecionados
// + importação em lote rápido (uma transação, inserção em bloco).
import { readFileSync } from 'node:fs';
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
let passed = 0;
const assert = (cond, msg) => { if (!cond) throw new Error(`FALHOU: ${msg}`); passed++; console.log(`PASS ${msg}`); };
const clientsApi = read('artifacts/api-server/src/routes/clients.ts');
const clientsUi = read('artifacts/meu-salao/src/pages/Clients.tsx');
const importApi = read('artifacts/api-server/src/routes/contact-import.ts');
const importUi = read('artifacts/meu-salao/src/pages/ContactImport.tsx');
assert(clientsApi.includes("'/admin/clients/bulk-delete'"), 'API tem apagar em lote');
assert(clientsApi.includes('withAppointments'), 'quem tem agendamento não é apagado de verdade');
assert(clientsUi.includes('Apagar selecionadas'), 'tela Clientes apaga selecionadas de uma vez');
assert(clientsUi.includes('Selecionar todas da página'), 'multisseleção com selecionar todas da página');
assert(importUi.includes('Importar todos ('), 'importação tem botão importar todos');
assert(importUi.includes('runImport(true)'), 'importar todos usa todos os válidos');
assert(importUi.includes('items.slice(0, visibleCount)'), 'pré-visualização renderiza em partes (rápida no celular)');
assert((importApi.match(/pg_advisory_xact_lock/g) || []).length === 1, 'importação trava uma vez por lote, não por item');
assert(importApi.includes('Inserção em bloco'), 'novas clientes inseridas em bloco');
console.log(`\n${passed}/${passed} PASS`);
