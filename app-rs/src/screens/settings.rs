//! Impostazioni: menu + sezioni. Funzionano davvero: Lingua (185 lingue),
//! Aspetto (tema), Privacy (tenda e blocco automatico). Le sezioni che
//! dipendono dal motore di messaggistica o dall'archivio completo lo dicono.

use wasm_bindgen::JsValue;

use crate::dom::{div, p, span, El};
use crate::i18n;
use crate::icons::icon;
use crate::screens::language;
use crate::screens::shell::{not_ported_card, page};
use crate::theme::{self, Theme};
use crate::widgets::{
    avatar, badge, button, callout, card, connection_status, field, icon_button, segmented, text_input, InputOpts,
};
use crate::{App, SettingsSection};

const SECTIONS: [(&str, &str, &str, &str); 7] = [
    ("profile", "settings.profile", "settings.profileSub", "user"),
    ("privacy", "settings.privacy", "settings.privacySub", "eyeOff"),
    ("security", "settings.security", "settings.securitySub", "lock"),
    ("appearance", "settings.appearance", "settings.appearanceSub", "palette"),
    ("language", "settings.language", "settings.languageSub", "globe"),
    ("plugins", "settings.plugins", "settings.pluginsSub", "box"),
    ("about", "settings.about", "settings.aboutSub", "info"),
];

pub fn screen(app: &App, section: SettingsSection) -> El {
    match section {
        SettingsSection::Menu => menu(app),
        other => section_page(app, other),
    }
}

fn back_bar(title: &str, back_to: &str, always: bool) -> El {
    let mut back = icon_button("back", "Indietro", 20).act("nav").val(back_to);
    if !always {
        back = back.add_class("back");
    }
    El::new("header")
        .class("topbar")
        .child(back)
        .child(div("topbar-title").child(El::new("h2").class("truncate").text(title)))
}

fn menu(app: &App) -> El {
    let Some(s) = &app.session else {
        return div("");
    };
    let t = |k: &str| app.t(k);
    let is_guest = s.is_guest();

    let sub = match s.username() {
        Some(u) => format!("@{u} · Solo locale"),
        None => "Account ospite · Solo locale".into(),
    };
    let mut profile_row = El::new("button")
        .attr("type", "button")
        .class("list-item")
        .act("nav")
        .val("settings/profile")
        .child(avatar(&s.local_seed(), 52))
        .child(
            span("list-item-text")
                .child(span("list-item-title").text(&s.display_name))
                .child(span("list-item-sub").text(sub)),
        );
    if is_guest {
        profile_row = profile_row.child(span("list-item-end").child(badge("warn", "Ospite")));
    }

    let mut items = Vec::new();
    for (id, title_key, sub_key, ic) in SECTIONS {
        let sub_text = if id == "language" {
            let current = i18n::find_language(app.lang.as_deref().unwrap_or("en"));
            format!("{} · {}", current.native, t(sub_key))
        } else {
            t(sub_key).to_string()
        };
        items.push(
            El::new("button")
                .attr("type", "button")
                .class("list-item")
                .act("nav")
                .val(&format!("settings/{id}"))
                .child(span("list-item-icon").child(icon(ic, 18)))
                .child(
                    span("list-item-text")
                        .child(span("list-item-title").text(t(title_key)))
                        .child(span("list-item-sub").text(sub_text)),
                )
                .child(span("list-item-end").child(icon("chevron", 18))),
        );
    }

    let logout_label = if is_guest { t("settings.logoutGuest") } else { t("settings.logout") };

    page(
        back_bar(t("settings.title"), "", false),
        vec![
            div("list-group").child(profile_row),
            div("list-group").kids(items),
            button("secondary", "md", Some("logout"), logout_label)
                .add_class("btn-block")
                .act("logout"),
        ],
    )
}

fn section_page(app: &App, section: SettingsSection) -> El {
    let meta = SECTIONS
        .iter()
        .find(|(id, ..)| *id == section.as_str())
        .copied()
        .unwrap_or(SECTIONS[0]);
    let lang = app.lang.clone().unwrap_or_else(|| "en".into());
    let body = match section {
        SettingsSection::Profile => profile_content(app),
        SettingsSection::Privacy => privacy_content(app),
        SettingsSection::Security => security_content(app),
        SettingsSection::Appearance => appearance_content(app),
        SettingsSection::Language => vec![language::settings_panel(app)],
        SettingsSection::Plugins => plugins_content(),
        SettingsSection::About => about_content(app, &lang),
        SettingsSection::Menu => vec![],
    };
    page(back_bar(app.t(meta.1), "settings", true), body)
}

