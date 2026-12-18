//! AnonymX — riscrittura del frontend in Rust/WASM (primo traguardo).
//!
//! Architettura: stato unico in `App` (thread-local), azioni per delega
//! (`data-action` / `data-value`) e ricostruzione dell'albero DOM a ogni
//! cambiamento, con ripristino del focus e della posizione del cursore.
//!
//! In questa tappa funzionano davvero: scelta lingua (185 lingue del mondo,
//! default inglese), disclaimer, creazione/accesso a un archivio locale
//! cifrato con Argon2id + AES-256-GCM, modalità ospite, tema (preset,
//! personalizzazione, import/export), tenda di privacy, blocco automatico,
//! impostazioni lingua. La messaggistica (rete Signal/WebRTC, gruppi, plugin,
//! terminale chiuso) resta nel vecchio frontend TypeScript e va portata nelle
//! tappe successive: l'interfaccia lo dice esplicitamente.

mod dom;
mod i18n;
mod i18n_data;
mod icons;
mod screens;
mod store;
mod theme;
mod vault;
mod widgets;

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use wasm_bindgen::closure::Closure;
use wasm_bindgen::{JsCast, JsValue};
use web_sys::{Element, KeyboardEvent, MouseEvent};

use dom::{doc, win, El};
use store::now_ms;
use theme::Theme;
use vault::{AccountData, VaultError};

