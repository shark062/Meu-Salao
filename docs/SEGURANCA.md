# Segurança — auditoria 2026-12-10

Auditoria de código + testes dinâmicos locais (banco descartável) sobre o
commit `f495eed`. Correções aplicadas nesta rodada:

- **SSRF Web Push**: endpoint só de provedores conhecidos (FCM, Mozilla,
  WNS, Apple); endpoint de outra conta não muda de dono.
- **Desativação corta acesso**: profissional desativada perde acesso a
  ficha/prontuário e tem sessões revogadas; admin pode desativar conta
  (`PATCH /admin/users/:id/active`); rebaixamento de papel revoga sessões.
  Acesso da profissional à cliente exige agendamento não cancelado em
  janela de 2 anos atrás a 180 dias à frente.
- **Step-up**: backup completo e exportação LGPD exigem a senha atual
  (POST com `{ password }`).
- **CSV injection** neutralizada na exportação financeira.
- **TLS**: banco com verificação de certificado fora de localhost/rede
  interna; `sslmode=disable` proibido em produção. SMTP exige STARTTLS
  fora de localhost (credencial nunca em texto puro).
- **Logs/auditoria**: erro logado sem parâmetros de query/PII
  (`safeErrorMessage`); auditoria de cliente grava só nomes de campos.
- **Upload**: dimensão máxima 4096px conferida no header; EXIF/GPS
  removido de JPEG; foto externa só `https://` curta; tema com schema
  fechado (sem CSS livre/URL externa).
- **Importação de contatos**: profissional não vê nome/valores de fichas
  existentes no preview e não preenche ficha sem correspondência.
- **Frontend/Render**: headers de segurança + CSP no serviço estático;
  service worker não cacheia URL com token e só navega same-origin;
  rate limit antes dos parsers e auth antes do parser de 64 MB do restore.
- **Sessão/senha**: admin/profissional 7 dias (cliente 30); scrypt
  N=32768; senha mínima 10 e lista de senhas comuns recusada.
- **LGPD**: anonimização limpa fotos da técnica e imagem da galeria;
  listas de documentos/galeria limitadas e sem `pdf_data` em lista.

Verificação: `node scripts/verify-seguranca.mjs` (12 checks) +
`scripts/verify-fase8.mjs` (regressão) + typecheck/build API e frontend.

## Riscos residuais conhecidos

- Token de sessão em `localStorage` (mitigado por CSP, sessão revogável
  e TTL menor para equipe). Evolução: cookie HttpOnly + anti-CSRF.
- Cadastro revela e-mail já existente (UX); sem verificação de e-mail.
- Rate limit em memória (instância única); escalar exige store compartilhado.
- `pnpm audit` online e scanners HexStrike (nmap/nikto/sqlmap) não
  estavam disponíveis na VM nesta rodada — rodar no CI e periodicamente.
- Backup/exportação em JSON puro: guardar criptografado, fora do aparelho.
- Nenhum sistema é invulnerável: manter dependências atualizadas,
  revisar acessos e repetir esta auditoria a cada fase nova.
