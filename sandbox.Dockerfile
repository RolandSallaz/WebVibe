# Build in a trusted engine checkout. Pass reviewed image digests as build args.
ARG GO_IMAGE
ARG NODE_IMAGE
FROM ${GO_IMAGE} AS go
FROM ${NODE_IMAGE}
COPY --from=go /usr/local/go /usr/local/go
ENV PATH=/usr/local/go/bin:$PATH GOPATH=/opt/go GOTOOLCHAIN=local CGO_ENABLED=0 PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
WORKDIR /opt/webvibe
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --omit=dev && node node_modules/playwright-core/cli.js install chromium --with-deps --no-shell
COPY src/ src/
COPY fullstack/backend/go.mod fullstack/backend/go.sum /opt/modules/
RUN cd /opt/modules && go mod download && go mod verify && chmod -R a+rX /opt/go /opt/browsers
ENV HOME=/tmp GOCACHE=/tmp/go-cache GOPROXY=off GOMAXPROCS=2
USER 10001:10001
