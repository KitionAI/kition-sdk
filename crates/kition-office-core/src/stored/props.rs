//! T10: document properties.

use serde::{Deserialize, Serialize};

/// A document's properties (File › Properties): the core properties, the company, and the custom
/// properties. Text members left empty are left out. Times are W3CDTF (`2026-12-05T09:30:00Z`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DocProps {
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub subject: String,
    /// The author (`dc:creator`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub author: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub keywords: String,
    /// The comments (`dc:description`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub comments: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub category: String,
    /// The company (the extended properties' `Company`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub company: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub created: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub modified: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub last_modified_by: String,
    /// The revision number (`cp:revision`); 0 when the document has none.
    #[serde(skip_serializing_if = "is_zero_u32")]
    pub revision: u32,
    /// The custom properties, in the document's order.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub custom: Vec<CustomProp>,
}

fn is_zero_u32(v: &u32) -> bool {
    *v == 0
}

/// A custom document property: its name, its type, and its value as text. `kind` is the OOXML
/// variant type (`lpwstr`, `i4`, `r8`, `bool`, `filetime`…), or `raw` when `value` is the
/// property's XML content kept as read (vectors, blobs).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProp {
    pub name: String,
    pub kind: String,
    pub value: String,
}
