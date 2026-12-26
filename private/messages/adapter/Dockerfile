FROM golang:1.27.5-alpine3.24@sha256:73ccbb50bd7aee45389a12248d61e76f144a841429551fd6208201b535b09868 AS build
RUN apk add --no-cache build-base ca-certificates git
WORKDIR /build
COPY go.mod go.sum ./
RUN go mod download && go mod verify
COPY . .
RUN CGO_ENABLED=1 go build -p 2 -trimpath -mod=readonly -tags "fts5 goolm" -o /out/ ./cmd/whatsapp ./cmd/telegram ./cmd/importhistory

FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS runtime
RUN apk add --no-cache ca-certificates ffmpeg lottieconverter tzdata
WORKDIR /data
USER 65534:65534
ENTRYPOINT ["/usr/bin/adapter"]

FROM runtime AS importhistory
COPY --from=build /out/importhistory /usr/bin/adapter

FROM runtime AS telegram
COPY --from=build /out/telegram /usr/bin/adapter

FROM runtime AS whatsapp
COPY --from=build /out/whatsapp /usr/bin/adapter
