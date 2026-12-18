//! Componenti di interfaccia riutilizzabili (stesse classi CSS dell'app TypeScript).

use crate::dom::{div, p, span, El};
use crate::icons::icon;
use crate::{App, Confirm};

pub fn button(variant: &str, size: &str, icon_name: Option<&str>, label: &str) -> El {
    let mut b = El::new("button")
        .attr("type", "button")
        .class(&format!("btn btn-{variant} btn-{size}"));
    if let Some(ic) = icon_name {
        b = b.child(icon(ic, if size == "sm" { 16 } else { 18 }));
    }
    if !label.is_empty() {
        b = b.child(span("").text(label));
    }
    b
}

pub fn icon_button(name: &str, label: &str, size: u32) -> El {
    El::new("button")
        .attr("type", "button")
        .class("icon-btn")
        .attr("aria-label", label)
        .attr("title", label)
        .child(icon(name, size))
}

/// Etichetta + controllo + errore oppure suggerimento.
pub fn field(label: &str, html_for: &str, control: El, hint: Option<&str>, error: Option<&str>) -> El {
    let mut f = div(if error.is_some() { "field has-error" } else { "field" });
    if !label.is_empty() {
        f = f.child(El::new("label").class("field-label").attr("for", html_for).text(label));
    }
    f = f.child(control);
    if let Some(e) = error {
        f = f.child(p("field-error").attr("role", "alert").text(e));
    } else if let Some(h) = hint {
        f = f.child(p("field-hint").text(h));
    }
    f
}

pub struct InputOpts<'a> {
    pub id: &'a str,
    pub label: &'a str,
    pub value: &'a str,
    pub kind: &'a str,
    pub autocomplete: Option<&'a str>,
    pub placeholder: Option<&'a str>,
    pub hint: Option<&'a str>,
    pub error: Option<&'a str>,
    pub maxlength: Option<u32>,
    pub disabled: bool,
}

impl<'a> InputOpts<'a> {
    pub fn new(id: &'a str, label: &'a str, value: &'a str) -> Self {
        InputOpts {
            id,
            label,
            value,
            kind: "text",
            autocomplete: None,
            placeholder: None,
            hint: None,
            error: None,
            maxlength: None,
            disabled: false,
        }
    }
}

pub fn text_input(o: InputOpts) -> El {
    let mut input = El::new("input")
        .id(o.id)
        .class("input")
        .attr("type", o.kind)
        .attr("value", o.value)
        .attr("autocomplete", o.autocomplete.unwrap_or("off"))
        .attr("autocapitalize", "off")
        .attr("spellcheck", "false");
    if o.kind == "search" || o.kind == "password" {
        input = input.attr("spellcheck", "false");
    }
    if let Some(ph) = o.placeholder {
        input = input.attr("placeholder", ph);
    }
    if let Some(ml) = o.maxlength {
        input = input.attr("maxlength", &ml.to_string());
    }
    if o.disabled {
        input = input.attr("disabled", "");
    }
    if o.error.is_some() {
        input = input.attr("aria-invalid", "true");
    }
    field(o.label, o.id, input, o.hint, o.error)
}

/// Campo password con pulsante occhio (mostra/nascondi).
#[allow(clippy::too_many_arguments)]
pub fn password_field(
    id: &str,
    label: &str,
    value: &str,
    shown: bool,
    toggle_action: &str,
    autocomplete: &str,
    hint: Option<&str>,
    error: Option<&str>,
    disabled: bool,
) -> El {
    let mut input = El::new("input")
        .id(id)
        .class("input")
        .attr("type", if shown { "text" } else { "password" })
        .attr("value", value)
        .attr("autocomplete", autocomplete)
        .attr("autocapitalize", "off")
        .attr("spellcheck", "false");
    if disabled {
        input = input.attr("disabled", "");
    }
    if error.is_some() {
        input = input.attr("aria-invalid", "true");
    }
    let eye = El::new("button")
        .attr("type", "button")
        .class("input-reveal")
        .attr("aria-label", if shown { "Nascondi" } else { "Mostra" })
        .act(toggle_action)
        .child(icon(if shown { "eyeOff" } else { "eye" }, 18));
    let wrap = div("input-wrap").child(input).child(eye);
    field(label, id, wrap, hint, error)
}

pub fn switch(checked: bool, action: &str, label: &str, description: Option<&str>) -> El {
    let label_id = format!("sw-{action}");
    let mut text = div("switch-text").child(El::new("label").class("switch-label").attr("for", &label_id).text(label));
    if let Some(d) = description {
        text = text.child(p("switch-desc").text(d));
    }
    div("switch-row").child(text).child(
        El::new("button")
            .id(&label_id)
            .attr("type", "button")
            .attr("role", "switch")
            .attr("aria-checked", if checked { "true" } else { "false" })
            .class(&format!("switch{}", if checked { " is-on" } else { "" }))
            .act(action)
            .child(span("switch-knob")),
    )
}

