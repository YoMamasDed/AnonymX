//! Accesso: entra (archivio locale cifrato), crea account, modalità ospite.
//! Stessi testi, stesse regole e stessa struttura dell'app TypeScript.

use crate::dom::{div, main_class, p, El};
use crate::i18n;
use crate::icons::{icon, logo};
use crate::widgets::{
    button, callout, field, icon_button, password_field, segmented, switch, text_input, InputOpts,
};
use crate::{credential_problems, default_server_url, server_url_problem, AuthTab, App};

pub fn screen(app: &App) -> El {
    let lang = app.lang.clone().unwrap_or_else(|| "en".into());
    let current = i18n::find_language(&lang);
    let t = |k: &str| app.t(k);

    let brand = div("brand")
        .style("justify-content", "space-between")
        .child(
            div("row").style("gap", "12px").child(logo(44)).child(
                div("")
                    .child(
                        El::new("h1")
                            .class("brand-name")
                            .text("Anonym")
                            .child(El::new("b").text("X")),
                    )
                    .child(p("tagline").text(t("auth.tagline"))),
            ),
        )
        .child(button("ghost", "sm", Some("globe"), current.native).act("open-language"));

    let tab_value = match app.auth_tab {
        AuthTab::Login => "login",
        AuthTab::Create => "create",
        AuthTab::Guest => "guest",
    };
    let tabs = segmented(
        &[("login", t("auth.login")), ("create", t("auth.create")), ("guest", t("auth.guest"))],
        tab_value,
        "auth-tab",
        "Modalità di accesso",
    );
    let form = match app.auth_tab {
        AuthTab::Login => login_form(app),
        AuthTab::Create => create_form(app),
        AuthTab::Guest => guest_form(app),
    };

    main_class("splash").child(
        div("panel")
            .child(brand)
            .child(tabs)
            .child(form)
            .child(server_field(app)),
    )
}

fn submit_btn(label: &str, enabled: bool, action: Option<&str>) -> El {
    let mut b = button("primary", "md", None, label)
        .add_class("btn-block")
        .attr("type", "submit");
    if let Some(a) = action {
        b = b.act(a);
    }
    if !enabled {
        b = b.attr("disabled", "");
    }
    b
}

fn login_form(app: &App) -> El {
    let t = |k: &str| app.t(k);
    let user = text_input(InputOpts {
        autocomplete: Some("username"),
        ..InputOpts::new("f-login-user", t("auth.username"), &app.login.username)
    });
    let pass = password_field(
        "f-login-pass",
        t("auth.password"),
        &app.login.password,
        app.login.show_password,
        "login-reveal",
        "current-password",
        None,
        app.auth_error.as_deref(),
        false,
    );
    let remember = switch(
        app.login.remember,
        "login-remember",
        t("auth.rememberUser"),
        Some(t("auth.rememberUserDesc")),
    );
    let ready = !app.login.username.trim().is_empty() && !app.login.password.is_empty() && !app.auth_busy;
    let mut form = El::new("form")
        .class("form")
        .attr("data-action", "login-submit")
        .child(user)
        .child(pass)
        .child(remember);
    if app.auth_busy {
        form = form.child(callout(
            "",
            "clock",
            div("").text("Sblocco dell'archivio cifrato… (Argon2id, qualche istante)"),
        ));
    }
    form.child(submit_btn(
        if app.auth_busy { "Sblocco in corso…" } else { t("auth.loginBtn") },
        ready,
        None,
    ))
}

