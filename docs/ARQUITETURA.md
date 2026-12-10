# Meu Salão — Arquitetura

Documento de arquitetura do sistema de gestão para salão de beleza (nail
designer): agendamento, clientes, profissionais, financeiro, anamnese digital,
assinaturas, documentos em PDF, notificações (WhatsApp, e-mail, push) e PWA.
Identidade visual: **Black & Gold Luxury** + glassmorphism.

Este documento descreve o desenho completo do sistema. Nem tudo está
implementado: a seção 6 indica a fase de cada parte e o estado atual. Nada
aqui deve ser lido como funcionalidade pronta antes da sua fase.

---

## 1. Visão geral, stack e justificativas

### 1.1 Stack decidida

| Camada | Tecnologia | Justificativa |
|---|---|---|
| Monorepo | pnpm workspaces + TypeScript | Frontend, API e schema do banco no mesmo repo, tipos compartilhados, um único `pnpm install`. |
| Frontend | React 19 + Vite + Tailwind CSS 4, PWA | SPA rápida, instalável no celular da cliente e da equipe, tema Black & Gold com glassmorphism via utilitários. |
| Backend | Express 5 + TypeScript (build com esbuild) | API REST simples e previsível, middlewares maduros (helmet, rate limit, CORS). |
| Banco | PostgreSQL (Neon em produção) | Relacional é o modelo natural de agenda/financeiro; Neon dá Postgres gerenciado com SSL e backups. |
| ORM | Drizzle ORM sobre pool `pg` | Schema tipado em TypeScript e SQL explícito quando necessário. |
| Validação | zod | Mesma biblioteca valida payloads na API e formulários no front. |
| Deploy (futuro) | Render (frontend estático + API) + Neon | Simples, barato, HTTPS automático; ver seção 7. |

### 1.2 Por que pool `pg`, e não o driver HTTP do Neon

O agendamento exige **transação interativa**: verificar conflito de horário e
inserir a reserva de forma atômica, com lock da linha/faixa do profissional,
para que duas clientes não reservem o mesmo horário ao mesmo tempo. O driver
HTTP do Neon executa consultas avulsas (ou lote), sem sessão interativa —
não sustenta `BEGIN … SELECT … FOR UPDATE … INSERT … COMMIT` com lógica
condicional entre os passos. O pool `pg` mantém conexões reais com o Postgres
(compatível com o Neon via string de conexão com SSL), permitindo transações,
locks e `SERIALIZABLE`/`REPEATABLE READ` quando necessário. É a escolha
correta para qualquer escrita que dependa de leitura prévia consistente —
agendamento, baixa de estoque e fechamento financeiro.

### 1.3 Migrations idempotentes no boot

