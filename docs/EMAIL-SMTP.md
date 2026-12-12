# E-mail do salão (SMTP) — confirmação automática de vínculo

Com o e-mail conectado, a cliente pré-cadastrada que criar conta recebe
um **código de 6 dígitos + link** no e-mail da ficha e o vínculo com o
histórico fecha **sozinho** ao confirmar — sem aprovação manual da
Erides. O mesmo envio serve para "esqueci minha senha" e avisos.

Sem estas variáveis, nada é simulado: o pedido fica pendente, o app
avisa a cliente com clareza e a confirmação manual em
**Clientes → Vínculos aguardando confirmação** continua como alternativa.

## Variáveis (serviço `meu-salao-api` no Render)

| Variável | Valor (Google/Gmail) |
| --- | --- |
| `SMTP_HOST` | `smtp.gmail.com` |
| `SMTP_PORT` | `587` |
| `SMTP_USER` | e-mail completo do salão (ex.: `eridessouza5@gmail.com`) |
| `SMTP_PASSWORD` | **senha de app** do Google (16 caracteres) — não é a senha normal da conta |
| `EMAIL_FROM` | mesmo e-mail do salão |

`APP_URL` já está configurada (`https://meu-salao.onrender.com`) e é
usada nos links dos e-mails. Não mude sem trocar a URL do site junto.

## Passo a passo (Google)

1. Na conta Google do salão, ative a **verificação em duas etapas**
   (myaccount.google.com → Segurança), se ainda não estiver ativa.
   Sem ela, o Google não gera senha de app.
2. Gere a senha de app: myaccount.google.com → Segurança →
   **Senhas de app** → nomeie `Meu Salão` → **Criar**. O Google mostra
   uma senha de 16 caracteres uma única vez.
3. No Render (conta do salão): abra o serviço **`meu-salao-api`** →
   **Environment** → **Add Environment Variable** e crie as 5
   variáveis da tabela acima, colando a senha de app em
   `SMTP_PASSWORD`.
4. **Save Changes**. A API reinicia sozinha (1–2 minutos).
5. Teste: cadastre uma cliente de teste com um e-mail seu já
   pré-cadastrado como ficha no salão, crie a conta com esse e-mail e
   confirme com o código recebido. O histórico deve aparecer na hora.

**Nunca mande a senha de app pelo chat/WhatsApp.** Ela só entra direto
no painel do Render. Se vazar, apague-a em Senhas de app e gere outra.

## Outros provedores

Qualquer SMTP com STARTTLS funciona: troque `SMTP_HOST`/`SMTP_PORT`
pelos do provedor (porta 587 com STARTTLS, ou 465 com TLS implícito —
neste caso defina também `SMTP_SECURE=true`). `SMTP_USER` e
`SMTP_PASSWORD` são a credencial do provedor; `EMAIL_FROM` é o
remetente que a cliente vê (em geral o mesmo e-mail).

## Segurança do fluxo

- Código de 6 dígitos vale **30 minutos**, com no máximo **5 tentativas**
  (depois é invalidado; só um reenvio gera outro). Reenvio tem
  intervalo mínimo de 1 minuto e invalida código/link anteriores.
- O link do e-mail vale **7 dias** e ainda exige a senha da conta.
- No banco ficam só os hashes (código com scrypt, como senha).
- Enquanto não confirmar, a conta **não vê** histórico nem anamnese da
  ficha pré-cadastrada.
