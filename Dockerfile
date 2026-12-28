# One build for the whole monorepo, with a target for each service:
#   docker build --target api | worker | web .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/api/package.json packages/api/
COPY packages/worker/package.json packages/worker/
COPY packages/dashboard/package.json packages/dashboard/
RUN npm ci
COPY packages packages
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages/shared packages/shared
COPY --from=build /app/packages/api packages/api
COPY --from=build /app/packages/worker packages/worker
USER node

FROM runtime AS api
# Inside a container, other containers have to reach it. Compose does not publish the port.
ENV API_HOST=0.0.0.0
EXPOSE 3001
CMD ["node", "packages/api/dist/index.js"]

FROM runtime AS worker
CMD ["node", "packages/worker/dist/index.js"]

FROM nginx:1.27-alpine AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/packages/dashboard/dist /usr/share/nginx/html
EXPOSE 80