fn kv(rows: Vec<(&str, El)>) -> El {
    let mut dl = El::new("dl").class("kv");
    for (k, v) in rows {
        dl = dl.child(div("kv-row").child(El::new("dt").text(k)).child(El::new("dd").child(v)));
    }
    dl
}

fn format_date(ms: f64, lang: &str) -> String {
    let d = js_sys::Date::new(&JsValue::from_f64(ms));
    let locale = if lang.trim().is_empty() { "en" } else { lang };
    String::from(d.to_locale_date_string(locale, &JsValue::UNDEFINED))
}

// ───────────────────────────── Profilo ─────────────────────────────

fn profile_content(app: &App) -> Vec<El> {
    let Some(s) = &app.session else {
        return vec![];
    };
    let lang = app.lang.clone().unwrap_or_else(|| "en".into());
    let rows = vec![
        ("Nome visualizzato", El::new("dd").text(&s.display_name)),
        (
            "Nome utente",
            El::new("dd").text(match s.username() {
                Some(u) => format!("@{u}"),
                None => "Ospite (nessun nome utente)".into(),
            }),
        ),
        ("Creato il", El::new("dd").text(format_date(s.created_at, &lang))),
        (
            "Archivio",
            El::new("dd").text(if s.is_guest() {
                "Solo memoria: chiudendo l'app non resta nulla"
            } else {
                "Locale, cifrato (Argon2id + AES-256-GCM)"
            }),
        ),
    ];
    vec![
        card("Profilo", "user", vec![kv(rows)]),
        El::new("section").class("card").child(not_ported_inner(
            "Modifica profilo",
            "Nome, bio e foto del profilo, e l'ID di rete (impronta Ed25519) arrivano quando sarà portato il motore di identità e messaggistica.",
        )),
    ]
}

fn not_ported_inner(title: &str, text: &str) -> El {
    div("").child(
        callout(
            "callout-warn",
            "info",
            div("")
                .child(El::new("b").text(format!("{title}: non ancora portato in Rust.")))
                .child(p("").style("margin-top", "6px").text(text)),
        ),
    )
}

// ───────────────────────────── Privacy ─────────────────────────────

fn privacy_content(app: &App) -> Vec<El> {
    let guest = app.session.as_ref().map(|s| s.is_guest()).unwrap_or(false);
    let mut out = Vec::new();

    out.push(card(
        "Tenda di privacy",
        "eyeOff",
        vec![
            segmented(
                &[("off", "Mai"), ("hidden", "In secondo piano"), ("blur", "Anche senza focus")],
                app.curtain_mode.as_str(),
                "curtain-mode",
                "Tenda di privacy",
            ),
            p("small muted").text(
                "Nasconde le chat quando cambi app o passi a un'altra finestra: l'anteprima nelle app recenti mostra solo il logo. Toccando la tenda torni all'app.",
            ),
            callout(
                "callout-warn",
                "alert",
                div("").text("Da browser non è possibile bloccare gli screenshot: questa opzione copre solo le anteprime."),
            ),
        ],
    ));

    if !guest {
        out.push(card(
            "Blocco automatico",
            "lock",
            vec![
                segmented(
                    &[("0", "Mai"), ("1", "1 min"), ("5", "5 min"), ("15", "15 min"), ("60", "1 ora")],
                    &app.autolock.to_string(),
                    "autolock",
                    "Blocco automatico",
                ),
                p("small muted").text(
                    "Dopo questo tempo in secondo piano l'app si blocca e richiede di nuovo la password per sbloccare l'archivio cifrato.",
                ),
            ],
        ));
    }

    out.push(card(
        "Messaggi e allegati",
        "inbox",
        vec![not_ported_inner(
            "Controlli sulle conversazioni",
            "Chi può scriverti, account ospite, download automatico degli allegati e relay TURN sono impostazioni dell'account salvate nell'archivio del motore: arriveranno con il porting della messaggistica.",
        )],
    ));
    out
}

