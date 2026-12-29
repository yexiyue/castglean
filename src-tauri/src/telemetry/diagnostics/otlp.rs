//! Encode only our own projected records. No environment/resource auto-detection.
use super::{super::app_channel, Report};
use opentelemetry_proto::tonic::{
    collector::logs::v1::ExportLogsServiceRequest,
    common::v1::{AnyValue, KeyValue, any_value::Value as Attribute},
    logs::v1::{LogRecord, ResourceLogs, ScopeLogs, SeverityNumber},
    resource::v1::Resource,
};
use prost::Message;
use serde_json::{Map, Value};

fn attribute(key: &str, value: Attribute) -> KeyValue {
    KeyValue {
        key: key.into(),
        value: Some(AnyValue { value: Some(value) }),
        ..Default::default()
    }
}

pub(super) fn encode(report: &Report, fields: &Map<String, Value>) -> Vec<u8> {
    let attributes = fields
        .iter()
        .filter_map(|(key, value)| {
            let value = match value {
                Value::Bool(flag) => Attribute::BoolValue(*flag),
                Value::Number(n) => Attribute::IntValue(n.as_i64()?),
                Value::String(text) => Attribute::StringValue(text.clone()),
                _ => return None,
            };
            Some(attribute(key, value))
        })
        .collect();
    let (severity, text) = if report.is_error() {
        (SeverityNumber::Error, "ERROR")
    } else {
        (SeverityNumber::Warn, "WARN")
    };
    let record = LogRecord {
        time_unix_nano: report.at.saturating_mul(1_000_000),
        severity_number: severity as i32,
        severity_text: text.into(),
        body: Some(AnyValue {
            value: Some(Attribute::StringValue(report.kind.into())),
        }),
        attributes,
        ..Default::default()
    };
    let resource = Resource {
        attributes: [
            ("service.name", "taletwill"),
            ("service.version", env!("CARGO_PKG_VERSION")),
            ("deployment.environment.name", app_channel()),
            ("os.type", std::env::consts::OS),
            ("host.arch", std::env::consts::ARCH),
        ]
        .into_iter()
        .map(|(k, v)| attribute(k, Attribute::StringValue(v.into())))
        .collect(),
        ..Default::default()
    };
    ExportLogsServiceRequest {
        resource_logs: vec![ResourceLogs {
            resource: Some(resource),
            scope_logs: vec![ScopeLogs {
                log_records: vec![record],
                ..Default::default()
            }],
            ..Default::default()
        }],
    }
    .encode_to_vec()
}