pub fn segmented(options: &[(&str, &str)], active: &str, action: &str, label: &str) -> El {
    let mut seg = div("segmented").attr("role", "radiogroup").attr("aria-label", label);
    for (value, text) in options {
        let is = *value == active;
        seg = seg.child(
            El::new("button")
                .attr("type", "button")
                .attr("role", "radio")
                .attr("aria-checked", if is { "true" } else { "false" })
                .class(&format!("seg{}", if is { " is-active" } else { "" }))
                .act(action)
                .val(value)
                .text(text),
        );
    }
    seg
}

pub fn badge(tone: &str, text: &str) -> El {
    span(&format!("badge badge-{tone}")).text(text)
}

/// Riquadro informativo: `kind` è "" (neutro), "callout-warn" oppure "callout-ok".
pub fn callout(kind: &str, icon_name: &str, content: El) -> El {
    let class = if kind.is_empty() { "callout".to_string() } else { format!("callout {kind}") };
    div(&class).child(icon(icon_name, 18)).child(content)
}

pub fn card(title: &str, icon_name: &str, children: Vec<El>) -> El {
    let mut c = El::new("section").class("card");
    if !title.is_empty() {
        c = c.child(div("card-title").child(icon(icon_name, 16)).child(El::new("span").text(title)));
    }
    c.kids(children)
}

/// Nome del marchio: Anonym<b>X</b>.
pub fn brand_name() -> El {
    div("brand-name").text("Anonym").child(El::new("b").text("X"))
}

/// Avatar di default: motivo geometrico simmetrico ricavato dall'identificativo (non rivela nulla della persona).
pub fn avatar(id: &str, size: u32) -> El {
    let hash = |round: u32| -> u32 {
        let mut h = 0x811c_9dc5u32 ^ round.wrapping_mul(0x9e37_79b1);
        for cu in id.encode_utf16() {
            h ^= cu as u32;
            h = h.wrapping_mul(0x0100_0193);
        }
        h
    };
    let a = hash(0);
    let b = hash(1);
    let c = hash(2);
    let hue = (a >> 4) % 360;
    let mut d = String::new();
    let mut bits = b ^ (c << 3);
    for row in 0..5 {
        for col in 0..3 {
            if bits & 1 == 1 {
                d.push_str(&format!("M{col} {row}h1v1h-1z"));
                if col < 2 {
                    d.push_str(&format!("M{} {row}h1v1h-1z", 4 - col));
                }
            }
            bits = (bits >> 1) | (bits << 31);
        }
    }
    let s = size.to_string();
    let px = format!("{size}px");
    icons_svg_identicon(&d, &s, &px, hue)
}

fn icons_svg_identicon(d: &str, size: &str, px: &str, hue: u32) -> El {
    El::svg("svg")
        .class("avatar avatar-identicon")
        .attr("viewBox", "-1.1 -1.1 7.2 7.2")
        .attr("width", size)
        .attr("height", size)
        .attr("aria-hidden", "true")
        .style("width", px)
        .style("height", px)
        .style("--hue", &hue.to_string())
        .child(El::svg("path").attr("d", d))
}

/// Stato della connessione (in questa tappa il motore di rete non è ancora collegato).
pub fn connection_status(label: &str, tone: &str) -> El {
    span(&format!("status status-{tone}"))
        .attr("role", "status")
        .child(span("status-dot"))
        .text(label)
}

pub fn toast_host(app: &App) -> El {
    let mut host = div("toasts").attr("aria-live", "polite").attr("aria-atomic", "false");
    for t in &app.toasts {
        let id = t.id.to_string();
        host = host.child(
            div(&format!("toast toast-{}", t.kind))
                .attr("role", if t.kind == "error" { "alert" } else { "status" })
                .child(span("").text(&t.text))
                .child(
                    El::new("button")
                        .attr("type", "button")
                        .class("toast-x")
                        .attr("aria-label", "Chiudi avviso")
                        .act("toast-x")
                        .val(&id)
                        .child(icon("x", 14)),
                ),
        );
    }
    host
}

/// Modale di conferma (stessa struttura di `Modal` + `confirmDialog`).
pub fn confirm_modal(c: &Confirm) -> El {
    let mut modal = div("modal").attr("role", "dialog").attr("aria-modal", "true").attr("data-action", "noop");
    modal = modal.child(
        div("modal-head")
            .child(El::new("h2").text(&c.title))
            .child(icon_button("x", "Chiudi", 18).act("confirm-no")),
    );
    modal = modal.child(div("modal-body").child(p("muted").text(&c.text)));
    modal = modal.child(
        div("modal-foot")
            .style("display", "flex")
            .style("justify-content", "flex-end")
            .style("gap", "8px")
            .child(button("secondary", "md", None, "Annulla").act("confirm-no"))
            .child(button("danger", "md", None, &c.confirm_label).act("confirm-yes")),
    );
    div("modal-backdrop").attr("role", "presentation").act("confirm-no").child(modal)
}

/// Piccolo riquadro di avviso "non ancora portato" usato nelle sezioni in arrivo.
#[allow(dead_code)]
pub fn not_ported(text: &str) -> El {
    callout("callout-warn", "info", div("").text(text))
}
