//! Avvertenza iniziale: i cinque fatti importanti su come funziona AnonymX.

use crate::dom::{div, main_class, p, El};
use crate::i18n;
use crate::icons::{icon, logo};
use crate::widgets::{brand_name, button, switch};
use crate::App;

const FACTS: [(&str, &str); 5] = [
    ("key", "f1"),
    ("alert", "f2"),
    ("wifi", "f3"),
    ("eyeOff", "f4"),
    ("shield", "f5"),
];

pub fn screen(app: &App) -> El {
    let lang = app.lang.clone().unwrap_or_else(|| "en".into());
    let current = i18n::find_language(&lang);
    let t = |k: &str| app.t(k);

    let brand = div("brand").style("justify-content", "space-between").child(
        div("row")
            .style("gap", "12px")
            .child(logo(44))
            .child(
                div("")
                    .child(brand_name())
                    .child(p("tagline").text(t("disclaimer.tagline"))),
            ),
    );
    let brand = brand.child(button("ghost", "sm", Some("globe"), current.native).act("open-language"));

    let heading = div("")
        .child(El::new("h1").text(t("disclaimer.title")))
        .child(p("muted").style("margin-top", "6px").text(t("disclaimer.sub")));

    let mut facts = div("facts");
    for (ic, n) in FACTS {
        let title = t(&format!("disclaimer.{n}.t"));
        let text = t(&format!("disclaimer.{n}.p"));
        facts = facts.child(
            div("fact").child(div("fact-icon").child(icon(ic, 20))).child(
                div("")
                    .child(El::new("h2").text(title))
                    .child(p("").text(text)),
            ),
        );
    }

    let understood = switch(
        app.disclaimer_understood,
        "disclaimer-toggle",
        t("disclaimer.understood"),
        Some(t("disclaimer.understoodDesc")),
    );

    let mut accept = button("primary", "md", None, t("disclaimer.accept"))
        .add_class("btn-block")
        .act("disclaimer-accept");
    if !app.disclaimer_understood {
        accept = accept.attr("disabled", "");
    }

    main_class("splash").child(
        div("panel")
            .child(brand)
            .child(heading)
            .child(facts)
            .child(understood)
            .child(accept),
    )
}
