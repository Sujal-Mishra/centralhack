# Build from the CODE folder. TAGS is empty for the real build; deploy/compose.local.yml sets it to testsignin.
FROM golang:1.26 AS build
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
ARG TAGS=""
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -tags "$TAGS" -o /server .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /server /server
COPY database/migrations /database/migrations
ENTRYPOINT ["/server"]
