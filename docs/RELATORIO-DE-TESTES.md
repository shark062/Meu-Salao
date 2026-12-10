# Meu Salão — Relatório de testes (Fase 8, Validação)

Data da rodada final: 10/12/2026. Ambiente: banco descartável PGlite por script,
API real e frontend real (Puppeteer) onde indicado. Nenhum dado de produção foi
tocado; nenhum envio externo foi simulado.

## Resultado geral

| Suíte | Comando | Resultado |
|---|---|---|
| Fases 1–3 | `node scripts/verify.mjs` | **30/30 PASS** |
| Fase 4 — Operação | `node scripts/verify-fase4.mjs` | **52/52 PASS** |
| Fase 5 — Anamnese/documentos | `node scripts/verify-fase5.mjs` | **39/39 PASS** |
| Fase 6 — Financeiro | `node scripts/verify-fase6.mjs` | **70/70 PASS** |
| Fase 7 — Automações | `node scripts/verify-fase7.mjs` | **40/40 PASS** |
| Fase 8 — Validação + requisitos do Alex | `node scripts/verify-fase8.mjs` | **97/97 PASS** |
| Responsividade/a11y | `node scripts/shots-fase8.mjs` | **104/104 combinações ok, 94 screenshots** |
| Tour visual completo | `node scripts/tour-completo.mjs` | **66 screenshots** (índice em `docs/TOUR-VISUAL.md`) |
| Typecheck | `tsc -b lib/db` + API + frontend `--noEmit` | **0 erros** |
| Builds | esbuild da API + `vite build` | **OK** (aviso pré-existente de chunk >500 kB) |

Screenshots: `~/workspace/meu-salao-preview/fase8/` (varredura) e
`~/workspace/meu-salao-preview/tour-completo/` (tour de todas as telas).

## Os 38 testes obrigatórios (seção 29 do prompt mestre)

