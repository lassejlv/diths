# syntax=docker/dockerfile:1
# Remote MCP server for dith. Build from the repository root:
#   docker build -f crates/dith-mcp/Dockerfile -t dith-mcp .

FROM rust:1-bookworm AS build
WORKDIR /src
# The workspace release profile aborts on panic, which suits the CLI; a server should survive a
# panicking request, so unwind instead (the task fails, the process keeps serving).
ENV CARGO_PROFILE_RELEASE_PANIC=unwind
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN cargo build --release --locked -p dith-mcp \
    && cp target/release/dith-mcp /usr/local/bin/dith-mcp

FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /usr/local/bin/dith-mcp /usr/local/bin/dith-mcp
ENV PORT=8080
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/usr/local/bin/dith-mcp"]
