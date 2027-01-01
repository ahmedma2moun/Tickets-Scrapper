FROM node:20-bookworm-slim

# Install Playwright system dependencies
RUN apt-get update && apt-get install -y \
    libglib2.0-0 \
    libnss3 \
    libnspr4 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libdbus-1-3 \
    libxcb1 \
    libxkbcommon0 \
    libx11-6 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libpango-1.0-0 \
    libcairo2 \
    libasound2 \
    libatspi2.0-0 \
    ca-certificates \
    fonts-liberation \
    tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
COPY prisma ./prisma/

RUN npm ci

# Install Chromium browser (system deps already installed above)
RUN npx playwright install chromium

RUN npx prisma generate

COPY . .

EXPOSE 3000

# tini runs as PID 1 and reaps the processes Chromium leaves behind; Node does not.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
