//! Input images: base64 or https URL, with size, pixel and SSRF limits enforced before decoding.

use std::io::Cursor;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::DecodePaddingMode;
use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use dith_core::image::{ImageReader, RgbaImage};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use url::{Host, Url};

use crate::config::Limits;
use crate::error::ToolError;

const BASE64: GeneralPurpose = GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);
const MAX_REDIRECTS: usize = 3;

/// Where a tool call's input image comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ImageSource {
    Base64(String),
    Url(Url),
}

impl ImageSource {
    /// Pick the image source from the `image` and `image_url` arguments; exactly one must be set.
    ///
    /// # Errors
    /// Returns [`ToolError`] when both or neither are set, or the URL is not a public https URL.
    pub fn from_args(image: Option<&str>, image_url: Option<&str>) -> Result<Self, ToolError> {
        match (
            image.filter(|s| !s.trim().is_empty()),
            image_url.filter(|s| !s.trim().is_empty()),
        ) {
            (Some(data), None) => Ok(Self::Base64(data.to_string())),
            (None, Some(raw)) => {
                let url = Url::parse(raw.trim()).map_err(|e| {
                    ToolError::invalid(
                        format!("image_url is not a valid URL: {e}"),
                        "Pass an absolute https:// URL.",
                    )
                })?;
                check_url(&url)?;
                Ok(Self::Url(url))
            }
            (Some(_), Some(_)) => Err(ToolError::invalid(
                "pass either image or image_url, not both",
                "Send base64 bytes in image, or an https URL in image_url.",
            )),
            (None, None) => Err(ToolError::invalid(
                "missing input image",
                "Send base64 image bytes (or a data: URL) in image, or an https URL in image_url.",
            )),
        }
    }

    /// Load the encoded image bytes.
    ///
    /// # Errors
    /// Returns [`ToolError`] when the data is not base64, the download fails, or it is too large.
    pub async fn load(&self, fetcher: &Fetcher, limits: &Limits) -> Result<Vec<u8>, ToolError> {
        match self {
            Self::Base64(data) => decode_base64(data, limits.max_input_bytes),
            Self::Url(url) => fetcher.fetch(url, limits.max_input_bytes).await,
        }
    }
}

/// Decode raw base64 or a `data:<mime>;base64,` URL, refusing anything over `max_bytes`.
///
/// # Errors
/// Returns [`ToolError`] when the data is not valid base64 or decodes to more than `max_bytes`.
pub fn decode_base64(data: &str, max_bytes: usize) -> Result<Vec<u8>, ToolError> {
    let trimmed = data.trim();
    let payload = match trimmed.strip_prefix("data:") {
        Some(rest) => rest
            .split_once(";base64,")
            .map(|(_, b64)| b64)
            .ok_or_else(|| {
                ToolError::invalid(
                    "data: URLs must be base64-encoded (data:<mime>;base64,...)",
                    "Send the image as base64.",
                )
            })?,
        None => trimmed,
    };
    let compact: String = payload
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    if compact.len() / 4 * 3 > max_bytes + 3 {
        return Err(too_many_bytes(max_bytes));
    }
    let bytes = BASE64.decode(compact.as_bytes()).map_err(|e| {
        ToolError::invalid(
            format!("image is not valid base64: {e}"),
            "Send standard base64 (A-Z, a-z, 0-9, +, /) of the image file bytes.",
        )
    })?;
    if bytes.len() > max_bytes {
        return Err(too_many_bytes(max_bytes));
    }
    Ok(bytes)
}

fn too_many_bytes(max_bytes: usize) -> ToolError {
    ToolError::too_large(
        format!(
            "input image is larger than {} MiB",
            max_bytes / (1024 * 1024)
        ),
        "Downscale or recompress the image (JPEG or WebP) before sending it.",
    )
}

/// Decode an encoded raster image, checking its pixel count from the header first.
/// SVG is refused: rendering untrusted SVG on a shared server could read the server's files.
///
/// # Errors
/// Returns [`ToolError`] when the bytes are SVG, not a supported image, or too many pixels.
pub fn decode_image(bytes: &[u8], limits: &Limits) -> Result<RgbaImage, ToolError> {
    if dith_core::svg::is_svg_data(bytes) {
        return Err(ToolError::new(
            "UNSUPPORTED_INPUT",
            "SVG input is not accepted by the remote server",
            "Rasterize the SVG to PNG first, or use the dith CLI locally for vector input.",
        ));
    }
    let unsupported = |e: &dyn std::fmt::Display| {
        ToolError::new(
            "UNSUPPORTED_INPUT",
            format!("could not read the image: {e}"),
            "Send a PNG, JPEG, WebP, GIF, BMP or TIFF file.",
        )
    };
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| unsupported(&e))?;
    if reader.format().is_none() {
        return Err(unsupported(&"unknown image format"));
    }
    let (w, h) = reader.into_dimensions().map_err(|e| unsupported(&e))?;
    if u64::from(w) * u64::from(h) > limits.max_input_pixels {
        return Err(ToolError::too_large(
            format!(
                "input image is {w}x{h} ({} MP); the limit is {} MP",
                u64::from(w) * u64::from(h) / 1_000_000,
                limits.max_input_pixels / 1_000_000
            ),
            "Downscale the image before sending it.",
        ));
    }
    dith_core::input::decode_image_bytes(bytes, None).map_err(|e| unsupported(&format!("{e:#}")))
}

