# Backup e recuperação — Meu Salão

## O que o backup contém (e o que não contém)

`GET /api/admin/backup` (somente admin) baixa um JSON versionado
(`format: "meu-salao-backup"`, `version: 1`) com **todas as tabelas de
domínio e configuração**: usuários (sem hash de senha), clientes,
profissionais, serviços, produtos/estoque, agenda, anamneses,
consentimentos, documentos (com PDF em base64), assinaturas, prontuário,
financeiro completo (lançamentos, baixas, categorias, comissões),
promoções/sorteios/anúncios, notificações, fila e tentativas de
mensagens, templates, configurações do salão, preferências, auditoria e
arquivos. O **manifesto** traz `generatedAt`, contagem de linhas e
checksum SHA-256 por tabela e total — qualquer adulteração/truncamento é
detectado na restauração.

**Fora do backup, de propósito (segredos):**

- `password_hash` de todos — vazamento do arquivo não entrega senha.
  Na restauração, o admin que restaura (mesmo e-mail) mantém a senha
  atual; as demais contas recebem senha aleatória e precisam redefinir
  (esqueci-minha-senha, com e-mail configurado, ou orientação do salão).
- `sessions` e `password_resets` — todos fazem login de novo.
- `push_subscriptions` (chaves do aparelho) — reativar o push no app.

O arquivo contém dado pessoal e sensível (anamnese, fotos, assinaturas):
**trate como cofre**.

## Gerar e guardar

1. No app (admin) ou via API: `GET /api/admin/backup` com o token admin.
   O download é auditado (`backup.export`).
2. **Criptografe antes de guardar fora do servidor**, por exemplo:
   `age -p meu-salao-backup-AAAA-MM-DD.json` ou
   `gpg -c --cipher-algo AES256 meu-salao-backup-AAAA-MM-DD.json`.
   Guarde a senha/chave em local separado do arquivo.
3. Guarde **fora do provedor da aplicação** (outra nuvem/disco externo),
   com pelo menos 2 cópias em locais diferentes.
4. Frequência sugerida: diária em operação (automatizar o download com
   um cron externo usando uma conta admin dedicada) e sempre antes de
   mudança estrutural/deploy importante.
5. **Retenção:** defina um ciclo curto (ex.: diários por 14 dias,
   semanais por 8 semanas, mensais por 12 meses — ajustar com
   contador/advogado) e **elimine** os vencidos: backup antigo guarda
   dados de quem já pediu exclusão (LGPD). Ver
   `docs/LGPD-E-PRIVACIDADE.md`.
6. Além deste backup lógico, mantenha os backups automáticos do banco
   gerenciado (Neon) conforme o plano — são complementares.

## Restaurar (somente em banco novo/vazio)

A restauração **recusa** destino com dados reais (clientes, agenda,
financeiro, mais de um usuário etc.) com erro 409: ela nunca apaga a
produção silenciosamente. Procedimento:

1. Suba uma instância nova da API apontando para um banco PostgreSQL
   **vazio** (migrations e seed rodam no boot).
2. Configure o seed admin com o **mesmo e-mail** do admin do backup
   (`SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD` ≥ 12 caracteres) e faça
   login — é essa senha que a conta admin restaurada vai manter.
3. Envie `POST /api/admin/backup/restore` com
   `{ "backup": <objeto do arquivo>, "confirmation": "RESTAURAR",
      "password": "<senha atual do admin>" }`.
   Checksums são conferidos; tudo roda em **uma transação** (ou restaura
   inteiro, ou nada). Limite de corpo dessa rota: 64 MB.
4. Confira o retorno (`restoredTables`, `totalRows`,
   `passwordsKept`, `passwordsResetRequired`) e valide no app:
   clientes, agenda, financeiro (totais), configurações, documentos.
5. Faça login de novo; oriente as demais contas a redefinir a senha e
   reativar o push. Se o backup for antigo, reaplique exclusões LGPD
   pedidas depois dele e confira mensagens programadas vencidas (o
   worker cancela lembrete de horário passado, não envia atrasado).
6. Só então aponte o tráfego/domínio para a instância restaurada.

## Teste de restauração

A Fase 8 prova o ciclo em banco descartável (PGlite):
`node scripts/verify-fase8.mjs` gera backup de uma instância com dados
reais do cenário, restaura em outra instância vazia e confere contagens,
valores financeiros, configurações e clientes, além de recusar
restaurar por cima de banco com dados e arquivo com checksum adulterado.
Repita esse teste a cada mudança no formato (versão do backup).
