# Dominó Virtual (`domino-app`)

Monorepo do jogo de Dominó 3D na web (Five-Up / Cinco Pontos).

## Pré-requisitos
- Node.js 22+ (`.nvmrc`)
- npm 10+

## Instalação
```bash
npm install
```

## Desenvolvimento
Sobe o servidor (`@domino/server` na porta 3000) e o cliente (`@domino/web` na porta 5173, com proxy para `/api` e `/ws`):
```bash
npm run dev
```

## Build e Produção Local
```bash
npm run build
npm start
```
Em produção, o servidor serve os arquivos estáticos de `apps/web/dist` e a API/WS na mesma porta (`PORT`, padrão `3000`).

## Jogar na Rede Local (LAN / Wi-Fi)
1. Garanta que todos os celulares estão na mesma rede Wi-Fi (sem rede de convidados/isolamento de clientes).
2. No Linux, libere a porta no firewall: `sudo ufw allow 3000/tcp`.
3. Rode `npm run start:lan` (builda se necessário e configura `ALLOWED_ORIGINS` automaticamente).
4. Abra uma das URLs `http://<ip-da-rede>:3000` exibidas no terminal.

## Jogar Online (Túnel Temporário)
1. Instale o [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (ou use `ngrok http 3000`).
2. Rode `./scripts/share-online.sh` para subir o servidor e o túnel HTTPS/WSS.
3. Compartilhe a URL `https://*.trycloudflare.com` exibida no terminal.
4. Sempre defina senha na sala e pressione `Ctrl+C` ao encerrar para fechar o túnel e o servidor.

## Container (Docker)
```bash
docker compose up --build
```

## Verificações
```bash
npm run lint
npm run typecheck
npm test
npm run coverage
npm run check:licenses
```

## Estrutura
- `packages/rules` (`@domino/rules`) — motor de regras puro
- `packages/protocol` (`@domino/protocol`) — tipos e schemas Zod HTTP/WS
- `apps/server` (`@domino/server`) — servidor Fastify + WebSocket
- `apps/web` (`@domino/web`) — cliente Vite + Preact + Three.js
- `scripts/` — utilitários de LAN e verificação de licenças

## Variáveis de ambiente
Consulte [`.env.example`](.env.example).

## Operação (Admin e Migração de Dados v2)

### Painel Admin (`/admin`)
- O painel `/admin` e as rotas `/api/admin/*` ficam **desativados por padrão** (retornando `404` na API) enquanto `ADMIN_PASSWORD` e `ADMIN_PASSWORD_HASH` estiverem vazios.
- Para habilitar, defina `ADMIN_PASSWORD` (ou `ADMIN_PASSWORD_HASH` no formato `scrypt$...`).
- **Segurança da senha:** use uma senha com **12 ou mais caracteres** (o servidor emite aviso no boot se menor).
- **Segredo de sessão:** `ADMIN_SESSION_SECRET` assina o cookie `admin_session` (HMAC). Se omitido, um segredo aleatório é gerado a cada inicialização (reiniciar o servidor invalida sessões admin ativas).
- **Exposição na rede:** recomenda-se usar `/admin` **apenas na LAN** e deixar `ADMIN_PASSWORD` / `ADMIN_PASSWORD_HASH` **vazios** ao abrir túneis públicos (`./scripts/share-online.sh`, `cloudflared`, `ngrok`).

### Migração 2 do Banco e Dados Legados (v1 → v2)
- Ao subir com um banco SQLite v1 existente, a **migração 2** cria as tabelas de modos (`game_modes`, `game_mode_versions`, `admin_audit_log`) e preenche automaticamente salas legadas (`rooms` com `mode_id` nulo) para o modo `cinco-pontos-mvp` versão `1`, convertendo `config_json` (`drawEnabled`, `targetPoints`) para `options_json` (`{ compra, meta }`) e preservando `teamMode` e `aids`.
- **Partidas em andamento legadas:** snapshots antigos (`schemaVersion !== 2`) não são compatíveis após a atualização; ao reconectar ou tentar jogar nessas salas, o servidor responde com `LEGACY_GAME_UNSUPPORTED` (as salas antigas são limpas automaticamente após o período de retenção).