/// Downloads `image_url` inputs over https, refusing private and internal addresses.
#[derive(Debug, Clone)]
pub struct Fetcher {
    client: reqwest::Client,
}

impl Fetcher {
    /// Build the HTTP client.
    ///
    /// # Errors
    /// Returns an error when the TLS backend cannot be initialised.
    pub fn new(timeout: Duration) -> anyhow::Result<Self> {
        let client = reqwest::Client::builder()
            .user_agent(concat!("dith-mcp/", env!("CARGO_PKG_VERSION")))
            .https_only(true)
            .timeout(timeout)
            .connect_timeout(timeout.min(Duration::from_secs(5)))
            .dns_resolver(Arc::new(PublicResolver))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= MAX_REDIRECTS {
                    attempt.error("too many redirects")
                } else if let Err(e) = check_url(attempt.url()) {
                    attempt.error(e.message)
                } else {
                    attempt.follow()
                }
            }))
            .build()?;
        Ok(Self { client })
    }

    async fn fetch(&self, url: &Url, max_bytes: usize) -> Result<Vec<u8>, ToolError> {
        let failed = |e: &dyn std::fmt::Display| {
            ToolError::new(
                "FETCH_FAILED",
                format!("could not download image_url: {e}"),
                "Check that the URL is public and serves the image directly, or send the bytes as base64 in image.",
            )
        };
        let mut response = self
            .client
            .get(url.clone())
            .send()
            .await
            .map_err(|e| failed(&error_chain(&e)))?;
        if !response.status().is_success() {
            return Err(failed(&format!("HTTP {}", response.status())));
        }
        if response
            .content_length()
            .is_some_and(|len| len > max_bytes as u64)
        {
            return Err(too_many_bytes(max_bytes));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| failed(&error_chain(&e)))?
        {
            if body.len() + chunk.len() > max_bytes {
                return Err(too_many_bytes(max_bytes));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }
}

fn error_chain(err: &dyn std::error::Error) -> String {
    let mut out = err.to_string();
    let mut source = err.source();
    while let Some(s) = source {
        out.push_str(": ");
        out.push_str(&s.to_string());
        source = s.source();
    }
    out
}

/// Require https and refuse hosts that are IP literals outside the public internet.
fn check_url(url: &Url) -> Result<(), ToolError> {
    if url.scheme() != "https" {
        return Err(ToolError::invalid(
            format!("image_url must use https (got {}:)", url.scheme()),
            "Pass an https:// URL, or send the bytes as base64 in image.",
        ));
    }
    let blocked = match url.host() {
        Some(Host::Ipv4(ip)) => !is_public_ip(IpAddr::V4(ip)),
        Some(Host::Ipv6(ip)) => !is_public_ip(IpAddr::V6(ip)),
        Some(Host::Domain(d)) => d.eq_ignore_ascii_case("localhost") || d.ends_with(".localhost"),
        None => true,
    };
    if blocked {
        return Err(ToolError::invalid(
            "image_url must point at a public host",
            "Private, loopback and link-local addresses are refused; send the bytes as base64 in image.",
        ));
    }
    Ok(())
}

/// Resolves hostnames and keeps only public addresses, so a URL cannot reach internal services.
#[derive(Debug)]
struct PublicResolver;

impl Resolve for PublicResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let public: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .filter(|addr| is_public_ip(addr.ip()))
                .collect();
            if public.is_empty() {
                return Err(format!("{host} does not resolve to a public address").into());
            }
            Ok(Box::new(public.into_iter()) as Addrs)
        })
    }
}

