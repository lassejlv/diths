//! Remote MCP server for dith: dither images, generate procedural art and animated GIFs over the
//! MCP Streamable HTTP transport, calling `dith-core` directly.

pub mod config;
pub mod error;
pub mod input;
pub mod params;
pub mod tools;

use std::future::Future;
use std::sync::Arc;

use anyhow::Result;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use rmcp::transport::streamable_http_server::session::never::NeverSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use serde_json::json;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

pub use crate::config::{Config, Limits};
use crate::tools::{AppState, DithServer};

/// Build the HTTP app: `POST /mcp` (Streamable HTTP, stateless) behind the optional bearer token,
/// plus an open `GET /health`.
///
/// # Errors
/// Returns an error when the HTTP client for `image_url` downloads cannot be built.
pub fn router(config: &Config, shutdown: CancellationToken) -> Result<Router> {
    let state = Arc::new(AppState::new(config.limits.clone())?);
    let mut mcp_config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .with_max_request_body_bytes(config.limits.max_body_bytes)
        .with_cancellation_token(shutdown);
    mcp_config = if config.allowed_hosts.is_empty() {
        mcp_config.disable_allowed_hosts()
    } else {
        mcp_config.with_allowed_hosts(config.allowed_hosts.clone())
    };
    let mcp = StreamableHttpService::new(
        move || Ok(DithServer::new(state.clone())),
        Arc::new(NeverSessionManager::default()),
        mcp_config,
    );

    // Layers run outermost-last: the bearer check (when set) runs before a request takes an
    // in-flight slot, so unauthenticated traffic cannot fill them.
    let in_flight = Arc::new(Semaphore::new(config.limits.max_in_flight));
    let mut mcp_routes = Router::new()
        .route_service("/mcp", mcp)
        .layer(middleware::from_fn_with_state(in_flight, limit_in_flight));
    if let Some(token) = &config.token {
        let token: Arc<str> = Arc::from(token.as_str());
        mcp_routes = mcp_routes.layer(middleware::from_fn_with_state(token, require_bearer));
    }
    Ok(Router::new()
        .route("/health", get(health))
        .route("/", get(index))
        .merge(mcp_routes))
}

/// Serve on `config.addr` until `shutdown` resolves.
///
/// # Errors
/// Returns an error when the address cannot be bound or the server fails.
pub async fn serve(
    config: Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> Result<()> {
    let listener = TcpListener::bind(config.addr).await?;
    serve_listener(listener, &config, shutdown).await
}

/// Serve on an already bound `listener` until `shutdown` resolves.
///
/// # Errors
/// Returns an error when the server fails.
pub async fn serve_listener(
    listener: TcpListener,
    config: &Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> Result<()> {
    let cancel = CancellationToken::new();
    let app = router(config, cancel.clone())?;
    tracing::info!(
        addr = %listener.local_addr()?,
        auth = config.token.is_some(),
        "dith-mcp listening (MCP endpoint: /mcp, health: /health)"
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            shutdown.await;
            cancel.cancel();
        })
        .await?;
    Ok(())
}

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "status": "ok", "name": "dith-mcp", "version": env!("CARGO_PKG_VERSION") }))
}

async fn index() -> Json<serde_json::Value> {
    Json(json!({
        "name": "dith-mcp",
        "version": env!("CARGO_PKG_VERSION"),
        "mcp_endpoint": "/mcp",
        "transport": "streamable-http",
    }))
}

async fn require_bearer(State(token): State<Arc<str>>, request: Request, next: Next) -> Response {
    let presented = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"))
        .map(|(_, t)| t.trim());
    if presented.is_some_and(|t| constant_time_eq(t.as_bytes(), token.as_bytes())) {
        return next.run(request).await;
    }
    (
        StatusCode::UNAUTHORIZED,
        [(header::WWW_AUTHENTICATE, "Bearer")],
        Json(json!({ "error": "unauthorized", "message": "send Authorization: Bearer <token>" })),
    )
        .into_response()
}

/// Refuse a request with 503 when `max_in_flight` `/mcp` requests are already being handled.
async fn limit_in_flight(
    State(slots): State<Arc<Semaphore>>,
    request: Request,
    next: Next,
) -> Response {
    let Ok(_slot) = slots.try_acquire_owned() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::RETRY_AFTER, "5")],
            Json(json!({ "error": "busy", "message": "server busy, retry shortly" })),
        )
            .into_response();
    };
    next.run(request).await
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_eq_compares_whole_values() {
        assert!(constant_time_eq(b"secret", b"secret"));
        assert!(!constant_time_eq(b"secret", b"secreT"));
        assert!(!constant_time_eq(b"secret", b"secret2"));
        assert!(!constant_time_eq(b"", b"x"));
    }
}