fn create_form(app: &App) -> El {
    let t = |k: &str| app.t(k);
    let problems = credential_problems(app.create.username.trim(), &app.create.password);
    let username_err = if app.create.username.is_empty() {
        None
    } else {
        problems.iter().find(|p| p.starts_with("Il nome utente")).copied()
    };
    let pass_err = if app.create.password.is_empty() {
        None
    } else {
        problems.iter().find(|p| p.starts_with("La password")).copied()
    };
    let mismatch = !app.create.again.is_empty() && app.create.again != app.create.password;
    let ready = !app.create.username.trim().is_empty()
        && !app.create.password.is_empty()
        && problems.is_empty()
        && app.create.again == app.create.password
        && app.create.understood
        && !app.auth_busy;

    let username = text_input(InputOpts {
        autocomplete: Some("username"),
        hint: Some("Usato solo per sbloccare l'app su questo dispositivo. Gli altri ti trovano con il tuo ID."),
        error: username_err,
        ..InputOpts::new("f-create-user", t("auth.username"), &app.create.username)
    });
    let display = text_input(InputOpts {
        hint: Some("Quello che vedono i tuoi contatti. Puoi cambiarlo quando vuoi."),
        maxlength: Some(40),
        ..InputOpts::new("f-create-name", t("auth.displayName"), &app.create.display_name)
    });
    let pass = password_field(
        "f-create-pass",
        t("auth.password"),
        &app.create.password,
        app.create.show_password,
        "create-reveal-pw",
        "new-password",
        Some("Almeno 10 caratteri. Meglio una frase lunga."),
        pass_err,
        false,
    );
    let again = password_field(
        "f-create-again",
        t("auth.repeatPassword"),
        &app.create.again,
        app.create.show_again,
        "create-reveal-again",
        "new-password",
        None,
        if mismatch { Some("Le due password sono diverse.") } else { None },
        false,
    );
    let copy_row = div("row")
        .style("justify-content", "flex-end")
        .style("margin-top", "-6px")
        .child(button("ghost", "sm", Some("copy"), t("auth.copyPassword")).act("copy-password"));
    let warn = callout(
        "callout-warn",
        "alert",
        div("")
            .child(El::new("b").text("Nessun recupero."))
            .text(" Se dimentichi la password, l'account e le chat sono persi. Non c'è e-mail né numero a cui chiedere un ripristino."),
    );
    let understood = switch(
        app.create.understood,
        "create-understood",
        "Ho capito, ricorderò la password",
        None,
    );

    let mut form = El::new("form")
        .class("form")
        .attr("data-action", "create-submit")
        .child(username)
        .child(display)
        .child(pass);
    if !app.create.password.is_empty() {
        form = form.child(copy_row);
    }
    form = form.child(again);
    if let Some(e) = username_err {
        form = form.child(p("field-error").attr("role", "alert").text(e));
    }
    form = form.child(warn).child(understood);
    if let Some(e) = &app.auth_error {
        form = form.child(p("field-error").attr("role", "alert").text(e));
    }
    if app.auth_busy {
        form = form.child(callout(
            "",
            "clock",
            div("").text("Creazione dell'archivio cifrato… (Argon2id, qualche istante)"),
        ));
    }
    form.child(submit_btn(
        if app.auth_busy { "Creazione in corso…" } else { t("auth.createBtn") },
        ready,
        None,
    ))
}

fn guest_form(app: &App) -> El {
    let t = |k: &str| app.t(k);
    let ta = El::new("textarea")
        .id("f-guest-token")
        .class("input textarea")
        .attr("rows", "3")
        .attr("spellcheck", "false")
        .attr("autocomplete", "off")
        .attr("autocapitalize", "off")
        .text(&app.guest.token);
    let ta_field = field(
        "Token ospite",
        "f-guest-token",
        ta,
        Some("Con o senza trattini e spazi."),
        app.guest_error.as_deref(),
    );
    let mut enter = button("secondary", "md", None, "Rientra con il token")
        .add_class("btn-block")
        .act("guest-token-submit");
    if app.guest.token.trim().is_empty() {
        enter = enter.attr("disabled", "");
    }
    let details = El::new("details")
        .class("advanced")
        .flag("open", !app.guest.token.is_empty() || app.guest_error.is_some())
        .child(El::new("summary").child(icon("chevron", 14)).text(" Ho già un token"))
        .child(div("stack").child(ta_field).child(enter));

    div("form")
        .child(callout("", "info", div("").text(t("auth.guestCallout"))))
        .child(
            button("primary", "md", None, t("auth.guestBtn"))
                .add_class("btn-block")
                .act("guest-submit"),
        )
        .child(details)
}

fn server_field(app: &App) -> El {
    let d = default_server_url();
    let problem = server_url_problem(&app.server_input);
    let input = text_input(InputOpts {
        hint: Some("Il server inoltra i messaggi senza leggerli né salvarli."),
        error: problem.as_deref(),
        autocomplete: Some("off"),
        ..InputOpts::new("f-server-url", "Indirizzo del server", &app.server_input)
    });
    let mut stack = div("stack").child(input);
    if app.server_input != d {
        stack = stack.child(
            button("ghost", "sm", None, "Ripristina l'indirizzo predefinito").act("server-reset"),
        );
    }
    El::new("details")
        .class("advanced")
        .flag("open", app.server_input != d)
        .child(El::new("summary").child(icon("chevron", 14)).text(" Server di segnalazione"))
        .child(stack)
}

/// Modale mostrato una sola volta dopo la creazione di un account ospite.
pub fn guest_token_modal(_app: &App, token: &str) -> El {
    let body = div("stack")
        .style("gap", "12px")
        .child(div("").text(
            "Questo è il tuo token ospite. Senza password, è l'unico modo per rientrare con la stessa identità: salvalo adesso, non te lo mostreremo più.",
        ))
        .child(
            El::new("textarea")
                .class("input textarea code")
                .attr("rows", "4")
                .attr("readonly", "")
                .attr("spellcheck", "false")
                .attr("aria-label", "Token ospite")
                .text(token),
        )
        .child(div("row").child(button("secondary", "md", Some("copy"), "Copia token").act("guest-token-copy")));

    let modal = div("modal")
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("data-action", "noop")
        .child(
            div("modal-head")
                .child(El::new("h2").text("Token ospite"))
                .child(icon_button("x", "Chiudi", 18).act("guest-token-close")),
        )
        .child(div("modal-body").child(body))
        .child(
            div("modal-foot").child(
                button("primary", "md", None, "Ho salvato il token")
                    .add_class("btn-block")
                    .act("guest-token-close"),
            ),
        );
    div("modal-backdrop").attr("role", "presentation").act("noop").child(modal)
}
