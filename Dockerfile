# ZION LiveKit Cloud voice agent (custom pipeline: Deepgram STT + Groq LLM/TTS)
# Deployed to LiveKit Cloud with `lk agent create`.
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .
RUN chown -R node:node /app
USER node

ENV NODE_ENV=production
ENV ZION_VOICE_AGENT_RUNTIME=node
# End the room call quickly after the caller hangs up (LiveKit Cloud bills agent minutes)
ENV LIVEKIT_IDLE_TIMEOUT_MS=15000

CMD ["node", "livekit-cloud-agent/worker.mjs", "start"]
