# LGPD e privacidade — Meu Salão

> **Aviso:** este documento e os textos modelo abaixo são ponto de partida
> operacional. Devem passar por **revisão jurídica** (advogado/DPO) e ser
> adaptados à realidade do salão (razão social, CNPJ, endereço, canal do
> encarregado) antes da operação comercial. Não é aconselhamento jurídico.

## 1. Papéis e dados tratados

- **Controlador:** o salão (quem decide tratar os dados para agendar e
  atender). **Operadores:** hospedagem/banco (ex.: Render/Neon) e, quando
  ativados, WhatsApp Business (Meta), provedor de e-mail e push.
- **Dados comuns:** nome, e-mail, telefone/WhatsApp, nascimento, endereço,
  CPF/RG (se informados), preferências, agendamentos, pagamentos.
- **Dados sensíveis (art. 5º, II):** ficha de anamnese (saúde/alergias/
  medicamentos), fotos do prontuário e assinaturas. Acesso restrito
  (admin e profissional do atendimento), leitura de anamnese auditada,
  nunca em listagem geral, log ou notificação.

## 2. Bases legais e consentimentos separados

Quatro consentimentos **separados e revogáveis** (tabela `consents`, com
versão do texto aceito — textos modelo versionados em `term_texts`,
editáveis pelo admin criando nova versão):

| Consentimento | Para quê | Obrigatório? |
|---|---|---|
| `procedimento` | realizar o procedimento com base na anamnese | sim, para assinar a ficha |
| `foto_interna` | fotos antes/depois no prontuário interno | não |
| `divulgacao_foto` | divulgar fotos em redes/publicidade | não |
| `marketing` | promoções/aniversário por WhatsApp/e-mail/push | não |

Revogar marketing **cancela na hora** as mensagens promocionais já
enfileiradas, e o worker recheca o consentimento antes de enviar.
Revogar foto/divulgação não impede o procedimento. Mensagens
transacionais do agendamento (confirmação/lembrete) não dependem de
marketing. Aviso de promoção nova: no **app** vai para todas as clientes
com conta (é o sino do próprio sistema); no **WhatsApp** só com
consentimento de marketing vigente + preferência promocional ligada.

## 3. Direitos da titular (art. 18) — como o sistema atende

- **Acesso/portabilidade:** `GET /api/me/data-export` (autenticada) baixa
  JSON completo dos próprios dados: conta, ficha, agendamentos, anamnese,
  consentimentos, documentos/assinaturas, prontuário, financeiro
  relacionado, notificações, preferências, mensagens, promoções/sorteios
  e comissões (se profissional). Sem hash de senha, tokens ou chaves
  push, sem dados de terceiros. Acesso auditado (`lgpd.data_export`).
- **Correção:** perfil editável pela própria cliente; cadastro completo
  pelo admin.
- **Revogação:** `POST /api/me/consents/:kind/revoke` (efeito imediato).
- **Eliminação/anonimização:** `POST /api/me/account/delete` com senha +
  confirmação textual `EXCLUIR MINHA CONTA`. Só a própria conta (admin
  não apaga outra pessoa por esse caminho; admin única ativa é recusada
  para o salão não ficar sem administração).

### O que a exclusão anonimiza/apaga

Conta (`users`: nome/e-mail/telefones/nascimento/avatar, senha aleatória,
inativa, sessões revogadas — login impossível), ficha (`clients`: todos
os campos pessoais), cadastro de profissional vinculado, notas de
agendamentos, rascunho de anamnese, fotos/descrições do prontuário,
corpo/destinatário das mensagens, notificações, preferências, push,
resets, IP/user-agent dos consentimentos (todos revogados), descrição
livre de lançamentos financeiros, motivos de desconto, IP/metadados da
própria auditoria, nome em snapshot de sorteio, arquivos próprios.
Agendamentos futuros e mensagens programadas são **cancelados**.

### O que é preservado e por quê (art. 16 — retenção legal)

