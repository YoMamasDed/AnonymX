//! Guscio principale: due pannelli (elenco + contenuto) come nell'app TypeScript.
//! In questa tappa l'elenco chat è vuoto e le sezioni non ancora portate lo
//! dichiarano apertamente, senza finte funzionalità.

use crate::dom::{div, p, span, El};
use crate::icons::{icon, logo};
use crate::screens::settings;
use crate::widgets::{avatar, callout, connection_status, icon_button};
use crate::{App, Route};

pub fn screen(app: &App) -> El {
    let shell_class = if app.route == Route::Chats { "shell show-list" } else { "shell show-main" };
    let header = El::new("header").class("sr-only").child(El::new("h1").text("AnonymX"));
    let sidebar = El::new("aside").class("sidebar").child(sidebar_content(app));
    let main = El::new("main").class("main").child(content(app));
    div(shell_class).child(header).child(sidebar).child(main)
}

fn sidebar_content(app: &App) -> El {
    let Some(s) = &app.session else {
        return div("");
    };
    let is_guest = s.is_guest();
    let t = |k: &str| app.t(k);

    let me = El::new("button")
        .attr("type", "button")
        .class("me")
        .attr("aria-label", "Il mio profilo e le impostazioni")
        .act("nav")
        .val("settings/profile")
        .child(avatar(&s.local_seed(), 40))
        .child(
            span("me-text")
                .child(span("me-name truncate").text(&s.display_name))
                .child(connection_status("Solo locale", "off")),
        );

    let mut actions = div("row").style("gap", "0");
    actions = actions.child(icon_button("inbox", t("nav.requests"), 20).act("nav").val("requests"));
    if !is_guest {
        actions = actions.child(icon_button("users", t("nav.newGroup"), 20).act("nav").val("group-new"));
    }
    actions = actions.child(icon_button("plus", t("nav.addContact"), 20).act("nav").val("add"));
    actions = actions.child(icon_button("sliders", t("nav.settings"), 20).act("nav").val("settings"));

    let topbar = El::new("header").class("topbar").child(me).child(actions);

    let banner = div("callout callout-warn")
        .style("margin", "8px 12px")
        .style("font-size", "0.8rem")
        .style("align-items", "flex-start")
        .child(icon("info", 18))
        .child(
            div("")
                .child(El::new("b").text("Anteprima Rust/WASM."))
                .text(" Onboarding, archivio locale cifrato e impostazioni sono in Rust. La messaggistica (rete Signal/WebRTC, gruppi, plugin, terminale chiuso) non è ancora portata."),
        );

    let empty = div("empty")
        .child(div("empty-icon").child(icon("users", 30)))
        .child(p("empty-title").text("Nessuna conversazione"))
        .child(
            div("stack")
                .style("gap", "10px")
                .style("align-items", "center")
                .child(span("").text(
                    "In questa tappa non ci sono contatti né gruppi: il motore di messaggistica è ancora nel frontend TypeScript.",
                )),
        );

    let list = El::new("nav").class("chat-list").attr("aria-label", "Conversazioni").child(empty);

    div("").child(topbar).child(banner).child(list)
}

fn page_bar(title: &str, back_to: &str, back_always: bool) -> El {
    let mut back = icon_button("back", "Indietro", 20).act("nav").val(back_to);
    if !back_always {
        back = back.add_class("back");
    }
    El::new("header")
        .class("topbar")
        .child(back)
        .child(div("topbar-title").child(El::new("h2").class("truncate").text(title)))
}

fn content(app: &App) -> El {
    match &app.route {
        Route::Chats => placeholder(app),
        Route::Requests => page(
            page_bar(&app.t("nav.requests"), "", false),
            vec![not_ported_card(
                "Richieste di contatto",
                "Le richieste di contatto arrivano con il porting del motore di messaggistica cifrato (rete Signal). In questa tappa Rust funzionano onboarding, archivio locale cifrato e impostazioni.",
            )],
        ),
        Route::AddContact => page(
            page_bar(&app.t("nav.addContact"), "", false),
            vec![not_ported_card(
                "Aggiungi contatto",
                "Aggiungere un contatto richiede il motore di messaggistica e le chiavi di identità, ancora nel frontend TypeScript. Nessun contatto viene salvato finché il motore non sarà portato.",
            )],
        ),
        Route::GroupNew => page(
            page_bar(&app.t("nav.newGroup"), "", false),
            vec![not_ported_card(
                "Nuovo gruppo",
                "I gruppi cifrati end-to-end (canali, ruoli, sondaggi, reazioni, condivisione codice) sono ancora nel frontend TypeScript e saranno portati in una tappa successiva.",
            )],
        ),
        Route::Settings(sec) => settings::screen(app, *sec),
    }
}

pub fn page(bar: El, children: Vec<El>) -> El {
    div("").child(bar).child(
        div("page")
            .attr("tabindex", "0")
            .child(div("page-inner").kids(children)),
    )
}

pub fn not_ported_card(title: &str, text: &str) -> El {
    El::new("section")
        .class("card")
        .child(
            callout(
                "callout-warn",
                "info",
                div("")
                    .child(El::new("b").text(format!("{title}: non ancora portato in Rust.")))
                    .child(p("").style("margin-top", "6px").text(text)),
            ),
        )
}

fn placeholder(app: &App) -> El {
    let mut stack = div("stack")
        .style("align-items", "center")
        .style("gap", "10px")
        .child(logo(56))
        .child(p("").text(app.t("nav.pickConversation")));
    if let Some(s) = &app.session {
        if s.is_guest() {
            stack = stack.child(
                p("small muted")
                    .style("text-align", "center")
                    .text("Account ospite: nulla viene salvato su disco. Rientrando con lo stesso token ritroverai la stessa identità, quando il motore di rete sarà portato."),
            );
        }
    }
    div("placeholder").child(stack)
}