// ───────────────────────────── Sicurezza ─────────────────────────────

fn security_content(_app: &App) -> Vec<El> {
    let li = |text: &str| El::new("li").text(text);
    vec![
        card(
            "Archivio locale cifrato",
            "shieldCheck",
            vec![
                El::new("ul")
                    .class("stack small")
                    .style("gap", "8px")
                    .child(li("La password non viene mai salvata: serve a ricavare la chiave con Argon2id (64 MiB di memoria, 3 passaggi, 1 thread)."))
                    .child(li("I dati dell'account sono cifrati con AES-256-GCM, nonce casuale di 12 byte e AAD che lega intestazione e nome utente."))
                    .child(li("Nel browser restano in chiaro solo nome utente, parametri, sale, nonce e testo cifrato. Password sbagliata e utente inesistente danno lo stesso errore."))
                    .child(li("In questa tappa l'archivio contiene solo i dati base dell'account; contatti, messaggi e chiavi Signal saranno cifrati nello stesso modo quando il motore sarà portato.")),
            ],
        ),
        El::new("section").class("card").child(not_ported_inner(
            "Cambio password, autodistruzione e cancellazione account",
            "Richiedono l'archivio completo multi-record (IndexedDB) con rotazione delle chiavi: arriveranno con il porting del caveau e del motore.",
        )),
    ]
}

// ───────────────────────────── Aspetto ─────────────────────────────

fn color_field(label: &str, id: &str, value: &str) -> El {
    let input = El::new("input")
        .id(id)
        .class("input")
        .attr("type", "color")
        .attr("value", &value.to_lowercase())
        .attr("aria-label", label);
    field(label, id, input, None, None)
}

fn theme_card(t: &Theme, active: bool) -> El {
    let preview = div("theme-preview")
        .style("background", &t.bg)
        .child(El::new("i").style("background", &t.accent))
        .child(El::new("i").style("background", &t.text).style("opacity", "0.35"));
    El::new("button")
        .attr("type", "button")
        .attr("aria-pressed", if active { "true" } else { "false" })
        .class(&format!("theme-card{}", if active { " is-active" } else { "" }))
        .act("theme-preset")
        .val(&t.id)
        .child(preview)
        .child(El::new("span").text(&t.name))
}

fn textarea(id: &str, class: &str, value: &str, rows: u32, placeholder: Option<&str>, readonly: bool) -> El {
    let mut ta = El::new("textarea")
        .id(id)
        .class(class)
        .attr("rows", &rows.to_string())
        .attr("spellcheck", "false")
        .attr("autocapitalize", "off");
    if readonly {
        ta = ta.attr("readonly", "");
    }
    if let Some(ph) = placeholder {
        ta = ta.attr("placeholder", ph);
    }
    ta.text(value)
}

