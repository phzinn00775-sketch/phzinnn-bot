# Frost Gerador API

Configure no Render: `ADMIN_TOKEN`, `SESSION_SECRET`, `OWNER_USERNAME`, `OWNER_PASSWORD`, `KEY_ENCRYPTION_SECRET` e `DB_PATH` apontando para o Persistent Disk (ex.: `/var/data/keys.db`).

A API preserva as rotas existentes e adiciona compra de créditos por PIX com aprovação manual. Cada Key gerada custa 1 crédito; o preço por Key é configurável no painel. Keys novas são guardadas com hash e criptografia AES-256-GCM. Keys antigas, sem valor criptografado, não podem ser recuperadas.

A rota `POST /reseller/keys` aceita `expiresInHours` (1 a 87600) ou `expiresInDays` (1 a 3650). Informe apenas um campo. A validade em horas é necessária para os produtos de 1 hora e 10 horas do bot PHZINNN.

Não publique banco de dados nem segredos no GitHub.
