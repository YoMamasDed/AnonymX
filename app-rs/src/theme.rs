//! Tema: stessi preset e stesse regole dell'app TypeScript. Un tema è solo
//! dati (colori esadecimali e numeri limitati), validati in modo rigido anche
//! quando arriva da un JSON incollato dall'utente.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use wasm_bindgen::JsCast;

use crate::dom::doc;
use crate::store;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Density {
    Comfortable,
    Compact,
}

#[derive(Clone, PartialEq, Debug, Serialize, Deserialize)]
pub struct Theme {
    pub id: String,
    pub name: String,
    pub bg: String,
    pub accent: String,
    pub text: String,
    pub radius: f64,
    #[serde(rename = "fontScale")]
    pub font_scale: f64,
    pub density: Density,
}

pub fn default_theme() -> Theme {
    Theme {
        id: "nero-deep".into(),
        name: "Nero Deep + Cyber Orange".into(),
        bg: "#000000".into(),
        accent: "#FF6600".into(),
        text: "#F2F2F2".into(),
        radius: 14.0,
        font_scale: 1.0,
        density: Density::Comfortable,
    }
}

pub fn presets() -> Vec<Theme> {
    let mk = |id: &str, name: &str, bg: &str, accent: &str, text: &str, radius: f64, font_scale: f64| Theme {
        id: id.into(),
        name: name.into(),
        bg: bg.into(),
        accent: accent.into(),
        text: text.into(),
        radius,
        font_scale,
        density: Density::Comfortable,
    };
    vec![
        default_theme(),
        mk("grafite", "Grafite", "#121315", "#FF8A3D", "#ECECEC", 12.0, 1.0),
        mk("notte", "Notte blu", "#050A16", "#4DA3FF", "#E8EEF9", 16.0, 1.0),
        mk("foresta", "Foresta", "#04100A", "#3DDC84", "#E6F2EA", 10.0, 1.0),
        mk("carta", "Carta (chiaro)", "#FAF7F2", "#E85D04", "#1B1B1B", 14.0, 1.0),
        mk("contrasto", "Alto contrasto", "#000000", "#FFD400", "#FFFFFF", 6.0, 1.1),
    ]
}

// ───────────────────────────── Colori ─────────────────────────────

pub fn is_hex(v: &str) -> bool {
    v.len() == 7 && v.starts_with('#') && v[1..].chars().all(|c| c.is_ascii_hexdigit())
}

pub fn hex_to_rgb(hex: &str) -> Option<[f64; 3]> {
    if !is_hex(hex) {
        return None;
    }
    let p = |a: usize, b: usize| f64::from(u8::from_str_radix(&hex[a..b], 16).unwrap_or(0));
    Some([p(1, 3), p(3, 5), p(5, 7)])
}

fn to_hex(rgb: [f64; 3]) -> String {
    let h = |n: f64| format!("{:02x}", n.round().clamp(0.0, 255.0) as u8);
    format!("#{}{}{}", h(rgb[0]), h(rgb[1]), h(rgb[2]))
}

/// Mescola `a` verso `b` della frazione `t` (0..1).
pub fn mix(a: &str, b: &str, t: f64) -> String {
    let (Some(x), Some(y)) = (hex_to_rgb(a), hex_to_rgb(b)) else {
        return a.to_string();
    };
    let mut out = [0.0; 3];
    for i in 0..3 {
        out[i] = x[i] + (y[i] - x[i]) * t;
    }
    to_hex(out)
}

fn channel(c: f64) -> f64 {
    let s = c / 255.0;
    if s <= 0.03928 {
        s / 12.92
    } else {
        ((s + 0.055) / 1.055).powf(2.4)
    }
}

pub fn luminance(hex: &str) -> f64 {
    let rgb = hex_to_rgb(hex).unwrap_or([0.0, 0.0, 0.0]);
    0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
}

pub fn contrast_ratio(a: &str, b: &str) -> f64 {
    let la = luminance(a);
    let lb = luminance(b);
    (la.max(lb) + 0.05) / (la.min(lb) + 0.05)
}

/// Nero o bianco, quello che si legge meglio sopra `bg`.
pub fn readable_on(bg: &str) -> String {
    if contrast_ratio(bg, "#000000") >= contrast_ratio(bg, "#FFFFFF") {
        "#000000".into()
    } else {
        "#FFFFFF".into()
    }
}

pub fn is_light(t: &Theme) -> bool {
    luminance(&t.bg) > 0.4
}

/// Un colore intermedio tra sfondo e testo che si legge (≥ `min`:1) anche sulle superfici più chiare/scure.
pub fn muted_text(bg: &str, text: &str, min: f64) -> String {
    let worst = mix(bg, text, 0.15);
    let mut t = 0.55;
    while t <= 1.0001 {
        let c = mix(bg, text, t);
        if contrast_ratio(&c, bg) >= min && contrast_ratio(&c, &worst) >= min {
            return c;
        }
        t += 0.03;
    }
    text.to_string()
}

/// L'accento usato come testo: se non contrasta abbastanza, si avvicina al colore del testo.
pub fn accent_text(bg: &str, accent: &str, text: &str, min: f64) -> String {
    let worst = mix(bg, text, 0.15);
    let mut t = 0.0;
    while t <= 1.0001 {
        let c = mix(accent, text, t);
        if contrast_ratio(&c, bg) >= min && contrast_ratio(&c, &worst) >= min {
            return c;
        }
        t += 0.05;
    }
    text.to_string()
}