fn appearance_content(app: &App) -> Vec<El> {
    let current = &app.theme;
    let draft = &app.settings.draft;
    let contrast = theme::contrast_ratio(&draft.bg, &draft.text);
    let readable = contrast >= 3.0;

    // ── Temi ──
    let mut grid = div("theme-grid");
    for t in theme::presets() {
        grid = grid.child(theme_card(&t, current.id == t.id && current.name == t.name));
    }
    let themes = card("Temi", "palette", vec![grid]);

    // ── Personalizza ──
    let name_input = text_input(InputOpts {
        maxlength: Some(40),
        ..InputOpts::new("f-theme-name", "Nome del tema", &draft.name)
    });
    let colors = div("color-row")
        .child(color_field("Primario (sfondo)", "f-theme-bg", &draft.bg))
        .child(color_field("Accento", "f-theme-accent", &draft.accent))
        .child(color_field("Testo", "f-theme-text", &draft.text));

    let radius = El::new("input")
        .id("f-theme-radius")
        .attr("type", "range")
        .attr("min", "0")
        .attr("max", "28")
        .attr("step", "1")
        .attr("value", &format!("{}", draft.radius.round() as i32))
        .attr("aria-label", "Arrotondamento");
    let radius_field = field(&format!("Angoli arrotondati: {}px", draft.radius.round() as i32), "f-theme-radius", radius, None, None);

    let scale = El::new("input")
        .id("f-theme-scale")
        .attr("type", "range")
        .attr("min", "0.85")
        .attr("max", "1.4")
        .attr("step", "0.05")
        .attr("value", &format!("{}", draft.font_scale))
        .attr("aria-label", "Dimensione del testo");
    let scale_field = field(
        &format!("Dimensione del testo: {}%", (draft.font_scale * 100.0).round() as i32),
        "f-theme-scale",
        scale,
        None,
        None,
    );

    let density = segmented(
        &[("comfortable", "Comoda"), ("compact", "Compatta")],
        match draft.density {
            theme::Density::Comfortable => "comfortable",
            theme::Density::Compact => "compact",
        },
        "density",
        "Densità",
    );

    let mut customize_children = vec![name_input, colors];
    if !readable {
        customize_children.push(p("field-error").attr("role", "alert").text(format!(
            "Il testo non contrasta abbastanza con lo sfondo ({:.1}:1, ne servono almeno 3:1): non lo applico.",
            contrast
        )));
    }
    customize_children.push(radius_field);
    customize_children.push(scale_field);
    customize_children.push(density);
    customize_children.push(
        button("ghost", "md", Some("refresh"), "Ripristina Nero Deep + Cyber Orange").act("theme-reset"),
    );
    let customize = card("Personalizza", "sliders", vec![div("form").kids(customize_children)]);

    // ── Esporta e importa ──
    let json = theme::theme_json(current);
    let export_area = textarea("f-theme-export", "input textarea code", &json, 9, None, true);
    let import_placeholder = r##"{"name":"…","bg":"#000000","accent":"#FF6600","text":"#F2F2F2","radius":14,"fontScale":1,"density":"comfortable"}"##;
    let import_area = textarea("f-theme-import", "input textarea code", &app.settings.import_text, 6, Some(import_placeholder), false);
    let import_field = field("Importa un tema", "f-theme-import", import_area, None, app.settings.import_error.as_deref());
    let mut import_btn = button("secondary", "md", None, "Importa e applica").act("theme-import-apply");
    if app.settings.import_text.trim().is_empty() {
        import_btn = import_btn.attr("disabled", "");
    }
    let transfer = card(
        "Esporta e importa",
        "download",
        vec![div("form")
            .child(p("small muted").text(
                "Copia il codice qui sotto per condividere il tema, oppure incollane uno per applicarlo. Il tema viene validato prima di essere applicato.",
            ))
            .child(field("Tema attuale", "f-theme-export", export_area, None, None))
            .child(div("row").child(button("secondary", "md", Some("copy"), "Copia").act("copy-theme")))
            .child(import_field)
            .child(import_btn)],
    );

    vec![themes, customize, transfer]
}

// ───────────────────────────── Plugin ─────────────────────────────

fn plugins_content() -> Vec<El> {
    vec![not_ported_card(
        "Plugin",
        "L'host dei plugin (esecuzione in Worker isolato senza rete, filtri in entrata/uscita, installazione locale) è ancora nel frontend TypeScript. Qui non viene eseguito alcun codice di terze parti.",
    )]
}

// ───────────────────────────── Informazioni ─────────────────────────────

const LIMITS_TEXT: [&str; 11] = [
    "Per consegnare i messaggi dovete essere entrambi online: il server non salva nulla. Se l'altro è offline il messaggio aspetta qui finché l'app resta aperta.",
    "Niente notifiche push: richiederebbero un servizio esterno.",
    "Il server vede solo chi è connesso e la dimensione del traffico, mai il contenuto. Un invio a un contatto offline viene scartato senza risposte.",
    "Allegati e chiamate vanno direttamente da dispositivo a dispositivo, senza passare da server relay. L'altra persona può vedere il tuo IP (se vuoi nasconderlo agli Amici puoi attivare il relay in Impostazioni → Privacy).",
    "Chiamate solo vocali. Su telefono il microfono può spegnersi se l'app va in secondo piano.",
    "Le foto vengono ripulite dai metadati prima dell'invio; video e file no.",
    "Da browser non si possono bloccare gli screenshot. Le foto «una sola volta» spariscono dopo l'apertura, ma non impediscono di salvare lo schermo.",
    "I gruppi cifrati funzionano con canali multipli, ruoli, sondaggi, reazioni e risposte. Tutto viene cifrato direttamente verso ogni membro: il server non sa nemmeno che il gruppo esiste.",
    "La cifratura usa un'implementazione non ufficiale del protocollo Signal senza audit esterno: progetto sperimentale, non adatto a dati critici.",
    "Non c'è recupero della password: se la perdi, account e chat non si possono recuperare.",
    "Un account standard si può aprire in una sola scheda alla volta.",
];

