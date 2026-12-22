// SPDX-License-Identifier: Apache-2.0
//! `extensions.ts`: extension namespaces (SPEC.md §7).

use alloc::string::String;
use alloc::vec::Vec;

use crate::json::{cmp_utf16, Json};

fn is_segment(segment: &str) -> bool {
    let b = segment.as_bytes();
    match b.first() {
        Some(c) if c.is_ascii_lowercase() => b[1..].iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-'),
        _ => false,
    }
}

/// Whether `ns` is a namespace (SPEC.md §7.1): two or more dot-separated
/// segments of lower-case ASCII letters, digits and hyphens, each starting
/// with a letter. (`isValidNamespace` of a value that is not a string is false.)
pub fn is_valid_namespace(ns: &str) -> bool {
    let mut segments = 0;
    for segment in ns.split('.') {
        if !is_segment(segment) {
            return false;
        }
        segments += 1;
    }
    segments >= 2
}

/// The namespace of a part stored under `extensions/<namespace>/`, if it is one.
pub fn namespace_from_path(path: &str) -> Option<&str> {
    // /^extensions\/([^/]+)\/./: the `.` is any character but a line terminator.
    let rest = path.strip_prefix("extensions/")?;
    let slash = rest.find('/')?;
    if slash == 0 {
        return None;
    }
    match rest[slash + 1..].chars().next() {
        None | Some('\n' | '\r' | '\u{2028}' | '\u{2029}') => None,
        Some(_) => Some(&rest[..slash]),
    }
}

/// What `collect_extensions_used` reads of a part.
#[derive(Clone, Copy, Debug)]
pub struct PartNamespace<'a> {
    pub path: &'a str,
    pub role: &'a str,
    /// `part.namespace`, when it is neither `undefined` nor `null`.
    pub namespace: Option<&'a str>,
}

/// Every extension namespace in a package: the keys of each `extensions`
/// member anywhere in the document and the metadata (without looking inside
/// extension data itself), and the namespaces of extension parts. Sorted (by
/// UTF-16 code units, as JavaScript sorts) and unique.
pub fn collect_extensions_used(document: &Json, metadata: &Json, parts: &[PartNamespace<'_>]) -> Vec<String> {
    let mut found: Vec<&str> = Vec::new();
    let mut stack: Vec<&Json> = alloc::vec![document, metadata];
    while let Some(value) = stack.pop() {
        match value {
            Json::Arr(items) => {
                for item in items {
                    if matches!(item, Json::Arr(_) | Json::Obj(_)) {
                        stack.push(item);
                    }
                }
            }
            Json::Obj(entries) => {
                for (key, member) in entries {
                    match member {
                        Json::Obj(namespaces) if key == "extensions" => found.extend(namespaces.iter().map(|(ns, _)| ns.as_str())),
                        Json::Arr(_) | Json::Obj(_) => stack.push(member),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    for part in parts {
        let ns = match part.namespace {
            Some(ns) => Some(ns),
            None if part.role == "extension" => namespace_from_path(part.path),
            None => None,
        };
        match ns {
            Some(ns) if !ns.is_empty() => found.push(ns),
            _ => {}
        }
    }
    found.sort_by(|a, b| cmp_utf16(a, b));
    found.dedup();
    found.into_iter().map(String::from).collect()
}

/// The namespaces a package requires a reader to understand to sew it as
/// intended (`manifest.extensionsRequired`, SPEC.md §2.4): its strings,
/// unique, in order. Empty when the member is absent or not an array.
pub fn required_extensions(manifest: &Json) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(Json::Arr(list)) = manifest.get("extensionsRequired") {
        for ns in list {
            if let Json::Str(ns) = ns {
                if !out.contains(ns) {
                    out.push(ns.clone());
                }
            }
        }
    }
    out
}

/// The namespaces in `manifest.extensionsRequired` that are not in
/// `understood` (SPEC.md §2.4).
pub fn unsupported_required_extensions(manifest: &Json, understood: &[&str]) -> Vec<String> {
    required_extensions(manifest).into_iter().filter(|ns| !understood.contains(&ns.as_str())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::parse;

    #[test]
    fn namespaces() {
        assert!(is_valid_namespace("com.example"));
        assert!(is_valid_namespace("a.b-1.c"));
        for bad in ["", "com", "com.", ".com", "Com.example", "com.1x", "com..x", "com.exa_mple"] {
            assert!(!is_valid_namespace(bad), "{}", bad);
        }
        assert_eq!(namespace_from_path("extensions/com.x/a.bin"), Some("com.x"));
        assert_eq!(namespace_from_path("extensions/com.x/"), None);
        assert_eq!(namespace_from_path("extensions//a"), None);
        assert_eq!(namespace_from_path("extensions/com.x/\n"), None);
        assert_eq!(namespace_from_path("extension/com.x/a"), None);
    }

    #[test]
    fn collects_from_document_metadata_and_parts() {
        let doc = parse(r#"{"objects":[{"extensions":{"b.b":{"extensions":{"not.seen":1}}}},[{"extensions":{"a.a":1}}]],"extensions":["x",{"extensions":{"c.c":1}}]}"#).unwrap();
        let meta = parse(r#"{"extensions":{"m.m":1}}"#).unwrap();
        let parts = [
            PartNamespace { path: "extensions/p.p/x", role: "extension", namespace: None },
            PartNamespace { path: "extensions/q.q/x", role: "asset", namespace: None },
            PartNamespace { path: "x", role: "asset", namespace: Some("n.n") },
        ];
        assert_eq!(collect_extensions_used(&doc, &meta, &parts), ["a.a", "b.b", "c.c", "m.m", "n.n", "p.p"]);
    }
}