pub fn derive_tokens(t: &Theme) -> Vec<(&'static str, String)> {
    let compact = t.density == Density::Compact;
    let light = is_light(t);
    vec![
        ("--bg", t.bg.clone()),
        ("--surface", mix(&t.bg, &t.text, 0.05)),
        ("--surface-2", mix(&t.bg, &t.text, 0.1)),
        ("--surface-3", mix(&t.bg, &t.text, 0.15)),
        ("--border", mix(&t.bg, &t.text, 0.16)),
        ("--text", t.text.clone()),
        ("--muted", muted_text(&t.bg, &t.text, 4.6)),
        ("--accent", t.accent.clone()),
        ("--accent-text", accent_text(&t.bg, &t.accent, &t.text, 4.6)),
        (
            "--accent-strong",
            mix(&t.accent, if light { "#000000" } else { "#FFFFFF" }, 0.14),
        ),
        ("--accent-soft", mix(&t.bg, &t.accent, 0.18)),
        ("--on-accent", readable_on(&t.accent)),
        ("--danger", if light { "#C62828" } else { "#FF5A5F" }.into()),
        ("--ok", if light { "#2E7D32" } else { "#3DDC84" }.into()),
        ("--warn", if light { "#B26A00" } else { "#FFC247" }.into()),
        ("--radius", format!("{}px", t.radius.round() as i32)),
        ("--radius-sm", format!("{}px", (t.radius * 0.55).round().max(2.0) as i32)),
        ("--font-scale", format!("{}", t.font_scale)),
        ("--gap", if compact { "8px" } else { "12px" }.into()),
        ("--row-pad", if compact { "8px" } else { "12px" }.into()),
        ("--scheme", if light { "light" } else { "dark" }.into()),
    ]
}

pub fn apply_theme(t: &Theme) {
    let document = doc();
    let Some(root) = document.document_element() else { return };
    let Some(html) = root.dyn_ref::<web_sys::HtmlElement>() else {
        return;
    };
    let style = html.style();
    let tokens = derive_tokens(t);
    for (k, v) in &tokens {
        let _ = style.set_property(k, v);
    }
    let scheme = if is_light(t) { "light" } else { "dark" };
    let _ = style.set_property("color-scheme", scheme);
    let _ = root.set_attribute("data-scheme", scheme);
    if let Ok(Some(meta)) = document.query_selector("meta[name=\"theme-color\"]") {
        let _ = meta.set_attribute("content", &t.bg);
    }
}

// ───────────────────────────── Validazione e salvataggio ─────────────────────────────

/// Ripulisce un nome: via caratteri di controllo e bidirezionali (che falsificano ciò che si legge).
pub fn clean_name(raw: &str, max_chars: usize) -> String {
    raw.chars()
        .filter(|c| {
            !c.is_control()
                && !matches!(
                    *c as u32,
                    0x200E | 0x200F | 0x202A..=0x202E | 0x2066..=0x2069
                )
        })
        .take(max_chars)
        .collect::<String>()
        .trim()
        .to_string()
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 40
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// Accetta soltanto un tema ben formato; qualunque altra cosa è scartata. Nessun campo extra passa.
pub fn parse_theme(raw: &Value) -> Option<Theme> {
    let o = raw.as_object()?;
    let name = clean_name(o.get("name")?.as_str()?, 40);
    let id_raw = o.get("id").and_then(|v| v.as_str()).unwrap_or("personalizzato");
    let id = if valid_id(id_raw) { id_raw } else { "personalizzato" };
    let bg = o.get("bg")?.as_str()?.to_uppercase();
    let accent = o.get("accent")?.as_str()?.to_uppercase();
    let text = o.get("text")?.as_str()?.to_uppercase();
    if name.is_empty() || !is_hex(&bg) || !is_hex(&accent) || !is_hex(&text) {
        return None;
    }
    let radius = o.get("radius")?.as_f64()?;
    if !radius.is_finite() || !(0.0..=28.0).contains(&radius) {
        return None;
    }
    let font_scale = o.get("fontScale")?.as_f64()?;
    if !font_scale.is_finite() || !(0.85..=1.4).contains(&font_scale) {
        return None;
    }
    let density = match o.get("density")?.as_str()? {
        "comfortable" => Density::Comfortable,
        "compact" => Density::Compact,
        _ => return None,
    };
    if contrast_ratio(&bg, &text) < 3.0 {
        return None;
    }
    Some(Theme {
        id: id.to_string(),
        name,
        bg,
        accent,
        text,
        radius: radius.round(),
        font_scale: (font_scale * 100.0).round() / 100.0,
        density,
    })
}

pub fn parse_theme_str(text: &str) -> Option<Theme> {
    let value: Value = serde_json::from_str(text).ok()?;
    parse_theme(&value)
}

pub fn theme_from_struct(t: &Theme) -> Option<Theme> {
    parse_theme(&serde_json::to_value(t).ok()?)
}

const KEY: &str = "ax.theme.v1";

pub fn load_theme() -> Theme {
    if let Some(raw) = store::get(KEY) {
        if let Some(t) = parse_theme_str(&raw) {
            return t;
        }
    }
    default_theme()
}

pub fn save_theme(t: &Theme) {
    if let Ok(s) = serde_json::to_string(t) {
        store::set(KEY, &s);
    }
}

pub fn theme_json(t: &Theme) -> String {
    serde_json::to_string_pretty(t).unwrap_or_else(|_| "{}".into())
}
