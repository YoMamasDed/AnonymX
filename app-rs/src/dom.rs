use wasm_bindgen::JsCast;
use web_sys::{Document, Element, HtmlElement, Node, Window};

pub fn win() -> Window {
    web_sys::window().expect("window")
}

pub fn doc() -> Document {
    win().document().expect("document")
}

const SVG_NS: &str = "http://www.w3.org/2000/svg";

pub struct El {
    el: Element,
}

impl El {
    pub fn new(tag: &str) -> Self {
        El { el: doc().create_element(tag).expect("create_element") }
    }

    pub fn svg(tag: &str) -> Self {
        El {
            el: doc()
                .create_element_ns(Some(SVG_NS), tag)
                .expect("create_element_ns"),
        }
    }

    pub fn class(self, c: &str) -> Self {
        let _ = self.el.set_attribute("class", c);
        self
    }

    pub fn add_class(self, c: &str) -> Self {
        let cur = self.el.get_attribute("class").unwrap_or_default();
        let next = if cur.is_empty() { c.to_string() } else { format!("{cur} {c}") };
        let _ = self.el.set_attribute("class", &next);
        self
    }

    pub fn attr(self, k: &str, v: &str) -> Self {
        let _ = self.el.set_attribute(k, v);
        self
    }

    pub fn flag(self, k: &str, on: bool) -> Self {
        if on {
            let _ = self.el.set_attribute(k, "");
        }
        self
    }

    pub fn id(self, v: &str) -> Self {
        self.attr("id", v)
    }

    pub fn style(self, k: &str, v: &str) -> Self {
        let cur = self.el.get_attribute("style").unwrap_or_default();
        let next = format!("{cur}{k}:{v};");
        let _ = self.el.set_attribute("style", &next);
        self
    }

    pub fn act(self, action: &str) -> Self {
        self.attr("data-action", action)
    }

    pub fn val(self, value: &str) -> Self {
        self.attr("data-value", value)
    }

    pub fn child(self, c: El) -> Self {
        let _ = self.el.append_child(&c.el);
        self
    }

    pub fn kids(self, cs: Vec<El>) -> Self {
        for c in cs {
            let _ = self.el.append_child(&c.el);
        }
        self
    }

    pub fn opt(self, c: Option<El>) -> Self {
        match c {
            Some(c) => self.child(c),
            None => self,
        }
    }

    pub fn text(self, s: impl AsRef<str>) -> Self {
        let s = s.as_ref();
        if !s.is_empty() {
            let n = doc().create_text_node(s);
            let _ = self.el.append_child(&n);
        }
        self
    }

    pub fn into_el(self) -> Element {
        self.el
    }

    pub fn node(self) -> Node {
        self.el.unchecked_into()
    }
}

pub fn div(class: &str) -> El {
    El::new("div").class(class)
}

pub fn span(class: &str) -> El {
    El::new("span").class(class)
}

pub fn p(class: &str) -> El {
    El::new("p").class(class)
}

pub fn main_class(class: &str) -> El {
    El::new("main").class(class)
}

pub fn prop(el: &Element, name: &str) -> Option<wasm_bindgen::JsValue> {
    js_sys::Reflect::get(el, &wasm_bindgen::JsValue::from_str(name)).ok()
}

pub fn prop_str(el: &Element, name: &str) -> String {
    prop(el, name).and_then(|v| v.as_string()).unwrap_or_default()
}

pub fn focus(el: &Element) {
    if let Some(h) = el.dyn_ref::<HtmlElement>() {
        let _ = h.focus();
    }
}
