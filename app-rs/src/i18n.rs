//! Traduzioni: 185 lingue del mondo, dizionari EN/IT completi e dizionari
//! parziali. Fallback: lingua corrente → dizionario parziale → inglese.

use web_sys::Document;

use crate::i18n_data::{Lang, EN, FEATURED_LANGUAGE_CODES, IT, PARTIAL_DICTS, WORLD_LANGUAGES};

fn base_of(code: &str) -> String {
    code.trim().to_lowercase().split('-').next().unwrap_or("en").to_string()
}

/// Cerca una lingua per codice (esatto, poi per base linguistica); fallback: inglese.
pub fn find_language(code: &str) -> &'static Lang {
    let c = code.trim().to_lowercase();
    if let Some(l) = WORLD_LANGUAGES.iter().find(|l| l.code.to_lowercase() == c) {
        return l;
    }
    let base = base_of(&c);
    if let Some(l) = WORLD_LANGUAGES.iter().find(|l| l.code.to_lowercase() == base) {
        return l;
    }
    &WORLD_LANGUAGES[0]
}

pub fn has_native_dictionary(code: &str) -> bool {
    let base = base_of(code);
    base == "it" || base == "en" || PARTIAL_DICTS.iter().any(|(c, _)| *c == base)
}

fn lookup(dict: &'static [(&'static str, &'static str)], key: &str) -> Option<&'static str> {
    dict.iter().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

pub fn translate(code: &str, key: &str) -> &'static str {
    let base = base_of(code);
    if base == "it" {
        if let Some(v) = lookup(IT, key) {
            return v;
        }
    } else if base != "en" {
        if let Some((_, dict)) = PARTIAL_DICTS.iter().find(|(c, _)| *c == base) {
            if let Some(v) = lookup(dict, key) {
                return v;
            }
        }
    }
    lookup(EN, key).unwrap_or("")
}

/// Aggiorna `<html lang dir>` della pagina.
pub fn apply_document_language(doc: &Document, code: &str) {
    let effective = if code.trim().is_empty() { "en" } else { code.trim() };
    let lang = find_language(effective);
    if let Some(html) = doc.document_element() {
        let _ = html.set_attribute("lang", &lang.code);
        let _ = html.set_attribute("dir", if lang.rtl { "rtl" } else { "ltr" });
    }
}

pub fn featured_languages() -> Vec<&'static Lang> {
    FEATURED_LANGUAGE_CODES
        .iter()
        .filter_map(|c| WORLD_LANGUAGES.iter().find(|l| l.code == *c))
        .collect()
}

/// Filtra le lingue per nome nativo, nome inglese o codice.
pub fn filter_languages(query: &str) -> Vec<&'static Lang> {
    let q = query.trim().to_lowercase();
    WORLD_LANGUAGES
        .iter()
        .filter(|l| {
            q.is_empty()
                || l.native.to_lowercase().contains(&q)
                || l.english.to_lowercase().contains(&q)
                || l.code.to_lowercase().contains(&q)
        })
        .collect()
}