/// Whether `ip` is a globally routable unicast address.
#[must_use]
pub fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public_v4(v4);
            }
            let seg = v6.segments();
            !(v6.is_unspecified()
                || v6.is_loopback()
                || v6.is_multicast()
                || (seg[0] & 0xfe00) == 0xfc00
                || (seg[0] & 0xffc0) == 0xfe80
                || (seg[0] == 0x2001 && seg[1] == 0x0db8)
                || (seg[0] == 0x0064 && seg[1] == 0xff9b)
                || v6 == Ipv6Addr::LOCALHOST
                || seg[..6] == [0, 0, 0, 0, 0, 0])
        }
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_unspecified()
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || a == 0
        || a >= 240
        || (a == 100 && (64..128).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (18..20).contains(&b)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png_bytes(w: u32, h: u32) -> Vec<u8> {
        let img = RgbaImage::from_pixel(w, h, dith_core::image::Rgba([10, 20, 30, 255]));
        let mut out = Cursor::new(Vec::new());
        img.write_to(&mut out, dith_core::image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    #[test]
    fn exactly_one_source_is_required() {
        assert_eq!(
            ImageSource::from_args(None, None).unwrap_err().code,
            "INVALID_ARGUMENT"
        );
        assert_eq!(
            ImageSource::from_args(Some("AAAA"), Some("https://example.com/a.png"))
                .unwrap_err()
                .code,
            "INVALID_ARGUMENT"
        );
        assert!(matches!(
            ImageSource::from_args(Some("AAAA"), Some(" ")),
            Ok(ImageSource::Base64(_))
        ));
        assert!(matches!(
            ImageSource::from_args(None, Some("https://example.com/a.png")),
            Ok(ImageSource::Url(_))
        ));
    }

    #[test]
    fn urls_must_be_public_https() {
        for bad in [
            "http://example.com/a.png",
            "ftp://example.com/a.png",
            "https://127.0.0.1/a.png",
            "https://10.1.2.3/a.png",
            "https://169.254.169.254/latest/meta-data",
            "https://[::1]/a.png",
            "https://[fd00::1]/a.png",
            "https://[::ffff:192.168.0.1]/a.png",
            "https://localhost/a.png",
            "https://api.localhost/a.png",
            "not a url",
        ] {
            assert!(
                ImageSource::from_args(None, Some(bad)).is_err(),
                "{bad} should be refused"
            );
        }
        assert!(ImageSource::from_args(None, Some("https://93.184.216.34/a.png")).is_ok());
    }

    #[test]
    fn public_ip_classification() {
        for private in [
            "0.0.0.0",
            "127.0.0.1",
            "10.0.0.1",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "fe80::1",
            "fc00::1",
            "2001:db8::1",
            "::ffff:10.0.0.1",
        ] {
            assert!(!is_public_ip(private.parse().unwrap()), "{private}");
        }
        for public in [
            "1.1.1.1",
            "93.184.216.34",
            "2606:4700:4700::1111",
            "::ffff:8.8.8.8",
        ] {
            assert!(is_public_ip(public.parse().unwrap()), "{public}");
        }
    }

    #[test]
    fn base64_accepts_raw_padded_unpadded_and_data_urls() {
        let raw = png_bytes(2, 2);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&raw);
        assert_eq!(decode_base64(&b64, 1 << 20).unwrap(), raw);
        assert_eq!(
            decode_base64(b64.trim_end_matches('='), 1 << 20).unwrap(),
            raw
        );
        let wrapped: String = b64
            .chars()
            .collect::<Vec<_>>()
            .chunks(10)
            .map(|c| c.iter().collect::<String>() + "\n")
            .collect();
        assert_eq!(decode_base64(&wrapped, 1 << 20).unwrap(), raw);
        assert_eq!(
            decode_base64(&format!("data:image/png;base64,{b64}"), 1 << 20).unwrap(),
            raw
        );
        assert_eq!(
            decode_base64("data:image/png,abc", 1 << 20)
                .unwrap_err()
                .code,
            "INVALID_ARGUMENT"
        );
        assert_eq!(
            decode_base64("@@@@", 1 << 20).unwrap_err().code,
            "INVALID_ARGUMENT"
        );
    }

    #[test]
    fn base64_over_the_byte_limit_is_refused_before_decoding() {
        let b64 = base64::engine::general_purpose::STANDARD.encode(vec![0u8; 4096]);
        assert_eq!(
            decode_base64(&b64, 1024).unwrap_err().code,
            "LIMIT_EXCEEDED"
        );
        assert_eq!(decode_base64(&b64, 4096).unwrap().len(), 4096);
    }

    #[test]
    fn decode_checks_pixels_and_refuses_svg() {
        let limits = Limits {
            max_input_pixels: 100,
            ..Limits::default()
        };
        assert_eq!(
            decode_image(&png_bytes(10, 10), &limits)
                .unwrap()
                .dimensions(),
            (10, 10)
        );
        assert_eq!(
            decode_image(&png_bytes(11, 10), &limits).unwrap_err().code,
            "LIMIT_EXCEEDED"
        );
        let svg = br#"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><image href="/etc/hosts"/></svg>"#;
        assert_eq!(
            decode_image(svg, &limits).unwrap_err().code,
            "UNSUPPORTED_INPUT"
        );
        assert_eq!(
            decode_image(b"hello", &limits).unwrap_err().code,
            "UNSUPPORTED_INPUT"
        );
    }
}
