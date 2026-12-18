//! Scelta della lingua: schermata del primo avvio (e apribile da Disclaimer,
//! Accesso e Impostazioni) con tutte le lingue del mondo, ricerca, RTL e
//! dizionari parziali con fallback onesto all'inglese.

use crate::dom::{div, main_class, p, span, El};
use crate::i18n;
use crate::icons::{icon, logo};
use crate::widgets::{badge, brand_name, button, callout};
use crate::App;

pub fn picker(app: &App) -> El {
    let existing = app.lang.is_some();
    let selected = app.picker_selected.as_str();
    let current = i18n::find_language(selected);
    let tx = |k: &str| i18n::translate(selected, k);

    let brand = div("brand")
        .child(logo(44))
        .child(div("").child(brand_name()).child(p("tagline").text(tx("lang.changeAnytime"))));

    let heading = div("")
        .child(El::new("h1").text(tx("lang.title")))
        .child(p("muted").style("margin-top", "6px").text(tx("lang.subtitle")));

    let body = selector_body(selected, &app.picker_query, "lang-pick", "f-lang-search");

    let mut row = div("row").style("gap", "8px");
    if existing {
        row = row.child(
            button("secondary", "md", Some("back"), "")
                .attr("aria-label", "Indietro")
                .attr("title", "Indietro")
                .act("lang-back"),
        );
    }
    row = row.child(
        button("primary", "md", None, &format!("{} · {}", tx("lang.continue"), current.native))
            .add_class("btn-block")
            .act("lang-continue"),
    );

    main_class("splash").child(
        div("panel panel-wide")
            .child(brand)
            .child(heading)
            .child(body)
            .child(row),
    )
}

/// Corpo riutilizzato dal selettore (primo avvio / sovrapposizione) e da Impostazioni → Lingua.
fn selector_body(selected: &str, query: &str, pick_action: &str, search_id: &str) -> El {
    let tx = |k: &str| i18n::translate(selected, k);
    let active_code = i18n::find_language(selected).code.to_lowercase();

    let mut body = div("stack").style("gap", "14px");

    let search = div("lang-search")
        .child(icon("search", 16).attr("class", "lang-search-icon"))
        .child(
            El::new("input")
                .id(search_id)
                .class("input lang-search-input")
                .attr("type", "search")
                .attr("value", query)
                .attr("placeholder", tx("lang.search"))
                .attr("aria-label", tx("lang.search"))
                .attr("autocomplete", "off")
                .attr("spellcheck", "false"),
        );
    body = body.child(search);

    if !i18n::has_native_dictionary(selected) {
        body = body.child(callout("", "globe", span("").text(tx("lang.fallbackNote"))));
    }

    if query.trim().is_empty() {
        let mut chips = div("lang-featured");
        for l in i18n::featured_languages() {
            let is_sel = l.code.to_lowercase() == active_code;
            chips = chips.child(
                El::new("button")
                    .attr("type", "button")
                    .attr("aria-pressed", if is_sel { "true" } else { "false" })
                    .class(&format!("lang-chip{}", if is_sel { " is-active" } else { "" }))
                    .act(pick_action)
                    .val(l.code)
                    .child(span("lang-chip-native").text(l.native))
                    .child(span("lang-chip-en").text(l.english)),
            );
        }
        body = body.child(
            div("stack")
                .style("gap", "8px")
                .child(div("section-label").text(tx("lang.popular")))
                .child(chips),
        );
    }

    let filtered = i18n::filter_languages(query);
    let mut list = div("lang-list")
        .attr("role", "listbox")
        .attr("aria-label", tx("lang.all"));
    for l in &filtered {
        let is_sel = l.code.to_lowercase() == active_code;
        let mut meta = span("lang-row-meta");
        if l.rtl {
            meta = meta.child(badge("neutral", "RTL"));
        }
        meta = meta.child(span("lang-code").text(l.code));
        if is_sel {
            meta = meta.child(icon("check", 16).attr("class", "ok-icon"));
        }
        list = list.child(
            El::new("button")
                .attr("type", "button")
                .attr("role", "option")
                .attr("aria-selected", if is_sel { "true" } else { "false" })
                .class(&format!("lang-row{}", if is_sel { " is-active" } else { "" }))
                .act(pick_action)
                .val(l.code)
                .child(
                    span("lang-row-main")
                        .child(span("lang-row-native").text(l.native))
                        .child(span("lang-row-en").text(l.english)),
                )
                .child(meta),
        );
    }
    if filtered.is_empty() {
        list = list.child(
            div("muted")
                .style("padding", "18px")
                .style("text-align", "center")
                .style("font-size", "13.5px")
                .text("—"),
        );
    }

    body.child(
        div("stack")
            .style("gap", "8px")
            .child(div("section-label").text(format!("{} ({})", tx("lang.all"), filtered.len())))
            .child(list),
    )
}

/// Pannello Impostazioni → Lingua: cambia la lingua dell'app in qualsiasi momento.
pub fn settings_panel(app: &App) -> El {
    let code = app.lang.clone().unwrap_or_else(|| "en".into());
    let current = i18n::find_language(&code);
    let tx = |k: &str| i18n::translate(&code, k);
    let info = div("")
        .child(El::new("strong").text(current.native))
        .text(format!(" ({} · ", current.english))
        .child(El::new("code").text(current.code))
        .text(format!("). {}", tx("lang.changeAnytime")));

    div("stack")
        .style("gap", "16px")
        .child(callout("", "globe", info))
        .child(selector_body(&current.code, &app.settings.lang_query, "langset-pick", "f-lsettings-search"))
}