const WORKS_NOW: [&str; 7] = [
    "Scelta della lingua all'avvio tra 185 lingue del mondo (default inglese, RTL automatico), cambio lingua dalle Impostazioni.",
    "Avvertenza iniziale con i cinque fatti importanti e presa d'atto esplicita.",
    "Creazione e accesso a un archivio locale cifrato con Argon2id (64 MiB, 3 passaggi) + AES-256-GCM, salvato nel browser.",
    "Modalità ospite: identità casuale, token di 75 caratteri mostrato una sola volta, nulla salvato su disco.",
    "Tema: preset, colori personalizzati con controllo del contrasto, angoli, scala del testo, densità, import/export con validazione.",
    "Tenda di privacy (in secondo piano / anche senza focus) e blocco automatico dopo inattività in background.",
    "Schermate di accesso, guscio e impostazioni riscritte in Rust/WASM con le stesse classi CSS dell'app TypeScript.",
];

fn about_content(app: &App, lang: &str) -> Vec<El> {
    let Some(s) = &app.session else {
        return vec![];
    };
    let version = env!("CARGO_PKG_VERSION");

    let app_card = card(
        "App",
        "download",
        vec![p("small muted").text(format!(
            "AnonymX {version}, frontend Rust/WASM. Per installarla come app: menu di Chrome o Edge → «Installa AnonymX» (PC) oppure «Installa app» (Android). L'uso offline (service worker) arriva con il porting del guscio PWA."
        ))],
    );

    let info = card(
        "AnonymX",
        "info",
        vec![kv(vec![
            ("Versione", El::new("dd").text(format!("{version} (Rust/WASM)"))),
            ("Licenza", El::new("dd").text("AGPL-3.0-or-later")),
            (
                "Account",
                El::new("dd").text(if s.is_guest() {
                    "Ospite (solo memoria)"
                } else {
                    "Standard (archivio locale cifrato)"
                }),
            ),
            ("Frontend", El::new("dd").text("Rust + WebAssembly (wasm-bindgen), niente JavaScript di framework")),
            (
                "Motore di messaggistica",
                El::new("dd").text("Non ancora portato: resta nel frontend TypeScript 0.3.0"),
            ),
            ("Server di segnalazione", El::new("dd").class("mono small").text(&app.server)),
            (
                "Connessione",
                El::new("dd").child(connection_status("Solo locale", "off")),
            ),
        ])],
    );

    let li = |text: &str| El::new("li").text(text);
    let how = card(
        "Come funziona",
        "shield",
        vec![El::new("ul")
            .class("stack small")
            .style("gap", "8px")
            .child(li("Messaggi cifrati end-to-end (protocollo Signal): il server inoltra senza poter leggere."))
            .child(li("Chiavi e chat restano solo su questo dispositivo, protette dalla tua password."))
            .child(li("Il server tiene le connessioni solo in memoria e non salva log né messaggi."))
            .child(li("Allegati e chiamate viaggiano cifrati direttamente tra i due dispositivi."))
            .child(li("Ogni livello di fiducia viene applicato da chi riceve."))],
    );

    let mut now_list = El::new("ul").class("stack small").style("gap", "8px");
    for w in WORKS_NOW {
        now_list = now_list.child(li(w));
    }
    let works_now = card("Cosa funziona in questa tappa", "shieldCheck", vec![now_list]);

    let mut limits = El::new("ul").class("stack small").style("gap", "8px");
    for l in LIMITS_TEXT {
        limits = limits.child(li(l));
    }
    let limits_card = card(
        "Cose da sapere",
        "alert",
        vec![
            p("small muted").text("Limiti dichiarati dell'app completa (frontend TypeScript 0.3.0 + server di segnalazione), validi anche per la versione Rust quando il motore sarà portato:"),
            limits,
        ],
    );

    let _ = lang;
    vec![app_card, info, how, works_now, limits_card]
}
