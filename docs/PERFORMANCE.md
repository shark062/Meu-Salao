# Performance — Meu Salão (Erides Souza Estúdio)

Frente C das correções de 2026-12-10. Medições locais (build de produção,
`vite build`), sem deploy. Números de rede em produção variam; o que está
abaixo é o que foi **medido**, não estimado.

## O que NÃO é código: hibernação do Render (plano gratuito)

O serviço web gratuito do Render **hiberna após ~15 min sem acesso** e o
primeiro acesso seguinte leva **~50 s** para acordar (a API também, em outro
serviço). Nenhuma otimização de código resolve isso. Opções reais:

- **Plano pago** (Starter) na API e/ou no frontend: sem hibernação.
- **Keep-alive** (ping periódico em `/healthz`): mantém acordado, mas consome
  as horas gratuitas do mês e pode estourar a cota — decisão do dono.

Tudo abaixo ataca o que era lentidão **do app** depois de acordado:
bundle, chamadas repetidas, payloads grandes e queries que cresciam sem teto.

## Bundle inicial (antes → depois)

Metodologia: `pnpm --filter @workspace/meu-salao run build` antes e depois;
gzip nível 9 sobre os arquivos de `dist/assets` referenciados pelo
`index.html` (o que o navegador baixa para a primeira pintura).

| | Antes | Depois |
|---|---|---|
| JS inicial (raw) | 695.878 B (1 chunk único, aviso >500 kB) | 299.759 B (`index` 114.587 + `vendor` 185.172) |
| JS inicial (gzip) | 190.903 B | 92.360 B (**−52 %**) |
| CSS inicial (gzip) | 7.665 B | 7.719 B (igual) |
| Logo na tela de login/cabeçalho | `logo.png` 122.498 B (613×613, exibida a 44–144 px) | `logo-small.webp` 18.686 B (288×288, **−85 %**) |
| Primeira tela logada (cliente) | tudo já vinha no chunk único | + chunk `Home` 18.371 B (gzip 5.241) |
| Tela de login | idem | + chunk `Auth` 8.252 B (gzip 2.931) |

Como: **code-splitting por rota** (`React.lazy` em todas as páginas no
`App.tsx`) — cliente não baixa código do admin e vice-versa; gráficos
(`PieChart`, 7,2 kB), assinatura, relatórios etc. só baixam na tela que usa.
`vendor` (react/react-dom) em chunk próprio estável: entre deploys, o
navegador reaproveita do cache. Maior chunk de página: `Agenda` 32,9 kB
(gzip 10,6 kB) — nenhum chunk acima do aviso de 500 kB.

Extras de primeira pintura: shell inline no `index.html` (logo + nome, sem
tela branca), `preconnect` para a origem da API (DNS+TLS em paralelo com o
download do JS).

## Chamadas de API por tela (antes → depois)

Contagem estática dos `useEffect`/`useFetch` que disparam ao abrir a tela
(produção; StrictMode só duplica em dev). "Frio" = primeira abertura após
login; navegações seguintes reaproveitam o cache de catálogo.

| Tela | Antes | Depois |
|---|---|---|
| Login (sem token) | 1 (`salon/settings`) + logo 122 kB | 1 + logo 19 kB |
| Painel da cliente (frio, com token) | 6–7: settings, auth/me, unread-count, me/home, professionals, notifications (até 100 itens p/ mostrar 3), +preferences se sem foto | mesmas chamadas, mas notifications pede `?limit=3`; professionals/settings em cache nas próximas telas |
| Dashboard admin (frio) | 4–5: settings, auth/me, admin/dashboard, unread-count (+preferences) | idem em nº; payload/queries do dashboard muito menores (abaixo) |
| Agenda (navegando) | 5: unread-count (refazia a cada troca de tela) + agenda + schedule-blocks + admin/services + admin/professionals | 4 na 1ª vez; **2** nas seguintes dentro de 60 s (services/professionals em cache; unread não refaz ao navegar) |
| Financeiro (navegando) | 3: unread + summary + charts | 2 (summary+charts em paralelo, como já era) |
| Galeria | 3, mas feed com **até 200 fotos base64** numa resposta | 3, feed paginado **30/página** + "Ver mais trabalhos" |

Cache/deduplicação no cliente (`lib/api.ts`):

- GETs idênticos simultâneos compartilham **uma** chamada (dedupe).
- Cache em memória de 60 s **só** para catálogo quase-estático:
  `services`, `professionals`, `salon/settings`, `terms`,
  `admin/services`, `admin/professionals`, `admin/financial/categories`.
- Dado operacional (agenda, financeiro, notificações, dashboard, caixa)
  **nunca** é cacheado — a tela sempre lê o estado atual do servidor.
- Qualquer mutação (POST/PATCH/PUT/DELETE) invalida o cache inteiro, e
  trocar de conta (`setToken`) também: salvou, a próxima leitura vem da rede.
- Polling de não-lidas continua 12 s (só o contador, pausado com aba oculta),
  mas não refaz a chamada a cada navegação.

## API e banco (antes → depois)

