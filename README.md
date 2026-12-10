# Meu Salão

Sistema completo de gestão para salão de beleza especializado em nail design:
agendamento, clientes, profissionais, financeiro, anamnese digital, assinaturas
e documentos em PDF, notificações por WhatsApp/e-mail/push e PWA instalável.
Identidade visual **Black & Gold Luxury** com glassmorphism.

> **Estado atual:** fundação e interfaces em construção (fases 1–3). Operação,
> anamnese/documentos, financeiro, automações, validação e publicação são as
> fases seguintes — nada aqui promete funcionalidade ainda não entregue.
> O desenho completo está em [docs/ARQUITETURA.md](docs/ARQUITETURA.md).

## Stack

- **Monorepo pnpm + TypeScript**
- **Frontend:** React + Vite + Tailwind CSS (PWA) — `artifacts/meu-salao`
- **Backend:** Express + TypeScript — `artifacts/api-server`
- **Banco:** PostgreSQL (Neon em produção) via Drizzle ORM com pool `pg`
  (transações reais para o agendamento — ver arquitetura, seção 1)
- **Deploy futuro:** Render (frontend estático + API) + Neon

## Como rodar localmente

Pré-requisitos: Node.js 20+ e pnpm. Se o pnpm não estiver no PATH, use o
binário local: `/tmp/tools/node_modules/.bin/pnpm` no lugar de `pnpm` nos
comandos abaixo.

1. Instale as dependências:

   ```bash
   pnpm install
   ```

2. Copie `.env.example` para `.env` e preencha no mínimo:

   - `DATABASE_URL` — conexão PostgreSQL (local ou Neon)
   - `AUTH_JWT_SECRET` — segredo longo e aleatório para os JWTs
   - `SEED_ADMIN_NAME`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` —
     administrador criado no primeiro boot (remova a senha depois)

   As demais variáveis (WhatsApp, e-mail, push) são opcionais: sem elas, as
   notificações ficam registradas como pendentes na fila — o sistema nunca
   simula um envio.

3. Suba a API (as migrations idempotentes rodam no boot):

   ```bash
   pnpm dev:api
   ```

4. Em outro terminal, suba o frontend:

   ```bash
   pnpm dev:web
   ```

   Frontend em `http://localhost:5173`; API na porta de `PORT` (padrão 3333).

Outros comandos: `pnpm typecheck` (checagem de tipos) e `pnpm build`
(typecheck + build de todos os pacotes).

## Estrutura

```
Meu-Salao/
├── artifacts/
│   ├── meu-salao/    # frontend React + Vite + Tailwind (PWA)
│   └── api-server/   # backend Express + TypeScript
├── lib/
│   └── db/           # schema Drizzle + pool PostgreSQL compartilhado
├── docs/
│   └── ARQUITETURA.md
├── scripts/
├── package.json
└── pnpm-workspace.yaml
```

## Fases

| Fase | Escopo | Estado |
|---|---|---|
| 1 | Arquitetura | ✅ documento em `docs/ARQUITETURA.md` |
| 2 | Fundação (auth, banco, base da API e do PWA) | 🔨 em andamento |
| 3 | Interfaces | 🔨 em andamento |
| 4 | Operação (agendamento, clientes, profissionais) | ⏳ próxima rodada |
| 5 | Anamnese e documentos/assinaturas | ⏳ |
| 6 | Financeiro | ⏳ |
| 7 | Automações (notificações, lembretes) | ⏳ |
| 8 | Validação | ⏳ |
| 9 | Publicação (Render + Neon) | ⏳ |

## Documentação

- [docs/ARQUITETURA.md](docs/ARQUITETURA.md) — modelo de dados completo,
  permissões, segurança/LGPD, integrações e o que cada uma exige para ativar,
  fases e deploy.
- [.env.example](.env.example) — todas as variáveis de ambiente comentadas.
