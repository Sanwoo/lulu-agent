//! 原生后端错误的统一格式化。
//!
//! JNI / FFI 返回的错误可能已经带 `[stage=... code=...]` 前缀，也可能只有
//! `ERR_XXX: detail`。上层用 `HostError::tagged` 解析前缀，因此这里必须始终
//! 产出同样格式，且不能丢掉原始的 code 与 detail。
pub(crate) fn format_backend_error(stage: &str, default_code: &str, detail: &str) -> String {
    let trimmed = detail.trim();
    if trimmed.starts_with("[stage=") {
        return trimmed.to_owned();
    }
    if let Some(rest) = trimmed.strip_prefix("ERR_") {
        let split_at = rest
            .find(|c: char| !(c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_'))
            .unwrap_or(rest.len());
        let code = &trimmed[..4 + split_at];
        let message = trimmed[4 + split_at..]
            .trim_start_matches(':')
            .trim();
        let reason = if message.is_empty() { code } else { message };
        return format!("[stage={stage} code={code}] {reason}");
    }
    let reason = if trimmed.is_empty() {
        default_code
    } else {
        trimmed
    };
    format!("[stage={stage} code={default_code}] {reason}")
}
