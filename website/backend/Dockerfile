FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY backend ./backend

ENV NODE_ENV=production
ENV BACKEND_PORT=3001

EXPOSE 3001

CMD ["node", "backend/server.js"]
