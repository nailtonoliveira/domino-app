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