Não há ferramenta de migration separada nesta etapa: no boot, a API executa
DDL idempotente (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`,
índices `IF NOT EXISTS`). Vantagens: deploy sem passo manual, ambiente novo
sobe sozinho, e rodar de novo é seguro. Limites conhecidos: mudanças
destrutivas (renomear/remover coluna, mudar tipo) exigem script manual
revisado — nunca automáticas no boot.

### 1.4 Estrutura real do repositório

```
Meu-Salao/
├── artifacts/
│   ├── meu-salao/            # frontend React + Vite + Tailwind (PWA)
│   │   ├── public/           # manifest, ícones, service worker
│   │   ├── src/
│   │   │   ├── components/   # componentes de UI
│   │   │   ├── lib/          # cliente da API, tema, utilidades
│   │   │   └── pages/        # telas por módulo
│   │   ├── vite.config.ts
│   │   └── package.json      # @workspace/meu-salao
│   └── api-server/           # backend Express + TypeScript
│       ├── build.mjs         # bundle esbuild → dist/index.mjs
│       ├── src/
│       │   ├── lib/          # auth, fila, integrações, utilidades
│       │   ├── middlewares/  # autenticação, permissões, erros
│       │   └── routes/       # rotas REST por módulo
│       └── package.json      # @workspace/api-server
├── lib/
│   └── db/                   # @workspace/db
│       └── src/schema/       # schema Drizzle (fonte única das tabelas)
├── docs/
│   └── ARQUITETURA.md        # este documento
├── scripts/                  # utilidades de desenvolvimento/manutenção
├── .env.example              # variáveis comentadas, sem valores reais
├── package.json              # scripts raiz: dev:api, dev:web, build, typecheck
├── pnpm-workspace.yaml       # workspaces + catálogo de versões
└── tsconfig.base.json
```

---

## 2. Modelo de dados

### 2.0 Convenções gerais

- **Dinheiro em centavos inteiros** (`integer`/`bigint`, sufixo `_cents`):
  nunca `float` para valor monetário. Exibição formata para R$.
- **Timestamps `timestamptz`** em UTC no banco; exibição e regras de negócio
  (lembretes, aniversário, agenda) no fuso **America/Sao_Paulo**.
- **IDs seriais** (`serial`/`bigserial`) como chave primária interna;
  **UUID público** (`public_uuid`, único) em documentos e qualquer recurso
  exposto por link, para não vazar sequência nem permitir enumeração.
- Datas puras (nascimento, folga de dia inteiro) em `date`.
- Exclusão lógica (`deleted_at`) onde o histórico importa (financeiro,
  documentos, anamnese); exclusão física só para dados descartáveis.
- Toda tabela de negócio carrega `created_at`/`updated_at`.

### 2.1 Usuários, papéis e sessões

- **`users`** — `id`, `name`, `email` (único, normalizado minúsculo),
  `password_hash` (scrypt, seção 4), `role` (`admin` | `cliente` |
  `profissional`), `phone`, `active`, `last_login_at`, timestamps.
  O papel `profissional` existe desde a fundação, distinto de `admin`, mesmo
  que seu uso completo chegue nas fases de operação.
- **`sessions`** — sessões revogáveis: `id`, `user_id`, `token_hash`
  (hash do identificador da sessão embutido no JWT), `expires_at`,
  `revoked_at`, `user_agent`, `ip`, `created_at`. Logout e troca de senha
  revogam; o JWT sozinho nunca basta (seção 4).
- **`password_resets`** — `id`, `user_id`, `token_hash` (nunca o token em
  claro), `expires_at` (curto, ex.: 1h), `used_at`, `created_at`.
  Uso único; novo pedido invalida os anteriores.
- Vínculos: `clients.user_id` e `professionals.user_id` (nullable) ligam o
  cadastro operacional à conta de acesso, quando ela existir.

### 2.2 Clientes

- **`clients`** — `id`, `user_id` (nullable, único), `name`, `phone`
  (WhatsApp), `email`, `birth_date`, `notes` (observações operacionais, não
  clínicas), `tags`, `active`, timestamps. Telefone/e-mail são os canais de
  notificação; consentimentos de marketing ficam na anamnese/consentimentos
  (2.8), não aqui.

### 2.3 Profissionais, horários e bloqueios

- **`professionals`** — `id`, `user_id` (nullable, único), `name`, `bio`,
  `photo_file_id`, `commission_percent`/`commission_fixed_cents` (regra de
  comissão padrão, Fase 6), `active`, timestamps.
- **`professional_services`** — N:N profissional × serviço habilitado:
  `professional_id`, `service_id`, duração/preço específicos opcionais
  (`duration_minutes`, `price_cents` nullable = usa o do serviço) e regra de
  comissão específica (`commission_percent`/`commission_fixed_cents`).
- **`professional_schedules`** — grade semanal: `professional_id`,
  `weekday` (0–6), `start_time`, `end_time`, intervalos (linhas separadas).
- **`schedule_blocks`** — bloqueios pontuais: `professional_id`,
  `starts_at`, `ends_at`, `kind` (`bloqueio` | `folga` | `ferias` |
  `compromisso`), `reason`. Folga/férias são bloqueios de período; a
  disponibilidade é grade menos bloqueios menos agendamentos ativos.

### 2.4 Serviços

- **`services`** — `id`, `name`, `description`, `category`,
  `duration_minutes`, `price_cents`, `commission_percent`/
  `commission_fixed_cents` (regra de comissão do serviço, Fase 6), `active`,
  `sort_order`, timestamps.
  Preço/duração vigentes são copiados para o agendamento no ato da reserva
  (snapshot), para reajuste futuro não reescrever histórico.

### 2.5 Produtos, estoque e movimentações

- **`products`** — `id`, `name`, `sku`, `category`, `cost_cents`,
  `price_cents` (venda), `stock_quantity`, `min_stock` (alerta), `active`.
- **`stock_movements`** — livro-razão do estoque: `product_id`, `kind`
  (`entrada` | `saida_venda` | `uso_interno` | `ajuste` | `perda`),
  `quantity` (com sinal), `unit_cost_cents`, `reference` (ex.: agendamento/
  venda), `created_by`, `created_at`. `stock_quantity` é atualizado na mesma
  transação da movimentação; divergência se corrige com `ajuste`, nunca
  editando o passado.

### 2.6 Agendamentos

- **`appointments`** — `id`, `client_id`, `professional_id`, `service_id`,
  `starts_at`, `ends_at` (calculado da duração), `status`, `price_cents`
  (snapshot), `notes`, `source` (`online` | `admin` | `profissional`),
  `cancelled_at`, `cancellation_reason`, timestamps.
- **Status:** `aguardando_confirmacao` → `confirmado` → `em_andamento` →
  `concluido`; saídas laterais: `cancelado` e `nao_compareceu`. Transições
  válidas são validadas no servidor; status final não volta atrás sem
  registro em auditoria.
- **Proteção transacional contra conflito:** criar/confirmar/remarcar roda em
  transação com lock (linha do profissional ou advisory lock por
  profissional+dia), revalida grade, bloqueios e sobreposição com
  agendamentos ativos (`aguardando_confirmacao`, `confirmado`,
  `em_andamento`) dentro da transação e só então grava. Índice parcial sobre
  `(professional_id, starts_at)` para status ativos reforça no banco.
  Duas reservas simultâneas no mesmo horário: uma vence, a outra recebe
  erro de conflito — nunca as duas.

### 2.7 Anamnese e consentimentos (dado sensível — LGPD)

- **`anamnesis_forms`** — ficha por cliente e versão de formulário:
  `id`, `client_id`, `form_version`, `answers` (JSONB estruturado: alergias,
  condições de saúde relevantes ao procedimento, medicamentos, gestação,
  histórico de procedimentos etc.), `filled_at`, `filled_by`
  (`cliente` | `admin`), timestamps. Nova ficha não apaga a anterior:
  histórico preservado, a vigente é a mais recente.
- **Dado sensível:** saúde é dado pessoal sensível (LGPD, art. 5º, II).
  Acesso restrito a admin e ao profissional responsável pelo atendimento,
  **registro de acesso** em auditoria a cada leitura, nunca exposto em
  listagens gerais nem em notificações.
- **`consents`** — consentimentos **separados e granulares**, um registro por
  finalidade: `client_id`, `kind` (`procedimento` | `foto_interna` |
  `divulgacao_imagem` | `marketing`), `granted`, `granted_at`,
  `revoked_at`, `text_version` (versão do texto aceito), `ip`,
  `user_agent`. Aceitar o procedimento **não** implica autorizar divulgação
  de foto nem marketing; revogação é registrada e respeitada daí em diante.

### 2.8 Documentos, assinaturas e prontuário digital

- **`documents`** — `id`, `public_uuid` (único), `client_id`, `kind`
  (`termo_procedimento` | `anamnese` | `autorizacao_imagem` | `contrato` |
  `recibo` | outro), `title`, `version`, `content_hash` (SHA-256 do conteúdo
  final/PDF), `pdf_file_id`, `status` (`rascunho` | `aguardando_assinatura`
  | `assinado` | `substituido` | `cancelado`), `supersedes_id` (versionamento:
  nova versão aponta para a anterior, que vira `substituido`), timestamps.
- **`signatures`** — `document_id`, `signer_name`, `signer_document`
  (CPF, quando coletado), `signature_image_file_id` (traço desenhado na
  tela), `signed_at`, `ip`, `user_agent`, `content_hash` (hash do documento
  no momento da assinatura). O hash garante **integridade** (detecta
  alteração posterior) e a trilha (IP, horário, versão do texto) sustenta a
  autoria no padrão de assinatura eletrônica simples/avançada conforme o
  caso — **sem alegar certificação ICP-Brasil**, que o sistema não possui.
- **`client_records`** (prontuário digital) — linha do tempo por cliente:
  `client_id`, `appointment_id` (nullable), `kind` (`atendimento` |
  `observacao` | `foto_antes` | `foto_depois` | `documento`), `notes`,
  `file_id`, `professional_id`, `created_at`. Fotos de antes/depois só são
  usadas fora do prontuário com consentimento de divulgação vigente (2.7).

### 2.9 Financeiro, contas a receber e comissões (Fase 6 — implementado)

Tabelas reais (schema em `lib/db/src/schema/index.ts`, migrations idempotentes
+ seed de categorias em `lib/db/src/index.ts`, semântica única em
`artifacts/api-server/src/lib/financial.ts`, rotas em
`artifacts/api-server/src/routes/financial.ts`):

- **`financial_transactions`** — lançamentos: `kind` (`receita`|`despesa`),
  `category` (nome texto, validado contra `financial_categories`),
  `description`, `amount_cents` (sempre positivo), `paid_amount_cents`
  (soma das baixas; restante = amount − paid), `payment_method`
  (`dinheiro`|`pix`|`credito`|`debito`|`outro`), `status`
  (`pendente`|`recebido`|`pago`|`estornado`), `due_date`, `paid_at`
  (última baixa), vínculos opcionais `appointment_id`/`product_id`/
  `client_id`/`professional_id`, `created_by`, `reversed_by_id`,
  `reversal_reason`, `is_reversal`.
- **`financial_payments`** — baixas: cada entrada/saída efetiva de caixa
  (`transaction_id`, `amount_cents`, `payment_method`, `paid_at`,
  `created_by`). Lançamento nascido recebido/pago ganha UMA baixa integral;
  pendente acumula baixas parciais (`POST /transactions/:id/settle`) até
  quitar. **Caixa é calculado somente das baixas** — valor pendente nunca
  entra em caixa, baixa parcial conta no dia do pagamento dela e nada é
  duplicado. Backfill idempotente no boot cria a baixa integral de
  lançamentos legados já quitados.
- **`financial_categories`** — categorias configuráveis (`kind`, `name`,
  `is_active`, `is_system`, único por kind+name). Seed de sistema — receita:
  Serviços, Produtos, Sinais, Outras receitas; despesa: Aluguel, Água,
  Energia, Internet, Materiais, Produtos, Salários, Comissões, Manutenção,
  Impostos, Outras despesas. Categoria de sistema não renomeia nem desativa
  (lançamentos automáticos usam o nome); renomear custom acompanha o
  histórico. Categorias legadas `serviço`/`produto` são migradas para
  `Serviços`/`Produtos`.
- **Sem exclusão silenciosa:** não existe DELETE de lançamento. Correção é
  estorno (`POST /transactions/:id/reverse` com motivo): cria lançamento
  compensatório (`is_reversal=true`, tipo oposto, mesma categoria/vínculos,
  `reversed_by_id` apontando para o original; o original vira `estornado` e
  aponta de volta). Se já houve baixa, a compensatória compensa só o valor
  baixado e nasce quitada (caixa corrigido no dia do estorno); se nada foi
  baixado, nasce `estornado` como marcador, sem efeito de caixa. Estornar
  estorno ou já estornado → 409. No caixa, a compensatória entra como valor
  **negativo no tipo original** (estornar receita reduz receitas recebidas
  da categoria; estornar despesa reduz despesas). Estorno de venda de
  produto não repõe estoque automaticamente (ajuste manual de estoque).
- **Sinal:** `POST /deposits` registra receita `Sinais` recebida ligada ao
  agendamento (só em agendamento ativo). Na conclusão, a receita `Serviços`
  lança só o **restante** (valor líquido − sinais recebidos não estornados);
  sinal ≥ valor líquido ⇒ nenhuma receita duplicada (excedente permanece
  como receita de sinal; devolução é manual via estorno). A base da comissão
  é sempre o valor líquido integral.
- **`commissions`** — `professional_id`, `appointment_id`,
  `financial_transaction_id` (despesa gerada no pagamento), `base_cents`,
  `percent` (anulável), `rule_kind` (`percentual`|`fixo`), `fixed_cents`,
  `amount_cents`, `status` (`pendente`|`pago`|`cancelado`), `paid_at`.
  Gerada na conclusão do atendimento. Pagamento
  (`POST /commissions/pay`) cria **uma despesa `Comissões` por profissional**
  e é idempotente: ids já pagos/cancelados/inexistentes voltam em
  `ignoredIds` sem duplicar despesa.
- **Precedência da comissão:** vínculo profissional×serviço > serviço >
  profissional > nenhuma. Em cada nível, `NULL` herda do próximo e valor
  definido (inclusive 0 = sem comissão) encerra a busca; dentro do nível,
  valor fixo (`commission_fixed_cents`) vence percentual se ambos definidos.
  Percentual com arredondamento **half-up** em aritmética inteira
  (base 10005 a 10% = 1000,5 → 1001). Fixo não é limitado pela base.
  Regra que gera 0 não lança comissão. Campos editáveis via cadastros de
  profissional/serviço/vínculo (`commissionPercent`/`commissionFixedCents`).
- **Semântica dos relatórios** (`GET /admin/financial/summary|charts`,
  período `hoje|ontem|7d|30d|mes|mes_anterior|ano|custom` em
  America/Sao_Paulo, intervalo [início, fim); `period.to` é o último dia
  incluído):
  - *Faturamento bruto* (competência): receitas Serviços/Produtos/Sinais
    geradas no período (`created_at`), exclui estornadas/compensatórias;
    valor lançado já líquido do desconto (desconto vai em `descontosCents`,
    dos atendimentos concluídos no período via `appointments.completed_at`).
    Receita pendente entra no faturamento, **não** no caixa.
  - *Receitas recebidas / despesas pagas / resultado operacional / saldo de
    caixa*: só baixas, no dia de cada pagamento; saldo é o histórico.
  - *Contas a receber/pagar e comissões pendentes*: **posição atual** (todo
    o saldo pendente, vencido ou a vencer), independente do período.
  - *Custo dos produtos vendidos*: movimentações `venda` do período × custo
    unitário snapshot (`stock_movements.unit_cost_cents`; fallback custo
    atual; sem custo cadastrado contribui 0 — custo não é inventado).
  - *Comissões geradas* criadas no período (exceto canceladas); *pagas* por
    `paid_at`. *Lucro bruto* = faturamento − custo dos produtos − comissões
    geradas.
  - *Charts*: categorias/formas de pagamento = caixa líquido do período;
    receita por serviço/profissional = atendimentos concluídos no período
    (preço − desconto, inclui parte coberta por sinal); evolução diária de
    receitas/despesas de caixa. Fatias `percent` com 1 casa somando 100,0
    (maior resto); sem dados, array vazio — nunca fatia fictícia.
- **Contrato de API** (todas `/api/admin/financial/*`, só admin — cliente
  403, sem login 401): `GET summary`, `GET charts`,
  `GET/POST transactions`, `POST transactions/:id/settle`,
  `POST transactions/:id/reverse`, `GET/POST categories`,
  `PATCH categories/:id`, `POST deposits`, `GET commissions`,
  `POST commissions/pay`, `GET export?format=csv|pdf&kind=fluxo|relatorio`
  (CSV com `;`, BOM e valores em reais pt-BR; PDF Black & Gold via
  `lib/pdf.ts`; `Content-Disposition: attachment`). Fluxo = baixas do
  período; relatório = resumo + lançamentos gerados no período.
- **Dashboard** (`GET /admin/dashboard`): chaves antigas preservadas (caixa
  agora pelas baixas) + `faturamentoHojeCents`, `faturamentoMesCents`,
  `despesasMesCents`, `lucroMesCents` (lucro bruto do mês, semântica do
  summary), `agendamentosHoje`, `cancelamentosMes`, `clientesNovasMes`,
  `clientesRecorrentesMes` (concluíram neste mês e já tinham concluído
  antes), `proximosAtendimentos` (5), `servicosMaisRealizados` (top 5 do
  mês), `profissionaisDestaque` (top 5 por receita do mês), `estoqueBaixo`,
  `aniversariantesHoje`, `aniversariantesProximos7Dias` (amanhã até +7),
  `contasPendentes {receberCents, pagarCents, vencidas (quantidade),
  vencidasReceberCents, vencidasPagarCents}`, `mensagensComFalha`.
- Verificação: `scripts/verify-fase6.mjs` (cenário conferido à mão no
  cabeçalho do script).

### 2.10 Promoções e sorteios

- **`promotions`** — `name`, `kind` (`percentual` | `valor_fixo` |
  `servico_bonus`), `value`, `starts_at`, `ends_at`, `service_id` (nullable
  = geral), `coupon_code` (nullable), `active`. Aplicação registrada no
  agendamento/lançamento (qual promoção, quanto descontou).
- **`giveaways`** (sorteios) — `title`, `description`, `rules_text`,
  `starts_at`, `ends_at`, `drawn_at`, `winner_client_id`, `prize`.
  **Legislação brasileira:** distribuição gratuita de prêmios a título de
  propaganda é regulada (Lei nº 5.768/1971 e regulamentação da Secretaria de
  Prêmios e Apostas/MF) e, em regra, exige autorização prévia conforme a
  modalidade; sorteios vinculados a compra podem configurar promoção
  comercial. O sistema apenas registra e organiza participantes/resultado —
  **não** substitui a autorização legal, que é responsabilidade do salão
  antes de divulgar qualquer sorteio. Participantes em
  **`giveaway_entries`** (`giveaway_id`, `client_id`, `created_at`, único por
  par, salvo regra expressa em contrário).

### 2.11 Notificações e fila de mensagens

- **`message_queue`** — fila única de saída: `id`, `channel` (`whatsapp` |
  `email` | `push`), `recipient` (telefone/e-mail/inscrição), `template`
  (nome do modelo), `payload` (JSONB com variáveis), `scheduled_for`,
  `status` (`pendente` | `enviando` | `enviado` | `falhou` |
  `aguardando_configuracao`), `attempts`, `last_error`, `sent_at`,
  `dedupe_key` (única), timestamps.
- **Gatilhos:** confirmação de agendamento, lembretes **24h antes, no dia e
  2h antes**, cancelamento/remarcação, aniversário da cliente, recuperação
  de senha (e-mail), avisos ao salão.
- **Anti-duplicidade:** `dedupe_key` determinística (ex.:
  `lembrete24h:appointment:<id>`) com índice único — reprocessar o gatilho
  não gera segunda mensagem. Remarcação cancela lembretes pendentes do
  horário antigo e agenda os novos.
- **Fuso:** agendamento de lembretes e aniversário calculado em
  **America/Sao_Paulo**; `scheduled_for` gravado em UTC (`timestamptz`).
- **Sem integração configurada, a mensagem fica `aguardando_configuracao`** —
  nunca é marcada como enviada nem simulada (seção 5).

### 2.12 Configurações, personalização e tema

- **`salon_settings`** — linha única: nome do salão, logo (`file_id`),
  endereço, telefone/WhatsApp público, horários de funcionamento, antecedência
  mínima/máxima para agendar, política de cancelamento, textos padrão.
- **`user_preferences`** — personalização por usuário: `user_id`, tema
  (claro/escuro), cor de destaque, densidade, notificações ligadas/desligadas.
  O **tema oficial Black & Gold Luxury** é o padrão para todos; preferência
  do usuário ajusta a própria experiência sem alterar a identidade do salão
  para os demais.

### 2.13 Auditoria e aprovações de desconto

- **`audit_log`** — `actor_user_id`, `action`, `entity`, `entity_id`,
  `before`/`after` (JSONB, sem segredos nem conteúdo clínico), `ip`,
  `created_at`. Registra, no mínimo: login/logout, concessão de papel,
  leitura de anamnese, assinatura, cancelamentos, estornos, exclusões
  lógicas e mudanças de configuração.
- **`discount_approvals`** — desconto acima do limite do profissional exige
  aprovação: `requested_by`, `appointment_id`/`financial_entry_id`,
  `percent`/`amount_cents`, `reason`, `status` (`pendente` | `aprovado` |
  `recusado`), `decided_by`, `decided_at`. Sem aprovação, o desconto não é
  aplicado.

### 2.14 Arquivos e fotos

- **`files`** — metadados de todo arquivo: `id`, `public_uuid`, `kind`
  (`foto_cliente` | `foto_profissional` | `assinatura` | `documento_pdf` |
  `logo` | outro), `storage_key` (caminho no disco/S3), `mime_type`,
  `size_bytes`, `sha256`, `uploaded_by`, `created_at`. O binário fica fora do
  banco (seção 5.4); acesso a foto de cliente e PDF assinado exige
  autenticação e permissão — nunca URL pública adivinhável.


---

## 3. Matriz de permissões

Papéis: **admin** (dona/gestão do salão), **profissional** (equipe,
preparado desde a fundação e distinto de admin) e **cliente** (acessa somente
os próprios dados).

| Recurso | Admin | Profissional | Cliente |
|---|---|---|---|
| Configurações do salão, tema oficial | ✅ | ❌ | ❌ |
| Conceder/revogar papel admin | ✅ (só admin concede admin) | ❌ | ❌ |
| Gerenciar usuários e profissionais | ✅ | ❌ | ❌ |
| Serviços, preços, promoções, sorteios | ✅ | 👁 leitura | 👁 leitura (ativos) |
| Grade de horários e bloqueios | ✅ todos | ✅ os próprios | ❌ |
| Clientes (cadastro) | ✅ todos | 👁 os que atende | ✅ só o próprio |
| Agendamentos | ✅ todos | ✅ os próprios atendimentos | ✅ só os próprios (criar/cancelar conforme política) |
| Anamnese | ✅ (com registro de acesso) | 👁 só de quem atende (com registro) | ✅ a própria (preencher/consultar) |
| Consentimentos | 👁 consultar | ❌ | ✅ conceder/revogar os próprios |
| Documentos e assinaturas | ✅ emitir/consultar | 👁 os dos próprios atendimentos | ✅ assinar/consultar os próprios |
| Prontuário digital | ✅ | ✅ registrar nos próprios atendimentos | 👁 o próprio |
| Produtos e estoque | ✅ | 👁 leitura / uso interno | ❌ |
| Financeiro e fluxo de caixa | ✅ | ❌ | ❌ |
| Comissões | ✅ todas | 👁 as próprias | ❌ |
| Aprovar desconto | ✅ | ❌ (solicita) | ❌ |
| Notificações/fila | ✅ | ❌ | 👁 as próprias |
| Auditoria | ✅ | ❌ | ❌ |
| Preferências pessoais | ✅ as próprias | ✅ as próprias | ✅ as próprias |

Regras transversais:

- **Cliente só acessa os próprios dados** — toda consulta é filtrada pelo
  `client_id` vinculado à sessão; ID de outra cliente na URL retorna 404,
  não 403 (não confirma existência).
- **Só admin concede admin** — nem profissional nem cliente promovem contas;
  a concessão é auditada. O primeiro admin nasce do seed
  (`SEED_ADMIN_*`), apenas se não existir nenhum.
- Profissional não é "admin menor": sem acesso a financeiro geral, auditoria
  ou configurações, mesmo que atenda sozinho no salão.
- Permissão é verificada **no servidor** em toda rota; esconder botão no
  front é só experiência, nunca segurança.

---

## 4. Autenticação e segurança

### 4.1 Senhas e sessões

- **Hash de senha com scrypt** (Node `crypto.scrypt`, salt aleatório por
  usuário, parâmetros registrados junto ao hash para evolução futura).
  Senha em claro nunca é gravada, logada ou devolvida.
- **JWT + sessão revogável no banco:** o login emite JWT assinado com
  `AUTH_JWT_SECRET` contendo o identificador da sessão; cada requisição
  valida assinatura **e** a linha correspondente em `sessions` (não revogada,
  não expirada). Logout, troca de senha e desativação revogam de verdade —
  o token roubado morre na revogação, não só no vencimento.
- **Recuperação de senha:** token aleatório enviado por e-mail, guardado só
  como hash, uso único, expiração curta; resposta sempre genérica (não revela
  se o e-mail existe). Sem e-mail configurado, o pedido fica registrado e o
  envio pendente (seção 5.2) — a tela avisa que o canal não está ativo em
  vez de fingir que enviou.

### 4.2 Superfície da API

- **Rate limit** (`express-rate-limit`): mais rígido em login/recuperação,
  geral nas demais rotas.
- **Validação com zod** em todo payload e parâmetro; entrada inválida é
  rejeitada antes de tocar o banco. Queries sempre parametrizadas via
  Drizzle — sem SQL montado por concatenação.
- **helmet** com CSP restritiva no frontend servido, `X-Frame-Options`,
  `Referrer-Policy`, `Permissions-Policy`; CORS limitado a `CORS_ORIGIN`.
- Erros devolvem mensagem segura e código; stack trace e detalhe interno só
  em log do servidor.

### 4.3 LGPD

- **Anamnese é dado sensível** (saúde): base legal de consentimento
  específico e destacado (2.7), acesso mínimo necessário (admin +
  profissional do atendimento), **registro de cada acesso** em auditoria,
  nunca em notificação, listagem ou log de aplicação.
- **Consentimentos separados** por finalidade (procedimento, foto interna,
  divulgação, marketing), revogáveis a qualquer tempo, com versão do texto.
- **Direitos do titular:** acesso, correção, portabilidade (exportação dos
  próprios dados/documentos) e eliminação, ressalvadas obrigações legais de
  retenção (ex.: documentos fiscais/financeiros).
- **Retenção:** anamnese e prontuário retidos pelo período definido pelo
  salão/responsável (recomendado alinhar com orientação jurídica/contábil);
  depois, eliminação ou anonimização. Backups seguem o mesmo ciclo (seção 7).
- Segredos só em variáveis de ambiente; `.env` fora do git; dados pessoais
  fora de logs e de mensagens de erro.

---

## 5. Integrações externas

Princípio comum: **a estrutura é entregue pronta, mas nenhum envio é
simulado.** Enquanto uma integração não estiver configurada, a fila registra
a pendência (`aguardando_configuracao`) e a interface mostra esse estado.
Configurar as variáveis e reiniciar a API ativa o canal sem mudar código.

### 5.1 WhatsApp Business Platform (Meta)

O que exige para ativar:

1. Conta **Meta Business verificada** da empresa.
2. **Número de telefone dedicado** ao salão (não pode estar em uso no
   WhatsApp comum/Business app; migração exige excluir a conta anterior).
3. **App no Meta for Developers** com o produto WhatsApp, vinculado à conta
   comercial (WABA).
4. **Token permanente** de usuário de sistema com permissão
   `whatsapp_business_messaging`.
5. **Templates de mensagem aprovados** pela Meta para mensagens iniciadas
   pelo salão fora da janela de 24h (lembretes, aniversário, confirmação) —
   cada template passa por revisão e tem categoria/custo próprios.
6. **Webhook** público (HTTPS) para status de entrega/leitura e respostas,
   validado com o verify token.

Variáveis: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`,
`WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`.

Enquanto não configurado: mensagens de WhatsApp ficam na fila como
`aguardando_configuracao`, visíveis no painel; nenhum "enviado" fictício.
Ao ativar, a fila processa as pendentes ainda válidas (lembrete de horário
já passado é descartado, não enviado atrasado).

### 5.2 E-mail transacional

O que exige para ativar (uma das opções):

- **SMTP:** host, porta, usuário e senha do provedor; ou
- **Provedor transacional** (ex.: Resend, Brevo, SendGrid): API key.
- Em ambos: **domínio próprio com SPF e DKIM** configurados no DNS (e DMARC
  recomendado) para o e-mail não cair em spam; remetente desse domínio.

Variáveis: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`,
`SMTP_SECURE` **ou** `EMAIL_API_KEY`; sempre `EMAIL_FROM`.

Enquanto não configurado: e-mails (inclusive recuperação de senha) ficam
pendentes na fila e a interface informa o canal inativo. Não há envio por
conta pessoal improvisada nem simulação.

### 5.3 Push (Web Push / PWA)

O que exige para ativar: **par de chaves VAPID** gerado uma única vez
(ex.: `npx web-push generate-vapid-keys`) e um contato (`mailto:` ou URL).
Não exige conta em serviço pago; exige HTTPS e a permissão do usuário no
aparelho. Trocar as chaves invalida as inscrições existentes.

Variáveis: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.

Enquanto não configurado: o PWA não oferece ativação de push e mensagens
push ficam pendentes na fila; os demais canais seguem normais.

### 5.4 Armazenamento de imagens e arquivos

Fotos (antes/depois, perfil, logo), traços de assinatura e PDFs gerados
precisam de armazenamento durável — o disco efêmero do serviço web **não**
serve. Opções:

- **Disco persistente** do provedor de hospedagem montado na API; ou
- **S3-compatível** (ex.: Cloudflare R2, AWS S3, Backblaze B2): bucket,
  endpoint, chaves de acesso — bucket privado, acesso só via API autenticada.

Enquanto não configurado: uploads são recusados com mensagem clara (ou
restritos ao ambiente local de desenvolvimento); nada é gravado em local que
sumirá no próximo deploy fingindo persistência.

### 5.5 PDF

Geração **server-side** (a partir dos dados e do template do documento, no
momento da emissão/assinatura), gravada como arquivo (5.4) com `sha256` em
`documents.content_hash`. Não exige serviço externo nem chave; exige apenas o
armazenamento de arquivos ativo para persistir o PDF final.

---

## 6. Fases do projeto

| Fase | Escopo | Estado |
|---|---|---|
| 1 — Arquitetura | Este documento: modelo de dados, permissões, segurança, integrações, fases, deploy. | ✅ concluída |
| 2 — Fundação | Monorepo, schema/banco, migrations no boot, autenticação (scrypt, JWT + sessão revogável), papéis, seed do admin, base da API e do PWA, tema Black & Gold. | ✅ concluída |
| 3 — Interfaces | Telas dos módulos sobre a fundação: login, painel, agenda, clientes, profissionais, serviços, configurações, personalização. | ✅ concluída |
| 4 — Operação | Agendamento completo com proteção transacional, disponibilidade (grade/bloqueios), clientes e profissionais em uso real, estoque. | ✅ concluída (52/52) |
| 5 — Anamnese e documentos | Ficha de anamnese guiada com rascunho, 4 consentimentos separados, termos versionados, assinaturas desenhadas, finalizar atendimento, PDF Black & Gold com hash, entregas honestas, prontuário digital. | ✅ concluída (39/39) |
| 6 — Financeiro | Receitas/despesas, fluxo de caixa, contas a receber/pagar, baixas parciais, estorno, sinais, categorias, comissões (percentual/fixo com precedência), exportação CSV/PDF, dashboard financeiro com gráficos pizza. | ✅ concluída (70/70) |
| 7 — Automações | Fila de mensagens em operação: lembretes 24h/dia/2h, aniversário, WhatsApp/e-mail/push conforme configuração, promoções e sorteios. | ✅ concluída (40/40) |
| 8 — Validação | Bateria dos 38 testes, segurança/LGPD, backup/restauração provados, responsividade/a11y, relatórios por profissional, aviso de promoção, foto de perfil, importação de contatos, satisfação, galeria, autorizações no agendamento, pacotes, taxa de falta e tour visual completo. | ✅ concluída (97/97 + regressões 30/52/39/70/40; ver docs/RELATORIO-DE-TESTES.md) |
| 9 — Publicação | Deploy Render + Neon, domínio, backups, monitoramento, ativação das integrações escolhidas. | ⏳ |

---

## 7. Deploy futuro, backup e variáveis

### 7.1 Deploy (Render + Neon)

- **Neon:** projeto PostgreSQL de produção; string de conexão com SSL vai em
  `DATABASE_URL` (ou `NEON_DATABASE_URL`) no painel do Render — nunca no repo.
- **API no Render:** Web Service Node; build do monorepo e start
  `node --enable-source-maps artifacts/api-server/dist/index.mjs`; migrations
  idempotentes rodam no boot. Atenção: plano gratuito hiberna e tem disco
  efêmero — para operação real, plano pago e armazenamento de arquivos
  conforme 5.4.
- **Frontend no Render:** Static Site com o build do Vite
  (`artifacts/meu-salao/dist`), `VITE_API_BASE_URL` apontando para a API e
  regra de rewrite para o `index.html` (SPA/PWA). `CORS_ORIGIN` da API com a
  origem exata do frontend.
- HTTPS é automático no Render; domínio próprio é opcional e recomendado
  (necessário para e-mail com SPF/DKIM e para o webhook do WhatsApp).

### 7.2 Backup e restauração

- **Banco:** backups automáticos/point-in-time do Neon conforme o plano;
  adicionalmente, exportação periódica (`pg_dump`) guardada fora do provedor
  antes de mudanças estruturais.
- **Arquivos:** backup do bucket/disco persistente no mesmo ciclo; banco sem
  arquivos (ou vice-versa) restaura um sistema incompleto — os dois andam
  juntos, e o `sha256` de `files` permite conferir integridade.
- **Restauração** é testada, não presumida: restaurar em banco descartável e
  subir a API apontando para ele faz parte da fase 8/9.
- Retenção de backup respeita a política LGPD da seção 4.3.

### 7.3 Variáveis de ambiente

Todas estão comentadas em [`.env.example`](../.env.example), sem valores
reais. Resumo: `DATABASE_URL`/`NEON_DATABASE_URL`, `AUTH_JWT_SECRET`, `PORT`,
`CORS_ORIGIN`, `SEED_ADMIN_NAME`/`EMAIL`/`PASSWORD`, `SMTP_*`/`EMAIL_*`,
`WHATSAPP_*`, `VAPID_*` e `VITE_API_BASE_URL`. Obrigatórias para subir:
banco e `AUTH_JWT_SECRET` (e o seed, só no primeiro boot). As de integração
são opcionais por desenho — sem elas, o canal correspondente fica pendente
na fila, nunca simulado.


---

## 8. Fase 7 — Automações e fila de mensagens (backend implementado)

Implementação: `artifacts/api-server/src/lib/automations.ts` (configuração,
preferências, templates, lembretes, worker, aniversários),
`lib/channels.ts` (adaptadores WhatsApp/SMTP/push), `lib/notify.ts`
(notificações internas), `routes/automations.ts` (rotas) e schema/migrations
em `lib/db`. Promoções/sorteios (campanhas) consomem o contrato de schema
abaixo em frente paralela.

### 8.1 Schema (contrato)

- `salon_settings.automation_settings` (jsonb, `{}` = padrões) e
  `user_preferences.notification_preferences` (jsonb, `{}` = tudo ligado);
  normalização/validação no código.
- `message_templates`: `subject`, `provider_template_name`,
  `provider_template_language` (padrão `pt_BR`).
- `message_queue`: `subject`, `category`
  (`transacional`|`promocional`|`interna`, padrão `transacional`),
  `next_attempt_at`, `max_attempts` (padrão 5), `locked_at`, `locked_by`.
  Status: `programada`, `pendente`, `enviada`, `falha`, `cancelada`,
  `aguardando_configuracao`.
- `message_attempts`: uma linha por tentativa **real** de envio (aguardar
  configuração não conta), com erro/resposta do provedor sem segredos;
  `provider_message_id` só com confirmação do provedor.
- `push_subscriptions`: endpoint único por aparelho, chaves `p256dh`/`auth`,
  `is_active`, último sucesso/falha e contador de falhas.
- Contrato p/ campanhas: `appointments.promotion_id` (FK `SET NULL`),
  `discount_source`, `discount_label`, `discount_details` (jsonb);
  `promotion_redemptions.status` (padrão `reservada`) + índice único parcial
  em `appointment_id` (um resgate por agendamento);
  `discount_approvals.requested_by` (FK `SET NULL`) e `decision_reason`;
  `raffles.draw_seed`, `participants_snapshot`, `participants_hash`,
  `drawn_at` (auditoria reproduzível do sorteio).

### 8.2 Configuração e preferências

`automation_settings` normalizado:

```json
{
  "reminders": { "enabled": true, "before24h": true, "sameDay": true,
                 "sameDayTime": "08:00", "before2h": true },
  "birthday": { "enabled": true, "time": "09:00" },
  "birthdayDiscount": { "enabled": false, "kind": "percentual", "value": 0,
                        "serviceIds": [], "windowDaysBefore": 0,
                        "windowDaysAfter": 7, "maxUsesPerClient": 1 }
}
```

Horários `HH:MM` locais (America/Sao_Paulo) validados; `kind: "valor_fixo"`
= `value` em centavos (`"valor"` é aceito e normalizado p/ `"valor_fixo"`);
percentual 0–100; janelas 0–60 dias; `maxUsesPerClient` 1–20.

`notification_preferences` normalizado (padrão: tudo ligado):

```json
{
  "transactional": { "enabled": true, "whatsapp": true, "email": true,
                     "push": true, "internal": true },
  "promotional":   { "enabled": true, "whatsapp": true, "email": true,
                     "push": true }
}
```

Salvar preferência cancela mensagens futuras das categorias/canais
desligados e reagenda lembretes (troca de canal/restauração). Cliente sem
conta: transacional ligado por padrão.

### 8.3 Worker e canais reais

- `startAutomationWorker()` no boot; `AUTOMATION_WORKER_ENABLED=false`
  desliga, `AUTOMATION_WORKER_INTERVAL_MS` (padrão 60000) é o intervalo
  (primeiro tick após um intervalo; execução imediata pelo endpoint admin
  de run). Claim atômico com `FOR UPDATE SKIP LOCKED`, `locked_by` único e
  lock vencido recuperável (`AUTOMATION_LOCK_TIMEOUT_MS`, padrão 5 min).
  Processa `programada`/`pendente` vencidas e `aguardando_configuracao`
  quando o canal passa a estar configurado, respeitando `scheduled_at` e
  `next_attempt_at`. Retry exponencial (`AUTOMATION_RETRY_BASE_MS` dobrando
  até `AUTOMATION_RETRY_MAX_MS`) até `max_attempts` → `falha`; falha
  definitiva (destinatário inválido, 4xx do provedor, push 404/410) não
  repete. Lote: `AUTOMATION_WORKER_BATCH_SIZE` (padrão 50).
- **Sem credencial**: status `aguardando_configuracao`, `lastError` claro
  com o que falta, tentativas **não** incrementam, `next_attempt_at` curto
  (`AUTOMATION_CONFIG_RETRY_MS`) — nunca `enviada`.
- **WhatsApp Cloud API oficial** via `fetch`: `WHATSAPP_TOKEN` +
  `WHATSAPP_PHONE_NUMBER_ID`; `WHATSAPP_API_BASE_URL` opcional (padrão
  `https://graph.facebook.com/v21.0`; em teste local pode apontar p/ um
  servidor falso). Com `provider_template_name` no template, envia template
  da Meta com parâmetros na ordem de `variables`; senão, texto renderizado.
  Telefone BR normalizado p/ E.164 sem `+`; erro real do provedor preservado
  sem vazar o token.
- **E-mail SMTP real** (nodemailer): `SMTP_HOST/PORT/SECURE`,
  `SMTP_USER`+`SMTP_PASSWORD` (ambos ou nenhum) e `EMAIL_FROM`
  (legado `SMTP_PASS`/`SMTP_FROM` aceito). **`EMAIL_API_KEY` sozinha não é
  configuração suficiente** — sem provedor definido não há para onde
  enviar; ela aparece como aviso em `channels.email.missing`.
- **Web Push real** (VAPID, `web-push`): `VAPID_PUBLIC_KEY/PRIVATE_KEY/
  SUBJECT`; 404/410 desativa a inscrição. Push não tem id de mensagem:
  `providerMessageId` fica `null` e a confirmação é o status HTTP na
  tentativa.
- Relógio injetável p/ testes: `processMessageQueueOnce(now)`,
  `runBirthdaySweep(now)`, `scheduleAppointmentReminders(..., now)` e
  `POST /api/admin/automations/run { now? }` (somente admin, auditado).

### 8.4 Lembretes, aniversário e notificações internas

- Lembretes **24h**, **no dia** no horário configurado e **2h** antes, só
  p/ agendamento `aguardando_confirmacao`/`confirmado`, canal
  WhatsApp > e-mail > push conforme contato e preferência transacional.
  Templates editáveis do banco renderizados com `{primeiro_nome}`,
  `{saudacao}` (pelo horário de envio programado), `{data}`, `{horario}`,
  `{servico}`, `{profissional}`, `{salao}`; template inativo/ausente usa o
  texto padrão do código (o mesmo do seed; seed nunca sobrescreve edição).
  Dedupe: `lembrete_24h:appointment:<id>`, `lembrete_dia:...`,
  `lembrete_2h:...`. Cancelamento/conclusão/não-comparecimento cancelam os
  não enviados (inclusive `aguardando_configuracao`); remarcação reagenda e
  cancela lembrete que ficou no passado. Lembrete já **enviado** não é
  reenviado após remarcação (dedupe estável) — a notificação interna de
  remarcação cobre o aviso. Lembrete vencido de horário já passado é
  cancelado pelo worker, nunca enviado atrasado.
- **Aniversário** (promocional): sweep uma vez por dia local no worker
  (dedupe `aniversario:client:<id>:<ano>`; 29/02 comemora em 28/02 em ano
  não bissexto), só clientes ativas com `birth_date`, canal WhatsApp >
  e-mail > push. Exige **consentimento de marketing vigente** (último
  registro `granted` e não revogado) **e** preferência promocional ligada;
  sem consentimento não enfileira (contado em `skippedNoConsent` do resumo).
  Admins recebem notificação interna dos aniversariantes do dia, com dedupe
  por data. Sem catch-up de dia perdido (worker desligado o dia todo = sem
  mensagem naquele ano).
- Notificações internas respeitam a preferência `internal`, exceto eventos
  críticos de admin. Ao criar notificação interna, com VAPID configurado,
  inscrição ativa e preferência push, o push é enfileirado na mesma
  transação (dedupe por notificação+inscrição); sem VAPID, nada é fingido.

### 8.5 Rotas

Admin (cliente/profissional → 403, sem login → 401):

- `GET /api/admin/automations` → `{ settings, channels: { whatsapp|email|push:
  { configured, missing[] } }, counts, worker: { enabled, intervalMs } }`
- `PUT /api/admin/automations/settings` corpo **`{ settings }`** →
  `{ settings, rescheduledAppointments }` (reagenda lembretes futuros)
- `GET /api/admin/messages?status=&channel=&category=&q=&limit=&offset=` →
  `{ messages[], total, counts }`
- `POST /api/admin/messages/:id/retry` (só `falha`/`cancelada`/
  `aguardando_configuracao`; zera o contador, mantém o histórico de
  tentativas) e `POST /api/admin/messages/:id/cancel`
- `GET /api/admin/message-templates`,
  `PUT /api/admin/message-templates/:key`
  (`name, body, subject, providerTemplateName, providerTemplateLanguage,
  isActive`), `POST /api/admin/message-templates/preview`
  (`{ body, subject?, variables }` → `{ body, subject }`)
- `POST /api/admin/automations/run { now? }` → `{ now, birthday, queue }`
- `GET /api/admin/birthdays?days=30` → `{ today[], upcoming[] }` com
  consentimento, preferência e status da mensagem do ano

Usuária logada:

- `GET|PUT /api/me/notification-preferences` →
  `{ preferences, push: { configured, publicKey, subscribed } }`
  (PUT aceita parcial e mescla com o atual)
- `POST /api/me/push-subscriptions { endpoint, keys: { p256dh, auth },
  userAgent? }`, `DELETE /api/me/push-subscriptions { endpoint }`
- `GET /api/me/notifications` (existente) +
  `POST /api/me/notifications/read-all`

Auditoria em settings, templates, retry, cancel, run, preferências e
subscribe/unsubscribe de push.

## 9. Fase 8 complementar — importação, consentimento, satisfação, galeria, pacotes e taxa

### 9.1 Importação de contatos

- `POST /api/admin/clients/import/preview` `{source:'contacts'|'vcard',
  contacts?|vcfText?}` e `POST /api/admin/clients/import` `{items:[...]}`.
  Admin ou profissional com vínculo ativo; cliente 403, sem login 401.
- Parser vCard próprio (2.1/3.0/4.0, unfolding, QUOTED-PRINTABLE/charset
  comum, FN/N, múltiplos TEL/EMAIL, grupos, `tel:`/`mailto:`); `PHOTO`
  ignorada e contada (`summary.ignoredPhotos`) — foto de contato nunca é
  importada. Limites: 1.000 itens/lote, `vcfText` 1,5M chars, 10
  telefones/e-mails por contato; erro por item não derruba o lote.
- Preview não grava nada: status `new|duplicate|conflict|invalid`,
  dedupe contra clientes (telefone/WhatsApp/e-mail normalizados BR) e
  dentro do lote; conflito nunca sobrescreve em silêncio.
- Import processa **só os itens enviados** (um a um ou todos os
  selecionados de uma vez; não enviado nunca entra), revalida e
  re-deduplica no servidor, transação por item com lock de importação.
  `create` só sem duplicar; `update_missing` só preenche campos vazios
  (nome nunca sobrescrito); `skip` não faz nada. Relatório
  `{created,updated,skipped,conflicts,errors,results[]}`. Auditoria só
  com origem/contadores/papel, sem despejar a agenda.

### 9.2 Consentimento persistente (pedir uma vez, no agendamento)

- Kinds separados: `foto_interna`, `divulgacao_foto`,
  `divulgacao_comentario` (novo, com identidade `name_photo|anonymous`),
  `marketing`; `procedimento` segue no fluxo de anamnese/termo.
  Divulgação nunca é condição para agendar/atender.
- `GET /api/me/consents` → estado por kind
  (`granted|declined|revoked|never_answered`, data, versão do termo,
  origem, identidade) + `needsConsentPrompt` (true só enquanto algum
  opcional nunca foi respondido; recusar/revogar também responde).
- Reserva da cliente aceita `consents` no corpo e registra
  transacionalmente (`source='agendamento'`); resposta traz
  `consentState`/`needsConsentPrompt`. Admin/profissional manual nunca
  fabrica consentimento. Anamnese faz prefill do estado vigente e não
  contradiz: campo de comentário ausente preserva a escolha.
- `PUT /api/me/consents`, `PUT|POST /api/me/consents/:kind[/grant|/revoke]`
  só afetam a própria ficha. Revogar/recusar após autorizado: marketing
  cancela promocional enfileirado; `divulgacao_foto` oculta fotos
  aprovadas vinculadas; `divulgacao_comentario` despublica avaliações.
  **Reautorizar não republica automaticamente** foto/comentário antigo:
  admin remodera/republica. Histórico nunca é apagado.
- Termo versionado de `divulgacao_comentario` semeado com aviso de
  revisão jurídica, sem sobrescrever edição do admin.
  `serializeConsent.granted` = vigente (concedido e não revogado).

### 9.3 Satisfação pós-atendimento

- Tabelas `appointment_reviews` (única por atendimento, cliente/
  profissional/serviço derivados, rating 1–5, comentário,
  `publishConsent`/`publishIdentity` legados, `published`) e
  `appointment_review_invites` (trava de idempotência do convite).
- Concluir (e re-concluir) cria convite uma vez: notificação interna
  `review.requested` + WhatsApp/e-mail promocionais só com marketing
  vigente e preferência do canal, template editável
  `avaliacao_atendimento`, dedupe por atendimento+canal, nunca enviado
  sem provedor/credencial.
- Settings `reviews {enabled:true, editWindowDays:7}` (1–90). Janela de
  edição conta da criação da avaliação; primeira avaliação pode vir
  depois. `GET /api/me/reviews/pending`, `GET /api/me/reviews`,
  `PUT /api/me/reviews/:appointmentId` (só próprio concluído; fora da
  janela 422; rating inválido 400; alheio/não concluído 404).
- Admin `GET /api/admin/reviews` (filtros stars/service/professional/
  period/from/to, summary média/distribuição/byService/byProfessional,
  `lowRating<=2`), `PATCH .../:id/publication`,
  `GET .../:id/export` (dados/texto p/ rede social; imagem é do
  frontend) e vitrine autenticada `GET /api/reviews/showcase`.
- Publicabilidade: consentimento persistente de comentário manda
  (autorizado publica com a identidade atual; recusado/revogado nunca,
  e revogação vence `publishConsent` legado). Sem resposta persistente,
  vale o legado da avaliação. Sem autorização, exportação/vitrine/
  galeria não expõem o comentário.

### 9.4 Galeria de trabalhos

- Tabelas `gallery_photos` (serviço/profissional, atendimento/cliente
  opcionais, data URL jpeg/png/webp ≤300KB com magic bytes, legenda/
  formato/cor/técnica, `pending|approved|hidden|removed`) e
  `gallery_likes` (única foto+cliente).
- `POST /api/gallery` admin/profissional vinculada (profissional só
  como si mesma e não aprova a própria; admin pode nascer aprovada com
  `publishApproved=true`). Cliente vinculada exige `divulgacao_foto`
  vigente (422 sem); sem cliente exige `noIdentifiableClient=true`.
- Moderação admin `GET /api/admin/gallery?status=`,
  `PATCH /api/admin/gallery/:id/moderation` (aprovar recheca
  consentimento). Feed autenticado `GET /api/gallery` retorna array
  (vazio `[]`), só aprovadas com consentimento vigente, com
  `professionalName`, `professionalPhotoUrl`, `professionalRating`
  `{average,count}` real (null/0 sem avaliações) e `review` somente
  quando foto vinculada a atendimento avaliado, publicado e autorizado
  (anônimo = `Cliente`/foto null); senão `review=null` sem vazar
  comentário. Curtidas idempotentes só em foto aprovada visível.

### 9.5 Pacotes de serviços (pagamento presencial, débito na conclusão)

- Tabelas `package_templates`, `package_items` (serviço +
  sessões/período), `client_packages` (snapshot dos termos da compra),
  `package_usages` (única ativa por agendamento).
- Admin CRUD `GET|POST|PATCH|DELETE(soft) /api/admin/packages`
  `{name,description,photoUrl,priceCents,validityKind:'mes_civil'|
  'dias_corridos',validityDays?,items:[{serviceId,sessionsPerPeriod}],
  isActive,noShowConsumesSession}` (padrão `noShowConsumesSession=false`:
  falta com taxa não debita pacote salvo configuração explícita).
  Cliente lista ativos em `GET /api/packages`; cliente em CRUD/admin 403.
- Contratação `POST /api/me/packages {packageId}` ou admin
  `POST /api/admin/client-packages {clientId,packageId}`: receita única
  categoria `Pacotes` pendente/recebível, `paymentMethod:'presencial'`,
  status `aguardando_pagamento` até a **baixa presencial integral** no
  financeiro ativar, ou ativação manual
  `POST /api/admin/client-packages/:id/activate` (sem duplicar receita;
  lançamento segue p/ baixa). Sem gateway/promessa online. Preço zero
  ativa na hora sem lançamento. Estorno da receita cancela o pacote.
- Validade/saldo: `mes_civil` = saldo por mês civil America/Sao_Paulo
  (virada renova sem apagar histórico; `validityDays` opcional limita a
  vigência desde a ativação); `dias_corridos` = total de sessões em
  `validityDays` desde a ativação. `GET /api/me/packages` mostra status,
  validade, itens `used/reserved/remaining/available` do período atual
  e histórico. Admin `GET /api/admin/client-packages` com resumo
  vendidos/uso/receita.
- **Agendar não debita**: vincula pacote vigente com disponibilidade
  (usage `reservada`, reserva lógica que conta na disponibilidade de
  novos agendamentos — a última sessão não é prometida duas vezes) e a
  resposta traz `packageLinked {clientPackageId,packageName,
  remainingBefore,availableAfterReservation,officialRemaining}` ou
  `packageNotice` (`sem_saldo|vencido|aguardando_pagamento`) caindo no
  avulso sem bloquear. Vale p/ cliente e manual, sempre pacote da
  própria cliente. **Concluir debita exatamente 1 sessão**
  (idempotente); se vencido/sem saldo/cancelado na conclusão, não debita
  negativo nem trava: conclui avulso/recebível pelo preço original,
  sinalizado em `packageDebit` na resposta do status. Sem vínculo no
  agendamento, conclusão é avulso mesmo se contratar depois.
- Cancelamento em qualquer momento não debita e libera a reserva;
  no-show debita na marcação só se `noShowConsumesSession=true`;
  remarcação mantém o vínculo sem debitar/duplicar.
- Dinheiro sem dupla contagem: receita entra uma vez na venda do pacote
  (faturamento por competência na contratação, caixa na baixa);
  atendimento coberto não lança receita avulsa e nasce preço 0;
  comissão usa o valor alocado por sessão (preço/total de sessões do
  período), sem somar de novo no faturamento.

### 9.6 Taxa de falta/cancelamento tardio

- Política em `salon_settings`, configurável em
  `PUT /api/admin/settings {noShowFee:{enabled,kind:'fixed'|'percent',
  fixedCents,percent,minNoticeHours,appliesTo:['no_show','late_cancel',
  'late_reschedule']}}` e exposta em `GET /api/salon/settings`.
  **Padrão seguro: desligada/zero** até o admin definir (a política
  prévia era só antecedência p/ cancelar/remarcar online, sem taxa).
  `minNoticeHours` ausente usa `cancelMinHours`.
- Snapshot no agendamento no ato da reserva (cliente ou admin):
  `cancellationPolicySnapshot` + `cancellationPolicyNotice`
  `{feeCents,feeLabel,minNoticeHours,appliesTo,text}` na criação,
  availability e agendamentos serializados — a UI mostra antes de
  confirmar. Mudança posterior da política não altera agendamento já
  feito; agendamento antigo sem snapshot nunca é cobrado retroativamente.
- Disparo idempotente (`appointment_fees` única appointment+motivo):
  cancelar/remarcar dentro da janela tardia ou marcar no-show lança uma
  conta a receber categoria `Taxas` (vencimento em 7 dias, pagamento
  presencial com baixa normal), notificação interna p/ cliente e
  admins, nenhuma mensagem externa simulada. Cedo (>= antecedência)
  sem taxa; desligada/zero não lança. Cancelamento/remarcação online
  tardios são permitidos quando a taxa cobre o evento (senão vale o
  bloqueio de antecedência existente).
- Isenção só admin, motivo obrigatório:
  `POST /api/admin/appointments/:id/fee/waive {reason,feeId?}` ou
  `POST /api/admin/financial/transactions/:id/waive-fee {reason}`;
  estorno rastreável do recebível (nunca exclusão silenciosa; se já
  houve baixa, compensa o valor baixado e a devolução presencial é
  manual), auditoria completa. Cliente isentando a própria: 403.
  Listagens: `GET /api/admin/appointments/:id/fees`, `GET /api/me/fees`.

### 9.7 Backup/LGPD das tabelas novas

- `appointment_reviews`, `appointment_review_invites`,
  `gallery_photos`, `gallery_likes`, `package_templates`,
  `package_items`, `client_packages`, `package_usages` e
  `appointment_fees` entram no backup/restore (backup antigo sem elas
  restaura com elas vazias; presentes, checksum exigido).
- Exportação LGPD inclui `avaliacoes`, `galeriaCurtidas`, `pacotes`
  (com usos) e `taxas` da titular.