| # | Item | Como foi testado | Resultado | Evidência |
|---|---|---|---|---|
| 1 | Cadastro | Cadastro de clientes A/B via API, e-mail duplicado 409 | ✅ | verify.mjs |
| 2 | Login | Login certo/errado, sessão revogável, rate limit por IP e por conta (429, XFF forjado não contorna) | ✅ | verify.mjs, verify-fase8.mjs |
| 3 | Recuperação de senha | Forgot sem SMTP honesto (`emailConfigured:false`); token controlado no banco descartável: expirado 400, válido troca, reuso 400, sessões revogadas | ✅ estrutura; envio real aguarda SMTP | verify.mjs, verify-fase8.mjs |
| 4 | Separação de permissões | Cliente 403 em admin/financeiro/relatórios/backup/moderação; sem login 401; cliente não se promove | ✅ | todas as suítes |
| 5 | Cadastro de clientes | Admin cria/lista/busca, CPF inválido recusado, duplicado 409, importação de contatos com dedupe | ✅ | verify-fase4/8 |
| 6 | Atualização de dados | Cliente atualiza o próprio perfil; admin corrige com histórico auditado | ✅ | verify-fase4 |
| 7 | Upload de fotos | Foto válida jpeg/png/webp; inválida, disfarçada (magic bytes) e >300 KB recusadas; cliente/admin/profissional | ✅ | verify-fase8 |
| 8 | Profissionais | CRUD, grade, folgas/férias/bloqueios, serviços habilitados, foto sincronizada com a conta | ✅ | verify-fase4/8 |
| 9 | Serviços | CRUD, preço/duração/buffer, snapshot no agendamento, pacotes mão/pé | ✅ | verify-fase4/8 |
| 10 | Produtos | CRUD e venda baixando estoque com receita | ✅ | verify-fase4 |
| 11 | Estoque | Livro-razão (Σ movimentações = saldo), inventário, alerta de estoque baixo, nunca negativo | ✅ | verify-fase4 |
| 12 | Agendamento | Fluxo em 4 passos, qualquer profissional, snapshot, pacote vinculado, aviso de taxa, autorizações uma vez | ✅ | verify-fase4/8, tour |
| 13 | Disponibilidade em tempo real | Grade ∩ funcionamento, duração+buffer, bloqueios/folgas, antecedência/janela, fuso America/Sao_Paulo | ✅ | verify-fase4 |
| 14 | Bloqueio de duplicados | Concorrência real: 2 reservas simultâneas no mesmo horário → 1×201 + 1×409 | ✅ | verify-fase4 |
| 15 | Cancelamento | Política de antecedência, taxa tardia lançada uma vez, pacote não debita, lembretes cancelados | ✅ | verify-fase4/7/8 |
| 16 | Remarcação | Cliente remarca; lembretes reagendados sem duplicar; pacote mantém vínculo | ✅ | verify-fase4/7/8 |
| 17 | Anamnese | Guiada em etapas, prefill, risco sinalizado, acesso auditado, isolamento | ✅ | verify-fase5 |
| 18 | Respostas condicionais | Alergia sem produto recusada; lâmina "nenhuma"+outra recusada | ✅ | verify-fase5 |
| 19 | Salvamento automático | Rascunho salvo e retomado no servidor | ✅ | verify-fase5 |
| 20 | Assinatura da cliente | Desenhada, consentimentos separados, divulgação recusada não bloqueia | ✅ | verify-fase5 |
| 21 | Assinatura da profissional | Vinculada à conta dela; cliente não assina por ela (403) | ✅ | verify-fase5 |
| 22 | Geração de PDF | PDF Black & Gold gerado, binário válido, primeira página renderizada | ✅ | verify-fase5 |
| 23 | Integridade dos documentos | Hash confere; documento assinado imutável (409); nova versão preserva original | ✅ | verify-fase5 |
| 24 | Envio WhatsApp | Estrutura testada com provedor falso local e fila/dedupe/consentimento; **envio real aguarda credencial Meta** — sem credencial nunca marca enviada | ⚠️ estrutura ok, envio real pendente de credencial | verify-fase7/8 |
| 25 | Envio e-mail | Idem: fila, templates, retry; **envio real aguarda SMTP/provedor + SPF/DKIM** | ⚠️ estrutura ok, envio real pendente de credencial | verify-fase7/8 |
| 26 | Lembretes | 24h/dia/2h programados com horários SP, dedupe, cancelamento/remarcação/preferência | ✅ (fila; entrega externa idem itens 24–25) | verify-fase7 |
| 27 | Aniversários | Só com consentimento de marketing, 1x sem duplicar, painel de aniversariantes | ✅ (fila; entrega externa idem) | verify-fase7 |
| 28 | Aprovação de descontos | Solicitação sem aplicar, recusa não altera, aprovação admin aplica, cliente 403 | ✅ | verify-fase7 |
| 29 | Financeiro | Receitas/despesas/caixa/contas/baixas parciais/estorno/sinais, pacotes e taxas sem dupla contagem | ✅ | verify-fase6/8 |
| 30 | Comissões | Precedência vínculo>serviço>profissional, fixo/percentual, pagamento idempotente, relatório por profissional | ✅ | verify-fase6/8 |
| 31 | Relatórios | Pizzas por categoria/pagamento/serviço/profissional, export CSV/PDF, comparativo e ranking | ✅ | verify-fase6/8, tour |
| 32 | Promoções | Limites por cliente/total, maior desconto sem acumular, aviso imediato app+WhatsApp com dedupe | ✅ | verify-fase7/8 |
| 33 | Sorteios | Inscrição idempotente, participantes congelados, resultado reproduzível pela semente, re-sorteio 409 | ✅ | verify-fase7 |
| 34 | Personalização | Por usuário no servidor, tema oficial do admin, claro champagne, isolamento entre clientes | ✅ | verify.mjs, shots-fase8 |
| 35 | Responsividade | 104 combinações mobile/tablet/desktop × telas × temas: sem overflow, alvos ≥40px, foco visível, labels/aria, contraste, teclado | ✅ | shots-fase8 (94 screenshots) |
| 36 | Segurança | Auditoria de rotas/IDOR/papéis/zod/rate limit/headers/CSP/CORS/erro sem stack; 6 achados corrigidos com regressão (abaixo) | ✅ | verify-fase8 |
| 37 | Backup | Exportação admin versionada com manifesto e SHA-256 por tabela, sem hash de senha/sessões/tokens (233 linhas no cenário) | ✅ | verify-fase8, docs/BACKUP-E-RECUPERACAO.md |
| 38 | Recuperação | Restore transacional em PGlite descartável vazio, contagens/soma financeira/configurações conferindo; checksum adulterado 400; destino com dados reais 409 | ✅ | verify-fase8 |

## Requisitos do Alex implementados e testados nesta fase

- **Relatório por profissional**: ficha completa (concluídos, clientes únicas,
  comissões geradas/pagas/pendentes, faturamento, top serviços, cancelamentos/
  no-shows, ticket médio, pizzas de serviços/pagamentos) e painel admin com
  comparativo, ranking e total da empresa (únicas globais = distinct, não soma
  das profissionais). Cenário conferido: empresa 4 concluídos, 3 únicas
  globais, R$ 350, comissões R$ 125 (R$ 80 pagas + R$ 45 pendentes).
- **Promoção avisa todos em tempo real**: ao publicar/ativar, sino no app para
  todas as clientes ativas com conta (polling de 12 s) e WhatsApp enfileirado
  só para consentidas com preferência e número válido; dedupe por
  promoção+cliente; resumo real ao admin. Cenário: app 4, WhatsApp 3.
- **Limpar notificações**: marcar todas lidas, limpar lidas, limpar todas com
  confirmação, só as próprias; retenção automática de lidas (padrão 90 dias,
  configurável, nunca apaga não lidas).
- **Foto de perfil para todos**: passo pós-cadastro/primeiro login com pular,
  câmera/galeria, recorte quadrado e compressão; cliente/admin/profissional;
  sincronização conta↔cadastro da profissional; iniciais douradas sem foto.
