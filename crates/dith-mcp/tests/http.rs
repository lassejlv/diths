//! Starts the real server on a local port and talks MCP Streamable HTTP to it with plain JSON-RPC.

use std::io::Cursor;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use dith_core::image::{ImageFormat, Rgba, RgbaImage};
use dith_mcp::{Config, Limits};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

const TOKEN: &str = "integration-test-token";
const PROTOCOL: &str = "2025-06-18";

struct Server {
    base: String,
    client: reqwest::Client,
    _stop: oneshot::Sender<()>,
}

async fn start() -> Server {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let config = Config {
        addr,
        token: Some(TOKEN.to_string()),
        allowed_hosts: Vec::new(),
        limits: Limits {
            max_body_bytes: 1024 * 1024,
            ..Limits::default()
        },
    };
    let (stop, stopped) = oneshot::channel::<()>();
    tokio::spawn(async move {
        dith_mcp::serve_listener(listener, &config, async {
            let _ = stopped.await;
        })
        .await
        .unwrap();
    });
    Server {
        base: format!("http://{addr}"),
        client: reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .build()
            .unwrap(),
        _stop: stop,
    }
}

impl Server {
    fn post(&self, body: &Value) -> reqwest::RequestBuilder {
        self.client
            .post(format!("{}/mcp", self.base))
            .header("Accept", "application/json, text/event-stream")
            .header("MCP-Protocol-Version", PROTOCOL)
            .json(body)
    }

    async fn rpc(&self, id: u64, method: &str, params: Value) -> Value {
        let response = self
            .post(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .bearer_auth(TOKEN)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200, "{method}");
        let text = response.text().await.unwrap();
        let message: Value = serde_json::from_str(&text).unwrap_or_else(|_| {
            let data = text
                .lines()
                .filter_map(|l| l.strip_prefix("data:"))
                .map(str::trim)
                .find(|d| d.starts_with('{'))
                .unwrap_or_else(|| panic!("no JSON-RPC message in {text}"));
            serde_json::from_str(data).unwrap()
        });
        assert_eq!(message["id"], id, "{message}");
        assert!(message.get("error").is_none(), "{method} failed: {message}");
        message["result"].clone()
    }
}

fn gradient_png_base64(w: u32, h: u32) -> String {
    let img = RgbaImage::from_fn(w, h, |x, _| {
        let v = (x * 255 / (w - 1)) as u8;
        Rgba([v, v, v, 255])
    });
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png).unwrap();
    BASE64.encode(out.into_inner())
}

#[tokio::test]
async fn health_is_open_and_mcp_needs_the_token() {
    let server = start().await;
    let health = server
        .client
        .get(format!("{}/health", server.base))
        .send()
        .await
        .unwrap();
    assert_eq!(health.status(), 200);
    assert_eq!(health.json::<Value>().await.unwrap()["status"], "ok");

    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} });
    let anonymous = server.post(&body).send().await.unwrap();
    assert_eq!(anonymous.status(), 401);
    assert_eq!(anonymous.headers()["www-authenticate"], "Bearer");
    let wrong = server.post(&body).bearer_auth("nope").send().await.unwrap();
    assert_eq!(wrong.status(), 401);
}

#[tokio::test]
async fn initialize_list_tools_and_dither_over_http() {
    let server = start().await;

    let init = server
        .rpc(
            1,
            "initialize",
            json!({
                "protocolVersion": PROTOCOL,
                "capabilities": {},
                "clientInfo": { "name": "integration-test", "version": "1.0" }
            }),
        )
        .await;
    assert_eq!(init["serverInfo"]["name"], "dith-mcp");
    assert!(init["capabilities"]["tools"].is_object());

    let listed = server.rpc(2, "tools/list", json!({})).await;
    let tools = listed["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    for expected in ["apply", "generate", "animate", "list"] {
        assert!(names.contains(&expected), "missing {expected} in {names:?}");
    }
    let apply = tools.iter().find(|t| t["name"] == "apply").unwrap();
    let props = &apply["inputSchema"]["properties"];
    assert!(props["image"].is_object() && props["image_url"].is_object());
    assert!(
        props["preset"]["enum"]
            .as_array()
            .unwrap()
            .contains(&json!("mac-classic"))
    );
    assert!(
        props["algorithm"]["enum"]
            .as_array()
            .unwrap()
            .contains(&json!("atkinson"))
    );
    assert_eq!(apply["annotations"]["readOnlyHint"], true);

    let called = server
        .rpc(
            3,
            "tools/call",
            json!({
                "name": "apply",
                "arguments": {
                    "image": gradient_png_base64(64, 16),
                    "palette": "bw",
                    "algorithm": "atkinson"
                }
            }),
        )
        .await;
    assert_ne!(called["isError"], true, "{called}");
    let content = called["content"].as_array().unwrap();
    assert_eq!(content[0]["type"], "image");
    assert_eq!(content[0]["mimeType"], "image/png");
    let png = BASE64.decode(content[0]["data"].as_str().unwrap()).unwrap();
    let img = dith_core::image::load_from_memory(&png)
        .unwrap()
        .into_rgba8();
    assert_eq!(img.dimensions(), (64, 16));
    assert!(
        img.pixels()
            .all(|p| p.0 == [0, 0, 0, 255] || p.0 == [255, 255, 255, 255])
    );
    let report: Value = serde_json::from_str(content[1]["text"].as_str().unwrap()).unwrap();
    assert_eq!(report["status"], "ok");
    assert_eq!(report["output_dimensions"], json!([64, 16]));

    let failed = server
        .rpc(
            4,
            "tools/call",
            json!({ "name": "apply", "arguments": { "image": gradient_png_base64(8, 8), "preset": "nope" } }),
        )
        .await;
    assert_eq!(failed["isError"], true);
    let envelope: Value =
        serde_json::from_str(failed["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(envelope["code"], "UNKNOWN_PRESET");
}

#[tokio::test]
async fn oversized_bodies_are_refused() {
    let server = start().await;
    let huge = "A".repeat(2 * 1024 * 1024);
    let response = server
        .post(&json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "apply", "arguments": { "image": huge } }
        }))
        .bearer_auth(TOKEN)
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 413);
}
