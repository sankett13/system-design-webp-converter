FROM node:20-alpine

RUN apk add --no-cache --virtual .build-deps g++ make py3-pip

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --production

COPY app/ ./app/

RUN mkdir -p app/uploads app/output

EXPOSE 3001 3002 3003

CMD ["node", "app/server.js"]
