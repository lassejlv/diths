//! Server settings read from environment variables, with the limits that keep a public instance safe.

use std::env;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::time::Duration;

use anyhow::{Context, Result, bail};

/// Bearer token clients must send as `Authorization: Bearer <token>` (auth is off when unset).
pub const TOKEN_ENV: &str = "DITH_MCP_TOKEN";

/// Resource limits applied to every tool call.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limits {
    /// Largest HTTP request body accepted on `/mcp` (base64 images included).
    pub max_body_bytes: usize,
    /// Largest encoded input image, after base64 decoding or download.
    pub max_input_bytes: usize,
    /// Largest decoded input image, in pixels (checked from the header before decoding).
    pub max_input_pixels: u64,
    /// Longest side of a still output image.
    pub max_output_dim: u32,
    /// Largest still output image, in pixels.
    pub max_output_pixels: u64,
    /// Longest side of an animation canvas.
    pub max_anim_dim: u32,
    /// Most frames in one animation (ping-pong frames included).
    pub max_anim_frames: usize,
    /// Largest animation, in pixels summed over every frame.
    pub max_anim_pixels: u64,
    /// Total time allowed to download an `image_url`.
    pub fetch_timeout: Duration,
    /// Tool calls rendered at the same time; later calls wait their turn.
    pub max_concurrent_jobs: usize,
    /// `/mcp` requests handled at once, waiting ones included; more are refused with 503 so a
    /// burst cannot queue unbounded request bodies in memory.
    pub max_in_flight: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_body_bytes: 24 * 1024 * 1024,
            max_input_bytes: 16 * 1024 * 1024,
            max_input_pixels: 40_000_000,
            max_output_dim: 2048,
            max_output_pixels: 2048 * 2048,
            max_anim_dim: 1024,
            max_anim_frames: 240,
            max_anim_pixels: 48_000_000,
            fetch_timeout: Duration::from_secs(15),
            max_concurrent_jobs: 2,
            max_in_flight: 16,
        }
    }
}

/// Complete server configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub addr: SocketAddr,
    pub token: Option<String>,
    /// `Host` header allowlist; empty accepts any host.
    pub allowed_hosts: Vec<String>,
    pub limits: Limits,
}

impl Config {
    /// Read the configuration from the process environment.
    ///
    /// # Errors
    /// Returns an error naming the variable when a value does not parse or is out of range.
    pub fn from_env() -> Result<Self> {
        Self::from_lookup(|key| env::var(key).ok())
    }

    /// Read the configuration through `lookup`, which returns a variable's value when it is set.
    ///
    /// # Errors
    /// Returns an error naming the variable when a value does not parse or is out of range.
    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self> {
        let get = |key: &str| {
            lookup(key)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };
        let host: IpAddr = match get("HOST") {
            Some(v) => v
                .parse()
                .with_context(|| format!("HOST must be an IP address (got '{v}')"))?,
            None => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        };
        let port: u16 = parse(&get, "PORT", 8080)?;
        let token = get(TOKEN_ENV);
        let allowed_hosts = get("DITH_MCP_ALLOWED_HOSTS").map_or_else(Vec::new, |v| {
            v.split(',')
                .map(str::trim)
                .filter(|h| !h.is_empty())
                .map(String::from)
                .collect()
        });

        let d = Limits::default();
        let mb = |key: &str, default: usize| -> Result<usize> {
            let v: usize = parse(&get, key, default / (1024 * 1024))?;
            Ok(v.saturating_mul(1024 * 1024))
        };
        let limits = Limits {
            max_body_bytes: mb("DITH_MCP_MAX_BODY_MB", d.max_body_bytes)?,
            max_input_bytes: mb("DITH_MCP_MAX_INPUT_MB", d.max_input_bytes)?,
            max_input_pixels: parse(&get, "DITH_MCP_MAX_INPUT_PIXELS", d.max_input_pixels)?,
            max_output_dim: parse(&get, "DITH_MCP_MAX_OUTPUT_DIM", d.max_output_dim)?,
            max_output_pixels: parse(&get, "DITH_MCP_MAX_OUTPUT_PIXELS", d.max_output_pixels)?,
            max_anim_dim: parse(&get, "DITH_MCP_MAX_ANIM_DIM", d.max_anim_dim)?,
            max_anim_frames: parse(&get, "DITH_MCP_MAX_ANIM_FRAMES", d.max_anim_frames)?,
            max_anim_pixels: parse(&get, "DITH_MCP_MAX_ANIM_PIXELS", d.max_anim_pixels)?,
            fetch_timeout: Duration::from_secs(parse(
                &get,
                "DITH_MCP_FETCH_TIMEOUT_SECS",
                d.fetch_timeout.as_secs(),
            )?),
            max_concurrent_jobs: parse(&get, "DITH_MCP_MAX_CONCURRENT", d.max_concurrent_jobs)?,
            max_in_flight: parse(&get, "DITH_MCP_MAX_IN_FLIGHT", d.max_in_flight)?,
        };
        for (key, zero) in [
            ("DITH_MCP_MAX_BODY_MB", limits.max_body_bytes == 0),
            ("DITH_MCP_MAX_INPUT_MB", limits.max_input_bytes == 0),
            ("DITH_MCP_MAX_INPUT_PIXELS", limits.max_input_pixels == 0),
            ("DITH_MCP_MAX_OUTPUT_DIM", limits.max_output_dim == 0),
            ("DITH_MCP_MAX_OUTPUT_PIXELS", limits.max_output_pixels == 0),
            ("DITH_MCP_MAX_ANIM_DIM", limits.max_anim_dim == 0),
            ("DITH_MCP_MAX_ANIM_FRAMES", limits.max_anim_frames < 2),
            ("DITH_MCP_MAX_ANIM_PIXELS", limits.max_anim_pixels == 0),
            (
                "DITH_MCP_FETCH_TIMEOUT_SECS",
                limits.fetch_timeout.is_zero(),
            ),
            ("DITH_MCP_MAX_CONCURRENT", limits.max_concurrent_jobs == 0),
            ("DITH_MCP_MAX_IN_FLIGHT", limits.max_in_flight == 0),
        ] {
            if zero {
                bail!("{key} is too small");
            }
        }
        Ok(Self {
            addr: SocketAddr::new(host, port),
            token,
            allowed_hosts,
            limits,
        })
    }
}

