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

Para exibir os endereços na rede local (Wi-Fi):
```bash
npm run start:lan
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
