# WhatsApp — disparos com coexistência (Gupshup)

Objetivo: o número do salão continua no aplicativo **WhatsApp Business**
(atendimento normal) e o sistema dispara campanhas, lembretes e
aniversário pelo **mesmo número**, via parceiro oficial da Meta.
Parceiro escolhido pelo menor custo: **Gupshup** (sem mensalidade;
paga por mensagem + tarifa da Meta).

## Custos (Brasil, conferir na contratação)

- Gupshup self-serve: sem mensalidade, carteira pré-paga.
- Meta por mensagem entregue: marketing (promoção) ≈ R$ 0,32;
  utilidade (lembrete) ≈ R$ 0,035. A Gupshup acrescenta a taxa dela
  por mensagem. Mensagens enviadas pelo aplicativo continuam grátis.

## Cadastro (feito pela dona do salão, com o celular na mão)

1. Atualizar o **WhatsApp Business** no celular (versão 2.24.17+).
2. Criar conta na Gupshup com o e-mail do salão e criar um app
   WhatsApp (anotar o **nome do app** exatamente como criado).
3. No app, ir em **Go Live** e escolher conectar o número que já está
   no WhatsApp Business (**coexistência / Coex**) — NÃO remover o
   número do aplicativo. A conta precisa estar elegível (a Meta/Gupshup
   pode exigir tempo mínimo de uso ativo do número).
4. Entrar com o Facebook/Meta Business do salão no cadastro embutido,
   escolher/criar o portfólio da empresa e aprovar a conexão no
   aplicativo WhatsApp Business (código/QR exibido no fluxo).
5. Concluir a verificação da empresa se a Meta pedir e adicionar
   crédito na carteira da Gupshup.
6. Criar os modelos de mensagem (templates) e aguardar aprovação:
   promoção (marketing), lembrete de agendamento (utilidade) e
   aniversário (marketing). Anotar o **ID de cada template**.

## Configuração no servidor (Render, serviço meu-salao-api)

Variáveis de ambiente (nunca no Git):

- `WHATSAPP_PROVIDER=gupshup`
- `WHATSAPP_TOKEN=<API key da Gupshup>`
- `WHATSAPP_SOURCE_NUMBER=55<DDD><numero do salao>` (só dígitos)
- `WHATSAPP_APP_NAME=<nome do app na Gupshup>`

Depois do deploy, em **Automações → Canais de envio**, o WhatsApp deve
aparecer como **Configurado**. Nos modelos de mensagem do app, o campo
de template do provedor guarda o **ID do template da Gupshup**.

## Teste antes do primeiro disparo real

1. Cadastrar um número controlado (o próprio celular) como cliente
   com autorização de comunicações.
2. Disparar uma campanha de teste só para esse número.
3. Confirmar recebimento, remetente = número do salão e que o
   aplicativo WhatsApp Business continua funcionando normalmente.
4. Só então disparar para a base de clientes.

## Regras que o sistema já respeita

- Só recebe quem autorizou comunicações e tem WhatsApp válido.
- Promoção fora da janela de 24h exige template aprovado.
- Sem credencial configurada, nada é enviado: a fila fica
  "aguardando configuração".
