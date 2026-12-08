FROM node:22-slim
WORKDIR /app
# Marks this image as a deployment: index.js refuses to start in production
# without SUPABASE_SERVICE_KEY instead of running with nothing being saved.
ENV NODE_ENV=production
# npm ci installs exactly what package-lock.json records, so a rebuild cannot
# pick up newer dependency versions on its own.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 3001
CMD ["node", "index.js"]