- **Importar contatos**: Contact Picker onde existe (Chrome Android) e arquivo
  .vcf em qualquer sistema (iPhone inclusive), parser vCard 2.1/3.0/4.0,
  pré-visualização com multisseleção (um a um ou todos, contador), dedupe por
  telefone/e-mail, conflito nunca sobrescreve sem mostrar.
- **Satisfação pós-atendimento**: convite na conclusão, estrelas+comentário,
  uma por atendimento editável em janela configurável (padrão 7 dias), média/
  distribuição por serviço/profissional/geral, nota baixa em destaque,
  publicação só com autorização, exportar texto + imagem Black & Gold.
- **Galeria de trabalhos**: feed por serviço/profissional, curtida única,
  agendar o serviço, moderação admin, foto de cliente só com autorização de
  divulgação vigente; sob a foto: profissional, média dela e, quando vinculado
  a atendimento avaliado e autorizado, estrelas+comentário da cliente.
- **Autorizações uma vez no agendamento**: foto interna, divulgação de fotos,
  divulgação de comentário (nome/foto ou anônimo) e marketing, separadas e
  persistentes; revogar no perfil oculta o que dependia da autorização.
- **Pacotes**: só mão, só pé, mão+pé ou combinação; sessões por mês/período e
  valor; pagamento presencial baixado pelo admin; agendar só vincula, saldo
  debita uma única vez na conclusão; cancelar não debita.
- **Taxa de falta/cancelamento tardio**: valor fixo ou percentual configurável
  (padrão desligada até o admin definir), aviso com valor antes de confirmar,
  snapshot no agendamento, recebível automático único, isenção admin com
  motivo auditado, pacote não debita na falta com taxa por padrão.
- **Tour visual completo**: 66 screenshots de todas as telas cliente/admin com
  dados de teste populados, índice em `docs/TOUR-VISUAL.md`.

## Segurança e LGPD — achados corrigidos na Fase 8

1. `trust proxy` incondicional permitia forjar `X-Forwarded-For` e furar rate
   limit/auditoria → só com `TRUST_PROXY` explícito ou produção (1 hop).
2. Revogar marketing não cancelava promocional enfileirada → cancela na hora e
   o worker recheca consentimento antes de enviar.
3. Validação de imagem fraca (gif, ~1,5 MB, sem conteúdo) → jpeg/png/webp,
   300 KB e magic bytes em avatar/logo/promoção/prontuário/galeria.
4. Reset de senha sem reivindicação atômica → claim transacional de uso único.
5. Login só com limite por IP → limite também por conta (20 falhas/15 min).
6. Sem `Cache-Control` em dado pessoal → `no-store` em `/api` e
   `X-Frame-Options: DENY` explícito.

LGPD: exportação dos próprios dados (`GET /api/me/data-export`, sem segredos
nem terceiros), exclusão/anonimização da própria conta com senha+confirmação
(preserva financeiro/documentos exigidos por lei, pseudonimizados),
consentimentos separados revogáveis com efeitos reais, anamnese com acesso
auditado, retenção e textos modelo em `docs/LGPD-E-PRIVACIDADE.md` com aviso
de revisão jurídica. Ressalva conhecida: cadastro revela e-mail já existente
(UX atual).

## Backup e recuperação — prova

Backup admin JSON versionado com manifesto (contagens + SHA-256 por tabela e
total), sem `password_hash`, sessões, resets e chaves push. Restore exige
confirmação + senha, confere checksum, é transacional e recusa destino com
dados reais (409) — nunca apaga produção. Restaurado em banco descartável
vazio com contagens, soma financeira e configurações conferindo; o admin que
restaurou mantém a senha e as demais contas precisam redefinir. Procedimento
operacional em `docs/BACKUP-E-RECUPERACAO.md`.

## Limites honestos restantes

- WhatsApp/e-mail/push reais não exercitados: sem credenciais por desenho.
  Estrutura, fila, dedupe, consentimento e comportamento sem credencial estão
  provados; ativar exige Meta Business/templates, SMTP/domínio e VAPID.
- Contact Picker só existe no Chrome Android; iPhone usa .vcf (dito na UI).
- Restore pelo endpoint aceita backup de até 64 MB; acima disso, `pg_dump`/
  banco gerenciado. Contas restauradas (exceto o admin) redefinem a senha.
- Fotos/PDFs vivem como base64 no banco nesta fase; armazenamento definitivo
  (S3/disco persistente) é decisão da publicação.
- Menu admin "Segurança" continua placeholder visual; a segurança real está na
  API e provada nos testes.
- Prazos finais de retenção (anamnese/documentos/financeiro) precisam de
  validação jurídica/contábil antes da operação comercial.

## O que falta só para a Fase 9 (publicação)

Render (frontend estático + API) + Neon de produção, domínio/HTTPS, variáveis
de ambiente e seed do primeiro admin, armazenamento de arquivos, backup
automático do provedor + exportação periódica, monitoramento, ativação das
integrações escolhidas (WhatsApp/e-mail/push) e dados reais do salão (nome
definitivo, logo, horários, preços, profissionais). Push/deploy só com
aprovação do Alex.
