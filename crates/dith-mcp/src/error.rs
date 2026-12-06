//! Tool errors in the same JSON envelope the CLI prints with `--json`.

use dith_core::RecipeError;
use rmcp::model::{CallToolResult, ContentBlock};
use serde::Serialize;

/// A failed tool call, returned to the client as an `isError` result the model can read and fix.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ToolError {
    pub code: &'static str,
    pub message: String,
    pub suggestion: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub valid_values: Option<Vec<String>>,
}

impl ToolError {
    pub fn new(
        code: &'static str,
        message: impl Into<String>,
        suggestion: impl Into<String>,
    ) -> Self {
        Self {
            code,
            message: message.into(),
            suggestion: suggestion.into(),
            valid_values: None,
        }
    }

    pub fn invalid(message: impl Into<String>, suggestion: impl Into<String>) -> Self {
        Self::new("INVALID_ARGUMENT", message, suggestion)
    }

    pub fn too_large(message: impl Into<String>, suggestion: impl Into<String>) -> Self {
        Self::new("LIMIT_EXCEEDED", message, suggestion)
    }

    #[must_use]
    pub fn runtime(err: &anyhow::Error) -> Self {
        Self::new(
            "RUNTIME_ERROR",
            format!("{err:#}"),
            "Check the input image and parameters, then retry.",
        )
    }

    /// The error as a tool result with `isError: true` and the JSON envelope as text.
    #[must_use]
    pub fn into_result(self) -> CallToolResult {
        #[derive(Serialize)]
        struct Envelope<'a> {
            status: &'static str,
            #[serde(flatten)]
            error: &'a ToolError,
        }
        let text = serde_json::to_string_pretty(&Envelope {
            status: "error",
            error: &self,
        })
        .unwrap_or_else(|_| self.message.clone());
        CallToolResult::error(vec![ContentBlock::text(text)])
    }
}

impl From<RecipeError> for ToolError {
    fn from(err: RecipeError) -> Self {
        let code = err.code();
        let suggestion = match code {
            "UNKNOWN_PRESET" => "Call the `list` tool with kind \"presets\" for valid preset ids.".to_string(),
            "UNKNOWN_PALETTE" => {
                "Call the `list` tool with kind \"palettes\" for valid palette ids, or pass `colors`.".to_string()
            }
            _ => err.suggestion(),
        };
        Self {
            code,
            message: err.to_string(),
            suggestion,
            valid_values: err.valid_values(),
        }
    }
}

impl From<dith_core::PaletteError> for ToolError {
    fn from(err: dith_core::PaletteError) -> Self {
        RecipeError::from(err).into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn envelope_matches_the_cli_shape() {
        let result = ToolError::invalid("bad", "fix it").into_result();
        assert_eq!(result.is_error, Some(true));
        let text = serde_json::to_value(&result.content[0]).unwrap();
        let body: serde_json::Value = serde_json::from_str(text["text"].as_str().unwrap()).unwrap();
        assert_eq!(body["status"], "error");
        assert_eq!(body["code"], "INVALID_ARGUMENT");
        assert_eq!(body["message"], "bad");
        assert_eq!(body["suggestion"], "fix it");
        assert!(body.get("valid_values").is_none());
    }

    #[test]
    fn unknown_preset_lists_valid_values_and_points_at_list() {
        let err: ToolError = dith_core::DitherRecipe::from_builtin_preset("nope")
            .unwrap_err()
            .into();
        assert_eq!(err.code, "UNKNOWN_PRESET");
        assert!(err.suggestion.contains("list"));
        assert!(err.valid_values.unwrap().iter().any(|v| v == "mac-classic"));
    }
}