Sem compressão antes; agora **gzip** em JSON/texto >1 kB (zlib nativo, sem
dependência nova; PDF/backup binários intocados). JSON de listas/agregados comprime bem (teste local do middleware:
18.391 → 1.137 B num JSON repetitivo; dado real varia, base64 de foto
comprime bem menos).

Queries que cresciam sem teto, corrigidas sem mudar semântica:

- **Dashboard admin** carregava as tabelas **inteiras** (transações,
  agendamentos com snapshots JSON, clientes **com foto base64**, produtos)
  a cada abertura. Agora: projeções só das colunas usadas, transações só
  `pendente`, baixas só do mês corrente.
- **Financeiro (`computeSummary`)** relia **todas as baixas da história**
  para somar em memória (2× por abertura do dashboard: hoje + mês). Agora
  agrega no SQL (`sum(case …)`), mesma semântica de estorno de `cashEffect`.
- **`/me/home`** fazia ~12 round-trips **sequenciais** ao banco. Agora
  paraleliza o que não depende entre si e faz um único enrich em lote;
  promoções limitadas às 4 exibidas.
- **Galeria**: `limit`/`offset` no feed (padrão histórico 200 p/
  compatibilidade; front pede 30). Ordenação "mais curtidas" mantém a
  janela ampla do servidor para ordenar corretamente.
- **Notificações**: `?limit=` (1–100, padrão 100); home pede 3.

Índices que faltavam (migration idempotente `CREATE INDEX IF NOT EXISTS` +
schema Drizzle; os demais já existiam — inclusive `notifications
(user_id, read_at, created_at)` e os compostos de agendamento):

- `appointments (starts_at)` — agenda geral por período sem filtro;
- `appointments (status, completed_at)` — financeiro/relatórios por conclusão;
- `financial_transactions (created_at)` — faturamento por período;
- `commissions (created_at)`, `commissions (paid_at)` — summary por período;
- `stock_movements (kind, created_at)` — custo de produtos vendidos.

Pool `pg`: `keepAlive` + timeouts (idle 30 s, conexão 10 s).

Não havia N+1 clássico nas rotas quentes (enrich/serializers já são em lote
com `inArray`); o problema era volume sequencial/sem teto, tratado acima.
Fotos já nascem reduzidas no cliente (avatar 512 px, galeria 1024 px, logo
do salão 384 px, banner 1280 px) — mantido.

## Service worker e cache HTTP

Antes: network-first para **tudo** — cada abertura revalidava/baixava os
assets de novo. Depois (`sw.js` v5):

- HTML/navegação: **network-first** (deploy novo aparece na hora; cache só
  como reserva offline) — regra do projeto mantida onde importa.
- `/assets/*` (nome com hash): **cache-first** — imutável por construção,
  abertura repetida sem rede e sem risco de código velho.
- Imagens/ícones de nome fixo: stale-while-revalidate.
- `/api` nunca cacheado; URL com `token` nunca cacheada.
- Shell (`/`, logo, manifest) pré-cacheado na instalação.

`render.yaml`: `Cache-Control: public, max-age=31536000, immutable` em
`/assets/*` e `no-cache` em `/sw.js`. **Atenção:** se os headers do serviço
estático foram configurados manualmente no painel do Render, é lá que esses
dois precisam ser adicionados também (o Blueprint pode não sincronizar).

## Verificação

- Typecheck monorepo: 0 erros. Builds frontend + API: OK.
- `scripts/verify-fase6.mjs` (financeiro/dashboard): **70 pass, 0 fail** —
  valida a agregação SQL nova e o dashboard enxuto contra os mesmos valores.
- `scripts/verify-seguranca.mjs`: **12 pass, 0 fail** (CSP/CORS/no-store
  intactos com a compressão).
- `scripts/verify.mjs` (navegador real): login, painel da cliente e
  dashboard admin renderizam com os chunks lazy (27 pass; 3 fail
  pré-existentes/alheios a performance: nome esperado desatualizado no
  script e personalização via API direta).
- `scripts/verify-fase8.mjs`: rodou parcial sob contenção das outras
  frentes (43 checks, 0 fail até o corte de tempo; script é lento com
  PGlite) — reexecutar inteiro na integração final.

## O que continua lento e por quê

1. **Primeiro acesso após hibernação (~50 s)**: plano gratuito do Render
   (frontend e API hibernam separados). Só plano pago ou keep-alive resolve.
2. **Banco Neon gratuito** também suspende o compute sem uso: a primeira
   query após pausa paga o despertar, mesmo com a API acordada.
3. **Região**: API em Oregon (EUA) para usuárias no Brasil — cada chamada
   paga a latência transcontinental; menos chamadas (acima) mitiga, mudar a
   região do serviço no Render resolveria melhor (decisão de infra).
4. **Fotos em base64 no banco** (avatar/galeria/profissional): funcionam e
   já são reduzidas, mas inflam payload e banco. Migrar para storage de
   objetos (URL + CDN) é o próximo salto — fora do escopo desta frente.
5. **Auth por requisição**: sessão + usuário são 2 queries sequenciais em
   toda chamada autenticada; dá para virar 1 (join) — não mexido aqui porque
   a frente A estava editando `middlewares/auth.ts` em paralelo.