Valores/datas/categorias do financeiro e comissões (obrigação
contábil/fiscal), documentos assinados com conteúdo/PDF/hash e
assinaturas (prova do ato), ficha de anamnese **assinada** (defesa em
eventual reclamação do procedimento), histórico de consentimentos
revogados (prova de que houve base e revogação), agendamentos passados
(data/serviço/valor, sem notas). O cadastro que liga esses registros à
pessoa é anonimizado e o acesso segue restrito ao admin. Prazos exatos
de guarda devem ser definidos com contador/advogado (sugestão inicial:
financeiro 5 anos; anamnese/documentos pelo prazo prescricional aplicável
ao serviço, a confirmar juridicamente; depois, eliminar também esses).

## 4. Retenção operacional

- **Notificações internas lidas:** apagadas automaticamente após
  `notificationRetentionDays` dias da leitura (configurável em
  Automações; **padrão 90 dias**; `0`/`null` desliga). Não lidas nunca
  são apagadas automaticamente. A cliente/admin também pode limpar as
  próprias em `POST /api/me/notifications/clear` (`scope: read|all`).
- **Sessões:** expiram em 30 dias; logout/troca/reset revogam.
- **Tokens de reset:** 1 hora, uso único, só hash no banco.
- **Backups:** seguem o mesmo ciclo — backup antigo contém dados de quem
  já pediu exclusão; defina retenção curta e elimine cópias vencidas
  (ver `docs/BACKUP-E-RECUPERACAO.md`). Ao restaurar backup antigo,
  reaplique exclusões pedidas depois dele.
- **Fila de mensagens:** corpo/destinatário são dado pessoal; revise
  periodicamente mensagens antigas enviadas/canceladas.

## 5. Segurança (resumo técnico)

Senha com scrypt + salt; JWT com sessão revogável no banco; rate limit
(login por IP e por conta, cadastro, senha, exportação/exclusão/backup);
helmet/CSP restritiva, CORS por origem configurada, `Cache-Control:
no-store` na API; validação zod em todo payload; foto só jpeg/png/webp
até 300 KB com magic bytes conferidos; erros sem stack; segredos só em
variáveis de ambiente; auditoria de ações sensíveis (login, papel,
leitura de anamnese, assinatura, estorno, exportação, exclusão, backup).

## 6. Texto modelo — Política de Privacidade (revisar juridicamente)

> **[Nome do salão]**, CNPJ [•], [endereço], é o controlador dos dados
> pessoais tratados neste aplicativo, para agendamento, atendimento,
> prontuário, financeiro e comunicação com você. Coletamos cadastro
> (nome, contato, nascimento), dados do atendimento e, com seu
> consentimento específico, ficha de anamnese (dados de saúde), fotos e
> assinaturas. Usamos seus dados para executar o serviço contratado,
> cumprir obrigações legais/fiscais e, somente com consentimento
> separado, enviar marketing e divulgar fotos — você pode revogar a
> qualquer tempo no app, sem prejuízo do atendimento. Compartilhamos
> dados apenas com provedores necessários à operação (hospedagem,
> mensagens) e autoridades quando exigido por lei; não vendemos dados.
> Você pode acessar, corrigir, exportar e pedir a eliminação dos seus
> dados pelo app ou pelo canal do encarregado: [e-mail]. Guardamos os
> dados pelo tempo necessário às finalidades e obrigações legais, com
> medidas de segurança técnicas e administrativas. Última atualização:
> [data], versão [•].

## 7. Texto modelo — Termos de Uso (revisar juridicamente)

> Ao usar o aplicativo do **[Nome do salão]** você concorda em informar
> dados verdadeiros, manter sua senha em sigilo e respeitar as políticas
> de agendamento/cancelamento exibidas no app. Agendamentos podem exigir
> sinal e antecedência mínima para cancelar/remarcar, conforme as regras
> vigentes exibidas antes da confirmação. Promoções têm validade, limites
> de uso e condições próprios descritos em cada oferta; sorteios seguem o
> regulamento publicado e a legislação aplicável. O salão pode suspender
> contas em caso de uso indevido. Estes termos podem ser atualizados, com
> aviso no app; a versão vigente é a publicada nesta página. Última
> atualização: [data], versão [•].

Os textos dos 4 consentimentos já vivem versionados no sistema
(`term_texts`, seed modelo com aviso de revisão jurídica) e não são
duplicados aqui para não divergirem: edite-os no admin (nova versão),
mantendo este documento como política geral.