// ───────────────────────────── Tipi di stato ─────────────────────────────

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Language,
    Disclaimer,
    Auth,
    Main,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum AuthTab {
    Login,
    Create,
    Guest,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum CurtainMode {
    Off,
    Hidden,
    Blur,
}

impl CurtainMode {
    pub fn as_str(self) -> &'static str {
        match self {
            CurtainMode::Off => "off",
            CurtainMode::Hidden => "hidden",
            CurtainMode::Blur => "blur",
        }
    }
    fn parse(s: &str) -> Option<Self> {
        match s {
            "off" => Some(CurtainMode::Off),
            "hidden" => Some(CurtainMode::Hidden),
            "blur" => Some(CurtainMode::Blur),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum SettingsSection {
    Menu,
    Profile,
    Privacy,
    Security,
    Appearance,
    Language,
    Plugins,
    About,
}

impl SettingsSection {
    pub fn as_str(self) -> &'static str {
        match self {
            SettingsSection::Menu => "menu",
            SettingsSection::Profile => "profile",
            SettingsSection::Privacy => "privacy",
            SettingsSection::Security => "security",
            SettingsSection::Appearance => "appearance",
            SettingsSection::Language => "language",
            SettingsSection::Plugins => "plugins",
            SettingsSection::About => "about",
        }
    }
    fn parse(s: &str) -> Self {
        match s {
            "profile" => SettingsSection::Profile,
            "privacy" => SettingsSection::Privacy,
            "security" => SettingsSection::Security,
            "appearance" => SettingsSection::Appearance,
            "language" => SettingsSection::Language,
            "plugins" => SettingsSection::Plugins,
            "about" => SettingsSection::About,
            _ => SettingsSection::Menu,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Route {
    Chats,
    Requests,
    AddContact,
    GroupNew,
    Settings(SettingsSection),
}

impl Route {
    pub fn to_hash(&self) -> String {
        match self {
            Route::Chats => "#/".into(),
            Route::Requests => "#/requests".into(),
            Route::AddContact => "#/add".into(),
            Route::GroupNew => "#/group-new".into(),
            Route::Settings(SettingsSection::Menu) => "#/settings".into(),
            Route::Settings(sec) => format!("#/settings/{}", sec.as_str()),
        }
    }

    fn parse(hash: &str) -> Route {
        let clean = hash.trim_start_matches('#').trim_start_matches('/');
        let parts: Vec<&str> = clean.split('/').filter(|s| !s.is_empty()).collect();
        match parts.first().copied() {
            Some("requests") => Route::Requests,
            Some("add") => Route::AddContact,
            Some("group-new") => Route::GroupNew,
            Some("settings") => Route::Settings(parts.get(1).map(|s| SettingsSection::parse(s)).unwrap_or(SettingsSection::Menu)),
            _ => Route::Chats,
        }
    }
}

#[derive(Clone, Debug)]
pub enum SessionKind {
    Standard { username: String },
    Guest { token: String },
}

#[derive(Clone, Debug)]
pub struct Session {
    pub display_name: String,
    pub kind: SessionKind,
    pub created_at: f64,
}

impl Session {
    pub fn is_guest(&self) -> bool {
        matches!(self.kind, SessionKind::Guest { .. })
    }
    pub fn username(&self) -> Option<&str> {
        match &self.kind {
            SessionKind::Standard { username } => Some(username),
            SessionKind::Guest { .. } => None,
        }
    }
    /// Identificativo locale usato solo per disegnare l'avatar (non è un'identità di rete).
    pub fn local_seed(&self) -> String {
        match &self.kind {
            SessionKind::Standard { username } => format!("std:{username}"),
            SessionKind::Guest { token } => format!("guest:{}", &token[..token.len().min(16)]),
        }
    }
}

#[derive(Clone)]
pub struct Toast {
    pub id: u32,
    pub kind: &'static str,
    pub text: String,
}

#[derive(Clone)]
pub struct Confirm {
    pub title: String,
    pub text: String,
    pub confirm_label: String,
    pub yes_action: &'static str,
}

pub struct LoginState {
    pub username: String,
    pub password: String,
    pub remember: bool,
    pub show_password: bool,
}

pub struct CreateState {
    pub username: String,
    pub display_name: String,
    pub password: String,
    pub again: String,
    pub understood: bool,
    pub show_password: bool,
    pub show_again: bool,
}

pub struct GuestState {
    pub token: String,
}

pub struct SettingsUi {
    pub lang_query: String,
    pub draft: Theme,
    pub import_text: String,
    pub import_error: Option<String>,
    pub import_text_theme: Option<String>,
}

pub struct App {
    // Preferenze del dispositivo (localStorage)
    pub lang: Option<String>,
    pub ack: bool,
    pub theme: Theme,
    pub curtain_mode: CurtainMode,
    pub curtain_visible: bool,
    pub autolock: u32,
    pub server: String,
    pub remembered_user: String,

    // Onboarding
    pub picker_open: bool,
    pub picker_selected: String,
    pub picker_query: String,
    pub disclaimer_understood: bool,

    // Accesso
    pub auth_tab: AuthTab,
    pub login: LoginState,
    pub create: CreateState,
    pub guest: GuestState,
    pub server_input: String,
    pub auth_error: Option<String>,
    pub guest_error: Option<String>,
    pub guest_token_notice: Option<String>,
    /// Vero mentre Argon2id sta per partire: il calcolo blocca il thread grafico,
    /// quindi il render dell'avviso "un attimo…" viene prima lasciato dipingere.
    pub auth_busy: bool,

    // Sessione e navigazione
    pub session: Option<Session>,
    pub route: Route,
    pub confirm: Option<Confirm>,

    // Impostazioni
    pub settings: SettingsUi,

    // Avvisi
    pub toasts: Vec<Toast>,
    next_toast: u32,
}

// ───────────────────────────── Avvio e render ─────────────────────────────

thread_local! {
    static APP: RefCell<App> = RefCell::new(App::new());
}

pub fn mutate(f: impl FnOnce(&mut App)) {
    APP.with(|a| f(&mut a.borrow_mut()));
    render();
}

pub fn with_app<R>(f: impl FnOnce(&App) -> R) -> R {
    APP.with(|a| f(&a.borrow()))
}

fn capture_focus() -> Option<(String, Option<(u32, u32)>)> {
    let active = doc().active_element()?;
    let tag = active.tag_name();
    if tag != "INPUT" && tag != "TEXTAREA" {
        return None;
    }
    let id = active.get_attribute("id")?;
    if id.is_empty() {
        return None;
    }
    let sel = if tag == "INPUT" {
        let ty = dom::prop_str(&active, "type");
        let textual = matches!(ty.as_str(), "text" | "search" | "password" | "email" | "url" | "tel" | "");
        if textual {
            let s = dom::prop(&active, "selectionStart").and_then(|v| v.as_f64());
            let e = dom::prop(&active, "selectionEnd").and_then(|v| v.as_f64());
            match (s, e) {
                (Some(s), Some(e)) => Some((s as u32, e as u32)),
                _ => None,
            }
        } else {
            None
        }
    } else {
        let s = dom::prop(&active, "selectionStart").and_then(|v| v.as_f64());
        let e = dom::prop(&active, "selectionEnd").and_then(|v| v.as_f64());
        match (s, e) {
            (Some(s), Some(e)) => Some((s as u32, e as u32)),
            _ => None,
        }
    };
    Some((id, sel))
}

fn restore_focus(saved: Option<(String, Option<(u32, u32)>)>) {
    let Some((id, sel)) = saved else { return };
    let Some(el) = doc().get_element_by_id(&id) else { return };
    dom::focus(&el);
    if let Some((s, e)) = sel {
        let _ = js_sys::Reflect::set(&el, &JsValue::from_str("selectionStart"), &JsValue::from_f64(s as f64));
        let _ = js_sys::Reflect::set(&el, &JsValue::from_str("selectionEnd"), &JsValue::from_f64(e as f64));
    }
}

pub fn render() {
    let saved = capture_focus();
    let nodes = with_app(|app| app.view());
    let Some(root) = doc().get_element_by_id("app") else { return };
    root.set_inner_html("");
    for n in nodes {
        let _ = root.append_child(&n.node());
    }
    restore_focus(saved);
}

fn copy_text_async(text: String, ok_msg: &'static str, fail_msg: &'static str) {
    if text.is_empty() {
        return;
    }
    let clipboard = win().navigator().clipboard();
    let promise = clipboard.write_text(&text);
    wasm_bindgen_futures::spawn_local(async move {
        let ok = wasm_bindgen_futures::JsFuture::from(promise).await.is_ok();
        mutate(move |app| app.toast(if ok { ok_msg } else { fail_msg }, if ok { "ok" } else { "warn" }));
    });
}

#[wasm_bindgen::prelude::wasm_bindgen(start)]
pub fn start() -> Result<(), JsValue> {
    theme::apply_theme(&with_app(|a| a.theme.clone()));
    i18n::apply_document_language(&doc(), &with_app(|a| a.lang.clone().unwrap_or_default()));
    render();

    let d = doc();

    // Click (delega tramite [data-action])
    let on_click = Closure::<dyn FnMut(MouseEvent)>::new(move |e: MouseEvent| {
        let Some(target) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        let Ok(Some(el)) = target.closest("[data-action]") else { return };
        if el.tag_name() == "FORM" {
            return; // gestito da on_submit
        }
        let action = el.get_attribute("data-action").unwrap_or_default();
        let value = el.get_attribute("data-value").unwrap_or_default();
        handle_action(&action, &value);
    });
    d.add_event_listener_with_callback("click", on_click.as_ref().unchecked_ref())?;
    on_click.forget();

    // Input (testo, ricerca, range, colori)
    let on_input = Closure::<dyn FnMut(web_sys::Event)>::new(move |e: web_sys::Event| {
        let Some(target) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        let id = target.get_attribute("id").unwrap_or_default();
        if id.is_empty() {
            return;
        }
        let value = dom::prop_str(&target, "value");
        handle_input(&id, &value);
    });
    d.add_event_listener_with_callback("input", on_input.as_ref().unchecked_ref())?;
    on_input.forget();

    // Invio moduli (login, creazione account)
    let on_submit = Closure::<dyn FnMut(web_sys::Event)>::new(move |e: web_sys::Event| {
        e.prevent_default();
        let Some(target) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else { return };
        let action = target.get_attribute("data-action").unwrap_or_default();
        handle_action(&action, "");
    });
    d.add_event_listener_with_callback("submit", on_submit.as_ref().unchecked_ref())?;
    on_submit.forget();

    // Tastiera: Esc chiude il selettore lingua / i modali
    let on_key = Closure::<dyn FnMut(KeyboardEvent)>::new(move |e: KeyboardEvent| {
        if e.key() == "Escape" {
            handle_action("escape", "");
        }
    });
    d.add_event_listener_with_callback("keydown", on_key.as_ref().unchecked_ref())?;
    on_key.forget();

    // Tenda di privacy e blocco automatico
    let last_hidden: Rc<Cell<f64>> = Rc::new(Cell::new(0.0));

    let on_blur = Closure::<dyn FnMut(web_sys::FocusEvent)>::new(move |_e: web_sys::FocusEvent| {
        mutate(|app| {
            if app.curtain_mode == CurtainMode::Blur {
                app.curtain_visible = true;
            }
        });
    });
    win().add_event_listener_with_callback("blur", on_blur.as_ref().unchecked_ref())?;
    on_blur.forget();

    let on_focus = Closure::<dyn FnMut(web_sys::FocusEvent)>::new(move |_e: web_sys::FocusEvent| {
        mutate(|app| app.curtain_visible = false);
    });
    win().add_event_listener_with_callback("focus", on_focus.as_ref().unchecked_ref())?;
    on_focus.forget();

    let on_visibility = Closure::<dyn FnMut(web_sys::Event)>::new(move |_e: web_sys::Event| {
        let now = now_ms();
        if doc().hidden() {
            last_hidden.set(now);
            mutate(|app| {
                if app.curtain_mode != CurtainMode::Off {
                    app.curtain_visible = true;
                }
            });
        } else {
            let hidden_at = last_hidden.get();
            mutate(|app| {
                app.curtain_visible = false;
                let minutes = app.autolock;
                let elapsed = now - hidden_at;
                let standard = matches!(app.session.as_ref().map(|s| &s.kind), Some(SessionKind::Standard { .. }));
                if standard && minutes > 0 && hidden_at > 0.0 && elapsed >= f64::from(minutes) * 60_000.0 {
                    app.session = None;
                    app.route = Route::Chats;
                    app.toast("Bloccato automaticamente. Inserisci di nuovo la password.", "info");
                }
            });
        }
    });
    d.add_event_listener_with_callback("visibilitychange", on_visibility.as_ref().unchecked_ref())?;
    on_visibility.forget();

    // Cambio manuale dell'hash (tasto indietro/avanti)
    let on_hash = Closure::<dyn FnMut(web_sys::Event)>::new(move |_e: web_sys::Event| {
        let hash = win().location().hash().unwrap_or_default();
        mutate(|app| {
            if app.session.is_some() {
                let r = Route::parse(&hash);
                app.set_route(r);
            }
        });
    });
    win().add_event_listener_with_callback("hashchange", on_hash.as_ref().unchecked_ref())?;
    on_hash.forget();

    Ok(())
}

// ───────────────────────────── Azioni ─────────────────────────────

fn handle_action(action: &str, value: &str) {
    let v = value.to_string();
    match action {
        "noop" => {}
        "escape" => mutate(|app| {
            if app.confirm.is_some() {
                app.confirm = None;
            } else if app.picker_open && app.lang.is_some() {
                app.picker_open = false;
            }
        }),

        // Lingua
        "lang-pick" => mutate(move |app| app.picker_selected = v),
        "lang-continue" => mutate(|app| {
            let code = app.picker_selected.clone();
            app.set_language(&code);
        }),
        "lang-back" => mutate(|app| {
            if app.lang.is_some() {
                app.picker_open = false;
            }
        }),
        "open-language" => mutate(|app| {
            app.picker_open = true;
            app.picker_selected = app.lang.clone().unwrap_or_else(|| "en".into());
            app.picker_query.clear();
        }),
        "langset-pick" => mutate(move |app| {
            app.set_language(&v);
            let chosen = i18n::find_language(&v);
            app.toast(format!("{} ({})", chosen.native, chosen.english), "ok");
        }),

        // Disclaimer
        "disclaimer-toggle" => mutate(|app| app.disclaimer_understood = !app.disclaimer_understood),
        "disclaimer-accept" => mutate(|app| {
            if app.disclaimer_understood {
                app.ack = true;
                store::set("ax.ack.v1", &format!("{:.0}", now_ms()));
            }
        }),

        // Accesso
        "auth-tab" => mutate(move |app| {
            app.auth_tab = match v.as_str() {
                "create" => AuthTab::Create,
                "guest" => AuthTab::Guest,
                _ => AuthTab::Login,
            };
            app.auth_error = None;
            app.guest_error = None;
        }),
        "login-submit" => start_busy_auth(true),
        "login-reveal" => mutate(|app| app.login.show_password = !app.login.show_password),
        "login-remember" => mutate(|app| app.login.remember = !app.login.remember),
        "create-submit" => start_busy_auth(false),
        "create-reveal-pw" => mutate(|app| app.create.show_password = !app.create.show_password),
        "create-reveal-again" => mutate(|app| app.create.show_again = !app.create.show_again),
        "create-understood" => mutate(|app| app.create.understood = !app.create.understood),
        "copy-password" => {
            let pw = with_app(|app| app.create.password.clone());
            copy_text_async(
                pw,
                "Password copiata negli appunti.",
                "Impossibile copiare automaticamente: mostra la password con l'occhio e copiala.",
            );
        }
        "guest-submit" => mutate(|app| app.do_guest(None)),
        "guest-token-submit" => mutate(|app| {
            let t = app.guest.token.clone();
            app.do_guest(Some(t));
        }),
        "server-reset" => mutate(|app| {
            let d = default_server_url();
            app.set_server(&d);
            app.server_input = d;
        }),
        "guest-token-copy" => {
            let t = with_app(|app| app.guest_token_notice.clone().unwrap_or_default());
            copy_text_async(t, "Token copiato negli appunti.", "Impossibile copiare: selezionalo e copialo a mano.");
        }
        "guest-token-close" => mutate(|app| app.guest_token_notice = None),

        // Navigazione
        "nav" => mutate(move |app| {
            let r = match v.as_str() {
                "" | "/" | "chats" => Route::Chats,
                "requests" => Route::Requests,
                "add" => Route::AddContact,
                "group-new" => Route::GroupNew,
                "settings" => Route::Settings(SettingsSection::Menu),
                other => match other.strip_prefix("settings/") {
                    Some(sec) => Route::Settings(SettingsSection::parse(sec)),
                    None => Route::Chats,
                },
            };
            app.navigate(r, false);
        }),

        // Uscita / conferme
        "logout" => mutate(|app| app.ask_logout()),
        "confirm-yes" => mutate(|app| {
            let c = app.confirm.take();
            if let Some(c) = c {
                if c.yes_action == "signout" {
                    app.sign_out();
                }
            }
        }),
        "confirm-no" => mutate(|app| app.confirm = None),
        "curtain-dismiss" => mutate(|app| app.curtain_visible = false),
        "toast-x" => {
            let id: u32 = v.parse().unwrap_or(0);
            mutate(move |app| app.toasts.retain(|t| t.id != id));
        }

        // Tema
        "theme-preset" => mutate(move |app| {
            if let Some(p) = theme::presets().into_iter().find(|p| p.id == v) {
                app.set_theme(p.clone());
                app.settings.draft = p;
            }
        }),
        "theme-reset" => mutate(|app| {
            let d = theme::default_theme();
            app.set_theme(d.clone());
            app.settings.draft = d;
        }),
        "density" => mutate(move |app| {
            let d = if v == "compact" { theme::Density::Compact } else { theme::Density::Comfortable };
            app.draft_edit(|t| t.density = d);
        }),
        "theme-import-apply" => mutate(|app| match theme::parse_theme_str(app.settings.import_text.trim()) {
            Some(t) => {
                app.set_theme(t.clone());
                app.settings.draft = t.clone();
                app.settings.import_text.clear();
                app.settings.import_error = None;
                app.toast(format!("Tema «{}» applicato.", t.name), "ok");
            }
            None => {
                app.settings.import_error = Some(
                    "Tema non valido: servono nome, tre colori esadecimali (#RRGGBB), angoli 0–28, testo 0,85–1,4, densità e un contrasto sufficiente."
                        .into(),
                );
            }
        }),
        "copy-theme" => {
            let json = with_app(|app| theme::theme_json(&app.theme));
            copy_text_async(json, "Tema copiato.", "Impossibile copiare.");
        }

        // Privacy (preferenze del dispositivo)
        "curtain-mode" => mutate(move |app| {
            if let Some(m) = CurtainMode::parse(&v) {
                app.curtain_mode = m;
                store::set("ax.curtain", m.as_str());
                if m == CurtainMode::Off {
                    app.curtain_visible = false;
                }
            }
        }),
        "autolock" => mutate(move |app| {
            if let Ok(n) = v.parse::<u32>() {
                if [0, 1, 5, 15, 60].contains(&n) {
                    app.autolock = n;
                    store::set("ax.autolock", &n.to_string());
                }
            }
        }),
        _ => {}
    }
}

/// Argon2id (64 MiB, 3 passaggi) gira sul thread grafico e lo tiene occupato per qualche istante:
/// prima mostriamo lo stato "in corso" e disabilitiamo il pulsante, poi lasciamo dipingere il
/// browser (setTimeout) e solo dopo eseguiamo lo sblocco o la creazione dell'archivio.
fn start_busy_auth(login: bool) {
    if with_app(|app| app.auth_busy) {
        return;
    }
    mutate(|app| {
        app.auth_busy = true;
        app.auth_error = None;
    });
    let cb = Closure::once_into_js(move || {
        mutate(|app| {
            app.auth_busy = false;
            if login {
                app.do_login();
            } else {
                app.do_create();
            }
        });
    });
    let _ = win().set_timeout_with_callback_and_timeout_and_arguments_0(cb.unchecked_ref(), 60);
}

fn handle_input(id: &str, value: &str) {
    match id {
        "f-lang-search" => mutate(|app| app.picker_query = value.to_string()),
        "f-lsettings-search" => mutate(|app| app.settings.lang_query = value.to_string()),
        "f-login-user" => mutate(|app| {
            app.login.username = value.to_string();
            app.auth_error = None;
        }),
        "f-login-pass" => mutate(|app| {
            app.login.password = value.to_string();
            app.auth_error = None;
        }),
        "f-create-user" => mutate(|app| app.create.username = value.to_string()),
        "f-create-name" => mutate(|app| app.create.display_name = value.to_string()),
        "f-create-pass" => mutate(|app| {
            app.create.password = value.to_string();
            app.auth_error = None;
        }),
        "f-create-again" => mutate(|app| app.create.again = value.to_string()),
        "f-guest-token" => mutate(|app| {
            app.guest.token = value.to_string();
            app.guest_error = None;
        }),
        "f-server-url" => mutate(|app| app.server_input = value.to_string()),
        "f-theme-name" => mutate(|app| {
            let name = value.to_string();
            app.draft_edit_name(name);
        }),
        "f-theme-bg" => mutate(|app| {
            let c = value.to_uppercase();
            app.draft_edit(|t| t.bg = c);
        }),
        "f-theme-accent" => mutate(|app| {
            let c = value.to_uppercase();
            app.draft_edit(|t| t.accent = c);
        }),
        "f-theme-text" => mutate(|app| {
            let c = value.to_uppercase();
            app.draft_edit(|t| t.text = c);
        }),
        "f-theme-radius" => mutate(|app| {
            if let Ok(n) = value.parse::<f64>() {
                app.draft_edit(|t| t.radius = n);
            }
        }),
        "f-theme-scale" => mutate(|app| {
            if let Ok(n) = value.parse::<f64>() {
                app.draft_edit(|t| t.font_scale = n);
            }
        }),
        "f-theme-import" => mutate(|app| {
            app.settings.import_text = value.to_string();
            app.settings.import_error = None;
        }),
        _ => {}
    }
}

// ───────────────────────────── Logica di App ─────────────────────────────

pub fn default_server_url() -> String {
    let loc = win().location();
    let proto = loc.protocol().unwrap_or_else(|_| "http:".into());
    let host = loc.host().unwrap_or_default();
    format!("{}//{host}/ws", if proto == "https:" { "wss:" } else { "ws:" })
}

/// Controllo dell'indirizzo del server di segnalazione (ws:// solo in locale, wss:// altrove).
pub fn server_url_problem(url: &str) -> Option<String> {
    let u = url.trim();
    if u.is_empty() || u.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Some("Indirizzo non valido. Esempio: wss://esempio.org/ws".into());
    }
    let (scheme, rest) = if let Some(r) = u.strip_prefix("wss://") {
        ("wss", r)
    } else if let Some(r) = u.strip_prefix("ws://") {
        ("ws", r)
    } else {
        return Some("Deve iniziare con wss:// (oppure ws:// solo in locale).".into());
    };
    let hostport = rest.split('/').next().unwrap_or("");
    if hostport.is_empty() {
        return Some("Indirizzo non valido. Esempio: wss://esempio.org/ws".into());
    }
    let host = if hostport.starts_with('[') {
        hostport.split(']').next().map(|h| format!("{h}]")).unwrap_or_default()
    } else {
        hostport.split(':').next().unwrap_or("").to_string()
    };
    let local = host == "localhost" || host == "127.0.0.1" || host == "[::1]";
    if scheme == "ws" && !local {
        return Some("Fuori dal tuo computer serve una connessione cifrata: usa wss://.".into());
    }
    None
}

/// Regole di nome utente e password (identiche all'app TypeScript).
pub fn credential_problems(username: &str, password: &str) -> Vec<&'static str> {
    let mut problems = Vec::new();
    let u = username.trim();
    let u_ok = (3..=32).contains(&u.chars().count()) && u.chars().all(|c| c.is_alphanumeric() || c == '.' || c == '_' || c == '-');
    if !u_ok {
        problems.push("Il nome utente deve avere da 3 a 32 caratteri: lettere, numeri, punto, trattino o trattino basso.");
    }
    if password.chars().count() < 10 {
        problems.push("La password deve avere almeno 10 caratteri. Non esiste recupero: scegline una che ricorderai.");
    } else if !u.is_empty() && password.to_lowercase() == u.to_lowercase() {
        problems.push("La password non può essere uguale al nome utente.");
    } else {
        let uniq = password.chars().collect::<std::collections::BTreeSet<_>>().len();
        if !password.is_empty() && uniq < 4 {
            problems.push("La password è troppo ripetitiva.");
        }
    }
    problems
}

const GUEST_ADJECTIVES: &[&str] = &[
    "Sneaky", "Brave", "Silent", "Swift", "Clever", "Mighty", "Gentle", "Fuzzy", "Cosmic", "Shadow", "Crimson", "Golden", "Lucky", "Quiet",
    "Bold", "Frosty", "Sunny", "Velvet", "Silver", "Amber", "Jade", "Onyx", "Hidden", "Nimble", "Curious", "Lunar", "Solar", "Arctic", "Neon", "Calm",
];
const GUEST_ANIMALS: &[&str] = &[
    "Mouse", "Fox", "Owl", "Wolf", "Otter", "Falcon", "Panda", "Lynx", "Tiger", "Raven", "Badger", "Heron", "Gecko", "Moose", "Bison", "Koala",
    "Lemur", "Parrot", "Robin", "Seal", "Viper", "Yak", "Zebra", "Crane", "Eagle", "Finch", "Hare", "Kiwi", "Llama", "Orca",
];

pub const GUEST_TOKEN_LEN: usize = 75;

fn generate_guest_token() -> String {
    const BASE62: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let mut token = String::with_capacity(GUEST_TOKEN_LEN);
    for _ in 0..GUEST_TOKEN_LEN {
        let idx = store::random_below(BASE62.len() as u32) as usize;
        token.push(BASE62[idx] as char);
    }
    token
}

/// Accetta il token come l'utente lo incolla: con spazi, a capo o trattini di formattazione.
pub fn normalize_guest_token(input: &str) -> Option<String> {
    let cleaned: String = input.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
    if cleaned.len() == GUEST_TOKEN_LEN && cleaned.chars().all(|c| c.is_ascii_alphanumeric()) {
        Some(cleaned)
    } else {
        None
    }
}

/// Gruppi da 5 separati da trattini: più facile da trascrivere.
pub fn format_guest_token(token: &str) -> String {
    let chars: Vec<char> = token.chars().collect();
    chars.chunks(5).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join("-")
}

impl App {
    pub fn new() -> App {
        let lang = store::get("ax.lang").map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        let server = store::get("ax.server").unwrap_or_else(default_server_url);
        let curtain_mode = store::get("ax.curtain").as_deref().and_then(CurtainMode::parse).unwrap_or(CurtainMode::Hidden);
        let autolock = store::get("ax.autolock").and_then(|s| s.parse::<u32>().ok()).filter(|n| *n <= 240).unwrap_or(5);
        let the_theme = theme::load_theme();
        let remembered_user = store::get("ax.user").unwrap_or_default();
        let hash = win().location().hash().unwrap_or_default();
        App {
            lang,
            ack: store::get("ax.ack.v1").is_some(),
            theme: the_theme.clone(),
            curtain_mode,
            curtain_visible: false,
            autolock,
            server: server.clone(),
            remembered_user: remembered_user.clone(),
            picker_open: false,
            picker_selected: "en".into(),
            picker_query: String::new(),
            disclaimer_understood: false,
            auth_tab: AuthTab::Login,
            login: LoginState {
                username: remembered_user.clone(),
                password: String::new(),
                remember: !remembered_user.is_empty(),
                show_password: false,
            },
            create: CreateState {
                username: String::new(),
                display_name: String::new(),
                password: String::new(),
                again: String::new(),
                understood: false,
                show_password: false,
                show_again: false,
            },
            guest: GuestState { token: String::new() },
            server_input: server,
            auth_error: None,
            guest_error: None,
            guest_token_notice: None,
            auth_busy: false,
            session: None,
            route: Route::parse(&hash),
            confirm: None,
            settings: SettingsUi {
                lang_query: String::new(),
                draft: the_theme,
                import_text: String::new(),
                import_error: None,
                import_text_theme: None,
            },
            toasts: Vec::new(),
            next_toast: 1,
        }
    }

    // ── Lingua e tema ──

    pub fn t(&self, key: &str) -> &'static str {
        i18n::translate(self.lang.as_deref().unwrap_or("en"), key)
    }

    pub fn set_language(&mut self, code: &str) {
        let clean = if code.trim().is_empty() { "en" } else { code.trim() };
        store::set("ax.lang", clean);
        self.lang = Some(clean.to_string());
        self.picker_open = false;
        i18n::apply_document_language(&doc(), clean);
    }

    pub fn set_theme(&mut self, t: Theme) {
        theme::apply_theme(&t);
        theme::save_theme(&t);
        self.theme = t;
    }

    /// Modifica la bozza del tema personalizzato (stessa semantica di Appearance.tsx).
    pub fn draft_edit(&mut self, f: impl FnOnce(&mut Theme)) {
        let mut next = self.settings.draft.clone();
        if next.id != "personalizzato" {
            next.id = "personalizzato".into();
            next.name = "Personalizzato".into();
        }
        f(&mut next);
        self.apply_draft(next);
    }

    pub fn draft_edit_name(&mut self, name: String) {
        let mut next = self.settings.draft.clone();
        next.id = "personalizzato".into();
        next.name = name;
        self.apply_draft(next);
    }

    fn apply_draft(&mut self, next: Theme) {
        self.settings.draft = next.clone();
        if let Some(parsed) = theme::theme_from_struct(&next) {
            self.set_theme(parsed);
        }
    }

    pub fn set_server(&mut self, url: &str) {
        self.server = url.to_string();
        if url == default_server_url() {
            store::remove("ax.server");
        } else {
            store::set("ax.server", url);
        }
    }

    fn remember_user(&mut self, name: Option<String>) {
        match name {
            Some(n) if !n.is_empty() => {
                store::set("ax.user", &n);
                self.remembered_user = n;
            }
            _ => {
                store::remove("ax.user");
                self.remembered_user.clear();
            }
        }
    }

    // ── Avvisi ──

    pub fn toast(&mut self, text: impl Into<String>, kind: &'static str) {
        let id = self.next_toast;
        self.next_toast += 1;
        self.toasts.push(Toast { id, kind, text: text.into() });
        if self.toasts.len() > 4 {
            self.toasts.remove(0);
        }
        let cb = Closure::once_into_js(move || {
            mutate(move |app| app.toasts.retain(|t| t.id != id));
        });
        let _ = win().set_timeout_with_callback_and_timeout_and_arguments_0(cb.unchecked_ref(), 5000);
    }

    // ── Fase e navigazione ──

    pub fn phase(&self) -> Phase {
        if self.lang.is_none() || self.picker_open {
            Phase::Language
        } else if !self.ack {
            Phase::Disclaimer
        } else if self.session.is_none() {
            Phase::Auth
        } else {
            Phase::Main
        }
    }

    pub fn navigate(&mut self, r: Route, replace: bool) {
        self.set_route(r.clone());
        let hash = r.to_hash();
        let loc = win().location();
        let cur = loc.hash().unwrap_or_default();
        if replace {
            if let Ok(h) = win().history() {
                let _ = h.replace_state_with_url(&JsValue::NULL, "", Some(&hash));
            }
            self.route = r;
        } else if cur != hash {
            let _ = loc.set_hash(&hash);
        }
    }

    pub fn set_route(&mut self, r: Route) {
        if r == self.route {
            return;
        }
        self.confirm = None;
        match &r {
            Route::Settings(SettingsSection::Appearance) => {
                self.settings.draft = self.theme.clone();
                self.settings.import_error = None;
            }
            Route::Settings(SettingsSection::Language) => {
                self.settings.lang_query.clear();
            }
            _ => {}
        }
        self.route = r;
    }

    // ── Accesso ──

    fn enter_session(&mut self, s: Session) {
        self.session = Some(s);
        self.auth_error = None;
        self.guest_error = None;
        self.auth_busy = false;
        self.confirm = None;
        self.route = Route::Chats;
        self.navigate(Route::Chats, true);
    }

    pub fn do_login(&mut self) {
        let username = self.login.username.trim().to_string();
        let password = self.login.password.clone();
        if username.is_empty() || password.is_empty() {
            return;
        }
        self.auth_error = None;
        match vault::unlock(&username, &password) {
            Ok(data) => {
                let remember = self.login.remember;
                self.login.password.clear();
                self.remember_user(if remember { Some(data.username.clone()) } else { None });
                self.enter_session(Session {
                    display_name: data.display_name.clone(),
                    kind: SessionKind::Standard { username: data.username.clone() },
                    created_at: data.created_at,
                });
                self.toast(format!("Bentornato, {}.", display_name_or(&data.display_name, &data.username)), "ok");
            }
            Err(VaultError::Auth) => {
                self.auth_error = Some("Nome utente o password non validi.".into());
                self.login.password.clear();
            }
            Err(VaultError::Corrupt) => {
                self.auth_error = Some("I dati salvati su questo dispositivo risultano danneggiati.".into());
                self.login.password.clear();
            }
            Err(VaultError::Exists) => {}
        }
    }

    pub fn do_create(&mut self) {
        let username = self.create.username.trim().to_string();
        let password = self.create.password.clone();
        let problems = credential_problems(&username, &password);
        if !problems.is_empty() || password != self.create.again || !self.create.understood || username.is_empty() || password.is_empty() {
            return;
        }
        let display = theme::clean_name(&self.create.display_name, 40);
        let display = if display.is_empty() { username.clone() } else { display };
        self.auth_error = None;
        match vault::create(&username, &password, &display) {
            Ok(data) => {
                self.create = CreateState {
                    username: String::new(),
                    display_name: String::new(),
                    password: String::new(),
                    again: String::new(),
                    understood: false,
                    show_password: false,
                    show_again: false,
                };
                self.enter_session(Session {
                    display_name: data.display_name.clone(),
                    kind: SessionKind::Standard { username: data.username.clone() },
                    created_at: data.created_at,
                });
                self.toast("Account creato. L'archivio locale è cifrato con la tua password.", "ok");
            }
            Err(VaultError::Exists) => {
                self.auth_error = Some("Esiste già un account con questo nome utente su questo dispositivo.".into());
            }
            Err(_) => {
                self.auth_error = Some("Non è stato possibile salvare l'archivio cifrato su questo dispositivo.".into());
            }
        }
    }

    pub fn do_guest(&mut self, token: Option<String>) {
        let (tok, is_new) = match token {
            None => (generate_guest_token(), true),
            Some(raw) => match normalize_guest_token(&raw) {
                Some(t) => (t, false),
                None => {
                    self.guest_error = Some(format!(
                        "Token non valido: servono {GUEST_TOKEN_LEN} caratteri alfanumerici (con o senza trattini e spazi)."
                    ));
                    return;
                }
            },
        };
        let a = GUEST_ADJECTIVES[store::random_below(GUEST_ADJECTIVES.len() as u32) as usize];
        let b = GUEST_ANIMALS[store::random_below(GUEST_ANIMALS.len() as u32) as usize];
        let display_name = format!("{a} {b}");
        self.guest.token.clear();
        self.enter_session(Session {
            display_name,
            kind: SessionKind::Guest { token: tok.clone() },
            created_at: now_ms(),
        });
        if is_new {
            self.guest_token_notice = Some(format_guest_token(&tok));
        }
    }

    pub fn ask_logout(&mut self) {
        let guest = self.session.as_ref().map(|s| s.is_guest()).unwrap_or(false);
        if guest {
            self.confirm = Some(Confirm {
                title: "Uscire dall'account ospite?".into(),
                text: "Contatti e messaggi spariscono subito. Potrai rientrare con la stessa identità solo con il token ospite.".into(),
                confirm_label: "Esci".into(),
                yes_action: "signout",
            });
        } else {
            self.sign_out();
        }
    }

    pub fn sign_out(&mut self) {
        self.session = None;
        self.guest_token_notice = None;
        self.auth_busy = false;
        self.confirm = None;
        self.auth_tab = AuthTab::Login;
        self.login.password.clear();
        self.login.username = self.remembered_user.clone();
        self.route = Route::Chats;
        if let Ok(h) = win().history() {
            let _ = h.replace_state_with_url(&JsValue::NULL, "", Some("/"));
        }
        self.toast("Sessione chiusa.", "info");
    }

    // ── Vista ──

    pub fn view(&self) -> Vec<El> {
        let phase = self.phase();
        let mut out = Vec::new();
        let covered = self.curtain_visible;
        let mut root = El::new("div").class("app-root");
        if covered {
            root = root.attr("inert", "").attr("aria-hidden", "true");
        }
        root = match phase {
            Phase::Language => root.child(screens::language::picker(self)),
            Phase::Disclaimer => root.child(screens::disclaimer::screen(self)),
            Phase::Auth => root.child(screens::auth::screen(self)),
            Phase::Main => root.child(screens::shell::screen(self)),
        };
        out.push(root);

        if self.session.is_some() {
            if let Some(token) = &self.guest_token_notice {
                out.push(screens::auth::guest_token_modal(self, token));
            }
        }
        if let Some(c) = &self.confirm {
            out.push(widgets::confirm_modal(c));
        }
        out.push(widgets::toast_host(self));
        if covered {
            out.push(
                div_class("curtain")
                    .attr("role", "presentation")
                    .act("curtain-dismiss")
                    .child(
                        div_class("curtain-inner")
                            .child(icons::logo(64))
                            .child(El::new("span").text("AnonymX")),
                    ),
            );
        }
        out
    }
}

fn div_class(c: &str) -> El {
    El::new("div").class(c)
}

fn display_name_or(name: &str, fallback: &str) -> String {
    if name.trim().is_empty() {
        fallback.to_string()
    } else {
        name.to_string()
    }
}

#[allow(dead_code)]
fn _unused(_: AccountData) {}

fn main() {}