fn parse<T: std::str::FromStr>(
    get: &impl Fn(&str) -> Option<String>,
    key: &str,
    default: T,
) -> Result<T>
where
    T::Err: std::fmt::Display,
{
    match get(key) {
        Some(v) => v
            .parse()
            .map_err(|e| anyhow::anyhow!("{key} must be a number (got '{v}': {e})")),
        None => Ok(default),
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn config(vars: &[(&str, &str)]) -> Result<Config> {
        let map: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        Config::from_lookup(|k| map.get(k).cloned())
    }

    #[test]
    fn defaults_listen_on_all_interfaces_port_8080_without_auth() {
        let c = config(&[]).unwrap();
        assert_eq!(c.addr, "0.0.0.0:8080".parse().unwrap());
        assert_eq!(c.token, None);
        assert_eq!(c.allowed_hosts, Vec::<String>::new());
        assert_eq!(c.limits, Limits::default());
    }

    #[test]
    fn reads_port_host_token_and_hosts() {
        let c = config(&[
            ("PORT", "9000"),
            ("HOST", "127.0.0.1"),
            (TOKEN_ENV, " s3cret "),
            ("DITH_MCP_ALLOWED_HOSTS", "mcp.example.com, localhost ,"),
        ])
        .unwrap();
        assert_eq!(c.addr, "127.0.0.1:9000".parse().unwrap());
        assert_eq!(c.token.as_deref(), Some("s3cret"));
        assert_eq!(c.allowed_hosts, ["mcp.example.com", "localhost"]);
    }

    #[test]
    fn blank_token_leaves_auth_off() {
        assert_eq!(config(&[(TOKEN_ENV, "  ")]).unwrap().token, None);
    }

    #[test]
    fn limit_overrides_apply_in_their_units() {
        let c = config(&[
            ("DITH_MCP_MAX_BODY_MB", "8"),
            ("DITH_MCP_MAX_OUTPUT_DIM", "1024"),
            ("DITH_MCP_FETCH_TIMEOUT_SECS", "5"),
            ("DITH_MCP_MAX_IN_FLIGHT", "4"),
        ])
        .unwrap();
        assert_eq!(c.limits.max_body_bytes, 8 * 1024 * 1024);
        assert_eq!(c.limits.max_output_dim, 1024);
        assert_eq!(c.limits.fetch_timeout, Duration::from_secs(5));
        assert_eq!(c.limits.max_in_flight, 4);
    }

    #[test]
    fn bad_values_name_the_variable() {
        let err = config(&[("PORT", "eighty")]).unwrap_err().to_string();
        assert!(err.contains("PORT"), "{err}");
        let err = config(&[("DITH_MCP_MAX_CONCURRENT", "0")])
            .unwrap_err()
            .to_string();
        assert!(err.contains("DITH_MCP_MAX_CONCURRENT"), "{err}");
        let err = config(&[("HOST", "example.com")]).unwrap_err().to_string();
        assert!(err.contains("HOST"), "{err}");
    }
}
